# Web thi thử online — Host riêng (nền tảng chung)

Một trang web thi thử **tự host** dùng cho mọi lần thi:

- Giáo viên **tải file JSON của đề thi lên** trang quản lý → hệ thống tạo **link thi riêng** cho đề đó → copy link gửi học sinh qua Zalo.
- Học sinh mở link, làm bài (đồng hồ đếm ngược, hết giờ tự nộp), hệ thống **chấm điểm ngay ở máy chủ** và **tự lưu bài nộp về cho giáo viên** — học sinh không cần gửi lại gì.
- Đáp án chỉ lưu ở phía máy chủ, **không có trong trang thi**. Học sinh xem được đáp án **chỉ khi giáo viên mở** cho từng đề (xem mục “Mở đáp án cho học sinh” bên dưới) — tránh việc học sinh làm xong chụp đáp án gửi cho bạn khác đang thi.

Hệ thống đã nạp sẵn đề mẫu: **Hóa học 12, cuối kì 1, mã đề 101** (link thi: `/thi/hoa12-101`).

Web viết bằng **Node.js thuần** (chỉ dùng module có sẵn, không có thư viện ngoài) nên không cần `npm install` gì thêm, triển khai được lên Render / Railway / VPS.

---

## 1. Cách dùng hằng ngày (sau khi đã deploy)

### Giáo viên thêm một đề thi mới

1. Mở `https://<tên-web-của-bạn>/admin`, đăng nhập bằng mật khẩu quản lý.
2. Ở mục **“Thêm đề mới”**, chọn file đề rồi bấm **Tải đề lên**. Có hai dạng file được nhận:
   - File `.json` theo định dạng mẫu (file `mau-de-thi.json`, xem mục 2 bên dưới).
   - File Word `.docx` soạn theo **file mẫu `mau-de-thi.docx`** (có nút tải ngay trong trang quản lý): đáp án đúng được **tô đỏ hoặc gạch chân** — Phần I đánh dấu trên phương án đúng; **Phần II: mỗi ý chỉ ghi nội dung phát biểu, ý nào đúng thì đánh dấu ngay trên nội dung của ý đó, ý sai để nguyên không đánh dấu (không cần ghi chữ Đúng/Sai)**; Phần III ghi đáp án (bắt buộc là một số) ở dòng `Đáp án: ...`, có thể thêm dòng `Lời giải: ...` làm hướng dẫn giải. Câu nào ghi thiếu/sai quy ước, hệ thống báo lỗi nêu đích danh câu đó.
   - **Hình minh họa trong file Word được tự trích xuất:** thầy/cô cứ chèn hình trực tiếp trong Word, đặt hình ngay trong phần nội dung của câu hỏi (cùng dòng với chữ hoặc ở dòng riêng đều được) — khi tải lên, hệ thống tự gắn hình vào đúng câu đó (một câu có thể có nhiều hình; hình chèn ở phần hướng dẫn/thông tin đầu file sẽ bị bỏ qua). Giới hạn: mỗi hình tối đa **2 MB**, tổng hình của cả đề tối đa **15 MB**, chỉ nhận định dạng **png, jpg, jpeg, gif, webp** — vi phạm sẽ báo lỗi nêu đích danh câu. Hình được lưu trong kho dữ liệu của hệ thống và hiển thị cho học sinh tại địa chỉ `/img-upload/<id đề>/<tên file>`; khi xoá đề, hình của đề cũng bị xoá theo.
3. Tải lên thành công, vào mục **Danh sách đề**, bấm **Copy link** của đề đó (dạng `https://<tên-web>/thi/hoa12-101`) và gửi cho học sinh qua Zalo / nhóm lớp.
4. Khi không muốn học sinh vào làm nữa, bấm **Tắt đề**. Cần thì **Xoá đề** (bài nộp cũ vẫn giữ).

### Học sinh làm bài

1. Mở link giáo viên gửi → nhập **họ tên** và **lớp** → bấm **Bắt đầu làm bài** (lúc này đồng hồ mới chạy).
2. Làm bài: Phần I chọn 1 đáp án A–D; Phần II mỗi ý chọn Đúng/Sai; Phần III gõ đáp án số (gõ dấu phẩy `6,8` hay dấu chấm `6.8` đều được).
3. Bấm **Nộp bài** (hoặc hết giờ hệ thống tự nộp) → xem điểm từng phần và tổng điểm. Đáp án đúng chỉ hiện nếu giáo viên đã mở xem đáp án cho đề này (mục dưới).

### Mở đáp án cho học sinh (giáo viên cài cho từng đề)

