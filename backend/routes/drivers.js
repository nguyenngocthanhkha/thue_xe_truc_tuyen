const express = require('express');
const mongoose = require('mongoose');
const Driver = require('../models/Driver');
const { DRIVER_STATUSES } = require('../config/constants');
const { protect, authorize } = require('../middleware/auth');
const AppError = require('../utils/AppError');

const router = express.Router();
const EDITABLE_DRIVER_FIELDS = [
  'fullName',
  'phone',
  'contactEmail',
  'idCardNumber',
  'licenseNumber',
  'licenseClass',
  'licenseExpiry',
  'experienceYears',
  'eligibleCarTypes',
  'maxSeats',
  'avatar',
  'status',
  'isAvailableForAssignment',
  'notes',
];

router.use(protect, authorize('admin'));

function getBody(req, allowedFields) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'Nội dung yêu cầu phải là một JSON object');
  }
  if (Object.keys(body).some((field) => !allowedFields.includes(field))) {
    throw new AppError(400, 'Yêu cầu chứa trường không được phép cập nhật');
  }
  return body;
}

function requireFields(body, fields) {
  if (fields.some((field) => !Object.prototype.hasOwnProperty.call(body, field))) {
    throw new AppError(400, 'Thiếu trường bắt buộc');
  }
}

function validateId(id) {
  if (!mongoose.isValidObjectId(id)) {
    throw new AppError(400, 'Mã tài xế không hợp lệ');
  }
}

function publicDriver(driver) {
  const data = driver.toObject ? driver.toObject() : { ...driver };
  delete data.assignmentLockVersion;
  return data;
}

async function findDriver(id) {
  validateId(id);
  const driver = await Driver.findById(id);
  if (!driver) {
    throw new AppError(404, 'Không tìm thấy tài xế');
  }
  return driver;
}

router.get('/', async (req, res) => {
  const drivers = await Driver.find({}).sort({ createdAt: -1 });
  return res.json({ drivers: drivers.map(publicDriver) });
});

router.post('/', async (req, res) => {
  const body = getBody(req, EDITABLE_DRIVER_FIELDS);
  requireFields(body, ['fullName', 'phone', 'licenseNumber', 'licenseClass', 'licenseExpiry']);
  if (body.status && body.status !== 'active' && body.isAvailableForAssignment === true) {
    throw new AppError(400, 'Tài xế không hoạt động không thể sẵn sàng nhận phân công');
  }

  const driver = new Driver(body);
  await driver.save();
  return res.status(201).json({ driver: publicDriver(driver) });
});

router.get('/:id', async (req, res) => {
  return res.json({ driver: publicDriver(await findDriver(req.params.id)) });
});

router.patch('/:id/status', async (req, res) => {
  const body = getBody(req, ['status']);
  requireFields(body, ['status']);
  if (!DRIVER_STATUSES.includes(body.status)) {
    throw new AppError(400, 'Trạng thái tài xế không hợp lệ');
  }

  const driver = await findDriver(req.params.id);
  driver.status = body.status;
  if (body.status !== 'active') {
    driver.isAvailableForAssignment = false;
  }
  await driver.save();
  return res.json({ driver: publicDriver(driver) });
});

router.patch('/:id', async (req, res) => {
  const body = getBody(req, EDITABLE_DRIVER_FIELDS);
  if (Object.keys(body).length === 0) {
    throw new AppError(400, 'Không có thông tin tài xế để cập nhật');
  }
  if (
    body.status &&
    body.status !== 'active' &&
    body.isAvailableForAssignment === true
  ) {
    throw new AppError(400, 'Tài xế không hoạt động không thể sẵn sàng nhận phân công');
  }

  const driver = await findDriver(req.params.id);
  Object.assign(driver, body);
  if (driver.status !== 'active') {
    driver.isAvailableForAssignment = false;
  }
  await driver.save();
  return res.json({ driver: publicDriver(driver) });
});

module.exports = router;
