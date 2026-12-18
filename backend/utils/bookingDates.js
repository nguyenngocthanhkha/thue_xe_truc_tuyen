const AppError = require('./AppError');

const DAY_MS = 24 * 60 * 60 * 1000;
const BUSINESS_TIME_ZONE = 'Asia/Ho_Chi_Minh';

function parseCalendarDate(value, fieldName) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new AppError(400, `${fieldName} phải theo định dạng YYYY-MM-DD`);
  }

  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new AppError(400, `${fieldName} không hợp lệ`);
  }
  return date;
}

function businessCalendarDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function parseRentalDates(startDateValue, endDateValue, now = new Date()) {
  const startDate = parseCalendarDate(startDateValue, 'Ngày nhận xe');
  const endDate = parseCalendarDate(endDateValue, 'Ngày trả xe');

  if (startDate < parseCalendarDate(businessCalendarDate(now), 'Ngày hiện tại')) {
    throw new AppError(400, 'Ngày nhận xe không được ở trong quá khứ');
  }
  if (endDate < startDate) {
    throw new AppError(400, 'Ngày trả xe không được trước ngày nhận xe');
  }

  const calendarDayDifference = (endDate.getTime() - startDate.getTime()) / DAY_MS;
  return {
    startDate,
    endDate,
    totalDays: Math.max(1, calendarDayDifference),
  };
}

module.exports = {
  DAY_MS,
  parseCalendarDate,
  parseRentalDates,
};
