require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const User = require('../models/User');

(async () => {
  try {
    const [email, password] = process.argv.slice(2);
    if (!email || !password) {
      console.log('Cách dùng: node scripts/createAdmin.js email "matkhau"');
      process.exit(1);
    }

    await mongoose.connect(process.env.MONGODB_URI);

    const existed = await User.findOne({ email: email.toLowerCase() });
    if (existed) {
      console.log('Email này đã tồn tại');
      process.exit(1);
    }

    await User.create({
      fullName: 'Admin',
      email,
      phone: '0000000000',
      password: await bcrypt.hash(password, 10),
      role: 'admin',
    });

    console.log('Đã tạo tài khoản admin');
    process.exit(0);
  } catch (err) {
    console.error('Lỗi:', err.message);
    process.exit(1);
  }
})();