Trong `/admin`, mỗi đề ở mục **Danh sách đề** có ô cài đặt **“Xem đáp án của học sinh”** với 3 lựa chọn, chọn xong bấm **Lưu cài đặt đáp án**:

- **Không cho xem đáp án** (mặc định): nộp bài xong học sinh chỉ thấy điểm, không thấy đáp án.
- **Cho xem ngay sau khi nộp**: vừa nộp xong học sinh thấy luôn đáp án đúng để đối chiếu.
- **Cho xem từ thời điểm…**: chọn ngày giờ mở đáp án (ví dụ sau khi cả lớp thi xong, hoặc 20h tối cùng ngày). Trước giờ đó học sinh chỉ thấy điểm và dòng thông báo giờ mở; tới giờ thì xem được.

Khi đáp án đã mở, học sinh vào lại link thi, nhập đúng **họ tên + lớp** đã dùng khi nộp bài, bấm **“Xem lại bài đã nộp”** ở màn hình bắt đầu → thấy từng câu mình đã chọn cạnh đáp án đúng, câu nào sai, kèm **hướng dẫn giải** nếu đề có ghi. (Hệ thống lấy bài nộp **mới nhất** khớp họ tên + lớp đó.)

Cài đặt này cũng đặt sẵn được ngay trong file JSON của đề bằng hai trường `showAnswers` (`"off"` / `"immediate"` / `"scheduled"`) và `answersReleaseAt` (thời điểm mở, dạng ISO — chỉ cần khi `scheduled`), và mỗi câu hỏi có thể thêm trường `explanation` (hướng dẫn giải) để hiện khi học sinh xem lại bài.

### Đảo đề (trộn thứ tự câu và đáp án)

Trong `/admin`, mỗi đề ở mục **Danh sách đề** có ô cài đặt **“Đảo đề”**: chọn **Đảo thứ tự câu và đáp án** rồi bấm **Lưu cài đặt đảo đề** để bật (mặc định là tắt — không đảo).

- Khi bật, **mỗi học sinh nhận một thứ tự khác nhau**: Phần I đảo thứ tự câu và thứ tự 4 phương án A–D trong mỗi câu; Phần II đảo thứ tự câu và thứ tự 4 ý trong mỗi câu; Phần III đảo thứ tự câu. Nhờ vậy các em ngồi cạnh nhau khó hỏi bài nhau. Số câu học sinh nhìn thấy là số theo thứ tự hiển thị của chính em đó.
- **Chấm điểm không thay đổi:** trang thi tự ánh xạ đáp án học sinh chọn về thứ tự gốc của đề trước khi gửi lên, nên điểm số, bài nộp lưu lại và phần xem lại bài vẫn đúng như khi không đảo. Giáo viên không cần làm gì thêm.
- Cài sẵn trong file JSON của đề bằng trường `shuffle` (`true` / `false`, không ghi thì coi như `false`).

### Tài khoản riêng cho từng giáo viên

Ngoài tài khoản **quản trị chính**, hệ thống cho phép cấp **mỗi giáo viên một tài khoản riêng**:

- **Quản trị chính** đăng nhập như trước: tên đăng nhập để trống hoặc `admin`, mật khẩu là `ADMIN_PASSWORD`. Tài khoản này quản lý được **mọi** đề và bài nộp, và là tài khoản duy nhất tạo/khoá/xoá được tài khoản giáo viên.
- **Tạo tài khoản:** vào `/admin` bằng tài khoản quản trị → mục **“👥 Tài khoản giáo viên”** → nhập tên đăng nhập (chữ thường, số, dấu `.`/`_`, 3–30 ký tự), họ tên hiển thị và mật khẩu (ít nhất 6 ký tự) → **Tạo tài khoản**. Gửi tên đăng nhập + mật khẩu đó cho giáo viên.
- **Giáo viên** đăng nhập bằng tài khoản của mình: chỉ thấy và quản lý được **đề do mình tải lên** cùng **bài nộp của các đề đó** (thêm đề, bật/tắt, xoá, cài đặt mở đáp án, xem bài nộp, xuất CSV). Đề và bài nộp của người khác không hiện ra.
- Quản trị có thể **Khoá** tài khoản (giáo viên không đăng nhập được nữa, phiên đang mở cũng mất hiệu lực), **Đặt lại mật khẩu**, hoặc **Xoá** tài khoản — khi xoá, các đề của giáo viên đó **chuyển về cho quản trị chính** và bài nộp vẫn giữ nguyên.
- Mật khẩu giáo viên chỉ lưu ở dạng băm (scrypt) trên máy chủ, không lưu mật khẩu gốc.
- **Học sinh không bị ảnh hưởng gì:** vẫn mở link thi, nhập họ tên + lớp và làm bài như cũ, không cần tài khoản.

