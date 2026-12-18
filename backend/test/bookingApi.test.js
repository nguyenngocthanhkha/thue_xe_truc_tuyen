const assert = require('node:assert/strict');
const test = require('node:test');
const http = require('node:http');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { createApp } = require('../app');
const { User, Car, Driver, Booking, Payment, Transaction } = require('../models');
const {
  assignDriverToBooking,
  confirmDepositPayment,
  expirePendingBookings,
} = require('../services/bookingService');
const { parseRentalDates } = require('../utils/bookingDates');

const TEST_SECRET = 'booking-offline-test-secret';
const models = [User, Car, Driver, Booking, Payment, Transaction];
const stores = new Map(models.map((Model) => [Model, new Map()]));
const originals = new Map();
let server;
let baseUrl;
let previousJwtSecret;
let originalStartSession;

function sameValue(left, right) {
  if (left instanceof Date || right instanceof Date) {
    return new Date(left).getTime() === new Date(right).getTime();
  }
  if (left && right && typeof left.toString === 'function' && typeof right.toString === 'function') {
    return left.toString() === right.toString();
  }
  return left === right;
}

function matchesValue(actual, expected) {
  if (
    expected &&
    typeof expected === 'object' &&
    !Array.isArray(expected) &&
    !(expected instanceof Date) &&
    Object.keys(expected).some((key) => key.startsWith('$'))
  ) {
    return Object.entries(expected).every(([operator, value]) => {
      if (operator === '$in') {
        return value.some((candidate) =>
          Array.isArray(actual)
            ? actual.some((item) => sameValue(item, candidate))
            : sameValue(actual, candidate)
        );
      }
      if (operator === '$lte') return actual <= value;
      if (operator === '$lt') return actual < value;
      if (operator === '$gte') return actual >= value;
      if (operator === '$gt') return actual > value;
      if (operator === '$ne') return !sameValue(actual, value);
      return false;
    });
  }
  if (Array.isArray(actual)) {
    return actual.some((item) => sameValue(item, expected));
  }
  return sameValue(actual, expected);
}

function matches(document, filter) {
  return Object.entries(filter).every(([field, expected]) => {
    if (field === '$or') {
      return expected.some((subfilter) => matches(document, subfilter));
    }
    return matchesValue(document.get(field), expected);
  });
}

function cloneDocument(Model, data, includePassword = false) {
  const copy = { ...data };
  if (Model === User && !includePassword) delete copy.password;
  return Model.hydrate(copy);
}

class MemoryQuery {
  constructor(execute) {
    this.execute = execute;
    this.includePassword = false;
    this.sortFields = null;
  }

  select(selection) {
    this.includePassword = typeof selection === 'string' && selection.includes('+password');
    return this;
  }

  sort(fields) {
    this.sortFields = fields;
    return this;
  }

  session() {
    return this;
  }

  then(resolve, reject) {
    return Promise.resolve().then(() => this.execute(this)).then(resolve, reject);
  }

  catch(reject) {
    return this.then(undefined, reject);
  }
}

