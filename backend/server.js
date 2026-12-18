require('dotenv').config();
const { connectDB } = require('./config/db');
const { ConfigurationError, validateEnv } = require('./config/env');
const { createApp } = require('./app');
const { startBookingExpirationScheduler } = require('./services/bookingExpirationScheduler');

const app = createApp();

async function startServer() {
  const config = validateEnv();
  await connectDB(config.mongodbUri);
  startBookingExpirationScheduler();

  return app.listen(config.port, () => {
    console.log(`Server chạy ở cổng ${config.port}`);
  });
}

if (require.main === module) {
  startServer().catch((err) => {
    if (err instanceof ConfigurationError) {
      console.error(`Không thể khởi động ReCars API: ${err.message}`);
    } else {
      const errorName = (err && err.name) || 'UnknownError';
      console.error(`Không thể khởi động ReCars API: ${errorName}`);
    }
    process.exitCode = 1;
  });
}

module.exports = { app, startServer };