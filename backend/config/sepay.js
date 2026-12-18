const AppError = require('../utils/AppError');

function getWebhookSecret(env = process.env) {
  const secret = env.SEPAY_WEBHOOK_SECRET;
  if (typeof secret !== 'string' || secret.trim() === '') {
    throw new AppError(503, 'Webhook SePay chưa được cấu hình');
  }
  return secret;
}

function getQrConfiguration(env = process.env) {
  const bankAccount = env.SEPAY_BANK_ACCOUNT;
  const bankCode = env.SEPAY_BANK_CODE;
  const accountName = env.SEPAY_ACCOUNT_NAME;

  if (
    typeof bankAccount !== 'string' ||
    !/^[A-Za-z0-9]{1,19}$/.test(bankAccount.trim()) ||
    typeof bankCode !== 'string' ||
    !/^[A-Za-z0-9._-]{1,40}$/.test(bankCode.trim())
  ) {
    throw new AppError(503, 'Thông tin tài khoản nhận tiền chưa được cấu hình');
  }

  return {
    bankAccount: bankAccount.trim(),
    bankCode: bankCode.trim(),
    accountName:
      typeof accountName === 'string'
        ? accountName.trim().replace(/[^a-zA-Z0-9 ]/g, '').toUpperCase()
        : '',
  };
}

function createQrDetails(payment, env = process.env) {
  const configuration = getQrConfiguration(env);
  const amount = payment.expectedAmount - payment.paidAmount;
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new AppError(409, 'Khoản thanh toán không còn số dư cần thanh toán');
  }

  return {
    paymentId: String(payment._id),
    format: 'vietqr',
    installmentType: payment.installmentType,
    amount,
    paymentCode: payment.paymentCode,
    bankCode: configuration.bankCode,
    bankAccount: configuration.bankAccount,
    accountName: configuration.accountName || undefined,
    dueAt: payment.dueAt,
  };
}

module.exports = {
  createQrDetails,
  getQrConfiguration,
  getWebhookSecret,
};
