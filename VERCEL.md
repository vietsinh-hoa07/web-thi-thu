# Đưa web thi thử lên Vercel

Ngoài cách chạy máy chủ thường (Render / VPS, xem `README.md`), dự án này cũng chạy được
trên **Vercel** dạng serverless nhờ các file:

- `api/index.js` — điểm vào serverless, dùng lại toàn bộ handler trong `server.js`.
- `vercel.json` — chuyển mọi đường dẫn (`/`, `/thi/<mã-đề>`, `/admin`, `/api/...`) về
  `api/index.js` xử lý, giống hệt khi chạy `node server.js`.

## Cách deploy

1. Vào [vercel.com](https://vercel.com), đăng nhập / đăng ký **bằng tài khoản GitHub**
   (chính tài khoản chứa repo `web-thi-thu`).
2. Bấm **Add New → Project** → chọn repo **`web-thi-thu`** → **Import**.
3. Ở màn hình cấu hình:
   - **Framework Preset:** chọn **Other** (dự án không dùng framework, không cần build).
   - **Build Command:** để trống. **Root Directory:** để mặc định (thư mục gốc repo).
   - **Environment Variables:** thêm biến
     - Key: `ADMIN_PASSWORD` — Value: mật khẩu trang quản lý `/admin` do thầy tự đặt
       (đừng để mặc định `admin101` khi đã đưa lên mạng).
4. Bấm **Deploy** và chờ Vercel chạy xong. Vercel cấp một địa chỉ dạng
   `https://<tên-dự-án>.vercel.app`.
5. Từ địa chỉ đó:
   - Học sinh vào link từng đề: `https://<tên-dự-án>.vercel.app/thi/hoa12-101`
   - Giáo viên quản lý tại: `https://<tên-dự-án>.vercel.app/admin`

Mỗi lần đẩy code mới lên GitHub, Vercel tự deploy lại bản mới.

## Lưu trữ bền trên Vercel bằng Upstash Redis (nên làm)

Vercel là môi trường **serverless**: hệ thống file chỉ là **tạm thời (ephemeral)**,
mỗi function instance có thư mục tạm riêng và bị xoá khi function nguội. Nếu chỉ
lưu vào file như bản máy chủ thường thì bài nộp của học sinh trên Vercel **sẽ lúc
thấy lúc không và có thể mất hẳn**.

Cách khắc phục: gắn thêm một cơ sở dữ liệu **Upstash Redis** (có gói **miễn phí**)
để đề thi và bài nộp lưu ở đó thay vì lưu file. Code đã hỗ trợ sẵn: khi project có
đủ hai biến môi trường `UPSTASH_REDIS_REST_URL` và `UPSTASH_REDIS_REST_TOKEN`,
server tự chuyển sang lưu vào Redis (key `web-thi-thu:exams` cho danh sách đề và
`web-thi-thu:submissions` cho bài nộp); không có hai biến này thì vẫn lưu file như cũ.

Các bước làm (chỉ làm một lần):

1. Vào [vercel.com](https://vercel.com) → mở project **`thi-thu-cu-mgar`**.
2. Vào tab **Storage** → **Create Database** (hoặc **Marketplace** → tìm
   **Upstash Redis**) → tạo một database Redis mới, chọn gói **Free**, đặt tên tuỳ ý
   (ví dụ `web-thi-thu-db`), chọn region gần Việt Nam nếu có (Singapore).
3. Khi được hỏi kết nối database với project nào, chọn **`thi-thu-cu-mgar`** và
   **Connect**. Vercel sẽ **tự thêm** hai biến môi trường
   `UPSTASH_REDIS_REST_URL` và `UPSTASH_REDIS_REST_TOKEN` vào project — không cần
   copy/dán thủ công gì cả.
4. Vào tab **Deployments** → bấm dấu **⋯** ở deployment mới nhất → **Redeploy**
   (biến môi trường mới chỉ có hiệu lực sau khi deploy lại).
5. Kiểm tra: mở trang web, vào `/thi/hoa12-101` nộp thử một bài, rồi vào `/admin`
   xem — bài nộp phải hiện trong danh sách và **vẫn còn đó** ở các lần mở sau.
   Lần chạy đầu tiên với Redis trống, hệ thống tự nạp sẵn đề mẫu Hóa 12 mã 101
   như khi chạy local.

Sau khi gắn Upstash Redis, bản Vercel lưu bài nộp **bền**: học sinh nộp bài xong
là bài nằm trong Redis, giáo viên xem lại / xuất CSV lúc nào cũng được, không còn
phụ thuộc vào function instance nào xử lý. Gói Free của Upstash (giới hạn số lệnh
và dung lượng) thừa đủ cho quy mô một trường học; vẫn nên xuất CSV lưu về máy sau
mỗi đợt thi quan trọng để có bản sao lưu riêng.

> Nếu **chưa** gắn Upstash Redis: bản Vercel vẫn chạy và nhận bài trong phiên,
> nhưng dữ liệu chỉ nằm ở thư mục tạm — **không dùng cho buổi thi thật**.
