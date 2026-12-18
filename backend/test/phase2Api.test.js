const assert = require('node:assert/strict');
const test = require('node:test');
const http = require('node:http');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const express = require('express');
const mongoose = require('mongoose');
const { createApp } = require('../app');
const { User, Car, Driver } = require('../models');

const TEST_SECRET = 'phase-two-offline-test-secret';
const models = [User, Car, Driver];
const stores = new Map(models.map((Model) => [Model, new Map()]));
const originals = new Map();
let server;
let baseUrl;
let previousJwtSecret;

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

  lean() {
    return this;
  }

  then(resolve, reject) {
    return Promise.resolve().then(() => this.execute(this)).then(resolve, reject);
  }

  catch(reject) {
    return this.then(undefined, reject);
  }
}

function matches(document, filter) {
  return Object.entries(filter).every(([field, expected]) => {
    const actual = document.get(field);
    if (expected && typeof expected === 'object' && '$in' in expected) {
      return expected.$in.includes(actual);
    }
    return actual === expected;
  });
}

function hydrate(Model, document, includePassword) {
  const data = { ...document };
  if (Model === User && !includePassword) {
    delete data.password;
  }
  return Model.hydrate(data);
}

function installMemoryModel(Model) {
  originals.set(Model, {
    find: Model.find,
    findOne: Model.findOne,
    findById: Model.findById,
    create: Model.create,
    save: Model.prototype.save,
  });

  Model.create = async (data) => new Model(data).save();
  Model.find = (filter = {}) =>
    new MemoryQuery((query) => {
      const documents = [...stores.get(Model).values()]
        .filter((document) => matches(hydrate(Model, document, true), filter))
        .map((document) => hydrate(Model, document, query.includePassword));
      if (query.sortFields) {
        const [[field, direction]] = Object.entries(query.sortFields);
        documents.sort((left, right) => {
          const a = left.get(field);
          const b = right.get(field);
          if (a == null || b == null) return 0;
          return (a < b ? -1 : a > b ? 1 : 0) * direction;
        });
      }
      return documents;
    });

  Model.findOne = (filter = {}) =>
    new MemoryQuery((query) => {
      const document = [...stores.get(Model).values()].find((item) =>
        matches(hydrate(Model, item, true), filter)
      );
      return document ? hydrate(Model, document, query.includePassword) : null;
    });

  Model.findById = (id) =>
    new MemoryQuery((query) => {
      const document = stores.get(Model).get(String(id));
      return document ? hydrate(Model, document, query.includePassword) : null;
    });

  Model.prototype.save = async function saveInMemory(options) {
    await this.validate(options);
    const store = stores.get(Model);
    const id = String(this._id || new mongoose.Types.ObjectId());
    this._id = id;
    const previous = store.get(id);
    const document = previous ? { ...previous } : this.toObject({ depopulate: true });

    if (previous) {
      for (const path of this.modifiedPaths()) {
        document[path] = this.get(path);
      }
    } else {
      Object.assign(document, this.toObject({ depopulate: true }));
      document.createdAt = this.createdAt || new Date();
    }

    document._id = this._id;
    document.updatedAt = new Date();
    this.createdAt = document.createdAt;
    this.updatedAt = document.updatedAt;
    store.set(id, document);
    this.$isNew = false;
    return this;
  };
}

async function request(path, { method = 'GET', token, body, rawBody } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json();
  return { status: response.status, payload };
}

async function createAdmin() {
  const admin = new User({
    fullName: 'Test Admin',
    email: 'admin@example.com',
    phone: '0900111222',
    password: await bcrypt.hash('Admin-password-1', 10),
    role: 'admin',
  });
  await admin.save();
  return jwt.sign({ id: String(admin._id), role: admin.role }, TEST_SECRET, { expiresIn: '1h' });
}

test.before(async () => {
  previousJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_SECRET;
  for (const Model of models) installMemoryModel(Model);

  const app = createApp();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  for (const [Model, methods] of originals) {
    Model.find = methods.find;
    Model.findOne = methods.findOne;
    Model.findById = methods.findById;
    Model.create = methods.create;
    Model.prototype.save = methods.save;
  }
  if (previousJwtSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = previousJwtSecret;
  }
});

test.beforeEach(() => {
  for (const store of stores.values()) store.clear();
});

