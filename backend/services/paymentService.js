const crypto = require('node:crypto');
const mongoose = require('mongoose');
const { withTransaction } = require('../config/db');
const { REMAINING_PAYMENT_DAYS } = require('../config/constants');
const Booking = require('../models/Booking');
const Payment = require('../models/Payment');
const Transaction = require('../models/Transaction');
const AppError = require('../utils/AppError');
const { DAY_MS } = require('../utils/bookingDates');
const { createQrDetails } = require('../config/sepay');
const { maskAccountNumber, normalizeSePayPayload } = require('../utils/sepayIpn');
const { confirmDepositPayment, expirePendingBookings } = require('./bookingService');

const REMAINING_PAYMENT_MS = REMAINING_PAYMENT_DAYS * DAY_MS;
const ACTIVE_PAYMENT_STATUSES = ['pending', 'partial'];

function createPaymentCode() {
  return `RCP-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
}

function createReceiptNumber() {
  return `RCR-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
}

function setBookingAttention(booking, reason) {
  booking.adminAttentionRequired = true;
  booking.adminAttentionReason = reason;
  if (reason === 'remaining_overdue') {
    booking.overdueRemainingFlag = true;
  }
}

function clearPaymentMismatchAttention(booking) {
  if (booking.adminAttentionReason === 'payment_mismatch') {
    booking.adminAttentionRequired = false;
    booking.adminAttentionReason = 'none';
  }
}

function accountMetadata(event) {
  const metadata = {};
  if (event.subAccount) metadata.subAccount = event.subAccount.slice(0, 100);
  if (event.description) metadata.description = event.description;
  if (event.accumulated !== undefined) metadata.accumulated = event.accumulated;
  if (event.code) metadata.sepayCode = event.code;
  return metadata;
}

function createTransaction(event, receivedAt) {
  return new Transaction({
    provider: 'sepay',
    externalTransactionId: event.externalTransactionId,
    referenceCode: event.referenceCode || undefined,
    transferType: event.transferType,
    amount: event.amount,
    content: event.content || undefined,
    extractedPaymentCode: event.extractedPaymentCode || undefined,
    gateway: event.gateway || undefined,
    accountNumberMasked: maskAccountNumber(event.accountNumber),
    transactionDate: event.transactionDate,
    reconciliationStatus: 'pending',
    processedAt: receivedAt,
    sanitizedMetadata: accountMetadata(event),
  });
}

async function findOrCreateDepositPayment(booking, session) {
  let payment = await Payment.findOne({
    booking: booking._id,
    installmentType: 'deposit',
  }).session(session);
  if (payment) {
    return payment;
  }

  payment = new Payment({
    booking: booking._id,
    customer: booking.customer,
    installmentType: 'deposit',
    paymentCode: booking.paymentCode,
    expectedAmount: booking.depositAmount,
    paidAmount: 0,
    method: 'sepay_bank_transfer',
    status: booking.status === 'expired' ? 'expired' : 'pending',
    dueAt: booking.depositExpiresAt,
  });
  await payment.save({ session });
  return payment;
}

async function createDepositPayment({ bookingId, customerId, now = new Date() }) {
  if (!mongoose.isValidObjectId(bookingId)) {
    throw new AppError(400, 'Mã booking không hợp lệ');
  }

  return withTransaction(async (session) => {
    await expirePendingBookings(now, session);
    const booking = await Booking.findById(bookingId).session(session);
    if (!booking) {
      throw new AppError(404, 'Không tìm thấy booking');
    }
    if (String(booking.customer) !== String(customerId)) {
      throw new AppError(404, 'Không tìm thấy booking');
    }
    if (
      booking.status !== 'pending_deposit' ||
      booking.depositExpiresAt <= now
    ) {
      throw new AppError(409, 'Booking không còn trong hạn thanh toán cọc');
    }
    if (booking.depositAmount <= 0) {
      throw new AppError(409, 'Booking không có khoản cọc cần thanh toán');
    }

    const payment = await findOrCreateDepositPayment(booking, session);
    if (!ACTIVE_PAYMENT_STATUSES.includes(payment.status)) {
      throw new AppError(409, 'Khoản cọc không còn ở trạng thái chờ thanh toán');
    }
    return payment;
  });
}

