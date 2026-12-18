const express = require('express');
const mongoose = require('mongoose');
const { protect, authorize } = require('../middleware/auth');
const Payment = require('../models/Payment');
const Booking = require('../models/Booking');
const Transaction = require('../models/Transaction');
const { PAYMENT_STATUSES } = require('../config/constants');
const AppError = require('../utils/AppError');
const { createQrDetails, getQrConfiguration } = require('../config/sepay');
const {
  createDepositPayment,
  getPaymentReceipt,
  getRemainingPayment,
} = require('../services/paymentService');
const { renderPaymentReceipt } = require('../utils/paymentReceipt');

const router = express.Router();
const HISTORY_QUERY_FIELDS = [
  'bookingId',
  'bookingCode',
  'status',
  'installmentType',
  'from',
  'to',
  'page',
  'limit',
];

function queryString(query, field) {
  const value = query[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new AppError(400, `Tham số ${field} không hợp lệ`);
  }
  return value;
}

function parseDate(query, field) {
  const value = queryString(query, field);
  if (value === undefined) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new AppError(400, `Ngày ${field} không hợp lệ`);
  }
  return date;
}

function parsePagination(query) {
  const page = Number(queryString(query, 'page') || 1);
  const limit = Number(queryString(query, 'limit') || 20);
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    throw new AppError(400, 'Thông số phân trang không hợp lệ');
  }
  return { page, limit, skip: (page - 1) * limit };
}

function paymentSummary(payment) {
  return {
    id: String(payment._id),
    booking: String(payment.booking),
    installmentType: payment.installmentType,
    paymentCode: payment.paymentCode,
    expectedAmount: payment.expectedAmount,
    paidAmount: payment.paidAmount,
    status: payment.status,
    dueAt: payment.dueAt,
  };
}

router.get('/', protect, async (req, res) => {
  if (Object.keys(req.query).some((field) => !HISTORY_QUERY_FIELDS.includes(field))) {
    throw new AppError(400, 'Tham số lọc không được hỗ trợ');
  }

  const { page, limit, skip } = parsePagination(req.query);
  const filter = {};
  if (req.user.role !== 'admin') {
    filter.customer = req.user._id;
  }

  const bookingId = queryString(req.query, 'bookingId');
  if (bookingId !== undefined) {
    if (!mongoose.isValidObjectId(bookingId)) {
      throw new AppError(400, 'Mã booking không hợp lệ');
    }
    filter.booking = bookingId;
  }
  const bookingCode = queryString(req.query, 'bookingCode');
  if (bookingCode !== undefined) {
    if (!bookingCode.trim() || bookingCode.length > 100) {
      throw new AppError(400, 'Mã booking không hợp lệ');
    }
    const booking = await Booking.findOne({
      bookingCode: bookingCode.trim().toUpperCase(),
    });
    const resolvedBookingId = booking ? booking._id : new mongoose.Types.ObjectId();
    if (filter.booking && String(filter.booking) !== String(resolvedBookingId)) {
      filter.booking = new mongoose.Types.ObjectId();
    } else {
      filter.booking = resolvedBookingId;
    }
  }

  const status = queryString(req.query, 'status');
  if (status !== undefined) {
    if (!PAYMENT_STATUSES.includes(status)) {
      throw new AppError(400, 'Trạng thái thanh toán không hợp lệ');
    }
    filter.status = status;
  }

  const installmentType = queryString(req.query, 'installmentType');
  if (installmentType !== undefined) {
    if (!['deposit', 'remaining', 'balance'].includes(installmentType)) {
      throw new AppError(400, 'Loại thanh toán không hợp lệ');
    }
    filter.installmentType = installmentType === 'balance' ? 'remaining' : installmentType;
  }

  const from = parseDate(req.query, 'from');
  const to = parseDate(req.query, 'to');
  if (from && to && from > to) {
    throw new AppError(400, 'Khoảng thời gian không hợp lệ');
  }
  if (from || to) {
    filter.paidAt = {};
    if (from) filter.paidAt.$gte = from;
    if (to) filter.paidAt.$lte = to;
  }

  const [payments, total] = await Promise.all([
    Payment.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    Payment.countDocuments(filter),
  ]);
  const paymentIds = payments.map((payment) => payment._id);
  const transactions = paymentIds.length
    ? await Transaction.find({ payment: { $in: paymentIds } }).sort({ transactionDate: 1 })
    : [];
  const transactionsByPayment = new Map();
  for (const transaction of transactions) {
    const paymentKey = String(transaction.payment);
    const items = transactionsByPayment.get(paymentKey) || [];
    items.push({
      id: String(transaction._id),
      externalTransactionId: transaction.externalTransactionId,
      amount: transaction.amount,
      transferType: transaction.transferType,
      reconciliationStatus: transaction.reconciliationStatus,
      transactionDate: transaction.transactionDate,
      processedAt: transaction.processedAt,
    });
    transactionsByPayment.set(paymentKey, items);
  }

  const bookingIds = [...new Set(payments.map((payment) => String(payment.booking)))];
  const bookings = bookingIds.length
    ? await Booking.find({ _id: { $in: bookingIds } })
    : [];
  const bookingCodes = new Map(bookings.map((booking) => [String(booking._id), booking.bookingCode]));

  return res.json({
    payments: payments.map((payment) => ({
      id: String(payment._id),
      bookingId: String(payment.booking),
      bookingCode: bookingCodes.get(String(payment.booking)) || null,
      installmentType: payment.installmentType,
      paymentCode: payment.paymentCode,
      expectedAmount: payment.expectedAmount,
      paidAmount: payment.paidAmount,
      method: payment.method,
      status: payment.status,
      paidAt: payment.paidAt,
      dueAt: payment.dueAt,
      sepayTransactionId: payment.sepayTransactionId,
      transactions: transactionsByPayment.get(String(payment._id)) || [],
    })),
    pagination: { page, limit, total },
  });
});

router.post(
  '/bookings/:bookingId/deposit/qr',
  protect,
  authorize('customer'),
  async (req, res) => {
    getQrConfiguration();
    const payment = await createDepositPayment({
      bookingId: req.params.bookingId,
      customerId: req.user._id,
    });
    return res.status(201).json({
      payment: paymentSummary(payment),
      qr: createQrDetails(payment),
    });
  }
);

router.get(
  '/bookings/:bookingId/remaining/qr',
  protect,
  authorize('customer'),
  async (req, res) => {
    getQrConfiguration();
    const payment = await getRemainingPayment({
      bookingId: req.params.bookingId,
      customerId: req.user._id,
    });
    return res.json({
      payment: paymentSummary(payment),
      qr: createQrDetails(payment),
    });
  }
);

router.get('/:paymentId/receipt', protect, async (req, res) => {
  const receipt = await getPaymentReceipt(
    req.params.paymentId,
    req.user._id,
    req.user.role === 'admin'
  );
  return res.json({ receipt });
});

router.get('/:paymentId/receipt/download', protect, async (req, res) => {
  const receipt = await getPaymentReceipt(
    req.params.paymentId,
    req.user._id,
    req.user.role === 'admin'
  );
  res.type('html');
  res.set(
    'Content-Disposition',
    `attachment; filename="payment-receipt-${receipt.receiptNumber}.html"`
  );
  return res.send(renderPaymentReceipt(receipt));
});

module.exports = router;