test('Customer registration ignores submitted Admin role; login and /me omit password', async () => {
  const tooLongPassword = await request('/api/auth/register', {
    method: 'POST',
    body: {
      fullName: 'Test Customer',
      email: 'too-long@example.com',
      phone: '0900123456',
      password: 'a'.repeat(73),
    },
  });
  assert.equal(tooLongPassword.status, 400);

  const registration = await request('/api/auth/register', {
    method: 'POST',
    body: {
      fullName: 'Test Customer',
      email: 'customer@example.com',
      phone: '0900123456',
      password: 'Customer-password-1',
      role: 'admin',
    },
  });
  assert.equal(registration.status, 201);
  assert.equal(registration.payload.user.role, 'customer');
  assert.equal('password' in registration.payload.user, false);
  assert.equal('password' in registration.payload, false);

  const login = await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'customer@example.com', password: 'Customer-password-1' },
  });
  assert.equal(login.status, 200);
  assert.equal('password' in login.payload.user, false);

  const currentUser = await request('/api/auth/me', { token: login.payload.token });
  assert.equal(currentUser.status, 200);
  assert.equal(currentUser.payload.user.email, 'customer@example.com');
  assert.equal('password' in currentUser.payload.user, false);

  const updatedProfile = await request('/api/auth/me', {
    method: 'PATCH',
    token: login.payload.token,
    body: {
      fullName: 'Updated Customer',
      phone: '0900654321',
      address: 'Quy Nhon',
      avatar: 'https://example.test/avatar.png',
    },
  });
  assert.equal(updatedProfile.status, 200);
  assert.equal(updatedProfile.payload.user.fullName, 'Updated Customer');
  assert.equal(updatedProfile.payload.user.address, 'Quy Nhon');
  assert.equal(updatedProfile.payload.user.avatar, 'https://example.test/avatar.png');

  const forbiddenProfileUpdate = await request('/api/auth/me', {
    method: 'PATCH',
    token: login.payload.token,
    body: { role: 'admin' },
  });
  assert.equal(forbiddenProfileUpdate.status, 400);

  const passwordChange = await request('/api/auth/change-password', {
    method: 'PATCH',
    token: login.payload.token,
    body: {
      currentPassword: 'Customer-password-1',
      newPassword: 'Customer-password-2',
    },
  });
  assert.equal(passwordChange.status, 200);

  const tooLongNewPassword = await request('/api/auth/change-password', {
    method: 'PATCH',
    token: login.payload.token,
    body: {
      currentPassword: 'Customer-password-2',
      newPassword: 'a'.repeat(73),
    },
  });
  assert.equal(tooLongNewPassword.status, 400);

  const incorrectCurrentPassword = await request('/api/auth/change-password', {
    method: 'PATCH',
    token: login.payload.token,
    body: {
      currentPassword: 'incorrect-password',
      newPassword: 'Customer-password-3',
    },
  });
  assert.equal(incorrectCurrentPassword.status, 401);

  const oldPasswordLogin = await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'customer@example.com', password: 'Customer-password-1' },
  });
  assert.equal(oldPasswordLogin.status, 401);

  const newPasswordLogin = await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'customer@example.com', password: 'Customer-password-2' },
  });
  assert.equal(newPasswordLogin.status, 200);
});

