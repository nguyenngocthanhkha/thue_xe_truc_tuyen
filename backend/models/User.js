const mongoose = require('mongoose');
const { ROLES, VERIFICATION_STATUS, DRIVER_LICENSE_CLASSES } = require('../config/constants');

const userSchema = new mongoose.Schema(
  {
    fullName: { type: String, required: true, trim: true, minlength: 2, maxlength: 120 },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Email không hợp lệ'],
    },
    phone: {
      type: String,
      required: true,
      trim: true,
      match: [/^[0-9+\-\s]{8,15}$/, 'Số điện thoại không hợp lệ'],
    },
    password: { type: String, required: true, minlength: 6, select: false },
    role: { type: String, enum: [ROLES.CUSTOMER, ROLES.ADMIN], default: ROLES.CUSTOMER },

    address: { type: String, trim: true, maxlength: 300 },
    avatar: { type: String, trim: true },

    // Giấy tờ để xác minh khách thuê xe
    idCardNumber: { type: String, trim: true },
    driverLicenseNumber: { type: String, trim: true, uppercase: true },
    driverLicenseClass: {
      type: String,
      enum: [...DRIVER_LICENSE_CLASSES, null],
      uppercase: true,
      trim: true,
    },
    driverLicenseExpiry: { type: Date },
    idCardImage: { type: String, trim: true },
    driverLicenseImage: { type: String, trim: true },
    verificationStatus: {
      type: String,
      enum: VERIFICATION_STATUS,
      default: 'unverified',
    },
    verificationNote: { type: String, trim: true, maxlength: 500 },

    isActive: { type: Boolean, default: true },
    lockReason: { type: String, trim: true, maxlength: 300 },
  },
  {
    timestamps: true,
    collection: 'users',
  }
);

userSchema.index({ role: 1, isActive: 1 });
userSchema.index({ phone: 1 });
userSchema.index({ verificationStatus: 1 });

module.exports = mongoose.model('User', userSchema);
