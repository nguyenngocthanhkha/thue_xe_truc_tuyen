const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const AppError = require('../utils/AppError');

// Bắt buộc phải đăng nhập
exports.protect = async (req, res, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
  if (!token) {
    return next(new AppError(401, 'Bạn chưa đăng nhập'));
  }
  if (!process.env.JWT_SECRET) {
    return next(new Error('JWT_SECRET chưa được cấu hình'));
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    if (
      err.name === 'JsonWebTokenError' ||
      err.name === 'TokenExpiredError' ||
      err.name === 'NotBeforeError'
    ) {
      return next(new AppError(401, 'Token không hợp lệ hoặc đã hết hạn'));
    }
    return next(err);
  }

  if (
    !decoded ||
    typeof decoded !== 'object' ||
    typeof decoded.id !== 'string' ||
    !mongoose.isValidObjectId(decoded.id)
  ) {
    return next(new AppError(401, 'Token không hợp lệ hoặc đã hết hạn'));
  }

  const user = await User.findById(decoded.id);
  if (!user || !user.isActive) {
    return next(new AppError(401, 'Tài khoản không hợp lệ'));
  }

  req.user = user;
  return next();
};

// Giới hạn theo vai trò, ví dụ authorize('admin')
exports.authorize = (...roles) => (req, res, next) => {
  if (!req.user) {
    return next(new AppError(401, 'Bạn chưa đăng nhập'));
  }
  if (!roles.includes(req.user.role)) {
    return next(new AppError(403, 'Bạn không có quyền thực hiện thao tác này'));
  }
  return next();
};