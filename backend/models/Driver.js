const mongoose = require('mongoose');
const {
  DRIVER_LICENSE_CLASSES,
  DRIVER_STATUSES,
  CAR_TYPES,
} = require('../config/constants');
const normalizeOptionalString = require('../utils/normalizeOptionalString');

/**
 * Hồ sơ tài xế do Admin quản lý.
 * Tài xế không phải Actor, không có tài khoản đăng nhập, mật khẩu, JWT hay role.
 */
const driverSchema = new mongoose.Schema(
  {
    fullName: { type: String, required: true, trim: true, minlength: 2, maxlength: 120 },
    phone: {
      type: String,
      required: true,
      trim: true,
      match: [/^[0-9+\-\s]{8,15}$/, 'Số điện thoại tài xế không hợp lệ'],
    },
    // Email liên hệ tùy chọn (không dùng đăng nhập, không bắt buộc, không unique)
    contactEmail: {
      type: String,
      trim: true,
      lowercase: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Email liên hệ không hợp lệ'],
    },
    idCardNumber: { type: String, set: normalizeOptionalString },

    licenseNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },
    licenseClass: {
      type: String,
      required: true,
      enum: DRIVER_LICENSE_CLASSES,
      uppercase: true,
      trim: true,
    },
    licenseExpiry: { type: Date, required: true },
    experienceYears: { type: Number, default: 0, min: 0, max: 60 },

    // Điều kiện phù hợp loại xe và số chỗ tối đa
    eligibleCarTypes: [{ type: String, enum: CAR_TYPES }],
    maxSeats: { type: Number, default: 7, min: 2, max: 45 },

    avatar: { type: String, trim: true },

    // active: đang hoạt động, inactive: khóa/tạm ngưng, on_leave: tạm nghỉ
    status: { type: String, enum: DRIVER_STATUSES, default: 'active' },
    isAvailableForAssignment: { type: Boolean, default: true },
    notes: { type: String, trim: true, maxlength: 500 },

    // Hỗ trợ kiểm soát xung đột phân công đồng thời trong transaction
    assignmentLockVersion: { type: Number, default: 0, min: 0 },
  },
  {
    timestamps: true,
    collection: 'drivers',
  }
);

driverSchema.index(
  { idCardNumber: 1 },
  {
    unique: true,
    partialFilterExpression: {
      idCardNumber: { $type: 'string', $gt: '' },
    },
  }
);
driverSchema.index({ status: 1, isAvailableForAssignment: 1, licenseClass: 1, maxSeats: 1 });
driverSchema.index({ phone: 1 });

module.exports = mongoose.model('Driver', driverSchema);
