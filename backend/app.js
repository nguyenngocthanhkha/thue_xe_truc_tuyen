const express = require('express');
const cors = require('cors');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

function createApp() {
  const app = express();
  app.use(cors());
  app.use(
    '/api/webhooks/sepay',
    express.raw({ type: 'application/json', limit: '32kb' }),
    require('./routes/sepayWebhook')
  );
  app.use(express.json());
  app.use('/api/auth', require('./routes/auth'));
  const bookingRoutes = require('./routes/bookings');
  app.use('/api/bookings', bookingRoutes);
  app.use('/api/admin/bookings', bookingRoutes.adminRouter);
  app.use('/api/payments', require('./routes/payments'));
  app.use('/api/admin', require('./routes/adminPayments'));

  const carRoutes = require('./routes/cars');
  app.use('/api/cars', carRoutes.publicRouter);
  app.use('/api/admin/cars', carRoutes.adminRouter);
  app.use('/api/admin/drivers', require('./routes/drivers'));

  app.get('/', (req, res) => {
    res.json({ message: 'ReCars API đang chạy' });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
