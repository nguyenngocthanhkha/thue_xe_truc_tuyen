const mongoose = require('mongoose');

/**
 * Kết nối MongoDB Atlas bằng MONGODB_URI hiện có, giữ nguyên database cấu hình.
 */
async function connectDB(uri = process.env.MONGODB_URI) {
  if (!uri) {
    throw new Error('Thiếu biến môi trường MONGODB_URI');
  }

  const conn = await mongoose.connect(uri, { autoIndex: false });
  const dbName = conn.connection.db.databaseName;
  const host = conn.connection.host;
  console.log(`Đã kết nối MongoDB (host: ${host}, database: ${dbName})`);
  return conn;
}

/**
 * Thực thi thao tác trong MongoDB transaction để bảo đảm tính toàn vẹn dữ liệu.
 */
async function withTransaction(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

module.exports = {
  connectDB,
  withTransaction,
};