function installMemoryModel(Model) {
  originals.set(Model, {
    find: Model.find,
    findOne: Model.findOne,
    findById: Model.findById,
    findOneAndUpdate: Model.findOneAndUpdate,
    updateMany: Model.updateMany,
    create: Model.create,
    save: Model.prototype.save,
  });

  Model.create = async (data) => new Model(data).save();
  Model.find = (filter = {}) =>
    new MemoryQuery((query) => {
      const documents = [...stores.get(Model).values()]
        .map((data) => cloneDocument(Model, data, true))
        .filter((document) => matches(document, filter))
        .map((document) =>
          cloneDocument(Model, document.toObject({ depopulate: true }), query.includePassword)
        );
      if (query.sortFields) {
        const [[field, direction]] = Object.entries(query.sortFields);
        documents.sort((left, right) =>
          String(left.get(field)).localeCompare(String(right.get(field))) * direction
        );
      }
      return documents;
    });
  Model.findOne = (filter = {}) =>
    new MemoryQuery((query) => {
      const data = [...stores.get(Model).values()].find((item) =>
        matches(cloneDocument(Model, item, true), filter)
      );
      return data ? cloneDocument(Model, data, query.includePassword) : null;
    });
  Model.findById = (id) =>
    new MemoryQuery((query) => {
      const data = stores.get(Model).get(String(id));
      return data ? cloneDocument(Model, data, query.includePassword) : null;
    });
  Model.findOneAndUpdate = async (filter, update) => {
    const store = stores.get(Model);
    for (const [id, data] of store) {
      const document = cloneDocument(Model, data, true);
      if (!matches(document, filter)) continue;
      const changed = { ...data };
      for (const [field, amount] of Object.entries(update.$inc || {})) {
        changed[field] = (changed[field] || 0) + amount;
      }
      Object.assign(changed, update.$set || {});
      store.set(id, changed);
      return cloneDocument(Model, changed, true);
    }
    return null;
  };
  Model.updateMany = async (filter, update) => {
    const store = stores.get(Model);
    let modifiedCount = 0;
    for (const [id, data] of store) {
      if (!matches(cloneDocument(Model, data, true), filter)) continue;
      store.set(id, { ...data, ...(update.$set || {}) });
      modifiedCount += 1;
    }
    return { modifiedCount };
  };
  Model.prototype.save = async function saveInMemory(options) {
    await this.validate(options);
    const store = stores.get(Model);
    const id = String(this._id);
    const previous = store.get(id);
    const data = previous ? { ...previous } : this.toObject({ depopulate: true });
    if (previous) {
      for (const path of this.modifiedPaths()) data[path] = this.get(path);
    } else {
      Object.assign(data, this.toObject({ depopulate: true }));
      data.createdAt = this.createdAt || new Date();
    }
    data._id = this._id;
    data.updatedAt = new Date();
    this.createdAt = data.createdAt;
    this.updatedAt = data.updatedAt;
    this.$isNew = false;
    store.set(id, data);
    return this;
  };
}

async function request(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, payload: await response.json() };
}

