# ReCars - Website cho thuê xe trực tuyến

Dự án xây dựng website quản lý và đặt thuê xe trực tuyến.

## Công nghệ
- Frontend: React
- Backend: Node.js, Express
- Database: MongoDB

## Backend
Backend dùng CommonJS. Khi chạy server, cần cấu hình `MONGODB_URI` và `JWT_SECRET`;
`PORT` là tùy chọn và mặc định là `5000`.

Chạy các lệnh sau trong thư mục `backend`:

```bash
npm test
npm run dev
```

### API Giai đoạn 2

Các API quản trị yêu cầu header `Authorization: Bearer <token>` của Admin.

| Method | Endpoint | Quyền |
|---|---|---|
| POST | `/api/auth/register` | Công khai, luôn tạo Customer |
| POST | `/api/auth/login` | Customer/Admin |
| GET, PATCH | `/api/auth/me` | Đã đăng nhập |
| PATCH | `/api/auth/change-password` | Đã đăng nhập |
| GET | `/api/cars`, `/api/cars/:id` | Công khai; chỉ xe đang cho thuê |
| GET, POST | `/api/admin/cars` | Admin |
| GET, PATCH, DELETE | `/api/admin/cars/:id` | Admin |
| PATCH | `/api/admin/cars/:id/status` | Admin |
| GET, POST | `/api/admin/drivers` | Admin |
| GET, PATCH | `/api/admin/drivers/:id` | Admin |
| PATCH | `/api/admin/drivers/:id/status` | Admin |
| POST | `/api/bookings` | Customer |
| GET | `/api/bookings`, `/api/bookings/:id` | Customer của mình; Admin xem tất cả |
| PATCH | `/api/bookings/:id/driver` | Admin |
| PATCH | `/api/admin/bookings/:id/ready-for-pickup` | Admin |
| POST | `/api/admin/bookings/:id/handover` | Admin |
| POST | `/api/admin/bookings/:id/return` | Admin |

`DELETE /api/admin/cars/:id` là vô hiệu hóa mềm: chuyển xe sang trạng thái `locked`, không xóa document.

Booking nhận `startDate` và `endDate` dạng `YYYY-MM-DD`; số ngày tính theo chênh lệch ngày lịch, tối thiểu 1 ngày. Ngày trả xe vẫn bị giữ lịch cả ngày. Đơn chờ cọc giữ xe 15 phút; thanh toán chỉ được xác nhận qua SePay IPN đã xác thực.

Admin chỉ có thể xác nhận `ready_for_pickup` sau khi booking thanh toán đủ 100% và, nếu có tài xế, tài xế được phân công còn hợp lệ. `POST /api/admin/bookings/:id/handover` xác nhận bàn giao thực tế và ghi nhận công-tơ-mét, nhiên liệu, tình trạng xe; việc thanh toán đủ không tự chuyển trạng thái bàn giao. `POST /api/admin/bookings/:id/return` ghi nhận nhận lại xe và chuyển booking sang `returned`. Các endpoint này không xử lý phạt, bồi thường hoặc hoàn tiền.

### API thanh toán Giai đoạn 4

SePay IPN là nguồn xác minh thanh toán. Trang quay lại thành công không xác nhận giao dịch. Webhook dùng HMAC-SHA256 trên raw JSON body và timestamp; endpoint cần được cấu hình công khai bằng HTTPS trong SePay. QR endpoints trả về dữ liệu tài khoản, số tiền và payment code để ứng dụng tạo QR cục bộ; không gửi thông tin tài khoản qua dịch vụ QR bên thứ ba. QR chưa phải xác nhận giao dịch. Phiếu xuất HTML là phiếu xác nhận thanh toán, không phải hóa đơn VAT.

| Method | Endpoint | Quyền |
|---|---|---|
| POST | `/api/payments/bookings/:bookingId/deposit/qr` | Customer sở hữu booking |
| GET | `/api/payments/bookings/:bookingId/remaining/qr` | Customer sở hữu booking |
| GET | `/api/payments` | Customer chỉ xem payment của mình; Admin xem tất cả |
| GET | `/api/payments/:paymentId/receipt` | Customer sở hữu khoản thanh toán hoặc Admin |
| GET | `/api/payments/:paymentId/receipt/download` | Customer sở hữu khoản thanh toán hoặc Admin |
| POST | `/api/webhooks/sepay` | SePay, xác thực HMAC-SHA256 |
| GET | `/api/admin/payments` | Admin |
| GET | `/api/admin/payments/revenue` | Admin |
| GET | `/api/admin/transactions` | Admin |
| GET | `/api/admin/transactions/:id` | Admin |
| PATCH | `/api/admin/transactions/:id/resolve` | Admin |

Cấu hình tên biến môi trường (không đưa giá trị vào source control): `SEPAY_WEBHOOK_SECRET`, `SEPAY_BANK_ACCOUNT`, `SEPAY_BANK_CODE`, và tùy chọn `SEPAY_ACCOUNT_NAME`. Chọn xác thực HMAC-SHA256 khi tạo webhook SePay. Source có test offline; chưa được xác minh bằng SePay Sandbox/live hoặc MongoDB Atlas. Frontend cần chuyển dữ liệu QR response thành mã QR cục bộ; tài khoản nhận cần do đơn vị vận hành cung cấp và đối soát chỉ hoàn tất sau IPN HMAC hợp lệ.

`GET /api/payments` hỗ trợ query `bookingId`, `bookingCode`, `status`, `installmentType` (`deposit`, `remaining` hoặc `balance`), `from`, `to`, `page` và `limit`. Ngày lọc áp dụng trên `paidAt`; response gồm payment, mã booking, giao dịch liên quan và trạng thái đối soát. Customer không thể chọn `userId`; tài khoản được suy ra từ token.
