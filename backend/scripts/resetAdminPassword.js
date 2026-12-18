require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { connectDB } = require('../config/db');
const User = require('../models/User');

const ADMIN_EMAIL = 'admin@recars.vn';
const ADMIN_ROLE = 'admin';
const BCRYPT_ROUNDS = 10;

class ResetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ResetError';
  }
}

function readHidden(prompt) {
  const input = process.stdin;
  const output = process.stdout;

  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    return Promise.reject(new ResetError('Cần chạy từ terminal tương tác để nhập mật khẩu ẩn.'));
  }

  return new Promise((resolve, reject) => {
    let password = '';
    let rawModeEnabled = false;
    let settled = false;
    let escapeState = 0;
    const decoder = new (require('node:string_decoder').StringDecoder)('utf8');

    const finish = (error) => {
      if (settled) {
        return;
      }
      settled = true;
      input.removeListener('data', onData);
      input.removeListener('error', onInputError);

      let restoreFailed = false;
      if (rawModeEnabled) {
        try {
          input.setRawMode(false);
        } catch {
          restoreFailed = true;
        }
        rawModeEnabled = false;
      }
      input.pause();
      output.write('\n');

      if (restoreFailed) {
        reject(new ResetError('Không thể khôi phục chế độ nhập terminal.'));
      } else if (error) {
        reject(error);
      } else {
        resolve(password);
      }
    };

    const onInputError = () => finish(new ResetError('Không thể đọc dữ liệu nhập.'));
    const onData = (chunk) => {
      for (const character of decoder.write(chunk)) {
        if (escapeState === 1) {
          escapeState = character === '[' || character === 'O' ? 2 : 0;
          continue;
        }
        if (escapeState === 2) {
          if (character >= '@' && character <= '~') {
            escapeState = 0;
          }
          continue;
        }
        if (character === '\u001b') {
          escapeState = 1;
          continue;
        }
        if (character === '\u0003') {
          finish(new ResetError('Đã hủy thao tác.'));
          return;
        }
        if (character === '\u0004') {
          finish(new ResetError('Đầu vào đã kết thúc.'));
          return;
        }
        if (character === '\r' || character === '\n') {
          finish();
          return;
        }
        if (character === '\u0008' || character === '\u007f') {
          password = Array.from(password).slice(0, -1).join('');
          continue;
        }
        if (!/[\u0000-\u001f\u007f]/u.test(character)) {
          password += character;
        }
      }
    };

    input.on('data', onData);
    input.once('error', onInputError);
    try {
      input.setRawMode(true);
      rawModeEnabled = true;
      input.resume();
      output.write(prompt);
    } catch {
      finish(new ResetError('Không thể bật chế độ nhập mật khẩu ẩn.'));
    }
  });
}

function safeErrorMessage(error) {
  if (error instanceof ResetError) {
    return error.message;
  }
  if (error && error.name === 'ConfigurationError') {
    return error.message;
  }
  if (error && error.name === 'ValidationError') {
    return 'Dữ liệu Admin không hợp lệ.';
  }
  if (error && error.code === 11000) {
    return 'Dữ liệu bị trùng với ràng buộc duy nhất.';
  }
  if (error && error.name === 'MongoServerSelectionError') {
    return 'Không thể kết nối MongoDB bằng cấu hình hiện tại.';
  }
  return 'Đã xảy ra lỗi; chi tiết được ẩn để tránh lộ thông tin nhạy cảm.';
}

async function resetAdminPassword() {
  try {
    const connection = await connectDB();
    const databaseName = connection.connection.db.databaseName;
    if (databaseName !== 'test') {
      throw new ResetError('Database hiện tại không phải database test; đã dừng trước khi truy vấn Admin.');
    }

    const admins = await User.find({ email: ADMIN_EMAIL, role: ADMIN_ROLE })
      .select('_id')
      .limit(2)
      .lean();

    if (admins.length === 0) {
      throw new ResetError('Không tìm thấy Admin có email và role đã yêu cầu.');
    }
    if (admins.length > 1) {
      throw new ResetError('Tìm thấy nhiều Admin phù hợp; không thay đổi dữ liệu.');
    }

    const password = await readHidden('Nhập mật khẩu mới: ');
    const confirmation = await readHidden('Nhập lại mật khẩu mới: ');
    if (password !== confirmation) {
      throw new ResetError('Hai lần nhập mật khẩu không khớp.');
    }
    if (password.length < 6) {
      throw new ResetError('Mật khẩu phải có ít nhất 6 ký tự.');
    }
    if (Buffer.byteLength(password, 'utf8') > 72) {
      throw new ResetError('Mật khẩu không được vượt quá 72 byte khi mã hóa bằng bcrypt.');
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const result = await User.updateOne(
      { _id: admins[0]._id, email: ADMIN_EMAIL, role: ADMIN_ROLE },
      { $set: { password: passwordHash } },
      { runValidators: true, timestamps: false }
    );

    if (result.matchedCount !== 1) {
      throw new ResetError('Admin không còn khớp điều kiện; không xác nhận được cập nhật.');
    }

    console.log('Đã cập nhật mật khẩu cho document Admin hiện có.');
  } catch (error) {
    console.error(`Không thể đặt lại mật khẩu Admin: ${safeErrorMessage(error)}`);
    process.exitCode = 1;
  } finally {
    try {
      await mongoose.disconnect();
    } catch {
      console.error('Không thể đóng kết nối MongoDB sạch sẽ.');
      process.exitCode = 1;
    }
  }
}

resetAdminPassword();
