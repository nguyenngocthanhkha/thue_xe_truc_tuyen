const mongoose = require('mongoose');
const {
  PAYMENT_INSTALLMENT_TYPES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
} = require('../config/constants');
const normalizeOptionalString = require('../utils/normalizeOptionalString');

/**
 * Khoản thanh toán gắn với Booking:
 * - Lần 1 (deposit): 40% tổng tiền thuê
 * - Lần 2 (remaining): 60% tổng tiền thuê còn lại
 */
const paymentSchema = new mongoose.Schema(
  {
    booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },

    installmentType: {
      type: String,
      enum: PAYMENT_INSTALLMENT_TYPES,
      required: true,
    },
    // Mã nội dung chuyển khoản riêng cho từng khoản thanh toán
    paymentCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },

    expectedAmount: { type: Number, required: true, min: 0 },
    paidAmount: { type: Number, default: 0, min: 0 },

    method: {
      type: String,
      enum: PAYMENT_METHODS,
      default: 'sepay_bank_transfer',
    },
    status: {
      type: String,
      enum: PAYMENT_STATUSES,
      default: 'pending',
    },

    dueAt: { type: Date },
    paidAt: { type: Date },

    // Mã giao dịch SePay tùy chọn; chỉ định danh mã hợp lệ, không index null/blank.
    sepayTransactionId: { type: String, set: normalizeOptionalString },

    // Số phiếu xác nhận thanh toán (không phải hóa đơn VAT / hóa đơn điện tử)
    receiptNumber: {
      type: String,
      set: normalizeOptionalString,
      uppercase: true,
    },
    receiptIssuedAt: { type: Date },

    lastTransaction: { type: mongoose.Schema.Types.ObjectId, ref: 'Transaction', default: null },
    overdueFlag: { type: Boolean, default: false },
    policyNotes: { type: String, trim: true, maxlength: 500 },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  {
    timestamps: true,
    collection: 'payments',
  }
);

paymentSchema.index(
  { sepayTransactionId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      sepayTransactionId: { $type: 'string', $gt: '' },
    },
  }
);
paymentSchema.index(
  { receiptNumber: 1 },
  {
    unique: true,
    partialFilterExpression: {
      receiptNumber: { $type: 'string', $gt: '' },
    },
  }
);

paymentSchema.pre('validate', function () {
  if (
    this.installmentType !== 'refund' &&
    this.status !== 'abnormal' &&
    this.paidAmount > this.expectedAmount
  ) {
    throw new Error('Số tiền đã thanh toán không được vượt quá số tiền phải trả');
  }
});

// Mỗi booking chỉ có tối đa 1 khoản cọc và 1 khoản còn lại
paymentSchema.index(
  { booking: 1, installmentType: 1 },
  {
    unique: true,
    partialFilterExpression: {
      installmentType: { $in: ['deposit', 'remaining'] },
    },
  }
);
paymentSchema.index({ customer: 1, createdAt: -1 });
paymentSchema.index({ status: 1, dueAt: 1 });

module.exports = mongoose.model('Payment', paymentSchema);
