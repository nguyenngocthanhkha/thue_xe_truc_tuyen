const { expirePendingBookings } = require('./bookingService');
const { expireOverdueRemainingPayments } = require('./paymentService');

const EXPIRATION_CHECK_INTERVAL_MS = 10 * 1000;

function startBookingExpirationScheduler() {
  let running = false;
  const timer = setInterval(async () => {
    if (running) {
      return;
    }
    running = true;
    try {
      await expirePendingBookings();
      await expireOverdueRemainingPayments();
    } catch (error) {
      const errorName = (error && error.name) || 'UnknownError';
      console.error(`Booking expiration job failed: ${errorName}`);
    } finally {
      running = false;
    }
  }, EXPIRATION_CHECK_INTERVAL_MS);

  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { startBookingExpirationScheduler };
