function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderPaymentReceipt(receipt) {
  const transactionIds = receipt.sepayTransactionIds.join(', ');
  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Phiếu xác nhận thanh toán ${escapeHtml(receipt.receiptNumber)}</title>
  <style>
    body { font: 16px Arial, sans-serif; max-width: 720px; margin: 40px auto; color: #222; }
    h1 { font-size: 24px; } dt { font-weight: bold; margin-top: 16px; }
    dd { margin: 4px 0 0; } .notice { margin-top: 32px; border-top: 1px solid #ccc; padding-top: 16px; }
    @media print { body { margin: 12mm; } }
  </style>
</head>
<body>
  <h1>Phiếu xác nhận thanh toán</h1>
  <dl>
    <dt>Mã phiếu</dt><dd>${escapeHtml(receipt.receiptNumber)}</dd>
    <dt>Mã Booking</dt><dd>${escapeHtml(receipt.bookingCode)}</dd>
    <dt>Khoản thanh toán</dt><dd>${escapeHtml(receipt.installmentType)}</dd>
    <dt>Số tiền (VND)</dt><dd>${escapeHtml(receipt.amount)}</dd>
    <dt>Thời gian thanh toán</dt><dd>${escapeHtml(receipt.paidAt)}</dd>
    <dt>Mã giao dịch SePay</dt><dd>${escapeHtml(transactionIds)}</dd>
  </dl>
  <p class="notice">${escapeHtml(receipt.note)}</p>
</body>
</html>`;
}

module.exports = { renderPaymentReceipt };
