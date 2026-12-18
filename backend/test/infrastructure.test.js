const assert = require('node:assert/strict');
const test = require('node:test');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { validateEnv } = require('../config/env');
const User = require('../models/User');
const { protect } = require('../middleware/auth');
const { errorHandler } = require('../middleware/errorHandler');
const AppError = require('../utils/AppError');

function responseMock() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test('environment validation requires DB and JWT configuration without exposing values', () => {
  assert.throws(
    () => validateEnv({ MONGODB_URI: 'private-uri', JWT_SECRET: '   ' }),
    (error) => {
      assert.match(error.message, /JWT_SECRET/);
      assert.doesNotMatch(error.message, /private-uri/);
      return true;
    }
  );

  assert.deepEqual(
    validateEnv({ MONGODB_URI: ' mongodb://localhost/test ', JWT_SECRET: 'secret', PORT: '5050' }),
    { mongodbUri: 'mongodb://localhost/test', jwtSecret: 'secret', port: 5050 }
  );
});

test('environment validation rejects invalid ports', () => {
  assert.throws(
    () => validateEnv({ MONGODB_URI: 'mongodb://localhost/test', JWT_SECRET: 'secret', PORT: '0' }),
    /PORT/
  );
});

test('central error handler separates expected errors from internal failures', () => {
  const req = { method: 'GET', originalUrl: '/test' };
  const next = () => {};
  const duplicateResponse = responseMock();
  errorHandler({ code: 11000 }, req, duplicateResponse, next);
  assert.equal(duplicateResponse.statusCode, 409);

  const authResponse = responseMock();
  errorHandler(new AppError(401, 'Token không hợp lệ'), req, authResponse, next);
  assert.equal(authResponse.statusCode, 401);
  assert.equal(authResponse.body.message, 'Token không hợp lệ');

  const payloadTooLargeResponse = responseMock();
  errorHandler({ type: 'entity.too.large' }, req, payloadTooLargeResponse, next);
  assert.equal(payloadTooLargeResponse.statusCode, 413);

  const originalError = console.error;
  console.error = () => {};
  try {
    const internalResponse = responseMock();
    errorHandler(new Error('secret-bearing internal details'), req, internalResponse, next);
    assert.equal(internalResponse.statusCode, 500);
    assert.equal(internalResponse.body.message, 'Lỗi máy chủ');
    assert.doesNotMatch(JSON.stringify(internalResponse.body), /secret-bearing/);
  } finally {
    console.error = originalError;
  }
});

test('auth middleware distinguishes invalid tokens from database failures', async () => {
  const previousSecret = process.env.JWT_SECRET;
  const secret = 'offline-test-secret';
  process.env.JWT_SECRET = secret;

  try {
    let forwardedError;
    await protect(
      { headers: { authorization: 'Bearer invalid-token' } },
      {},
      (error) => {
        forwardedError = error;
      }
    );
    assert.equal(forwardedError.statusCode, 401);

    const originalFindById = User.findById;
    User.findById = async () => {
      throw new Error('database unavailable');
    };
    try {
      const token = jwt.sign({ id: new mongoose.Types.ObjectId().toString() }, secret);
      await assert.rejects(
        protect({ headers: { authorization: `Bearer ${token}` } }, {}, () => {}),
        /database unavailable/
      );
    } finally {
      User.findById = originalFindById;
    }
  } finally {
    if (previousSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = previousSecret;
    }
  }
});
