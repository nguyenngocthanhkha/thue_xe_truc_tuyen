const crypto = require('node:crypto');
const mongoose = require('mongoose');
const { withTransaction } = require('../config/db');
const {
  ACTIVE_BOOKING_STATUSES,
  DEPOSIT_HOLD_MINUTES,
  REMAINING_PAYMENT_DAYS,
  SERVICE_TYPES,
} = require('../config/constants');
const Booking = require('../models/Booking');
const Car = require('../models/Car');
const Driver = require('../models/Driver');
const Payment = require('../models/Payment');
const AppError = require('../utils/AppError');
const { DAY_MS, parseRentalDates } = require('../utils/bookingDates');

const HOLD_MS = DEPOSIT_HOLD_MINUTES * 60 * 1000;
const REMAINING_PAYMENT_MS = REMAINING_PAYMENT_DAYS * DAY_MS;

function createCode(prefix) {
  return `${prefix}-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
}

function lockVersionFilter(version) {
  if (version == null || version === 0) {
    return { $in: [null, 0] };
  }
  return version;
}

function bookingOverlapFilter(field, value, startDate, endDate, excludeId) {
  const filter = {
    [field]: value,
    status: { $in: ACTIVE_BOOKING_STATUSES },
    startDate: { $lte: endDate },
    endDate: { $gte: startDate },
  };
  if (excludeId) {
    filter._id = { $ne: excludeId };
  }
  return filter;
}

async function expirePendingBookings(now = new Date(), session) {
  const options = session ? { session } : {};
  const filter = {
    status: 'pending_deposit',
    depositExpiresAt: { $lte: now },
  };
  const expiringBookings = await Booking.find(filter).select('_id').session(session);
  const bookingIds = expiringBookings.map((booking) => booking._id);
  if (bookingIds.length === 0) {
    return 0;
  }

  const result = await Booking.updateMany(
    { _id: { $in: bookingIds }, ...filter },
    {
      $set: {
        status: 'expired',
        expiredAt: now,
      },
    },
    options
  );
  if (result.modifiedCount > 0) {
    await Payment.updateMany(
      {
        booking: { $in: bookingIds },
        installmentType: 'deposit',
        status: { $in: ['pending', 'partial'] },
      },
      { $set: { status: 'expired' } },
      options
    );
  }
  return result.modifiedCount;
}

async function acquireCarLock(car, session) {
  const lockedCar = await Car.findOneAndUpdate(
    {
      _id: car._id,
      status: 'available',
      isEligibleForRent: true,
      bookingLockVersion: lockVersionFilter(car.bookingLockVersion),
    },
    { $inc: { bookingLockVersion: 1 } },
    { new: true, session }
  );
  if (!lockedCar) {
    throw new AppError(409, 'Xe vừa được cập nhật hoặc đã có yêu cầu đặt khác');
  }
  return lockedCar;
}

async function lockDriver(driver, session) {
  return Driver.findOneAndUpdate(
    {
      _id: driver._id,
      status: 'active',
      isAvailableForAssignment: true,
      assignmentLockVersion: lockVersionFilter(driver.assignmentLockVersion),
    },
    { $inc: { assignmentLockVersion: 1 } },
    { new: true, session }
  );
}

async function findAndLockAvailableDriver(car, startDate, endDate, session) {
  const candidates = await Driver.find({
    status: 'active',
    isAvailableForAssignment: true,
    licenseExpiry: { $gte: endDate },
    maxSeats: { $gte: car.seats },
    eligibleCarTypes: car.carType,
  })
    .sort({ _id: 1 })
    .session(session);

  for (const candidate of candidates) {
    const driver = await lockDriver(candidate, session);
    if (!driver) {
      continue;
    }

    const overlap = await Booking.findOne(
      bookingOverlapFilter('driver', driver._id, startDate, endDate)
    ).session(session);
    if (!overlap) {
      return driver;
    }
  }

  return null;
}

async function createBooking({ customerId, carId, serviceType, startDate, endDate, customerNote }) {
  if (!mongoose.isValidObjectId(carId)) {
    throw new AppError(400, 'Mã xe không hợp lệ');
  }
  if (![SERVICE_TYPES.SELF_DRIVE, SERVICE_TYPES.WITH_DRIVER].includes(serviceType)) {
    throw new AppError(400, 'Loại dịch vụ không hợp lệ');
  }

  const now = new Date();
  const rentalDates = parseRentalDates(startDate, endDate, now);

  return withTransaction(async (session) => {
    await expirePendingBookings(now, session);

    const requestedCar = await Car.findById(carId).session(session);
    if (!requestedCar) {
      throw new AppError(404, 'Không tìm thấy xe');
    }
    if (requestedCar.status !== 'available' || !requestedCar.isEligibleForRent) {
      throw new AppError(409, 'Xe hiện không đủ điều kiện cho thuê');
    }

    const supportsService =
      serviceType === SERVICE_TYPES.SELF_DRIVE
        ? requestedCar.supportsSelfDrive
        : requestedCar.supportsWithDriver;
    if (!supportsService) {
      throw new AppError(409, 'Xe không hỗ trợ dịch vụ đã chọn');
    }

    const car = await acquireCarLock(requestedCar, session);
    const overlap = await Booking.findOne(
      bookingOverlapFilter('car', car._id, rentalDates.startDate, rentalDates.endDate)
    ).session(session);
    if (overlap) {
      throw new AppError(409, 'Xe đã được giữ hoặc đặt trong khoảng ngày đã chọn');
    }

    let driver = null;
    let driverAssignmentStatus = 'not_required';
    let driverAssignedAt;
    if (serviceType === SERVICE_TYPES.WITH_DRIVER) {
      driver = await findAndLockAvailableDriver(
        car,
        rentalDates.startDate,
        rentalDates.endDate,
        session
      );
      driverAssignmentStatus = driver ? 'assigned' : 'pending_admin';
      if (driver) {
        driverAssignedAt = now;
      }
    }

    const booking = new Booking({
      bookingCode: createCode('RCB'),
      customer: customerId,
      car: car._id,
      serviceType,
      driver: driver ? driver._id : null,
      driverAssignmentStatus,
      driverAssignedAt,
      driverAssignedBy: driver ? 'system' : null,
      ...rentalDates,
      pricePerDay: car.pricePerDay,
      driverFeePerDay:
        serviceType === SERVICE_TYPES.WITH_DRIVER ? car.driverFeePerDay : 0,
      rentalAmount: 0,
      depositAmount: 0,
      remainingAmount: 0,
      paymentCode: createCode('RCP'),
      depositExpiresAt: new Date(now.getTime() + HOLD_MS),
      customerNote,
    });

    await booking.save({ session });
    return booking;
  });
}

async function assignDriverToBooking({ bookingId, driverId }) {
  if (!mongoose.isValidObjectId(bookingId) || !mongoose.isValidObjectId(driverId)) {
    throw new AppError(400, 'Mã đơn thuê hoặc mã tài xế không hợp lệ');
  }

  const now = new Date();
  return withTransaction(async (session) => {
    await expirePendingBookings(now, session);

    const booking = await Booking.findById(bookingId).session(session);
    if (!booking) {
      throw new AppError(404, 'Không tìm thấy đơn thuê');
    }
    if (booking.serviceType !== SERVICE_TYPES.WITH_DRIVER) {
      throw new AppError(409, 'Đơn tự lái không cần tài xế');
    }
    if (
      !['pending_deposit', 'deposited', 'ready_for_pickup'].includes(booking.status) ||
      booking.driverAssignmentStatus !== 'pending_admin' ||
      (booking.status === 'pending_deposit' && booking.depositExpiresAt <= now)
    ) {
      throw new AppError(409, 'Đơn thuê không còn trong trạng thái có thể phân công');
    }

    const car = await Car.findById(booking.car).session(session);
    if (!car) {
      throw new AppError(409, 'Xe của đơn thuê không còn tồn tại');
    }
    const requestedDriver = await Driver.findById(driverId).session(session);
    if (!requestedDriver) {
      throw new AppError(404, 'Không tìm thấy tài xế');
    }
    if (
      requestedDriver.status !== 'active' ||
      !requestedDriver.isAvailableForAssignment ||
      requestedDriver.licenseExpiry < booking.endDate ||
      requestedDriver.maxSeats < car.seats ||
      !Array.isArray(requestedDriver.eligibleCarTypes) ||
      !requestedDriver.eligibleCarTypes.includes(car.carType)
    ) {
      throw new AppError(409, 'Tài xế không đủ điều kiện cho đơn thuê này');
    }

    const driver = await lockDriver(requestedDriver, session);
    if (!driver) {
      throw new AppError(409, 'Tài xế vừa được phân công hoặc cập nhật');
    }

    const overlap = await Booking.findOne(
      bookingOverlapFilter(
        'driver',
        driver._id,
        booking.startDate,
        booking.endDate,
        booking._id
      )
    ).session(session);
    if (overlap) {
      throw new AppError(409, 'Tài xế đã có đơn trong khoảng ngày đã chọn');
    }

    booking.driver = driver._id;
    booking.driverAssignmentStatus = 'assigned';
    booking.driverAssignedAt = now;
    booking.driverAssignedBy = 'admin';
    await booking.save({ session });
    return booking;
  });
}

async function getBookingForHandover(bookingId, session) {
  if (!mongoose.isValidObjectId(bookingId)) {
    throw new AppError(400, 'Mã đơn thuê không hợp lệ');
  }

  const booking = await Booking.findById(bookingId).session(session);
  if (!booking) {
    throw new AppError(404, 'Không tìm thấy đơn thuê');
  }
  if (
    booking.paymentStatus !== 'fully_paid' ||
    booking.paidAmount < booking.rentalAmount
  ) {
    throw new AppError(409, 'Đơn thuê chưa thanh toán đủ 100%');
  }

  if (booking.serviceType === SERVICE_TYPES.WITH_DRIVER) {
    if (!booking.driver || booking.driverAssignmentStatus !== 'assigned') {
      throw new AppError(409, 'Đơn thuê chưa được phân công tài xế');
    }

    const car = await Car.findById(booking.car).session(session);
    const driver = await Driver.findById(booking.driver).session(session);
    if (
      !car ||
      !driver ||
      driver.status !== 'active' ||
      driver.licenseExpiry < booking.endDate ||
      driver.maxSeats < car.seats ||
      !Array.isArray(driver.eligibleCarTypes) ||
      !driver.eligibleCarTypes.includes(car.carType)
    ) {
      throw new AppError(409, 'Tài xế được phân công không còn đủ điều kiện');
    }
  }

  return booking;
}

async function markBookingReadyForPickup({ bookingId }) {
  return withTransaction(async (session) => {
    const booking = await getBookingForHandover(bookingId, session);
    if (booking.status !== 'deposited') {
      throw new AppError(409, 'Đơn thuê không ở trạng thái chờ xác nhận nhận xe');
    }

    booking.status = 'ready_for_pickup';
    await booking.save({ session });
    return booking;
  });
}

async function handoverBooking({ bookingId, adminId, adminName, handoverDetails }) {
  return withTransaction(async (session) => {
    const booking = await getBookingForHandover(bookingId, session);
    if (booking.status !== 'ready_for_pickup') {
      throw new AppError(409, 'Đơn thuê chưa được xác nhận đủ điều kiện nhận xe');
    }

    booking.status = 'handed_over';
    booking.handover = {
      ...handoverDetails,
      handedOverBy: adminId,
      handedOverByName: adminName,
      handedOverAt: new Date(),
      verifiedFullPayment: true,
    };
    await booking.save({ session });
    return booking;
  });
}

async function returnBooking({ bookingId, adminId, adminName, returnDetails }) {
  if (!mongoose.isValidObjectId(bookingId)) {
    throw new AppError(400, 'Mã đơn thuê không hợp lệ');
  }

  return withTransaction(async (session) => {
    const booking = await Booking.findById(bookingId).session(session);
    if (!booking) {
      throw new AppError(404, 'Không tìm thấy đơn thuê');
    }
    if (
      !['handed_over', 'in_progress'].includes(booking.status) ||
      !booking.handover ||
      !booking.handover.handedOverAt ||
      !booking.handover.verifiedFullPayment
    ) {
      throw new AppError(409, 'Đơn thuê chưa được bàn giao hợp lệ');
    }

    booking.status = 'returned';
    booking.returnInfo = {
      ...returnDetails,
      receivedBy: adminId,
      receivedByName: adminName,
      returnedAt: new Date(),
    };
    await booking.save({ session });
    return booking;
  });
}

async function confirmDepositPayment(bookingId, confirmedAt = new Date(), transactionSession) {
  if (!mongoose.isValidObjectId(bookingId)) {
    throw new AppError(400, 'Mã đơn thuê không hợp lệ');
  }
  const confirmationDate = new Date(confirmedAt);
  if (Number.isNaN(confirmationDate.getTime())) {
    throw new AppError(400, 'Thời điểm xác nhận cọc không hợp lệ');
  }

  const confirm = async (session) => {
    const booking = await Booking.findById(bookingId).session(session);
    if (!booking) {
      throw new AppError(404, 'Không tìm thấy đơn thuê');
    }
    if (booking.status === 'deposited' && booking.paymentStatus === 'deposit_paid') {
      return booking;
    }
    const now = new Date();
    if (
      booking.status !== 'pending_deposit' ||
      confirmationDate >= booking.depositExpiresAt ||
      confirmationDate > now ||
      now >= booking.depositExpiresAt
    ) {
      throw new AppError(409, 'Đơn thuê không còn đủ điều kiện xác nhận cọc');
    }

    booking.status = 'deposited';
    booking.paymentStatus = 'deposit_paid';
    booking.depositPaidAt = confirmationDate;
    booking.remainingDueAt = new Date(
      confirmationDate.getTime() + REMAINING_PAYMENT_MS
    );
    booking.paidAmount = booking.depositAmount;
    if (booking.adminAttentionReason === 'payment_mismatch') {
      booking.adminAttentionRequired = false;
      booking.adminAttentionReason = 'none';
    }
    await booking.save({ session });
    return booking;
  };

  return transactionSession ? confirm(transactionSession) : withTransaction(confirm);
}

module.exports = {
  createBooking,
  expirePendingBookings,
  assignDriverToBooking,
  markBookingReadyForPickup,
  handoverBooking,
  returnBooking,
  confirmDepositPayment,
};