async function getRemainingPayment({ bookingId, customerId, now = new Date() }) {
  if (!mongoose.isValidObjectId(bookingId)) {
    throw new AppError(400, 'Mã booking không hợp lệ');
  }

  const booking = await Booking.findById(bookingId);
  if (!booking || String(booking.customer) !== String(customerId)) {
    throw new AppError(404, 'Không tìm thấy booking');
  }
  if (
    !['deposited', 'ready_for_pickup'].includes(booking.status) ||
    booking.paymentStatus !== 'deposit_paid'
  ) {
    throw new AppError(409, 'Booking chưa đủ điều kiện thanh toán phần còn lại');
  }

  const payment = await Payment.findOne({
    booking: booking._id,
    installmentType: 'remaining',
  });
  if (!payment || !ACTIVE_PAYMENT_STATUSES.includes(payment.status)) {
    throw new AppError(409, 'Khoản thanh toán còn lại không còn hiệu lực');
  }
  if (payment.dueAt && payment.dueAt <= now) {
    throw new AppError(409, 'Đã quá hạn thanh toán phần còn lại');
  }
  return payment;
}

async function createTransactionForUnmatchedCode(event, transaction, session) {
  transaction.reconciliationStatus = 'unmatched_code';
  transaction.processingNote = 'Không tìm thấy paymentCode khớp với giao dịch';
  await transaction.save({ session });
  return { transaction, duplicate: false };
}

async function recordDuplicateTransaction(event, transaction, session) {
  transaction.isDuplicate = true;
  transaction.processingNote =
    transaction.amount === event.amount &&
    transaction.extractedPaymentCode === event.extractedPaymentCode
      ? 'IPN trùng đã được nhận; không áp dụng thanh toán lần nữa'
      : 'ID giao dịch bị gửi lại với nội dung khác; cần Admin đối soát';
  await transaction.save({ session });
  return { transaction, duplicate: true };
}