function futureDate(offsetDays) {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

async function createUser({ email, role = 'customer' }) {
  const user = new User({
    fullName: 'Booking Test User',
    email,
    phone: '0900123456',
    password: await bcrypt.hash('Test-password-123', 10),
    role,
  });
  await user.save();
  return user;
}

async function createCar({ licensePlate, status = 'available', supportsWithDriver = true } = {}) {
  const car = new Car({
    name: 'Booking Test Car',
    brand: 'ReCars',
    licensePlate,
    seats: 5,
    carType: 'sedan',
    pricePerDay: 1000000,
    driverFeePerDay: 200000,
    status,
    isEligibleForRent: status === 'available',
    supportsSelfDrive: true,
    supportsWithDriver,
  });
  await car.save();
  return car;
}

async function createDriver({ licenseNumber, eligibleCarTypes = ['sedan'] } = {}) {
  const driver = new Driver({
    fullName: 'Booking Test Driver',
    phone: '0900111222',
    licenseNumber,
    licenseClass: 'B2',
    licenseExpiry: new Date(`${futureDate(300)}T00:00:00.000Z`),
    eligibleCarTypes,
    maxSeats: 7,
    status: 'active',
    isAvailableForAssignment: true,
  });
  await driver.save();
  return driver;
}

async function registerCustomer(email) {
  const response = await request('/api/auth/register', {
    method: 'POST',
    body: {
      fullName: 'Booking Customer',
      email,
      phone: '0900123456',
      password: 'Test-password-123',
    },
  });
  assert.equal(response.status, 201);
  return response.payload.token;
}

test.before(async () => {
  previousJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_SECRET;
  for (const Model of models) installMemoryModel(Model);

  originalStartSession = mongoose.startSession;
  mongoose.startSession = async () => ({
    withTransaction: async (work) => work({ id: 'memory-session' }),
    endSession: async () => {},
  });

  const app = createApp();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  mongoose.startSession = originalStartSession;
  for (const [Model, methods] of originals) {
    Model.find = methods.find;
    Model.findOne = methods.findOne;
    Model.findById = methods.findById;
    Model.findOneAndUpdate = methods.findOneAndUpdate;
    Model.updateMany = methods.updateMany;
    Model.create = methods.create;
    Model.prototype.save = methods.save;
  }
  if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = previousJwtSecret;
});

test.beforeEach(() => {
  for (const store of stores.values()) store.clear();
});

test('calendar rental dates count date difference with a one-day minimum', () => {
  const start = futureDate(5);
  const next = futureDate(6);
  const twoDaysLater = futureDate(7);
  assert.equal(parseRentalDates(start, start).totalDays, 1);
  assert.equal(parseRentalDates(start, next).totalDays, 1);
  assert.equal(parseRentalDates(start, twoDaysLater).totalDays, 2);
  assert.throws(() => parseRentalDates(twoDaysLater, start), /không được trước/);
  assert.throws(() => parseRentalDates('not-a-date', next), /YYYY-MM-DD/);
});

test('Customer booking snapshots database prices, calculates 40/60, and holds the return date', async () => {
  const customerToken = await registerCustomer('booking-customer@example.com');
  const admin = await createUser({ email: 'booking-create-admin@example.com', role: 'admin' });
  const adminToken = jwt.sign(
    { id: String(admin._id), role: admin.role },
    TEST_SECRET,
    { expiresIn: '1h' }
  );
  const car = await createCar({ licensePlate: 'BOOK-101' });
  const startDate = futureDate(5);
  const endDate = futureDate(7);

  const unauthenticated = await request('/api/bookings', {
    method: 'POST',
    body: {
      carId: String(car._id),
      serviceType: 'self_drive',
      startDate,
      endDate,
    },
  });
  assert.equal(unauthenticated.status, 401);

  const adminDenied = await request('/api/bookings', {
    method: 'POST',
    token: adminToken,
    body: {
      carId: String(car._id),
      serviceType: 'self_drive',
      startDate,
      endDate,
    },
  });
  assert.equal(adminDenied.status, 403);

  const created = await request('/api/bookings', {
    method: 'POST',
    token: customerToken,
    body: {
      carId: String(car._id),
      serviceType: 'self_drive',
      startDate,
      endDate,
      pricePerDay: 1,
      totalDays: 99,
    },
  });
  assert.equal(created.status, 400);

  const booking = await request('/api/bookings', {
    method: 'POST',
    token: customerToken,
    body: {
      carId: String(car._id),
      serviceType: 'self_drive',
      startDate,
      endDate,
    },
  });
  assert.equal(booking.status, 201, JSON.stringify(booking.payload));
  assert.equal(booking.payload.booking.totalDays, 2);
  assert.equal(booking.payload.booking.pricePerDay, 1000000);
  assert.equal(booking.payload.booking.rentalAmount, 2000000);
  assert.equal(booking.payload.booking.depositAmount, 800000);
  assert.equal(booking.payload.booking.remainingAmount, 1200000);
  assert.equal(booking.payload.booking.status, 'pending_deposit');
  assert.equal(booking.payload.booking.driver, null);
  assert.equal(booking.payload.booking.pickupLocation, 'Đại học Quy Nhơn');
  assert.ok(
    new Date(booking.payload.booking.depositExpiresAt).getTime() >
      Date.now() + 14 * 60 * 1000
  );

  const storedCar = stores.get(Car).get(String(car._id));
  storedCar.pricePerDay = 2000000;
  const fetchedBooking = await request(`/api/bookings/${booking.payload.booking._id}`, {
    token: customerToken,
  });
  assert.equal(fetchedBooking.status, 200);
  assert.equal(fetchedBooking.payload.booking.pricePerDay, 1000000);

  const sameReturnDate = await request('/api/bookings', {
    method: 'POST',
    token: customerToken,
    body: {
      carId: String(car._id),
      serviceType: 'self_drive',
      startDate: endDate,
      endDate: futureDate(8),
    },
  });
  assert.equal(sameReturnDate.status, 409);

  const ownBookings = await request('/api/bookings', { token: customerToken });
  assert.equal(ownBookings.status, 200);
  assert.equal(ownBookings.payload.bookings.length, 1);
});

test('Booking rejects unavailable cars and stores with-driver bookings pending admin when no eligible driver exists', async () => {
  const customerToken = await registerCustomer('booking-driver-customer@example.com');
  const car = await createCar({ licensePlate: 'BOOK-201' });
  const unavailableCar = await createCar({ licensePlate: 'BOOK-202', status: 'maintenance' });
  const dates = { startDate: futureDate(10), endDate: futureDate(12) };

  const unavailable = await request('/api/bookings', {
    method: 'POST',
    token: customerToken,
    body: {
      carId: String(unavailableCar._id),
      serviceType: 'self_drive',
      ...dates,
    },
  });
  assert.equal(unavailable.status, 409);

  const booking = await request('/api/bookings', {
    method: 'POST',
    token: customerToken,
    body: {
      carId: String(car._id),
      serviceType: 'with_driver',
      ...dates,
    },
  });
  assert.equal(booking.status, 201);
  assert.equal(booking.payload.booking.driver, null);
  assert.equal(booking.payload.booking.driverAssignmentStatus, 'pending_admin');
  assert.equal(booking.payload.booking.driverFeePerDay, 200000);
  assert.equal(booking.payload.booking.rentalAmount, 2400000);
});

test('Auto assignment honors eligible car types and driver schedule; Admin can assign a free eligible driver', async () => {
  const customerToken = await registerCustomer('booking-auto-driver@example.com');
  const admin = await createUser({ email: 'booking-test-admin@example.com', role: 'admin' });
  const adminToken = jwt.sign(
    { id: String(admin._id), role: admin.role },
    TEST_SECRET,
    { expiresIn: '1h' }
  );

  const firstCar = await createCar({ licensePlate: 'BOOK-301' });
  const secondCar = await createCar({ licensePlate: 'BOOK-302' });
  const ineligibleDriver = await createDriver({
    licenseNumber: 'BOOK-DL-301',
    eligibleCarTypes: [],
  });
  const eligibleDriver = await createDriver({ licenseNumber: 'BOOK-DL-302' });
  const dates = { startDate: futureDate(15), endDate: futureDate(17) };

  const first = await request('/api/bookings', {
    method: 'POST',
    token: customerToken,
    body: {
      carId: String(firstCar._id),
      serviceType: 'with_driver',
      ...dates,
    },
  });
  assert.equal(first.status, 201);
  assert.equal(first.payload.booking.driver, String(eligibleDriver._id));
  assert.notEqual(first.payload.booking.driver, String(ineligibleDriver._id));
  assert.equal(first.payload.booking.driverAssignmentStatus, 'assigned');

  const second = await request('/api/bookings', {
    method: 'POST',
    token: customerToken,
    body: {
      carId: String(secondCar._id),
      serviceType: 'with_driver',
      ...dates,
    },
  });
  assert.equal(second.status, 201);
  assert.equal(second.payload.booking.driverAssignmentStatus, 'pending_admin');

  const assigned = await request(`/api/bookings/${second.payload.booking._id}/driver`, {
    method: 'PATCH',
    token: adminToken,
    body: { driverId: String(ineligibleDriver._id) },
  });
  assert.equal(assigned.status, 409);

  const anotherDriver = await createDriver({ licenseNumber: 'BOOK-DL-303' });
  const manualAssignment = await request(`/api/bookings/${second.payload.booking._id}/driver`, {
    method: 'PATCH',
    token: adminToken,
    body: { driverId: String(anotherDriver._id) },
  });
  assert.equal(manualAssignment.status, 200);
  assert.equal(manualAssignment.payload.booking.driver, String(anotherDriver._id));
  assert.equal(manualAssignment.payload.booking.driverAssignedBy, 'admin');

  const reassignment = await request(`/api/bookings/${second.payload.booking._id}/driver`, {
    method: 'PATCH',
    token: adminToken,
    body: { driverId: String(eligibleDriver._id) },
  });
  assert.equal(reassignment.status, 409);
});

test('Expired deposit holds remain stored, become expired, and release the car; deposit service is callable', async () => {
  const customerToken = await registerCustomer('booking-expiry@example.com');
  const car = await createCar({ licensePlate: 'BOOK-401' });
  const startDate = futureDate(20);
  const endDate = futureDate(21);

  const created = await request('/api/bookings', {
    method: 'POST',
    token: customerToken,
    body: {
      carId: String(car._id),
      serviceType: 'self_drive',
      startDate,
      endDate,
    },
  });
  assert.equal(created.status, 201);
  const bookingId = created.payload.booking._id;
  const stored = stores.get(Booking).get(String(bookingId));
  const expiredAt = new Date(Date.now() - 1);
  stored.depositExpiresAt = expiredAt;

  assert.equal(await expirePendingBookings(new Date()), 1);
  assert.equal(stores.get(Booking).get(String(bookingId)).status, 'expired');
  assert.equal(stores.get(Booking).has(String(bookingId)), true);

  const replacement = await request('/api/bookings', {
    method: 'POST',
    token: customerToken,
    body: {
      carId: String(car._id),
      serviceType: 'self_drive',
      startDate,
      endDate,
    },
  });
  assert.equal(replacement.status, 201);

  const confirmedAt = new Date();
  const confirmed = await confirmDepositPayment(replacement.payload.booking._id, confirmedAt);
  assert.equal(confirmed.status, 'deposited');
  assert.equal(confirmed.paymentStatus, 'deposit_paid');
  assert.equal(confirmed.paidAmount, confirmed.depositAmount);
  assert.equal(
    confirmed.remainingDueAt.getTime(),
    confirmedAt.getTime() + 2 * 24 * 60 * 60 * 1000
  );
  assert.equal(
    (await confirmDepositPayment(replacement.payload.booking._id, confirmedAt)).status,
    'deposited'
  );

  const lateBooking = await request('/api/bookings', {
    method: 'POST',
    token: customerToken,
    body: {
      carId: String(car._id),
      serviceType: 'self_drive',
      startDate: futureDate(22),
      endDate: futureDate(23),
    },
  });
  assert.equal(lateBooking.status, 201);
  const lateRecord = stores.get(Booking).get(String(lateBooking.payload.booking._id));
  lateRecord.depositExpiresAt = new Date(Date.now() - 1);
  await assert.rejects(
    confirmDepositPayment(lateBooking.payload.booking._id, new Date(Date.now() - 1000)),
    /không còn đủ điều kiện/
  );
});

test('Admin controls ready-for-pickup, actual handover, and return transitions', async () => {
  const customerToken = await registerCustomer('booking-handover@example.com');
  const admin = await createUser({ email: 'booking-handover-admin@example.com', role: 'admin' });
  const adminToken = jwt.sign(
    { id: String(admin._id), role: admin.role },
    TEST_SECRET,
    { expiresIn: '1h' }
  );
  const car = await createCar({ licensePlate: 'BOOK-501' });
  await createDriver({ licenseNumber: 'BOOK-DL-501' });
  const dates = { startDate: futureDate(30), endDate: futureDate(31) };
  const created = await request('/api/bookings', {
    method: 'POST',
    token: customerToken,
    body: {
      carId: String(car._id),
      serviceType: 'with_driver',
      ...dates,
    },
  });
  assert.equal(created.status, 201);
  const bookingId = created.payload.booking._id;
  const stored = stores.get(Booking).get(String(bookingId));
  stored.status = 'deposited';
  stored.paymentStatus = 'fully_paid';
  stored.paidAmount = stored.rentalAmount;

  const unauthorized = await request(`/api/admin/bookings/${bookingId}/ready-for-pickup`, {
    method: 'PATCH',
    token: customerToken,
  });
  assert.equal(unauthorized.status, 403);

  const ready = await request(`/api/admin/bookings/${bookingId}/ready-for-pickup`, {
    method: 'PATCH',
    token: adminToken,
  });
  assert.equal(ready.status, 200);
  assert.equal(ready.payload.booking.status, 'ready_for_pickup');
  assert.equal(ready.payload.booking.handover.verifiedFullPayment, false);

  const handover = await request(`/api/admin/bookings/${bookingId}/handover`, {
    method: 'POST',
    token: adminToken,
    body: {
      odometerStart: 12000,
      fuelLevelStart: '3/4',
      conditionNote: 'Xe đã kiểm tra trước khi giao',
    },
  });
  assert.equal(handover.status, 200);
  assert.equal(handover.payload.booking.status, 'handed_over');
  assert.equal(handover.payload.booking.handover.verifiedFullPayment, true);
  assert.equal(handover.payload.booking.handover.handedOverBy, String(admin._id));
  assert.equal(handover.payload.booking.handover.odometerStart, 12000);
  assert.ok(handover.payload.booking.handover.handedOverAt);

  const returned = await request(`/api/admin/bookings/${bookingId}/return`, {
    method: 'POST',
    token: adminToken,
    body: {
      odometerEnd: 12100,
      fuelLevelEnd: '1/2',
      conditionNote: 'Xe đã nhận lại',
    },
  });
  assert.equal(returned.status, 200);
  assert.equal(returned.payload.booking.status, 'returned');
  assert.equal(returned.payload.booking.returnInfo.receivedBy, String(admin._id));
  assert.equal(returned.payload.booking.returnInfo.odometerEnd, 12100);
  assert.ok(returned.payload.booking.returnInfo.returnedAt);
  assert.equal(stores.get(Car).get(String(car._id)).status, 'available');

  const replacementBooking = await request('/api/bookings', {
    method: 'POST',
    token: customerToken,
    body: {
      carId: String(car._id),
      serviceType: 'self_drive',
      ...dates,
    },
  });
  assert.equal(replacementBooking.status, 201);
});

test('Handover requires full payment and a prior ready-for-pickup confirmation', async () => {
  const customerToken = await registerCustomer('booking-handover-invalid@example.com');
  const admin = await createUser({ email: 'booking-handover-invalid-admin@example.com', role: 'admin' });
  const adminToken = jwt.sign(
    { id: String(admin._id), role: admin.role },
    TEST_SECRET,
    { expiresIn: '1h' }
  );
  const car = await createCar({ licensePlate: 'BOOK-502' });
  const created = await request('/api/bookings', {
    method: 'POST',
    token: customerToken,
    body: {
      carId: String(car._id),
      serviceType: 'self_drive',
      startDate: futureDate(32),
      endDate: futureDate(33),
    },
  });
  const bookingId = created.payload.booking._id;
  const handoverBeforeReady = await request(`/api/admin/bookings/${bookingId}/handover`, {
    method: 'POST',
    token: adminToken,
    body: { odometerStart: 1 },
  });
  assert.equal(handoverBeforeReady.status, 409);

  const readyBeforePayment = await request(`/api/admin/bookings/${bookingId}/ready-for-pickup`, {
    method: 'PATCH',
    token: adminToken,
  });
  assert.equal(readyBeforePayment.status, 409);

  const returnedBeforeHandover = await request(`/api/admin/bookings/${bookingId}/return`, {
    method: 'POST',
    token: adminToken,
    body: { odometerEnd: 2 },
  });
  assert.equal(returnedBeforeHandover.status, 409);
});