test('Car routes enforce Customer/Admin permissions and support admin management', async () => {
  const customerRegistration = await request('/api/auth/register', {
    method: 'POST',
    body: {
      fullName: 'Customer',
      email: 'car-customer@example.com',
      phone: '0900123456',
      password: 'Customer-password-1',
    },
  });
  const customerToken = customerRegistration.payload.token;
  const adminToken = await createAdmin();

  const adminLogin = await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'admin@example.com', password: 'Admin-password-1' },
  });
  assert.equal(adminLogin.status, 200);
  const adminProfile = await request('/api/auth/me', { token: adminLogin.payload.token });
  assert.equal(adminProfile.payload.user.role, 'admin');

  const missingAuth = await request('/api/admin/cars', { method: 'POST', body: {} });
  assert.equal(missingAuth.status, 401);

  const customerDenied = await request('/api/admin/cars', {
    token: customerToken,
  });
  assert.equal(customerDenied.status, 403);

  const created = await request('/api/admin/cars', {
    method: 'POST',
    token: adminToken,
    body: {
      name: 'ReCars Test Vehicle',
      brand: 'ReCars',
      licensePlate: 'TEST-900',
      seats: 5,
      pricePerDay: 1000000,
      bookingLockVersion: 999,
    },
  });
  assert.equal(created.status, 400);

  const validCreate = await request('/api/admin/cars', {
    method: 'POST',
    token: adminToken,
    body: {
      name: 'ReCars Test Vehicle',
      brand: 'ReCars',
      licensePlate: 'TEST-900',
      seats: 5,
      pricePerDay: 1000000,
    },
  });
  assert.equal(validCreate.status, 201);
  assert.equal('bookingLockVersion' in validCreate.payload.car, false);
  const carId = validCreate.payload.car._id;

  const customerList = await request('/api/cars');
  assert.equal(customerList.status, 200);
  assert.equal(customerList.payload.cars.length, 1);
  const customerDetail = await request(`/api/cars/${carId}`);
  assert.equal(customerDetail.status, 200);

  const adminList = await request('/api/admin/cars', { token: adminToken });
  assert.equal(adminList.status, 200);
  assert.equal(adminList.payload.cars.length, 1);
  assert.equal((await request(`/api/admin/cars/${carId}`, { token: adminToken })).status, 200);

  const updated = await request(`/api/admin/cars/${carId}`, {
    method: 'PATCH',
    token: adminToken,
    body: { pricePerDay: 1200000 },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.payload.car.pricePerDay, 1200000);

  const statusChanged = await request(`/api/admin/cars/${carId}/status`, {
    method: 'PATCH',
    token: adminToken,
    body: { status: 'maintenance' },
  });
  assert.equal(statusChanged.status, 200);
  assert.equal((await request(`/api/cars/${carId}`)).status, 404);
  assert.equal((await request('/api/cars')).payload.cars.length, 0);

  const disabled = await request(`/api/admin/cars/${carId}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.payload.car.status, 'locked');
  assert.equal((await request(`/api/admin/cars/not-an-object-id`, { token: adminToken })).status, 400);
  assert.equal((await request(`/api/admin/cars/${new mongoose.Types.ObjectId()}`, {
    token: adminToken,
  })).status, 404);
});

test('Driver CRUD is Admin-only and does not permit account fields', async () => {
  const customerRegistration = await request('/api/auth/register', {
    method: 'POST',
    body: {
      fullName: 'Customer',
      email: 'driver-customer@example.com',
      phone: '0900123456',
      password: 'Customer-password-1',
    },
  });
  const customerToken = customerRegistration.payload.token;
  const adminToken = await createAdmin();

  const denied = await request('/api/admin/drivers', {
    token: customerToken,
  });
  assert.equal(denied.status, 403);

  const forbiddenFields = await request('/api/admin/drivers', {
    method: 'POST',
    token: adminToken,
    body: {
      fullName: 'Test Driver',
      phone: '0900123456',
      licenseNumber: 'DL-900',
      licenseClass: 'B2',
      licenseExpiry: '2030-01-01',
      password: 'not-allowed',
    },
  });
  assert.equal(forbiddenFields.status, 400);

  const inconsistentStatus = await request('/api/admin/drivers', {
    method: 'POST',
    token: adminToken,
    body: {
      fullName: 'Inactive Driver',
      phone: '0900123456',
      licenseNumber: 'DL-901',
      licenseClass: 'B2',
      licenseExpiry: '2030-01-01',
      status: 'inactive',
      isAvailableForAssignment: true,
    },
  });
  assert.equal(inconsistentStatus.status, 400);

  const created = await request('/api/admin/drivers', {
    method: 'POST',
    token: adminToken,
    body: {
      fullName: 'Test Driver',
      phone: '0900123456',
      licenseNumber: 'DL-900',
      licenseClass: 'B2',
      licenseExpiry: '2030-01-01',
    },
  });
  assert.equal(created.status, 201);
  assert.equal('password' in created.payload.driver, false);
  assert.equal('role' in created.payload.driver, false);
  const driverId = created.payload.driver._id;

  assert.equal((await request('/api/admin/drivers', { token: adminToken })).payload.drivers.length, 1);
  assert.equal((await request(`/api/admin/drivers/${driverId}`, { token: adminToken })).status, 200);

  const updated = await request(`/api/admin/drivers/${driverId}`, {
    method: 'PATCH',
    token: adminToken,
    body: { fullName: 'Updated Driver', idCardNumber: '   ' },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.payload.driver.fullName, 'Updated Driver');
  assert.equal(updated.payload.driver.idCardNumber, undefined);

  const status = await request(`/api/admin/drivers/${driverId}/status`, {
    method: 'PATCH',
    token: adminToken,
    body: { status: 'on_leave' },
  });
  assert.equal(status.status, 200);
  assert.equal(status.payload.driver.isAvailableForAssignment, false);
  assert.equal((await request('/api/drivers')).status, 404);
});

test('Validation, malformed JSON, not found, and internal errors have appropriate responses', async () => {
  const adminToken = await createAdmin();

  const invalidCar = await request('/api/admin/cars', {
    method: 'POST',
    token: adminToken,
    body: {
      name: 'Bad Car',
      brand: 'ReCars',
      licensePlate: 'BAD-001',
      seats: 1,
      pricePerDay: 100,
    },
  });
  assert.equal(invalidCar.status, 400);

  const malformedJson = await request('/api/auth/login', {
    method: 'POST',
    rawBody: '{"email":',
  });
  assert.equal(malformedJson.status, 400);

  const notFound = await request('/api/no-such-route');
  assert.equal(notFound.status, 404);

  const originalFind = Car.find;
  Car.find = () => {
    throw new Error('test internal failure');
  };
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    const internalError = await request('/api/cars');
    assert.equal(internalError.status, 500);
    assert.deepEqual(internalError.payload, { message: 'Lỗi máy chủ' });
  } finally {
    Car.find = originalFind;
    console.error = originalConsoleError;
  }
});