async function processSepayTransaction(payload, receivedAt = new Date()) {
  const event = normalizeSePayPayload(payload);
  const receivedDate = new Date(receivedAt);
  if (Number.isNaN(receivedDate.getTime())) {
    throw new AppError(400, 'Thời điểm nhận IPN không hợp lệ');
  }

  try {
    return await withTransaction(async (session) => {
      const previous = await Transaction.findOne({
        externalTransactionId: event.externalTransactionId,
      }).session(session);
      if (previous) {
        return recordDuplicateTransaction(event, previous, session);
      }

      await expirePendingBookings(receivedDate, session);
      const transaction = createTransaction(event, receivedDate);

      if (event.extractedPaymentCode) {
        let payment = await Payment.findOne({
          paymentCode: event.extractedPaymentCode,
        }).session(session);

        if (!payment) {
          const legacyBooking = await Booking.findOne({
            paymentCode: event.extractedPaymentCode,
          }).session(session);
          if (legacyBooking) {
            payment = await findOrCreateDepositPayment(legacyBooking, session);
          }
        }

        if (payment) {
          transaction.payment = payment._id;
          transaction.booking = payment.booking;
          transaction.customer = payment.customer;
        }
      }

      if (event.transferType === 'out') {
        transaction.reconciliationStatus = 'ignored';
        transaction.processingNote = 'Giao dịch tiền ra không được áp dụng cho booking';
        await transaction.save({ session });
        return { transaction, duplicate: false };
      }

      if (!transaction.payment) {
        return createTransactionForUnmatchedCode(event, transaction, session);
      }

      const payment = await Payment.findById(transaction.payment).session(session);
      const booking = payment ? await Booking.findById(payment.booking).session(session) : null;
      if (!payment || !booking) {
        return createTransactionForUnmatchedCode(event, transaction, session);
      }

      const depositLate =
        payment.installmentType === 'deposit' &&
        (booking.status === 'expired' ||
          receivedDate >= payment.dueAt ||
          event.transactionDate >= payment.dueAt);
      const remainingLate =
        payment.installmentType === 'remaining' &&
        Boolean(payment.dueAt) &&
        (receivedDate >= payment.dueAt || event.transactionDate >= payment.dueAt);

      if (depositLate) {
        payment.paidAmount += event.amount;
        payment.status =
          payment.paidAmount > payment.expectedAmount ? 'abnormal' : 'expired';
        payment.paidAt = event.transactionDate;
        payment.sepayTransactionId = event.externalTransactionId;
        payment.lastTransaction = transaction._id;
        transaction.reconciliationStatus = 'late_after_expiry';
        transaction.processingNote =
          'Giao dịch đến sau hạn giữ xe; booking không được khôi phục';
        setBookingAttention(booking, 'late_ipn');
        await payment.save({ session });
        await booking.save({ session });
        await transaction.save({ session });
        return { transaction, duplicate: false };
      }

      if (remainingLate) {
        payment.paidAmount += event.amount;
        payment.status =
          payment.paidAmount > payment.expectedAmount ? 'abnormal' : 'expired';
        payment.overdueFlag = true;
        payment.paidAt = event.transactionDate;
        payment.sepayTransactionId = event.externalTransactionId;
        payment.lastTransaction = transaction._id;
        transaction.reconciliationStatus = 'late_after_due';
        transaction.processingNote =
          'Giao dịch đến sau hạn thanh toán; cần Admin đối soát, không tự hủy booking';
        setBookingAttention(booking, 'remaining_overdue');
        await payment.save({ session });
        await booking.save({ session });
        await transaction.save({ session });
        return { transaction, duplicate: false };
      }

      if (!ACTIVE_PAYMENT_STATUSES.includes(payment.status)) {
        transaction.reconciliationStatus =
          payment.status === 'paid' ? 'overpayment_blocked' : 'ignored';
        transaction.processingNote =
          payment.status === 'paid'
            ? 'Khoản thanh toán đã đủ; giao dịch mới không được cộng thêm'
            : 'Khoản thanh toán không còn ở trạng thái có thể áp dụng';
        setBookingAttention(booking, 'payment_mismatch');
        await booking.save({ session });
        await transaction.save({ session });
        return { transaction, duplicate: false };
      }

      const cumulativeAmount = payment.paidAmount + event.amount;
      payment.paidAmount = cumulativeAmount;
      payment.lastTransaction = transaction._id;
      payment.sepayTransactionId = event.externalTransactionId;

      if (cumulativeAmount > payment.expectedAmount) {
        payment.status = 'abnormal';
        transaction.reconciliationStatus = 'overpayment_blocked';
        transaction.processingNote = 'Tổng tiền nhận vượt quá số tiền phải thanh toán';
        setBookingAttention(booking, 'payment_mismatch');
        await payment.save({ session });
        await booking.save({ session });
        await transaction.save({ session });
        return { transaction, duplicate: false };
      }

      if (cumulativeAmount < payment.expectedAmount) {
        payment.status = 'partial';
        transaction.reconciliationStatus = 'amount_mismatch';
        transaction.processingNote =
          'Đã ghi nhận tiền chuyển thiếu; booking chưa được xác nhận thanh toán';
        setBookingAttention(booking, 'payment_mismatch');
        await payment.save({ session });
        await booking.save({ session });
        await transaction.save({ session });
        return { transaction, duplicate: false };
      }

      payment.status = 'paid';
      payment.paidAt = event.transactionDate;
      payment.receiptNumber = createReceiptNumber();
      payment.receiptIssuedAt = receivedDate;
      transaction.reconciliationStatus = 'matched';
      transaction.processingNote = 'Giao dịch đã khớp và được xác nhận';
      await transaction.save({ session });
      await payment.save({ session });

      if (payment.installmentType === 'deposit') {
        await confirmDepositPayment(booking._id, event.transactionDate, session);
        const remainingPayment = await Payment.findOne({
          booking: booking._id,
          installmentType: 'remaining',
        }).session(session);
        if (!remainingPayment) {
          const remainingDueAt = new Date(
            event.transactionDate.getTime() + REMAINING_PAYMENT_MS
          );
          await new Payment({
            booking: booking._id,
            customer: booking.customer,
            installmentType: 'remaining',
            paymentCode: createPaymentCode(),
            expectedAmount: booking.remainingAmount,
            paidAmount: 0,
            method: 'sepay_bank_transfer',
            status: 'pending',
            dueAt: remainingDueAt,
          }).save({ session });
        }
      }

      await Transaction.updateMany(
        {
          payment: payment._id,
          reconciliationStatus: 'amount_mismatch',
        },
        {
          $set: {
            reconciliationStatus: 'matched',
            processingNote: 'Khoản chuyển từng phần đã được cộng đủ vào Payment',
          },
        },
        { session }
      );

      if (payment.installmentType === 'remaining') {
        booking.paidAmount = booking.rentalAmount;
        booking.paymentStatus = 'fully_paid';
        booking.fullyPaidAt = event.transactionDate;
        clearPaymentMismatchAttention(booking);
        await booking.save({ session });
      }

      return { transaction, payment, duplicate: false };
    });
  } catch (error) {
    if (!error || error.code !== 11000) {
      throw error;
    }
    const existing = await Transaction.findOne({
      externalTransactionId: event.externalTransactionId,
    });
    if (!existing) {
      throw error;
    }
    existing.isDuplicate = true;
    existing.processingNote = 'IPN trùng; giao dịch đã được xử lý trước đó';
    await existing.save();
    return { transaction: existing, duplicate: true };
  }
}

