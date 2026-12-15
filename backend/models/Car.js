const mongoose = require('mongoose');
const {
  PICKUP_RETURN_LOCATION,
  CAR_TYPES,
  TRANSMISSION_TYPES,
  FUEL_TYPES,
  CAR_STATUSES,
} = require('../config/constants');

const carSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 150 },
    brand: { type: String, required: true, trim: true, maxlength: 80 },
    model: { type: String, trim: true, maxlength: 80 },
    year: { type: Number, min: 1990, max: 2100 },
    licensePlate: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },
    carType: { type: String, enum: CAR_TYPES, default: 'sedan' },
    seats: { type: Number, required: true, min: 2, max: 45 },
    transmission: { type: String, enum: TRANSMISSION_TYPES, default: 'automatic' },
    fuelType: { type: String, enum: FUEL_TYPES, default: 'petrol' },

    // Giá thuê tính theo ngày (VNĐ)
    pricePerDay: { type: Number, required: true, min: 0 },
    // Phụ phí tài xế theo ngày nếu áp dụng riêng cho xe (mặc định 0)
    driverFeePerDay: { type: Number, default: 0, min: 0 },

    images: [{ type: String, trim: true }],
    description: { type: String, trim: true, maxlength: 3000 },
    features: [{ type: String, trim: true }],

    // Địa điểm nhận và trả xe cố định tại Đại học Quy Nhơn
    location: {
      type: String,
      required: true,
      trim: true,
      default: PICKUP_RETURN_LOCATION,
    },

    supportsSelfDrive: { type: Boolean, default: true },
    supportsWithDriver: { type: Boolean, default: true },

    // available: sẵn sàng cho thuê, maintenance: bảo trì, locked: bị khóa, hidden: ẩn
    status: { type: String, enum: CAR_STATUSES, default: 'available' },
    isEligibleForRent: { type: Boolean, default: true },
    unavailableReason: { type: String, trim: true, maxlength: 300 },

    averageRating: { type: Number, default: 0, min: 0, max: 5 },
    reviewCount: { type: Number, default: 0, min: 0 },

    // Phiên bản khóa lạc quan hỗ trợ serialization trong transaction chống đặt trùng xe
    bookingLockVersion: { type: Number, default: 0, min: 0 },
  },
  {
    timestamps: true,
    collection: 'cars',
  }
);

carSchema.pre('validate', function () {
  // Luôn cố định địa điểm mô phỏng tại Đại học Quy Nhơn
  this.location = PICKUP_RETURN_LOCATION;
});

carSchema.index({ status: 1, isEligibleForRent: 1, seats: 1, pricePerDay: 1 });
carSchema.index({ brand: 1, carType: 1, transmission: 1, fuelType: 1 });
carSchema.index({ name: 'text', brand: 'text', model: 'text', description: 'text' });

module.exports = mongoose.model('Car', carSchema);
