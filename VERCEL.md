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

## ⚠️ Hạn chế quan trọng của bản Vercel

Vercel là môi trường **serverless**: hệ thống file chỉ là **tạm thời (ephemeral)**.
Đề thi và bài nộp được lưu trong thư mục tạm của function, nên:

- Bài nộp của học sinh trên bản Vercel **có thể bị mất** bất cứ lúc nào function khởi
  động lại / nguội đi — **không đảm bảo lưu bền**.
- Đề mới tải lên qua `/admin` trên bản Vercel cũng chỉ tồn tại tạm thời; mỗi lần
  function khởi động lạnh, hệ thống quay về đề mẫu Hóa 12 mã 101 được nạp sẵn.

Vì vậy: **bản Vercel chủ yếu dùng làm giao diện công khai cho học sinh vào thi**
(nhanh, không "ngủ" như Render free). **Bản chính thức để nhận và giữ kết quả vẫn là
bản chạy máy chủ thường trên Render (gói có đĩa bền) hoặc VPS**, nơi dữ liệu lưu trong
thư mục `data/` không bị mất. Nếu dùng bản Vercel cho một buổi thi thật, hãy vào
`/admin` **xuất CSV ngay sau buổi thi** và không coi dữ liệu trên Vercel là bản lưu lâu dài.
