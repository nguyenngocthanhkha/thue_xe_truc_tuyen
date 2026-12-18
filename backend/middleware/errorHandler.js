const AppError = require('../utils/AppError');

function notFoundHandler(req, res, next) {
  next(new AppError(404, 'Không tìm thấy tài nguyên'));
}

function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  let statusCode = 500;
  let message = 'Lỗi máy chủ';

  if (err instanceof AppError) {
    statusCode = err.statusCode;
    message = err.message;
  } else if (err && err.code === 11000) {
    statusCode = 409;
    message = 'Dữ liệu đã tồn tại';
  } else if (
    err &&
    (err.name === 'ValidationError' ||
      err.name === 'CastError' ||
      err.type === 'entity.parse.failed')
  ) {
    statusCode = 400;
    message = 'Dữ liệu không hợp lệ';
  } else if (err && err.type === 'entity.too.large') {
    statusCode = 413;
    message = 'Nội dung yêu cầu quá lớn';
  } else if (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
    statusCode = err.status;
    message = 'Yêu cầu không hợp lệ';
  }

  if (statusCode >= 500) {
    const errorName = (err && err.name) || 'UnknownError';
    console.error(`Backend error: ${errorName} ${req.method} ${req.originalUrl}`);
  }

  return res.status(statusCode).json({ message });
}

module.exports = { notFoundHandler, errorHandler };