### Giáo viên xem kết quả

1. Vào `/admin`, mục **Bài nộp của học sinh**: chọn đề ở ô lọc để xem riêng từng đề, bấm **Xem** để xem chi tiết một bài, **Xoá** để xoá bài nộp.
2. Bấm **Xuất CSV** để tải bảng điểm về mở bằng Excel (đang lọc đề nào thì xuất riêng đề đó).

### Cách chấm điểm (giống đề giấy)

- **Phần I:** mỗi câu đúng **0,25** điểm.
- **Phần II:** mỗi câu tính theo số ý đúng: 1 ý = **0,10**; 2 ý = **0,25**; 3 ý = **0,50**; 4 ý = **1,00** điểm.
- **Phần III:** mỗi câu đúng **0,25** điểm (chấp nhận cả dấu phẩy và dấu chấm thập phân).

---

## 2. Định dạng file JSON đề thi

Mỗi đề là **một file `.json`** có cấu trúc như file mẫu **`mau-de-thi.json`** nằm ngay trong thư mục này (đó chính là đề Hóa 12 mã 101). Các trường bắt buộc:

```json
{
  "id": "hoa12-101",
  "title": "Đề thi thử cuối kì 1 – Hóa học 12 – Mã đề 101",
  "subject": "Hóa học",
  "grade": "Lớp 12",
  "code": "101",
  "durationMinutes": 45,
  "header": {
    "so": "Sở GD&ĐT Đắk Lắk",
    "school": "Trường THPT Cư M'gar",
    "schoolYear": "Năm học 2026–2027",
    "note": "Cuối kì 1 – Chương 1–4, SGK Hóa học 12 Kết nối tri thức"
  },
  "part1": [
    { "question": "Nội dung câu hỏi…",
      "options": { "A": "…", "B": "…", "C": "…", "D": "…" },
      "answer": "A" }
  ],
  "part2": [
    { "question": "Nội dung câu hỏi…",
      "items": [
        { "label": "a", "text": "Ý a…", "answer": "Đ" },
        { "label": "b", "text": "Ý b…", "answer": "S" },
        { "label": "c", "text": "Ý c…", "answer": "Đ" },
        { "label": "d", "text": "Ý d…", "answer": "S" }
      ] }
  ],
  "part3": [
    { "question": "Nội dung câu hỏi…", "answer": 6.8 }
  ]
}
```

- `id`: slug ngắn, không dấu, không khoảng trắng (chữ thường, số, dấu `-`). Link thi sẽ là `/thi/<id>`.
- `part1`: mỗi câu có đủ 4 phương án A–D, `answer` là chữ cái đáp án đúng.
- `part2`: mỗi câu đúng 4 ý a–d, `answer` của mỗi ý là `"Đ"` (đúng) hoặc `"S"` (sai).
- `part3`: `answer` là một **số** (dùng dấu chấm thập phân trong file JSON, ví dụ `6.8`).
- Đáp án trong file JSON chỉ được máy chủ dùng để chấm, **không gửi xuống trang thi**.
- Không bắt buộc: `showAnswers` + `answersReleaseAt` — cài sẵn chế độ mở đáp án cho học sinh (xem mục “Mở đáp án cho học sinh” ở trên; không khai thì mặc định `"off"`).
- Không bắt buộc: mỗi câu hỏi (cả 3 phần) có thể thêm `explanation` — hướng dẫn giải, chỉ hiện khi học sinh xem lại bài sau khi đáp án đã mở.

**Thực tế làm đề mới rất đơn giản:** thầy/cô cứ gửi **file Word đề + file Excel đáp án** cho Muse như trước nay vẫn làm, nhờ Muse *“chuyển thành file JSON đúng mẫu mau-de-thi.json”*, nhận file JSON về rồi tải lên `/admin` là có link thi ngay.

---

## 3. Triển khai lên Render.com (gói miễn phí)

