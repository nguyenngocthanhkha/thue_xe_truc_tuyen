const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { protect } = require('../middleware/auth');
const AppError = require('../utils/AppError');

const router = express.Router();
const PROFILE_FIELDS = ['fullName', 'phone', 'address', 'avatar'];

const signToken = (user) =>
  jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '7d' });

const publicUser = (user) => ({
  id: user._id,
  fullName: user.fullName,
  email: user.email,
  phone: user.phone,
  address: user.address,
  avatar: user.avatar,
  role: user.role,
  verificationStatus: user.verificationStatus,
});

function getBody(req, allowedFields, { requireFields = [] } = {}) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'Nội dung yêu cầu phải là một JSON object');
  }

  const keys = Object.keys(body);
  const unsupported = keys.filter((key) => !allowedFields.includes(key));
  if (unsupported.length > 0) {
    throw new AppError(400, 'Yêu cầu chứa trường không được phép cập nhật');
  }
  if (requireFields.some((field) => !Object.prototype.hasOwnProperty.call(body, field))) {
    throw new AppError(400, 'Thiếu trường bắt buộc');
  }

  return body;
}

// Đăng ký: luôn tạo tài khoản khách hàng
router.post('/register', async (req, res) => {
  const { fullName, email, phone, password } = req.body || {};

  if (
    typeof fullName !== 'string' ||
    typeof email !== 'string' ||
    typeof phone !== 'string' ||
    typeof password !== 'string' ||
    !fullName.trim() ||
    !email.trim() ||
    !phone.trim() ||
    !password
  ) {
    return res.status(400).json({ message: 'Vui lòng nhập đầy đủ thông tin hợp lệ' });
  }
  if (password.length < 6) {
    return res.status(400).json({ message: 'Mật khẩu tối thiểu 6 ký tự' });
  }
  if (Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ message: 'Mật khẩu không được vượt quá 72 byte' });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const existed = await User.findOne({ email: normalizedEmail });
  if (existed) {
    return res.status(409).json({ message: 'Email đã được đăng ký' });
  }

  const hashed = await bcrypt.hash(password, 10);
  const user = await User.create({ fullName, email: normalizedEmail, phone, password: hashed });

  return res.status(201).json({ token: signToken(user), user: publicUser(user) });
});

// Đăng nhập
router.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (
    typeof email !== 'string' ||
    typeof password !== 'string' ||
    !email.trim() ||
    !password
  ) {
    return res.status(400).json({ message: 'Vui lòng nhập email và mật khẩu hợp lệ' });
  }

  const user = await User.findOne({ email: email.trim().toLowerCase() }).select('+password');
  const ok = user && (await bcrypt.compare(password, user.password));
  if (!ok) {
    return res.status(401).json({ message: 'Email hoặc mật khẩu không đúng' });
  }
  if (!user.isActive) {
    return res.status(403).json({ message: 'Tài khoản đã bị khóa' });
  }

  return res.json({ token: signToken(user), user: publicUser(user) });
});

// Lấy thông tin tài khoản đang đăng nhập
router.get('/me', protect, (req, res) => {
  return res.json({ user: publicUser(req.user) });
});

router.patch('/me', protect, async (req, res) => {
  const body = getBody(req, PROFILE_FIELDS);
  if (Object.keys(body).length === 0) {
    throw new AppError(400, 'Không có thông tin nào để cập nhật');
  }

  for (const [field, value] of Object.entries(body)) {
    if (typeof value !== 'string') {
      throw new AppError(400, 'Thông tin cá nhân phải có định dạng chuỗi');
    }
    req.user[field] = value;
  }

  await req.user.save({ validateModifiedOnly: true });
  return res.json({ user: publicUser(req.user) });
});

router.patch('/change-password', protect, async (req, res) => {
  const body = getBody(req, ['currentPassword', 'newPassword'], {
    requireFields: ['currentPassword', 'newPassword'],
  });
  if (
    typeof body.currentPassword !== 'string' ||
    typeof body.newPassword !== 'string' ||
    !body.currentPassword
  ) {
    throw new AppError(400, 'Mật khẩu hiện tại và mật khẩu mới là bắt buộc');
  }
  if (body.newPassword.length < 6) {
    throw new AppError(400, 'Mật khẩu mới tối thiểu 6 ký tự');
  }
  if (Buffer.byteLength(body.newPassword, 'utf8') > 72) {
    throw new AppError(400, 'Mật khẩu mới không được vượt quá 72 byte');
  }

  const user = await User.findById(req.user._id).select('+password');
  if (!user || !(await bcrypt.compare(body.currentPassword, user.password))) {
    throw new AppError(401, 'Mật khẩu hiện tại không đúng');
  }
  if (body.currentPassword === body.newPassword) {
    throw new AppError(400, 'Mật khẩu mới phải khác mật khẩu hiện tại');
  }

  user.password = await bcrypt.hash(body.newPassword, 10);
  await user.save();
  return res.json({ message: 'Đổi mật khẩu thành công' });
});

module.exports = router;