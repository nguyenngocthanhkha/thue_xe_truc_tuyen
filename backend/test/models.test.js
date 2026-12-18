const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const constants = require('../config/constants');
const {
  User,
  Car,
  Driver,
  Booking,
  Payment,
  Transaction,
  Review,
  Notification,
} = require('../models');

const objectId = () => new mongoose.Types.ObjectId();

test('exports exactly the eight models with their agreed collections', () => {
  const models = { User, Car, Driver, Booking, Payment, Transaction, Review, Notification };
  assert.deepEqual(Object.keys(models), [
    'User',
    'Car',
    'Driver',
    'Booking',
    'Payment',
    'Transaction',
    'Review',
    'Notification',
  ]);
  assert.deepEqual(
    Object.values(models).map((Model) => Model.collection.collectionName).sort(),
    ['bookings', 'cars', 'drivers', 'notifications', 'payments', 'reviews', 'transactions', 'users']
  );
});

test('User has only Customer and Admin roles; Driver has no login fields', () => {
  assert.deepEqual(User.schema.path('role').enumValues, ['customer', 'admin']);
  assert.equal(User.schema.path('role').defaultValue, 'customer');
  assert.equal(Driver.schema.path('password'), undefined);
  assert.equal(Driver.schema.path('role'), undefined);
});

test('User rejects roles outside Customer and Admin', async () => {
  const user = new User({
    fullName: 'Test User',
    email: 'customer@example.com',
    phone: '0900123456',
    password: 'valid-password',
    role: 'driver',
  });
  await assert.rejects(user.validate(), /role/);
});

test('Car validates required attributes and numeric constraints', async () => {
  const car = new Car({
    name: 'Test Car',
    brand: 'ReCars',
    licensePlate: 'TEST-123',
    seats: 1,
    pricePerDay: 1000,
  });
  await assert.rejects(car.validate(), /seats/);
});

test('Driver accepts null and blank optional ID numbers with a non-empty partial unique index', async () => {
  const driverData = {
    fullName: 'Test Driver',
    phone: '0900123456',
    licenseNumber: 'DL123456',
    licenseClass: 'B2',
    licenseExpiry: new Date('2030-01-01'),
  };

  for (const value of [null, '', '   ']) {
    const driver = new Driver({ ...driverData, idCardNumber: value });
    await driver.validate();
    assert.equal(driver.idCardNumber, undefined);
  }

  const index = Driver.schema.indexes().find(([keys]) => keys.idCardNumber === 1);
  assert.ok(index);
  assert.equal(index[1].unique, true);
  assert.deepEqual(index[1].partialFilterExpression, {
    idCardNumber: { $type: 'string', $gt: '' },
  });
});

test('Payment normalizes optional SePay IDs and uses a partial unique index', async () => {
  const paymentData = {
    booking: objectId(),
    customer: objectId(),
    installmentType: 'deposit',
    paymentCode: 'RC-TEST-1',
    expectedAmount: 400,
  };

  for (const value of [null, '', '   ']) {
    const payment = new Payment({ ...paymentData, sepayTransactionId: value });
    await payment.validate();
    assert.equal(payment.sepayTransactionId, undefined);
  }

  const index = Payment.schema.indexes().find(([keys]) => keys.sepayTransactionId === 1);
  assert.ok(index);
  assert.equal(index[1].unique, true);
  assert.deepEqual(index[1].partialFilterExpression, {
    sepayTransactionId: { $type: 'string', $gt: '' },
  });
});

test('Transaction requires a non-blank external transaction ID and keeps it unique', async () => {
  const transaction = new Transaction({ amount: 100, externalTransactionId: '   ' });
  await assert.rejects(transaction.validate(), /externalTransactionId/);

  const index = Transaction.schema.indexes().find(([keys]) => keys.externalTransactionId === 1);
  assert.ok(index);
  assert.equal(index[1].unique, true);
});

test('Payment rejects overpayment and Review/Notification enforce their core enums', async () => {
  const payment = new Payment({
    booking: objectId(),
    customer: objectId(),
    installmentType: 'deposit',
    paymentCode: 'RC-TEST-OVERPAY',
    expectedAmount: 400,
    paidAmount: 401,
  });
  await assert.rejects(payment.validate(), /vượt quá/);

  const review = new Review({
    booking: objectId(),
    customer: objectId(),
    car: objectId(),
    rating: 5.5,
  });
  await assert.rejects(review.validate(), /rating/);

  const notification = new Notification({
    recipientRole: 'driver',
    type: 'system',
    title: 'Test',
    message: 'Test notification',
  });
  await assert.rejects(notification.validate(), /recipientRole/);
});

test('Booking calculates 40/60, applies the 15-minute hold, and clears Driver for self-drive', async () => {
  const booking = new Booking({
    bookingCode: 'RC-TEST-BOOKING',
    customer: objectId(),
    car: objectId(),
    serviceType: constants.SERVICE_TYPES.SELF_DRIVE,
    driver: objectId(),
    driverAssignmentStatus: 'assigned',
    startDate: new Date('2030-01-01T10:00:00Z'),
    endDate: new Date('2030-01-03T10:00:00Z'),
    totalDays: 2,
    pricePerDay: 1000,
    driverFeePerDay: 500,
    paymentCode: 'RC-TEST-PAYMENT',
  });

  const beforeValidation = Date.now();
  await booking.validate();

  assert.equal(booking.rentalAmount, 2000);
  assert.equal(booking.depositAmount, 800);
  assert.equal(booking.remainingAmount, 1200);
  assert.equal(booking.driver, null);
  assert.equal(booking.driverAssignmentStatus, 'not_required');
  assert.ok(booking.depositExpiresAt.getTime() >= beforeValidation + 14 * 60 * 1000);
  assert.ok(booking.depositExpiresAt.getTime() <= Date.now() + 15 * 60 * 1000);
  assert.equal(constants.REMAINING_PAYMENT_DAYS, 2);
});

test('Booking validation prevents handover before full rental payment', async () => {
  const booking = new Booking({
    bookingCode: 'RC-TEST-HANDOVER',
    customer: objectId(),
    car: objectId(),
    serviceType: constants.SERVICE_TYPES.SELF_DRIVE,
    startDate: new Date('2030-01-01T10:00:00Z'),
    endDate: new Date('2030-01-02T10:00:00Z'),
    totalDays: 1,
    pricePerDay: 1000,
    rentalAmount: 1000,
    depositAmount: 400,
    remainingAmount: 600,
    paidAmount: 400,
    status: 'handed_over',
    paymentCode: 'RC-TEST-HANDOVER-PAYMENT',
  });

  await assert.rejects(booking.validate(), /chưa thanh toán đủ 100%/);
});

test('Mongoose references point to the agreed model names', () => {
  assert.equal(Booking.schema.path('customer').options.ref, 'User');
  assert.equal(Booking.schema.path('car').options.ref, 'Car');
  assert.equal(Booking.schema.path('driver').options.ref, 'Driver');
  assert.equal(Payment.schema.path('booking').options.ref, 'Booking');
  assert.equal(Transaction.schema.path('payment').options.ref, 'Payment');
  assert.equal(Review.schema.path('car').options.ref, 'Car');
  assert.equal(Notification.schema.path('relatedBooking').options.ref, 'Booking');
});
