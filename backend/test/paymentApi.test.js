const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const test = require('node:test');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { createApp } = require('../app');
const { User, Car, Driver, Booking, Payment, Transaction } = require('../models');
const { verifySePaySignature } = require('../utils/sepayIpn');
const { expireOverdueRemainingPayments } = require('../services/paymentService');

const TEST_SECRET = 'offline-sepay-webhook-secret';
const models = [User, Car, Driver, Booking, Payment, Transaction];
const stores = new Map(models.map((Model) => [Model, new Map()]));
const originals = new Map();
let server;
let baseUrl;
let originalStartSession;
let previousEnvironment;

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
    if (field === '$or') return expected.some((item) => matches(document, item));
    return matchesValue(document.get(field), expected);
  });
}

function clone(Model, data) {
  return Model.hydrate(data);
}

class MemoryQuery {
  constructor(execute) {
    this.execute = execute;
    this.sortFields = null;
    this.offset = 0;
    this.maximum = Infinity;
  }

  session() {
    return this;
  }

  select() {
    return this;
  }

  sort(fields) {
    this.sortFields = fields;
    return this;
  }

  skip(amount) {
    this.offset = amount;
    return this;
  }

  limit(amount) {
    this.maximum = amount;
    return this;
  }

  then(resolve, reject) {
    return Promise.resolve()
      .then(() => this.execute(this))
      .then(resolve, reject);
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
    updateMany: Model.updateMany,
    countDocuments: Model.countDocuments,
    aggregate: Model.aggregate,
    save: Model.prototype.save,
  });

  Model.find = (filter = {}) =>
    new MemoryQuery((query) => {
      let documents = [...stores.get(Model).values()]
        .map((data) => clone(Model, data))
        .filter((document) => matches(document, filter));
      if (query.sortFields) {
        const [[field, direction]] = Object.entries(query.sortFields);
        documents.sort((left, right) => {
          const a = left.get(field);
          const b = right.get(field);
          const difference =
            a instanceof Date && b instanceof Date
              ? a.getTime() - b.getTime()
              : String(a).localeCompare(String(b));
          return difference * direction;
        });
      }
      return documents.slice(query.offset, query.offset + query.maximum);
    });

  Model.findOne = (filter = {}) =>
    new MemoryQuery(() => {
      const data = [...stores.get(Model).values()].find((item) =>
        matches(clone(Model, item), filter)
      );
      return data ? clone(Model, data) : null;
    });

  Model.findById = (id) =>
    new MemoryQuery(() => {
      const data = stores.get(Model).get(String(id));
      return data ? clone(Model, data) : null;
    });

  Model.updateMany = async (filter, update) => {
    const store = stores.get(Model);
    let modifiedCount = 0;
    for (const [id, data] of store) {
      if (!matches(clone(Model, data), filter)) continue;
      const changed = { ...data, ...(update.$set || {}) };
      for (const [field, amount] of Object.entries(update.$inc || {})) {
        changed[field] = (changed[field] || 0) + amount;
      }
      store.set(id, changed);
      modifiedCount += 1;
    }
    return { modifiedCount };
  };

  Model.countDocuments = async (filter = {}) =>
    [...stores.get(Model).values()].filter((data) => matches(clone(Model, data), filter)).length;

  Model.aggregate = async (pipeline) => {
    const matchStage = pipeline.find((stage) => stage.$match);
    const values = [...stores.get(Model).values()]
      .map((data) => clone(Model, data))
      .filter((document) => !matchStage || matches(document, matchStage.$match));
    if (values.length === 0) return [];
    return [
      {
        totalAmount: values.reduce((sum, item) => sum + (item.get('paidAmount') || 0), 0),
        paymentCount: values.length,
      },
    ];
  };

  Model.prototype.save = async function saveInMemory() {
    await this.validate();
    const store = stores.get(Model);
    const id = String(this._id);
    const previous = store.get(id);
    const data = previous ? { ...previous } : this.toObject({ depopulate: true });

    if (previous) {
      for (const path of this.modifiedPaths()) data[path] = this.get(path);
    } else {
      Object.assign(data, this.toObject({ depopulate: true }));
    }
    data._id = this._id;
    data.createdAt = data.createdAt || new Date();
    data.updatedAt = new Date();
    this.createdAt = data.createdAt;
    this.updatedAt = data.updatedAt;
    this.$isNew = false;
    store.set(id, data);
    return this;
  };
}

