const crypto = require('node:crypto');
const AppError = require('./AppError');

const SIGNATURE_TIMESTAMP_TOLERANCE_SECONDS = 300;
const PAYMENT_CODE_PATTERN = /\bRCP-[A-F0-9]{16}\b/i;

function verifySePaySignature({ rawBody, signature, timestamp, secret, now = Date.now() }) {
  if (!Buffer.isBuffer(rawBody) || typeof secret !== 'string' || !secret) {
    return false;
  }
  if (typeof timestamp !== 'string' || !/^\d{1,12}$/.test(timestamp)) {
    return false;
  }

  const timestampSeconds = Number(timestamp);
  const nowSeconds = Math.floor(now / 1000);
  if (
    !Number.isSafeInteger(timestampSeconds) ||
    Math.abs(nowSeconds - timestampSeconds) > SIGNATURE_TIMESTAMP_TOLERANCE_SECONDS
  ) {
    return false;
  }

  const match = typeof signature === 'string' && /^sha256=([a-f0-9]{64})$/i.exec(signature);
  if (!match) {
    return false;
  }

  const signedBytes = Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), rawBody]);
  const expected = crypto.createHmac('sha256', secret).update(signedBytes).digest();
  const provided = Buffer.from(match[1], 'hex');
  return provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
}

function parseSePayTransactionDate(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppError(400, 'Thiếu thời gian giao dịch SePay');
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(
    value.trim()
  );
  if (!match) {
    throw new AppError(400, 'Thời gian giao dịch SePay không hợp lệ');
  }
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const validatedParts = new Date(localAsUtc);
  if (
    validatedParts.getUTCFullYear() !== year ||
    validatedParts.getUTCMonth() !== month - 1 ||
    validatedParts.getUTCDate() !== day ||
    validatedParts.getUTCHours() !== hour ||
    validatedParts.getUTCMinutes() !== minute ||
    validatedParts.getUTCSeconds() !== second
  ) {
    throw new AppError(400, 'Thời gian giao dịch SePay không hợp lệ');
  }
  return new Date(localAsUtc - 7 * 60 * 60 * 1000);
}

function normalizeSePayPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AppError(400, 'Payload SePay không hợp lệ');
  }

  const externalTransactionId =
    typeof payload.id === 'number' && Number.isSafeInteger(payload.id) && payload.id > 0
      ? String(payload.id)
      : typeof payload.id === 'string' && /^\d{1,100}$/.test(payload.id.trim())
        ? payload.id.trim()
        : '';
  const amount = Number(payload.transferAmount);
  const transferType = typeof payload.transferType === 'string'
    ? payload.transferType.trim().toLowerCase()
    : '';

  if (
    !externalTransactionId ||
    externalTransactionId.length > 100 ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !['in', 'out'].includes(transferType)
  ) {
    throw new AppError(400, 'Các trường giao dịch SePay bắt buộc không hợp lệ');
  }

  const code =
    typeof payload.code === 'string' && payload.code.trim()
      ? payload.code.trim().toUpperCase()
      : null;
  const content = typeof payload.content === 'string' ? payload.content.trim() : '';
  const extractedPaymentCode =
    code || (content.match(PAYMENT_CODE_PATTERN) || [])[0]?.toUpperCase() || null;

  return {
    externalTransactionId,
    gateway: typeof payload.gateway === 'string' ? payload.gateway.trim().slice(0, 100) : '',
    transactionDate: parseSePayTransactionDate(payload.transactionDate),
    accountNumber: typeof payload.accountNumber === 'string' ? payload.accountNumber.trim() : '',
    subAccount: typeof payload.subAccount === 'string' ? payload.subAccount.trim() : '',
    referenceCode:
      typeof payload.referenceCode === 'string'
        ? payload.referenceCode.trim().slice(0, 200)
        : '',
    code,
    content: content.slice(0, 1000),
    description:
      typeof payload.description === 'string' ? payload.description.trim().slice(0, 500) : '',
    transferType,
    amount,
    accumulated: Number.isSafeInteger(Number(payload.accumulated))
      ? Number(payload.accumulated)
      : undefined,
    extractedPaymentCode,
  };
}

function maskAccountNumber(value) {
  if (!value) {
    return undefined;
  }
  const digits = value.replace(/\s/g, '');
  return digits.length <= 4 ? '****' : `****${digits.slice(-4)}`;
}

module.exports = {
  SIGNATURE_TIMESTAMP_TOLERANCE_SECONDS,
  maskAccountNumber,
  normalizeSePayPayload,
  verifySePaySignature,
};
