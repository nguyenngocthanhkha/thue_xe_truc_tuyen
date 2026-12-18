const mongoose = require('mongoose');
const {
  PICKUP_RETURN_LOCATION,
  DEPOSIT_RATE,
  DEPOSIT_HOLD_MINUTES,
  SERVICE_TYPES,
  DRIVER_ASSIGNMENT_STATUSES,
  BOOKING_STATUSES,
  BOOKING_PAYMENT_STATUSES,
  ADMIN_ATTENTION_REASONS,
} = require('../config/constants');

const bookingSchema = new mongoose.Schema(
  {
    bookingCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    car: { type: mongoose.Schema.Types.ObjectId, ref: 'Car', required: true },

    serviceType: {
      type: String,
      required: true,
      enum: [SERVICE_TYPES.SELF_DRIVE, SERVICE_TYPES.WITH_DRIVER],
    },

    // Phân công tài xế (chỉ áp dụng cho serviceType = with_driver)
    driver: { type: mongoose.Schema.Types.ObjectId, ref: 'Driver', default: null },
    driverAssignmentStatus: {
      type: String,
      enum: DRIVER_ASSIGNMENT_STATUSES,
      default: 'not_required',
    },
    driverAssignedAt: { type: Date },
    driverAssignedBy: { type: String, enum: ['system', 'admin', null], default: null },
    driverAssignmentNote: { type: String, trim: true, maxlength: 500 },

    // Ngày lịch; ngày trả vẫn được giữ trong lịch để tránh bàn giao trùng ngày.
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    totalDays: { type: Number, required: true, min: 1 },

    // Địa điểm nhận và trả xe cố định tại Đại học Quy Nhơn
    pickupLocation: {
      type: String,
      required: true,
      trim: true,
      default: PICKUP_RETURN_LOCATION,
    },
    returnLocation: {
      type: String,
      required: true,
      trim: true,
      default: PICKUP_RETURN_LOCATION,
    },

    // Chốt giá tại thời điểm tạo đơn
    pricePerDay: { type: Number, required: true, min: 0 },
    driverFeePerDay: { type: Number, default: 0, min: 0 },

    // Tiền thuê, cọc 40% (trả trước), phần còn lại 60%
    rentalAmount: { type: Number, required: true, min: 0 },
    depositRate: { type: Number, default: DEPOSIT_RATE, immutable: true },
    depositAmount: { type: Number, required: true, min: 0 },
    remainingAmount: { type: Number, required: true, min: 0 },
    paidAmount: { type: Number, default: 0, min: 0 },
    paymentStatus: {
      type: String,
      enum: BOOKING_PAYMENT_STATUSES,
      default: 'unpaid',
    },

    extraFees: [
      {
        reason: { type: String, required: true, trim: true, maxlength: 300 },
        amount: { type: Number, required: true, min: 0 },
        createdAt: { type: Date, default: Date.now },
      },
    ],

    // Mã nội dung chuyển khoản đối soát SePay
    paymentCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },

    // Mốc thời gian nghiệp vụ thanh toán
    depositExpiresAt: { type: Date, required: true }, // +15 phút giữ xe
    depositPaidAt: { type: Date },
    remainingDueAt: { type: Date }, // +2 ngày kể từ depositPaidAt
    fullyPaidAt: { type: Date },
    expiredAt: { type: Date },

    // Trạng thái vòng đời đơn thuê
    status: {
      type: String,
      enum: BOOKING_STATUSES,
      default: 'pending_deposit',
    },

    // Trường mở rộng phục vụ các chính sách chưa chốt (quá hạn 2 ngày, IPN muộn, hủy/hoàn cọc)
    overdueRemainingFlag: { type: Boolean, default: false },
    adminAttentionRequired: { type: Boolean, default: false },
    adminAttentionReason: {
      type: String,
      enum: ADMIN_ATTENTION_REASONS,
      default: 'none',
    },
    cancellationPolicyNote: { type: String, trim: true, maxlength: 500 },
    policyMetadata: { type: mongoose.Schema.Types.Mixed, default: {} },

    // Xác nhận bàn giao thực tế và nhận lại xe bởi Admin
    handover: {
      handedOverBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      handedOverByName: { type: String, trim: true },
      handedOverAt: { type: Date },
      odometerStart: { type: Number, min: 0 },
      fuelLevelStart: { type: String, trim: true },
      conditionNote: { type: String, trim: true, maxlength: 1000 },
      verifiedFullPayment: { type: Boolean, default: false },
    },
    returnInfo: {
      receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      receivedByName: { type: String, trim: true },
      returnedAt: { type: Date },
      odometerEnd: { type: Number, min: 0 },
      fuelLevelEnd: { type: String, trim: true },
      conditionNote: { type: String, trim: true, maxlength: 1000 },
    },

    cancelReason: { type: String, trim: true, maxlength: 500 },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    cancelledAt: { type: Date },
    customerNote: { type: String, trim: true, maxlength: 500 },
  },
  {
    timestamps: true,
    collection: 'bookings',
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

bookingSchema.pre('validate', function () {
  if (this.startDate && this.endDate && this.endDate < this.startDate) {
    throw new Error('Ngày trả xe không được trước ngày nhận xe');
  }

  // Cố định địa điểm nhận và trả tại Đại học Quy Nhơn
  this.pickupLocation = PICKUP_RETURN_LOCATION;
  this.returnLocation = PICKUP_RETURN_LOCATION;

  // Đơn tự lái không sử dụng tài xế
  if (this.serviceType === SERVICE_TYPES.SELF_DRIVE) {
    this.driver = null;
    this.driverFeePerDay = 0;
    this.driverAssignmentStatus = 'not_required';
  } else if (this.isNew && this.serviceType === SERVICE_TYPES.WITH_DRIVER && !this.driver) {
    if (this.driverAssignmentStatus === 'not_required') {
      this.driverAssignmentStatus = 'pending_auto';
    }
  }

  // Mặc định hạn giữ xe 15 phút khi tạo mới
  if (this.isNew && !this.depositExpiresAt) {
    this.depositExpiresAt = new Date(Date.now() + DEPOSIT_HOLD_MINUTES * 60 * 1000);
  }

  // Tính tổng tiền thuê, cọc 40% và phần còn lại 60% ở Backend
  if (
    this.isNew ||
    this.isModified('pricePerDay') ||
    this.isModified('driverFeePerDay') ||
    this.isModified('totalDays') ||
    this.isModified('serviceType')
  ) {
    const dailyRate =
      Number(this.pricePerDay || 0) +
      (this.serviceType === SERVICE_TYPES.WITH_DRIVER ? Number(this.driverFeePerDay || 0) : 0);
    this.rentalAmount = Math.round(dailyRate * Number(this.totalDays || 0));
    this.depositAmount = Math.round(this.rentalAmount * DEPOSIT_RATE);
    this.remainingAmount = this.rentalAmount - this.depositAmount;
  }

  // Không cho phép bàn giao hoặc đang thuê nếu chưa thanh toán đủ 100%
  if (['handed_over', 'in_progress'].includes(this.status) && this.paidAmount < this.rentalAmount) {
    throw new Error('Không thể bàn giao xe khi chưa thanh toán đủ 100% tiền thuê');
  }
});

bookingSchema.virtual('extraFeesTotal').get(function () {
  return (this.extraFees || []).reduce((sum, fee) => sum + (fee.amount || 0), 0);
});

bookingSchema.virtual('totalPayableAmount').get(function () {
  return (this.rentalAmount || 0) + this.extraFeesTotal;
});

bookingSchema.virtual('remainingPayableAmount').get(function () {
  return Math.max(0, this.totalPayableAmount - (this.paidAmount || 0));
});

bookingSchema.virtual('isEligibleForHandover').get(function () {
  const paidEnough = (this.paidAmount || 0) >= (this.rentalAmount || 0);
  const driverReady =
    this.serviceType === SERVICE_TYPES.SELF_DRIVE ||
    (this.driverAssignmentStatus === 'assigned' && Boolean(this.driver));
  return this.status === 'ready_for_pickup' && paidEnough && driverReady;
});

// Index tối ưu kiểm tra trùng lịch xe, trùng lịch tài xế, hết hạn giữ chỗ và tra cứu
bookingSchema.index({ car: 1, status: 1, startDate: 1, endDate: 1 });
bookingSchema.index({ driver: 1, status: 1, startDate: 1, endDate: 1 });
bookingSchema.index({ customer: 1, createdAt: -1 });
bookingSchema.index({ status: 1, depositExpiresAt: 1 });
bookingSchema.index({ status: 1, remainingDueAt: 1 });
bookingSchema.index({ driverAssignmentStatus: 1, status: 1 });

module.exports = mongoose.model('Booking', bookingSchema);