1. **Đưa mã nguồn lên GitHub** (cách Render hỗ trợ tốt nhất): tạo tài khoản tại [github.com](https://github.com), tạo một repository mới, tải toàn bộ thư mục dự án này lên (hoặc dùng GitHub Desktop / `git push`). *Cách khác:* một số dịch vụ như Railway cho kéo–thả thư mục trực tiếp; nếu không dùng GitHub, có thể deploy lên VPS theo mục 4.
2. Đăng ký tài khoản tại [render.com](https://render.com) (đăng nhập bằng GitHub cho tiện).
3. Vào **Dashboard → New → Web Service** → chọn repository vừa tạo → **Connect**.
4. Điền các thông số:
   - **Name:** tự đặt, ví dụ `thi-thu-cu-mgar` (tên này tạo thành địa chỉ `https://thi-thu-cu-mgar.onrender.com`).
   - **Runtime / Language:** Node.
   - **Build Command:** để trống hoặc `echo ok` (dự án không có thư viện ngoài, không cần build).
   - **Start Command:** `npm start` (tương đương `node server.js`).
   - **Instance Type:** Free.
5. Thêm **biến môi trường (Environment Variables)**: vào thẻ **Environment** → **Add Environment Variable**:
   - Key: `ADMIN_PASSWORD` — Value: mật khẩu quản lý tự đặt (ví dụ một mật khẩu riêng, đừng dùng `admin101`). Đây chính là mật khẩu đăng nhập trang `/admin`.
   - (Render tự cấp biến `PORT`, không cần đặt.)
6. Bấm **Create Web Service** và chờ deploy xong (vài phút). Mở địa chỉ `https://<tên>.onrender.com` để kiểm tra: trang chủ hiện đề mẫu Hóa 12 mã 101 là thành công.
7. Từ nay: giáo viên vào `https://<tên>.onrender.com/admin`; học sinh dùng link `https://<tên>.onrender.com/thi/<id-đề>`.

### Đổi mật khẩu quản lý

Đổi giá trị biến `ADMIN_PASSWORD` trong Render (thẻ **Environment**) rồi chờ service tự khởi động lại (hoặc bấm **Manual Deploy → Restart**). Nếu chạy ở máy nhà/VPS thì đặt biến môi trường trước khi chạy:

```bash
ADMIN_PASSWORD=mat-khau-moi node server.js
```

Nếu không đặt `ADMIN_PASSWORD`, mật khẩu mặc định là `admin101` — **chỉ dùng khi thử ở nhà, không dùng khi đã đưa lên mạng**.

### ⚠️ Lưu ý quan trọng về gói Render miễn phí

- Service miễn phí **sẽ “ngủ” sau khoảng 15 phút không có ai truy cập**; học sinh mở link lần đầu có thể phải chờ khoảng 30–60 giây cho web thức dậy. Nên báo trước cho học sinh, hoặc mở sẵn link trước giờ thi vài phút.
- Đĩa của gói miễn phí là **đĩa tạm (ephemeral)**: dữ liệu đề và bài nộp (lưu trong thư mục `data/`) **có thể bị mất khi service khởi động lại / deploy lại**. Vì vậy:
  - Sau mỗi buổi thi, vào `/admin` **Xuất CSV ngay** để giữ bảng điểm trong máy của giáo viên.
  - Giữ lại các file JSON đề đã tải lên để khi cần thì tải lên lại nhanh chóng.
- Nếu cần dùng lâu dài, ổn định và không mất dữ liệu: dùng gói trả phí của Render (có ổ đĩa persistent disk) hoặc thuê **VPS** (mục 4).

---

## 4. Chạy trên máy nhà / VPS

Yêu cầu: máy đã cài **Node.js từ bản 18 trở lên** (kiểm tra: `node --version`).

```bash
cd web-thi-thu-host-rieng
ADMIN_PASSWORD=dat-mat-khau-cua-ban npm start
# Web chạy tại http://localhost:3000  (trang quản lý: http://localhost:3000/admin)
```

Muốn đổi cổng: `PORT=8080 ADMIN_PASSWORD=... npm start`.

Trên VPS, nên chạy bằng `pm2` hoặc `systemd` để web tự chạy lại khi máy khởi động, và trỏ tên miền + HTTPS (ví dụ bằng Nginx/Caddy làm reverse proxy về cổng 3000).

---

## 5. Cấu trúc thư mục

```
web-thi-thu-host-rieng/
├── server.js            # Toàn bộ máy chủ (Node thuần, không thư viện ngoài)
├── package.json         # start: node server.js
├── mau-de-thi.json      # File JSON mẫu = đề Hóa 12 mã 101 (để xem/đối chiếu định dạng)
├── seed/exam-101.json   # Đề mẫu nạp sẵn khi chạy lần đầu
├── public/              # Trang học sinh + trang admin (không chứa đáp án)
└── data/                # Tự sinh khi chạy: exams.json (đề), submissions.json (bài nộp), users.json (tài khoản giáo viên)
```

Dữ liệu bài nộp nằm ở `data/submissions.json`, dữ liệu đề ở `data/exams.json`, tài khoản giáo viên ở `data/users.json` — sao lưu ba file này là sao lưu toàn bộ hệ thống.
