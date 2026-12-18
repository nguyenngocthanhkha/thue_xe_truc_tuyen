const express = require('express');
const mongoose = require('mongoose');
const {
  TRANSACTION_RECONCILIATION_STATUSES,
} = require('../config/constants');
const { protect, authorize } = require('../middleware/auth');
const Payment = require('../models/Payment');
const Transaction = require('../models/Transaction');
const AppError = require('../utils/AppError');

const router = express.Router();
const PAYMENT_STATUSES = [
  'pending',
  'partial',
  'paid',
  'expired',
  'failed',
  'abnormal',
  'cancelled',
  'refunded',
];
const INSTALLMENT_TYPES = ['deposit', 'remaining', 'refund'];

router.use(protect, authorize('admin'));

function pagination(query) {
  const page = Number(query.page || 1);
  const limit = Number(query.limit || 50);
  if (
    !Number.isInteger(page) ||
    page < 1 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    throw new AppError(400, 'Thông số phân trang không hợp lệ');
  }
  return { page, limit, skip: (page - 1) * limit };
}

function optionalEnum(value, allowed, fieldName) {
  if (value !== undefined && !allowed.includes(value)) {
    throw new AppError(400, `${fieldName} không hợp lệ`);
  }
}

router.get('/payments/revenue', async (req, res) => {
  const match = { status: 'paid' };
  if (req.query.from || req.query.to) {
    match.paidAt = {};
    if (req.query.from) {
      const from = new Date(req.query.from);
      if (Number.isNaN(from.getTime())) throw new AppError(400, 'Ngày bắt đầu không hợp lệ');
      match.paidAt.$gte = from;
    }
    if (req.query.to) {
      const to = new Date(req.query.to);
      if (Number.isNaN(to.getTime())) throw new AppError(400, 'Ngày kết thúc không hợp lệ');
      match.paidAt.$lte = to;
    }
  }

  const [summary = { totalAmount: 0, paymentCount: 0 }] = await Payment.aggregate([
    { $match: match },
    {
      $group: {
        _id: null,
        totalAmount: { $sum: '$paidAmount' },
        paymentCount: { $sum: 1 },
      },
    },
    { $project: { _id: 0, totalAmount: 1, paymentCount: 1 } },
  ]);
  return res.json({ revenue: summary });
});

router.get('/payments', async (req, res) => {
  optionalEnum(req.query.status, PAYMENT_STATUSES, 'status');
  optionalEnum(req.query.installmentType, INSTALLMENT_TYPES, 'installmentType');
  const { page, limit, skip } = pagination(req.query);
  const filter = {};
  if (req.query.status) filter.status = req.query.status;
  if (req.query.installmentType) filter.installmentType = req.query.installmentType;

  const [payments, total] = await Promise.all([
    Payment.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    Payment.countDocuments(filter),
  ]);
  return res.json({ payments, pagination: { page, limit, total } });
});

router.get('/transactions', async (req, res) => {
  optionalEnum(
    req.query.reconciliationStatus,
    TRANSACTION_RECONCILIATION_STATUSES,
    'reconciliationStatus'
  );
  const { page, limit, skip } = pagination(req.query);
  const filter = {};
  if (req.query.reconciliationStatus) {
    filter.reconciliationStatus = req.query.reconciliationStatus;
  }
  const [transactions, total] = await Promise.all([
    Transaction.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    Transaction.countDocuments(filter),
  ]);
  return res.json({ transactions, pagination: { page, limit, total } });
});

router.get('/transactions/:id', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    throw new AppError(400, 'Mã giao dịch không hợp lệ');
  }
  const transaction = await Transaction.findById(req.params.id);
  if (!transaction) throw new AppError(404, 'Không tìm thấy giao dịch');
  return res.json({ transaction });
});

router.patch('/transactions/:id/resolve', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    throw new AppError(400, 'Mã giao dịch không hợp lệ');
  }
  if (
    !req.body ||
    typeof req.body !== 'object' ||
    Array.isArray(req.body) ||
    Object.keys(req.body).some((key) => key !== 'processingNote') ||
    typeof req.body.processingNote !== 'string' ||
    !req.body.processingNote.trim() ||
    req.body.processingNote.length > 500
  ) {
    throw new AppError(400, 'Cần ghi chú đối soát dài tối đa 500 ký tự');
  }

  const transaction = await Transaction.findById(req.params.id);
  if (!transaction) throw new AppError(404, 'Không tìm thấy giao dịch');
  transaction.reconciliationStatus = 'resolved_by_admin';
  transaction.processingNote = req.body.processingNote.trim();
  transaction.resolvedBy = req.user._id;
  transaction.resolvedAt = new Date();
  await transaction.save();
  return res.json({ transaction });
});

module.exports = router;
