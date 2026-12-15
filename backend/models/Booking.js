const mongoose = require('mongoose');

const DEPOSIT_RATE = 0.3; // cọc 30%

const bookingSchema = new mongoose.Schema(
  {
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    vehicle: { type: mongoose.Schema.Types.ObjectId, ref: 'Vehicle', required: true },

    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    totalDays: { type: Number, required: true, min: 1 },
    pricePerDay: { type: Number, required: true }, // chốt giá lúc đặt, giá xe đổi sau không ảnh hưởng

    // Tiền
    rentalAmount: { type: Number, required: true }, // tổng tiền thuê
    depositAmount: { type: Number, required: true }, // 30%
    remainingAmount: { type: Number, required: true }, // 70%
    extraFees: [
      {
        reason: { type: String, required: true },
        amount: { type: Number, required: true, min: 0 },
      },
    ],

    // Mã dùng làm nội dung chuyển khoản để SePay đối soát, ví dụ RC8F3K2
    paymentCode: { type: String, required: true, unique: true },

    status: {
      type: String,
      enum: [
        'pending_deposit', // chờ cọc
        'deposited', // đã cọc
        'in_progress', // đã giao xe, đang thuê
        'awaiting_final_payment', // chờ thanh toán phần còn lại
        'completed',
        'expired', // quá hạn cọc
        'cancelled',
        'refunded',
      ],
      default: 'pending_deposit',
    },
    depositExpiresAt: { type: Date }, // hết hạn giữ chỗ nếu chưa cọc

    // Giao nhận xe do admin nhập
    handover: {
      handedOverBy: { type: String }, // tên nhân viên giao xe
      handedOverAt: { type: Date },
      odometerStart: { type: Number },
      fuelLevelStart: { type: String },
      note: { type: String },
    },
    returnInfo: {
      returnedAt: { type: Date },
      odometerEnd: { type: Number },
      fuelLevelEnd: { type: String },
      note: { type: String },
    },

    cancelReason: { type: String },
    pickupLocation: { type: String },
  },
  { timestamps: true }
);

// Tự tính tiền thuê, cọc 30% và phần còn lại 70%
bookingSchema.pre('validate', function (next) {
  if (this.isNew || this.isModified('pricePerDay') || this.isModified('totalDays')) {
    this.rentalAmount = this.pricePerDay * this.totalDays;
    this.depositAmount = Math.round(this.rentalAmount * DEPOSIT_RATE);
    this.remainingAmount = this.rentalAmount - this.depositAmount;
  }
  next();
});

// Tổng phụ phí và số tiền khách phải trả ở lần thanh toán cuối
bookingSchema.virtual('extraFeesTotal').get(function () {
  return this.extraFees.reduce((sum, fee) => sum + fee.amount, 0);
});
bookingSchema.virtual('finalPaymentAmount').get(function () {
  return this.remainingAmount + this.extraFeesTotal;
});
bookingSchema.set('toJSON', { virtuals: true });
bookingSchema.set('toObject', { virtuals: true });

// Tăng tốc truy vấn kiểm tra trùng lịch của một xe
bookingSchema.index({ vehicle: 1, startDate: 1, endDate: 1, status: 1 });

module.exports = mongoose.model('Booking', bookingSchema);