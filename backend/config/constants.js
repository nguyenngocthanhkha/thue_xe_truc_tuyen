const ROLES = {
  CUSTOMER: 'customer',
  ADMIN: 'admin',
};

const VERIFICATION_STATUS = ['unverified', 'pending', 'verified', 'rejected'];

// Địa điểm nhận và trả xe cố định tại Đại học Quy Nhơn
const PICKUP_RETURN_LOCATION = 'Đại học Quy Nhơn';

// Tỷ lệ thanh toán và thời hạn nghiệp vụ đã chốt
const DEPOSIT_RATE = 0.4;
const REMAINING_RATE = 0.6;
const DEPOSIT_HOLD_MINUTES = 15;
const REMAINING_PAYMENT_DAYS = 2;

const SERVICE_TYPES = {
  SELF_DRIVE: 'self_drive',
  WITH_DRIVER: 'with_driver',
};

const CAR_TYPES = ['sedan', 'hatchback', 'suv', 'mpv', 'pickup', 'van', 'other'];
const TRANSMISSION_TYPES = ['manual', 'automatic'];
const FUEL_TYPES = ['petrol', 'diesel', 'electric', 'hybrid'];
const CAR_STATUSES = ['available', 'maintenance', 'locked', 'hidden'];

const DRIVER_LICENSE_CLASSES = ['B1', 'B2', 'C', 'D', 'E', 'F'];
const DRIVER_STATUSES = ['active', 'inactive', 'on_leave'];
const DRIVER_ASSIGNMENT_STATUSES = ['not_required', 'pending_auto', 'assigned', 'pending_admin'];

const BOOKING_STATUSES = [
  'pending_deposit',
  'deposited',
  'ready_for_pickup',
  'handed_over',
  'in_progress',
  'returned',
  'expired',
  'cancelled',
];

// Các trạng thái đang giữ lịch xe/tài xế (không tính expired, cancelled, returned)
const ACTIVE_BOOKING_STATUSES = [
  'pending_deposit',
  'deposited',
  'ready_for_pickup',
  'handed_over',
  'in_progress',
];

const BOOKING_PAYMENT_STATUSES = [
  'unpaid',
  'deposit_paid',
  'fully_paid',
  'overpaid_review',
  'partially_refunded',
  'refunded',
];

const PAYMENT_INSTALLMENT_TYPES = ['deposit', 'remaining', 'refund'];
const PAYMENT_METHODS = ['sepay_bank_transfer', 'cash'];
const PAYMENT_STATUSES = [
  'pending',
  'partial',
  'paid',
  'expired',
  'failed',
  'abnormal',
  'cancelled',
  'refunded',
];

const TRANSACTION_RECONCILIATION_STATUSES = [
  'pending',
  'matched',
  'duplicate',
  'amount_mismatch',
  'overpayment_blocked',
  'unmatched_code',
  'late_after_expiry',
  'late_after_due',
  'ignored',
  'resolved_by_admin',
];

const ADMIN_ATTENTION_REASONS = [
  'none',
  'no_driver_available',
  'remaining_overdue',
  'late_ipn',
  'payment_mismatch',
  'other',
];

const REVIEW_STATUSES = ['visible', 'hidden'];

const NOTIFICATION_TYPES = [
  'booking_created',
  'booking_expired',
  'booking_cancelled',
  'deposit_paid',
  'remaining_paid',
  'driver_assigned',
  'driver_needed',
  'handover_confirmed',
  'car_returned',
  'payment_abnormal',
  'review_posted',
  'system',
];

module.exports = {
  ROLES,
  VERIFICATION_STATUS,
  PICKUP_RETURN_LOCATION,
  DEPOSIT_RATE,
  REMAINING_RATE,
  DEPOSIT_HOLD_MINUTES,
  REMAINING_PAYMENT_DAYS,
  SERVICE_TYPES,
  CAR_TYPES,
  TRANSMISSION_TYPES,
  FUEL_TYPES,
  CAR_STATUSES,
  DRIVER_LICENSE_CLASSES,
  DRIVER_STATUSES,
  DRIVER_ASSIGNMENT_STATUSES,
  BOOKING_STATUSES,
  ACTIVE_BOOKING_STATUSES,
  BOOKING_PAYMENT_STATUSES,
  PAYMENT_INSTALLMENT_TYPES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  TRANSACTION_RECONCILIATION_STATUSES,
  ADMIN_ATTENTION_REASONS,
  REVIEW_STATUSES,
  NOTIFICATION_TYPES,
};
