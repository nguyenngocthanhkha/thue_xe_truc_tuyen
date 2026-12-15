const mongoose = require('mongoose');

const paymentSchema = new mongoose.Schema(
  {
    booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },

    type: { type: String, enum: ['deposit', 'final', 'refund'], required: true },
    amount: { type: Number, required: true, min: 0 },
    method: { type: String, enum: ['bank_transfer', 'cash'], default: 'bank_transfer' },
    status: { type: String, enum: ['pending', 'success', 'failed'], default: 'pending' },

    // Dữ liệu từ webhook SePay. unique + sparse để chống xử lý trùng một giao dịch
    sepayTransactionId: { type: String, unique: true, sparse: true },
    referenceCode: { type: String },
    content: { type: String }, // nội dung chuyển khoản
    paidAt: { type: Date },
    rawWebhook: { type: Object }, // lưu nguyên dữ liệu để đối soát về sau

    invoiceNumber: { type: String, unique: true, sparse: true }, // số biên nhận
  },
  { timestamps: true }
);

module.exports = mongoose.model('Payment', paymentSchema);