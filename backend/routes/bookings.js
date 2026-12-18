const express = require('express');
const mongoose = require('mongoose');
const Booking = require('../models/Booking');
const { protect, authorize } = require('../middleware/auth');
const AppError = require('../utils/AppError');
const {
  assignDriverToBooking,
  createBooking,
  expirePendingBookings,
  handoverBooking,
  markBookingReadyForPickup,
  returnBooking,
} = require('../services/bookingService');

const router = express.Router();
const adminRouter = express.Router();
const CREATE_FIELDS = ['carId', 'serviceType', 'startDate', 'endDate', 'customerNote'];

function getBody(req, allowedFields) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'Nội dung yêu cầu phải là một JSON object');
  }
  if (Object.keys(body).some((field) => !allowedFields.includes(field))) {
    throw new AppError(400, 'Yêu cầu chứa trường không được phép');
  }
  return body;
}

function validateId(id) {
  if (!mongoose.isValidObjectId(id)) {
    throw new AppError(400, 'Mã đơn thuê không hợp lệ');
  }
}

function operationalDetails(body, fields) {
  if (body === undefined) {
    return {};
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'Nội dung yêu cầu phải là một JSON object');
  }

  const details = {};
  for (const [field, value] of Object.entries(body)) {
    if (!fields.includes(field)) {
      throw new AppError(400, 'Yêu cầu chứa trường không được phép');
    }
    if (field.startsWith('odometer')) {
      if (!Number.isSafeInteger(value) || value < 0) {
        throw new AppError(400, 'Số kilomet phải là số nguyên không âm');
      }
    } else if (typeof value !== 'string' || value.length > (field === 'conditionNote' ? 1000 : 80)) {
      throw new AppError(400, 'Thông tin tình trạng xe không hợp lệ');
    } else {
      details[field] = value.trim();
    }
    if (field.startsWith('odometer')) {
      details[field] = value;
    }
  }
  return details;
}

router.post('/', protect, authorize('customer'), async (req, res) => {
  const body = getBody(req, CREATE_FIELDS);
  for (const field of ['carId', 'serviceType', 'startDate', 'endDate']) {
    if (!Object.prototype.hasOwnProperty.call(body, field)) {
      throw new AppError(400, `Thiếu trường bắt buộc: ${field}`);
    }
  }
  if (
    body.customerNote !== undefined &&
    (typeof body.customerNote !== 'string' || body.customerNote.length > 500)
  ) {
    throw new AppError(400, 'Ghi chú khách hàng không hợp lệ');
  }

  const booking = await createBooking({
    customerId: req.user._id,
    ...body,
  });
  return res.status(201).json({ booking });
});

router.get('/', protect, async (req, res) => {
  await expirePendingBookings();
  const filter = req.user.role === 'admin' ? {} : { customer: req.user._id };
  const bookings = await Booking.find(filter).sort({ createdAt: -1 });
  return res.json({ bookings });
});

router.get('/:id', protect, async (req, res) => {
  validateId(req.params.id);
  await expirePendingBookings();

  const filter =
    req.user.role === 'admin'
      ? { _id: req.params.id }
      : { _id: req.params.id, customer: req.user._id };
  const booking = await Booking.findOne(filter);
  if (!booking) {
    throw new AppError(404, 'Không tìm thấy đơn thuê');
  }
  return res.json({ booking });
});

router.patch('/:id/driver', protect, authorize('admin'), async (req, res) => {
  const body = getBody(req, ['driverId']);
  if (!body.driverId) {
    throw new AppError(400, 'Thiếu mã tài xế');
  }

  const booking = await assignDriverToBooking({
    bookingId: req.params.id,
    driverId: body.driverId,
  });
  return res.json({ booking });
});

adminRouter.patch('/:id/ready-for-pickup', protect, authorize('admin'), async (req, res) => {
  if (
    req.body !== undefined &&
    (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))
  ) {
    throw new AppError(400, 'Nội dung yêu cầu phải là một JSON object');
  }
  if (req.body && Object.keys(req.body).length > 0) {
    throw new AppError(400, 'Yêu cầu không được chứa trường cập nhật');
  }
  const booking = await markBookingReadyForPickup({ bookingId: req.params.id });
  return res.json({ booking });
});

adminRouter.post('/:id/handover', protect, authorize('admin'), async (req, res) => {
  const handoverDetails = operationalDetails(req.body, [
    'odometerStart',
    'fuelLevelStart',
    'conditionNote',
  ]);
  const booking = await handoverBooking({
    bookingId: req.params.id,
    adminId: req.user._id,
    adminName: req.user.fullName,
    handoverDetails,
  });
  return res.json({ booking });
});

adminRouter.post('/:id/return', protect, authorize('admin'), async (req, res) => {
  const returnDetails = operationalDetails(req.body, [
    'odometerEnd',
    'fuelLevelEnd',
    'conditionNote',
  ]);
  const booking = await returnBooking({
    bookingId: req.params.id,
    adminId: req.user._id,
    adminName: req.user.fullName,
    returnDetails,
  });
  return res.json({ booking });
});

module.exports = router;
module.exports.adminRouter = adminRouter;
