const mongoose = require('mongoose');
const { REVIEW_STATUSES } = require('../config/constants');

const reviewSchema = new mongoose.Schema(
  {
    // Mỗi đơn thuê đã hoàn thành chỉ được đánh giá 1 lần
    booking: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Booking',
      required: true,
      unique: true,
    },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    car: { type: mongoose.Schema.Types.ObjectId, ref: 'Car', required: true },

    rating: {
      type: Number,
      required: true,
      min: 1,
      max: 5,
      validate: {
        validator: Number.isInteger,
        message: 'Điểm đánh giá phải là số nguyên từ 1 đến 5',
      },
    },
    comment: { type: String, trim: true, maxlength: 1000 },

    // Admin quản lý hiển thị đánh giá
    status: { type: String, enum: REVIEW_STATUSES, default: 'visible' },
    adminReply: {
      content: { type: String, trim: true, maxlength: 1000 },
      repliedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      repliedAt: { type: Date },
    },
  },
  {
    timestamps: true,
    collection: 'reviews',
  }
);

reviewSchema.index({ car: 1, status: 1, createdAt: -1 });
reviewSchema.index({ customer: 1, createdAt: -1 });

module.exports = mongoose.model('Review', reviewSchema);