async function createUser({ email, role = 'customer' }) {
  const user = new User({
    fullName: 'Payment Test User',
    email,
    phone: '0900123456',
    password: await bcrypt.hash('Test-password-123', 10),
    role,
  });
  await user.save();
  return user;
}

async function createBooking(customer, overrides = {}) {
  const now = new Date();
  const booking = new Booking({
    bookingCode: `RCB-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
    customer: customer._id,
    car: new mongoose.Types.ObjectId(),
    serviceType: 'self_drive',
    startDate: new Date('2030-01-01T00:00:00.000Z'),
    endDate: new Date('2030-01-02T00:00:00.000Z'),
    totalDays: 1,
    pricePerDay: 10000,
    driverFeePerDay: 0,
    rentalAmount: 10000,
    depositAmount: 4000,
    remainingAmount: 6000,
    paymentCode: `RCP-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,
    depositExpiresAt: new Date(now.getTime() + 15 * 60 * 1000),
    ...overrides,
  });
  await booking.save();
  return booking;
}

function customerToken(user) {
  return jwt.sign({ id: String(user._id), role: user.role }, TEST_SECRET, { expiresIn: '1h' });
}

async function request(path, { method = 'GET', token, body, rawBody, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (token) requestHeaders.authorization = `Bearer ${token}`;
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: requestHeaders,
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
  });
  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json')
    ? await response.json()
    : await response.text();
  return { status: response.status, payload, headers: response.headers };
}

function webhookPayload({ id, code, amount = 4000, transferType = 'in' }) {
  return {
    id,
    gateway: 'TestBank',
    transactionDate: new Date().toISOString().replace('T', ' ').slice(0, 19),
    accountNumber: '123456789012',
    subAccount: '',
    code,
    content: code || 'No payment code',
    transferType,
    description: 'Offline test transaction',
    transferAmount: amount,
    accumulated: 100000,
    referenceCode: `REF-${id}`,
  };
}

