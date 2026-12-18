const express = require('express');
const AppError = require('../utils/AppError');
const { getWebhookSecret } = require('../config/sepay');
const { processSepayTransaction } = require('../services/paymentService');
const { verifySePaySignature } = require('../utils/sepayIpn');

const router = express.Router();

router.post('/', async (req, res) => {
  if (!Buffer.isBuffer(req.body)) {
    throw new AppError(415, 'Webhook chỉ nhận JSON');
  }

  const secret = getWebhookSecret();
  const signature = req.get('x-sepay-signature');
  const timestamp = req.get('x-sepay-timestamp');
  if (!verifySePaySignature({ rawBody: req.body, signature, timestamp, secret })) {
    throw new AppError(401, 'Chữ ký webhook không hợp lệ hoặc đã hết hạn');
  }

  let payload;
  try {
    payload = JSON.parse(req.body.toString('utf8'));
  } catch {
    throw new AppError(400, 'Payload webhook không phải JSON hợp lệ');
  }

  const result = await processSepayTransaction(payload);
  return res.status(200).json({
    success: true,
    duplicate: result.duplicate,
    reconciliationStatus: result.transaction.reconciliationStatus,
  });
});

module.exports = router;