async function expireOverdueRemainingPayments(now = new Date(), session) {
  const options = session ? { session } : {};
  const overdueBookings = await Booking.find({
    status: { $in: ['deposited', 'ready_for_pickup'] },
    paymentStatus: 'deposit_paid',
    remainingDueAt: { $lte: now },
  })
    .select('_id')
    .session(session);
  const bookingIds = overdueBookings.map((booking) => booking._id);
  if (bookingIds.length === 0) {
    return 0;
  }

  const paymentResult = await Payment.updateMany(
    {
      booking: { $in: bookingIds },
      installmentType: 'remaining',
      status: { $in: ACTIVE_PAYMENT_STATUSES },
    },
    {
      $set: {
        status: 'expired',
        overdueFlag: true,
      },
    },
    options
  );
  await Booking.updateMany(
    {
      _id: { $in: bookingIds },
      paymentStatus: 'deposit_paid',
    },
    {
      $set: {
        overdueRemainingFlag: true,
        adminAttentionRequired: true,
        adminAttentionReason: 'remaining_overdue',
      },
    },
    options
  );
  return paymentResult.modifiedCount;
}

async function getPaymentReceipt(paymentId, customerId, isAdmin = false) {
  if (!mongoose.isValidObjectId(paymentId)) {
    throw new AppError(400, 'Mã thanh toán không hợp lệ');
  }
  const payment = await Payment.findById(paymentId);
  if (!payment || (!isAdmin && String(payment.customer) !== String(customerId))) {
    throw new AppError(404, 'Không tìm thấy phiếu thanh toán');
  }
  if (payment.status !== 'paid' || !payment.receiptNumber) {
    throw new AppError(409, 'Phiếu chỉ có sau khi khoản thanh toán được xác minh');
  }

  const booking = await Booking.findById(payment.booking);
  if (!booking) {
    throw new AppError(404, 'Không tìm thấy booking của khoản thanh toán');
  }
  const transactions = await Transaction.find({
    payment: payment._id,
    transferType: 'in',
    reconciliationStatus: 'matched',
  }).sort({ transactionDate: 1 });
  return {
    receiptNumber: payment.receiptNumber,
    bookingCode: booking.bookingCode,
    installmentType: payment.installmentType,
    amount: payment.expectedAmount,
    paidAt: payment.paidAt,
    sepayTransactionIds: transactions.map((transaction) => transaction.externalTransactionId),
    note: 'Đây là phiếu xác nhận thanh toán, không phải hóa đơn VAT.',
  };
}

module.exports = {
  createDepositPayment,
  createPaymentCode,
  expireOverdueRemainingPayments,
  getPaymentReceipt,
  getRemainingPayment,
  processSepayTransaction,
};