async function sendWebhook(payload, { badSignature = false } = {}) {
  const rawBody = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = crypto
    .createHmac('sha256', TEST_SECRET)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`), Buffer.from(rawBody)]))
    .digest('hex');
  return request('/api/webhooks/sepay', {
    method: 'POST',
    rawBody,
    headers: {
      'content-type': 'application/json',
      'x-sepay-timestamp': timestamp,
      'x-sepay-signature': `sha256=${badSignature ? '0'.repeat(64) : signature}`,
    },
  });
}

test.before(async () => {
  previousEnvironment = {
    JWT_SECRET: process.env.JWT_SECRET,
    SEPAY_WEBHOOK_SECRET: process.env.SEPAY_WEBHOOK_SECRET,
    SEPAY_BANK_ACCOUNT: process.env.SEPAY_BANK_ACCOUNT,
    SEPAY_BANK_CODE: process.env.SEPAY_BANK_CODE,
    SEPAY_ACCOUNT_NAME: process.env.SEPAY_ACCOUNT_NAME,
  };
  process.env.JWT_SECRET = TEST_SECRET;
  process.env.SEPAY_WEBHOOK_SECRET = TEST_SECRET;
  process.env.SEPAY_BANK_ACCOUNT = '1234567890';
  process.env.SEPAY_BANK_CODE = 'MB';
  process.env.SEPAY_ACCOUNT_NAME = 'RE CARS TEST';

  for (const Model of models) installMemoryModel(Model);
  originalStartSession = mongoose.startSession;
  mongoose.startSession = async () => ({
    withTransaction: async (work) => work({ id: 'memory-session' }),
    endSession: async () => {},
  });

  server = http.createServer(createApp());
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
    Model.updateMany = methods.updateMany;
    Model.countDocuments = methods.countDocuments;
    Model.aggregate = methods.aggregate;
    Model.prototype.save = methods.save;
  }
  for (const [key, value] of Object.entries(previousEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test.beforeEach(() => {
  for (const store of stores.values()) store.clear();
});

test('Customer can create a deposit Payment and retrieve QR transfer details', async () => {
  const customer = await createUser({ email: 'deposit-qr@example.com' });
  const booking = await createBooking(customer);
  const response = await request(`/api/payments/bookings/${booking._id}/deposit/qr`, {
    method: 'POST',
    token: customerToken(customer),
  });

  assert.equal(response.status, 201);
  assert.equal(response.payload.payment.installmentType, 'deposit');
  assert.equal(response.payload.payment.expectedAmount, 4000);
  assert.equal(response.payload.payment.status, 'pending');
  assert.equal(response.payload.qr.amount, 4000);
  assert.equal(response.payload.qr.paymentCode, booking.paymentCode);
  assert.equal(response.payload.qr.format, 'vietqr');
  assert.equal(response.payload.qr.bankAccount, '1234567890');
  assert.equal(stores.get(Payment).size, 1);
});

test('Valid deposit IPN creates remaining Payment and QR, then full remaining payment never hands over the car', async () => {
  const customer = await createUser({ email: 'valid-ipn@example.com' });
  const booking = await createBooking(customer);
  await request(`/api/payments/bookings/${booking._id}/deposit/qr`, {
    method: 'POST',
    token: customerToken(customer),
  });

  const depositIpn = await sendWebhook(webhookPayload({ id: 1001, code: booking.paymentCode }));
  assert.equal(depositIpn.status, 200);
  assert.equal(depositIpn.payload.success, true);
  assert.equal(depositIpn.payload.reconciliationStatus, 'matched');

  const updatedBooking = stores.get(Booking).get(String(booking._id));
  assert.equal(updatedBooking.status, 'deposited');
  assert.equal(updatedBooking.paymentStatus, 'deposit_paid');
  assert.equal(updatedBooking.paidAmount, 4000);
  assert.ok(updatedBooking.remainingDueAt);

  const remainingPayment = [...stores.get(Payment).values()].find(
    (payment) => payment.installmentType === 'remaining'
  );
  assert.ok(remainingPayment);
  assert.equal(remainingPayment.expectedAmount, 6000);
  assert.equal(remainingPayment.status, 'pending');
  assert.equal(
    remainingPayment.dueAt.getTime(),
    updatedBooking.remainingDueAt.getTime()
  );

  const remainingQr = await request(
    `/api/payments/bookings/${booking._id}/remaining/qr`,
    { token: customerToken(customer) }
  );
  assert.equal(remainingQr.status, 200);
  assert.equal(remainingQr.payload.qr.amount, 6000);
  assert.equal(remainingQr.payload.qr.paymentCode, remainingPayment.paymentCode);

  const remainingIpn = await sendWebhook(
    webhookPayload({ id: 1002, code: remainingPayment.paymentCode, amount: 6000 })
  );
  assert.equal(remainingIpn.status, 200);
  assert.equal(stores.get(Booking).get(String(booking._id)).paymentStatus, 'fully_paid');
  assert.equal(stores.get(Booking).get(String(booking._id)).paidAmount, 10000);
  assert.equal(stores.get(Booking).get(String(booking._id)).status, 'deposited');
});

test('Bad signatures are rejected without saving a Transaction', async () => {
  const response = await sendWebhook(
    webhookPayload({ id: 2001, code: 'RCP-AAAAAAAAAAAAAAAA' }),
    { badSignature: true }
  );
  assert.equal(response.status, 401);
  assert.equal(stores.get(Transaction).size, 0);

  const rawBody = Buffer.from('{}');
  assert.equal(
    verifySePaySignature({
      rawBody,
      signature: 'sha256=' + '0'.repeat(64),
      timestamp: String(Math.floor(Date.now() / 1000) - 301),
      secret: TEST_SECRET,
    }),
    false
  );
});

test('Outgoing transfers and unknown payment codes are recorded without confirming a booking', async () => {
  const outgoing = await sendWebhook(
    webhookPayload({ id: 3001, code: 'RCP-AAAAAAAAAAAAAAAA', transferType: 'out' })
  );
  assert.equal(outgoing.status, 200);
  assert.equal(outgoing.payload.reconciliationStatus, 'ignored');

  const unmatched = await sendWebhook(
    webhookPayload({ id: 3002, code: 'RCP-BBBBBBBBBBBBBBBB' })
  );
  assert.equal(unmatched.status, 200);
  assert.equal(unmatched.payload.reconciliationStatus, 'unmatched_code');
  assert.equal(stores.get(Transaction).size, 2);
  assert.equal(stores.get(Payment).size, 0);
});

test('Underpayment is recorded as partial and never confirms the deposit', async () => {
  const customer = await createUser({ email: 'partial-ipn@example.com' });
  const booking = await createBooking(customer);
  await request(`/api/payments/bookings/${booking._id}/deposit/qr`, {
    method: 'POST',
    token: customerToken(customer),
  });

  const firstPart = await sendWebhook(
    webhookPayload({ id: 4001, code: booking.paymentCode, amount: 1500 })
  );
  assert.equal(firstPart.payload.reconciliationStatus, 'amount_mismatch');
  assert.equal(stores.get(Payment).values().next().value.status, 'partial');
  assert.equal(stores.get(Payment).values().next().value.paidAmount, 1500);
  assert.equal(stores.get(Booking).get(String(booking._id)).status, 'pending_deposit');
  assert.equal(stores.get(Booking).get(String(booking._id)).paidAmount, 0);

  const secondPart = await sendWebhook(
    webhookPayload({ id: 4002, code: booking.paymentCode, amount: 2500 })
  );
  assert.equal(secondPart.payload.reconciliationStatus, 'matched');
  assert.equal(stores.get(Booking).get(String(booking._id)).paymentStatus, 'deposit_paid');
  const firstTransaction = [...stores.get(Transaction).values()].find(
    (transaction) => transaction.externalTransactionId === '4001'
  );
  assert.equal(firstTransaction.reconciliationStatus, 'matched');
});

test('Overpayment is retained for reconciliation without confirming the booking', async () => {
  const customer = await createUser({ email: 'overpayment-ipn@example.com' });
  const booking = await createBooking(customer);
  await request(`/api/payments/bookings/${booking._id}/deposit/qr`, {
    method: 'POST',
    token: customerToken(customer),
  });

  const response = await sendWebhook(
    webhookPayload({ id: 4501, code: booking.paymentCode, amount: 4500 })
  );
  const payment = [...stores.get(Payment).values()][0];
  const updatedBooking = stores.get(Booking).get(String(booking._id));
  assert.equal(response.payload.reconciliationStatus, 'overpayment_blocked');
  assert.equal(payment.status, 'abnormal');
  assert.equal(payment.paidAmount, 4500);
  assert.equal(updatedBooking.status, 'pending_deposit');
  assert.equal(updatedBooking.adminAttentionRequired, true);
});

test('Duplicate IPN is idempotent and marks the existing Transaction', async () => {
  const customer = await createUser({ email: 'duplicate-ipn@example.com' });
  const booking = await createBooking(customer);
  await request(`/api/payments/bookings/${booking._id}/deposit/qr`, {
    method: 'POST',
    token: customerToken(customer),
  });
  const payload = webhookPayload({ id: 5001, code: booking.paymentCode });

  const first = await sendWebhook(payload);
  const duplicate = await sendWebhook(payload);
  assert.equal(first.payload.reconciliationStatus, 'matched');
  assert.equal(duplicate.payload.duplicate, true);
  assert.equal(stores.get(Transaction).size, 1);
  assert.equal([...stores.get(Transaction).values()][0].isDuplicate, true);
  assert.equal(stores.get(Booking).get(String(booking._id)).paidAmount, 4000);
});

test('Late deposit IPN is recorded for Admin without restoring an expired booking', async () => {
  const customer = await createUser({ email: 'late-ipn@example.com' });
  const booking = await createBooking(customer, {
    status: 'expired',
    expiredAt: new Date(),
    depositExpiresAt: new Date(Date.now() - 60 * 1000),
  });
  const payment = new Payment({
    booking: booking._id,
    customer: customer._id,
    installmentType: 'deposit',
    paymentCode: booking.paymentCode,
    expectedAmount: 4000,
    status: 'expired',
    dueAt: booking.depositExpiresAt,
  });
  await payment.save();

  const response = await sendWebhook(
    webhookPayload({ id: 6001, code: booking.paymentCode })
  );
  const updatedBooking = stores.get(Booking).get(String(booking._id));
  const transaction = [...stores.get(Transaction).values()][0];
  assert.equal(response.status, 200);
  assert.equal(response.payload.reconciliationStatus, 'late_after_expiry');
  assert.equal(updatedBooking.status, 'expired');
  assert.equal(updatedBooking.adminAttentionRequired, true);
  assert.equal(updatedBooking.adminAttentionReason, 'late_ipn');
  assert.equal(transaction.reconciliationStatus, 'late_after_expiry');
  assert.equal(
    [...stores.get(Payment).values()].some((item) => item.installmentType === 'remaining'),
    false
  );
});

test('Remaining payment expiry flags Admin attention without cancelling or changing handover state', async () => {
  const customer = await createUser({ email: 'remaining-overdue@example.com' });
  const booking = await createBooking(customer, {
    status: 'deposited',
    paymentStatus: 'deposit_paid',
    paidAmount: 4000,
    depositPaidAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
    remainingDueAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
  });
  const payment = new Payment({
    booking: booking._id,
    customer: customer._id,
    installmentType: 'remaining',
    paymentCode: `RCP-${crypto.randomBytes(8).toString('hex')}`,
    expectedAmount: 6000,
    dueAt: booking.remainingDueAt,
  });
  await payment.save();

  assert.equal(await expireOverdueRemainingPayments(new Date()), 1);
  const updatedBooking = stores.get(Booking).get(String(booking._id));
  assert.equal(updatedBooking.status, 'deposited');
  assert.equal(updatedBooking.overdueRemainingFlag, true);
  assert.equal(updatedBooking.adminAttentionReason, 'remaining_overdue');
  assert.equal([...stores.get(Payment).values()][0].status, 'expired');
});

test('Customers can only access their own receipts and Admin can review transactions and revenue', async () => {
  const owner = await createUser({ email: 'receipt-owner@example.com' });
  const otherCustomer = await createUser({ email: 'receipt-other@example.com' });
  const admin = await createUser({ email: 'receipt-admin@example.com', role: 'admin' });
  const booking = await createBooking(owner);
  await request(`/api/payments/bookings/${booking._id}/deposit/qr`, {
    method: 'POST',
    token: customerToken(owner),
  });
  await sendWebhook(webhookPayload({ id: 7001, code: booking.paymentCode }));

  const payment = [...stores.get(Payment).values()][0];
  const transaction = [...stores.get(Transaction).values()][0];
  const wrongOwnerReceipt = await request(`/api/payments/${payment._id}/receipt`, {
    token: customerToken(otherCustomer),
  });
  assert.equal(wrongOwnerReceipt.status, 404);

  const receiptDownload = await request(
    `/api/payments/${payment._id}/receipt/download`,
    { token: customerToken(owner) }
  );
  assert.equal(receiptDownload.status, 200);
  assert.match(receiptDownload.payload, /không phải hóa đơn VAT/);

  const forbiddenList = await request('/api/admin/payments', {
    token: customerToken(owner),
  });
  assert.equal(forbiddenList.status, 403);

  const adminList = await request('/api/admin/payments', { token: customerToken(admin) });
  assert.equal(adminList.status, 200);
  assert.equal(adminList.payload.pagination.total, 2);

  const transactionDetail = await request(`/api/admin/transactions/${transaction._id}`, {
    token: customerToken(admin),
  });
  assert.equal(transactionDetail.status, 200);

  const revenue = await request('/api/admin/payments/revenue', {
    token: customerToken(admin),
  });
  assert.equal(revenue.status, 200);
  assert.equal(revenue.payload.revenue.totalAmount, 4000);
  assert.equal(revenue.payload.revenue.paymentCount, 1);

  const resolved = await request(`/api/admin/transactions/${transaction._id}/resolve`, {
    method: 'PATCH',
    token: customerToken(admin),
    body: { processingNote: 'Đã kiểm tra chứng từ đối soát' },
  });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.payload.transaction.reconciliationStatus, 'resolved_by_admin');
});

test('Payment history is scoped to the signed-in customer and supports filters and pagination', async () => {
  const owner = await createUser({ email: 'history-owner@example.com' });
  const otherCustomer = await createUser({ email: 'history-other@example.com' });
  const admin = await createUser({ email: 'history-admin@example.com', role: 'admin' });
  const ownerBooking = await createBooking(owner);
  const otherBooking = await createBooking(otherCustomer);
  const paidAt = new Date('2030-01-02T12:00:00.000Z');

  const ownerPayment = new Payment({
    booking: ownerBooking._id,
    customer: owner._id,
    installmentType: 'deposit',
    paymentCode: ownerBooking.paymentCode,
    expectedAmount: 4000,
    paidAmount: 4000,
    status: 'paid',
    paidAt,
    sepayTransactionId: '9001',
  });
  await ownerPayment.save();
  await new Transaction({
    externalTransactionId: '9001',
    payment: ownerPayment._id,
    booking: ownerBooking._id,
    customer: owner._id,
    amount: 4000,
    transferType: 'in',
    reconciliationStatus: 'matched',
    transactionDate: paidAt,
  }).save();

  const otherPayment = new Payment({
    booking: otherBooking._id,
    customer: otherCustomer._id,
    installmentType: 'remaining',
    paymentCode: `RCP-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,
    expectedAmount: 6000,
    paidAmount: 0,
    status: 'pending',
  });
  await otherPayment.save();

  const ownerHistory = await request('/api/payments?page=1&limit=1', {
    token: customerToken(owner),
  });
  assert.equal(ownerHistory.status, 200);
  assert.equal(ownerHistory.payload.pagination.total, 1);
  assert.equal(ownerHistory.payload.payments.length, 1);
  assert.equal(ownerHistory.payload.payments[0].id, String(ownerPayment._id));
  assert.equal(ownerHistory.payload.payments[0].bookingCode, ownerBooking.bookingCode);
  assert.equal(ownerHistory.payload.payments[0].sepayTransactionId, '9001');
  assert.equal(
    ownerHistory.payload.payments[0].transactions[0].reconciliationStatus,
    'matched'
  );

  const filtered = await request(
    `/api/payments?bookingCode=${ownerBooking.bookingCode}&status=paid&installmentType=deposit&from=2030-01-01&to=2030-01-03`,
    { token: customerToken(owner) }
  );
  assert.equal(filtered.status, 200);
  assert.equal(filtered.payload.pagination.total, 1);

  const unauthorizedUserFilter = await request(
    `/api/payments?userId=${String(otherCustomer._id)}`,
    { token: customerToken(owner) }
  );
  assert.equal(unauthorizedUserFilter.status, 400);

  const adminHistory = await request('/api/payments', { token: customerToken(admin) });
  assert.equal(adminHistory.status, 200);
  assert.equal(adminHistory.payload.pagination.total, 2);
});
