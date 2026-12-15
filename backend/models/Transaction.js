const mongoose = require('mongoose');
const { TRANSACTION_RECONCILIATION_STATUSES } = require('../config/constants');

/**
 * Lịch sử giao dịch SePay và kết quả xử lý IPN.
 * Đảm bảo idempotency qua externalTransactionId duy nhất và không lưu dữ liệu nhạy cảm.
 */
const transactionSchema = new mongoose.Schema(
  {
    provider: { type: String, enum: ['sepay'], default: 'sepay', required: true },

    // Mã giao dịch duy nhất từ SePay để chống xử lý IPN trùng lặp
    externalTransactionId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    referenceCode: { type: String, trim: true },

    transferType: { type: String, enum: ['in', 'out'], default: 'in' },
    amount: { type: Number, required: true, min: 0 },
    content: { type: String, trim: true, maxlength: 1000 },
    extractedPaymentCode: { type: String, trim: true, uppercase: true },

    gateway: { type: String, trim: true, maxlength: 100 },
    // Chỉ lưu dạng đã che nếu cần tra soát, không lưu token/secret/raw headers
    accountNumberMasked: { type: String, trim: true, maxlength: 40 },
    transactionDate: { type: Date },

    booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', default: null },
    payment: { type: mongoose.Schema.Types.ObjectId, ref: 'Payment', default: null },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },

    reconciliationStatus: {
      type: String,
      enum: TRANSACTION_RECONCILIATION_STATUSES,
      default: 'pending',
    },
    isDuplicate: { type: Boolean, default: false },
    processedAt: { type: Date },
    processingNote: { type: String, trim: true, maxlength: 500 },

    // Thông tin Admin xử lý ngoại lệ / IPN bất thường
    resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    resolvedAt: { type: Date },

    // Chỉ lưu metadata phi nhạy cảm phục vụ đối soát (không lưu raw webhook chứa thông tin nhạy cảm)
    sanitizedMetadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  {
    timestamps: true,
    collection: 'transactions',
  }
);

transactionSchema.index({ booking: 1, createdAt: -1 });
transactionSchema.index({ payment: 1, createdAt: -1 });
transactionSchema.index({ reconciliationStatus: 1, createdAt: -1 });
transactionSchema.index({ extractedPaymentCode: 1 });
transactionSchema.index({ referenceCode: 1 });

module.exports = mongoose.model('Transaction', transactionSchema);
