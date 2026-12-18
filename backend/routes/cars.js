const express = require('express');
const mongoose = require('mongoose');
const Car = require('../models/Car');
const { protect, authorize } = require('../middleware/auth');
const AppError = require('../utils/AppError');

const publicRouter = express.Router();
const adminRouter = express.Router();
const EDITABLE_CAR_FIELDS = [
  'name',
  'brand',
  'model',
  'year',
  'licensePlate',
  'carType',
  'seats',
  'transmission',
  'fuelType',
  'pricePerDay',
  'driverFeePerDay',
  'images',
  'description',
  'features',
  'supportsSelfDrive',
  'supportsWithDriver',
  'unavailableReason',
];
const CAR_STATUSES = ['available', 'maintenance', 'locked', 'hidden'];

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
    throw new AppError(400, 'Mã xe không hợp lệ');
  }
}

function publicCar(car, includeAdminFields = false) {
  const data = car.toObject ? car.toObject() : { ...car };
  delete data.bookingLockVersion;
  if (!includeAdminFields) {
    delete data.unavailableReason;
  }
  return data;
}

async function findCar(id) {
  validateId(id);
  const car = await Car.findById(id);
  if (!car) {
    throw new AppError(404, 'Không tìm thấy xe');
  }
  return car;
}

// Danh sách và chi tiết công khai chỉ hiển thị xe đang được phép cho thuê.
publicRouter.get('/', async (req, res) => {
  const cars = await Car.find({ status: 'available', isEligibleForRent: true }).sort({
    createdAt: -1,
  });
  return res.json({ cars: cars.map(publicCar) });
});

adminRouter.use(protect, authorize('admin'));

adminRouter.get('/', async (req, res) => {
  const cars = await Car.find({}).sort({ createdAt: -1 });
  return res.json({ cars: cars.map((car) => publicCar(car, true)) });
});

adminRouter.get('/:id', async (req, res) => {
  return res.json({ car: publicCar(await findCar(req.params.id), true) });
});

publicRouter.get('/:id', async (req, res) => {
  const car = await findCar(req.params.id);
  if (car.status !== 'available' || !car.isEligibleForRent) {
    throw new AppError(404, 'Không tìm thấy xe');
  }
  return res.json({ car: publicCar(car) });
});

adminRouter.post('/', async (req, res) => {
  const body = getBody(req, EDITABLE_CAR_FIELDS);
  requireFields(body, ['name', 'brand', 'licensePlate', 'seats', 'pricePerDay']);

  const car = new Car(body);
  await car.save();
  return res.status(201).json({ car: publicCar(car, true) });
});

adminRouter.patch('/:id/status', async (req, res) => {
  const body = getBody(req, ['status']);
  requireFields(body, ['status']);
  if (!CAR_STATUSES.includes(body.status)) {
    throw new AppError(400, 'Trạng thái xe không hợp lệ');
  }

  const car = await findCar(req.params.id);
  car.status = body.status;
  car.isEligibleForRent = body.status === 'available';
  await car.save();
  return res.json({ car: publicCar(car, true) });
});

adminRouter.patch('/:id', async (req, res) => {
  const body = getBody(req, EDITABLE_CAR_FIELDS);
  if (Object.keys(body).length === 0) {
    throw new AppError(400, 'Không có thông tin xe để cập nhật');
  }

  const car = await findCar(req.params.id);
  Object.assign(car, body);
  await car.save();
  return res.json({ car: publicCar(car, true) });
});

// Vô hiệu hóa mềm, không xóa document xe.
adminRouter.delete('/:id', async (req, res) => {
  const car = await findCar(req.params.id);
  car.status = 'locked';
  car.isEligibleForRent = false;
  await car.save();
  return res.json({ car: publicCar(car, true) });
});

module.exports = { publicRouter, adminRouter };
