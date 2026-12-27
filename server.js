'use strict';
/*
 * Nền tảng thi thử online — host riêng.
 * Chỉ dùng module có sẵn của Node.js (http, fs, path, crypto), không cần npm install.
 * - Trang chủ /            : danh sách đề đang mở
 * - Trang thi /thi/<examId>: học sinh làm bài, nộp -> chấm ở server, lưu bài nộp
 * - Bản in   /print/<examId>: trang in đề giấy (chỉ câu hỏi, không đáp án)
 *                            để học sinh tải về in ra làm lại
 * - Quản lý  /admin        : đăng nhập mật khẩu, thêm đề (tải file JSON hoặc file
 *                            Word .docx theo mẫu), bật/tắt, xoá đề, xem bài nộp
 *                            theo từng đề, xuất CSV. File Word mẫu: /mau-de-thi.docx
 * Dữ liệu (đề + bài nộp) lưu ở file JSON trong data/ khi chạy máy chủ thường,
 * hoặc ở Upstash Redis khi có biến môi trường UPSTASH_REDIS_REST_URL +
 * UPSTASH_REDIS_REST_TOKEN (bản Vercel — xem VERCEL.md).
 * Đáp án chỉ nằm ở server, KHÔNG bao giờ gửi xuống trang thi. Sau khi nộp bài,
 * học sinh chỉ xem được đáp án khi giáo viên MỞ xem đáp án cho đề đó
 * (trường showAnswers của đề: "off" = không cho xem, "immediate" = xem ngay
 * sau khi nộp, "scheduled" = xem từ thời điểm answersReleaseAt). Học sinh xem
 * lại bài đã nộp (đáp án + hướng dẫn giải nếu có) qua POST /api/review.
 * Mỗi đề còn có trường shuffle (true/false, mặc định false): khi bật, trang
 * thi tự đảo thứ tự câu/ý/phương án cho từng học sinh để các em không hỏi
 * nhau; trang thi tự ánh xạ đáp án về thứ tự gốc trước khi nộp nên việc chấm
 * điểm ở server không thay đổi.
 * Câu hỏi có thể kèm hình minh họa: đề JSON dùng trường image ("/img/..." —
 * file tĩnh trong public/img) hoặc images (mảng). Riêng đề tải lên bằng file
 * Word: hình chèn trong file Word được tự trích ra, lưu vào kho dữ liệu
 * (key "web-thi-thu:exam-images" ở Redis, hoặc file exam-images.json) và
 * phục vụ tại /img-upload/<examId>/<tên file>; câu hỏi tham chiếu qua
 * trường images dạng "/img-upload/...". Xoá đề thì hình của đề cũng bị xoá.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin101';
// ---------- AI duyệt đề (Google Gemini) ----------
// Tính năng "Duyệt bằng AI" CHỈ bật khi có khoá GEMINI_API_KEY trong biến môi
// trường; không có khoá thì toàn bộ API/UI của tính năng ẩn đi và hành vi của
// hệ thống giữ nguyên như trước. GEMINI_MODEL / GEMINI_API_BASE có giá trị mặc
// định, chỉ đổi khi cần (API_BASE để kiểm thử bằng máy chủ giả lập).
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
// Model dự phòng khi model chính trả 404: từ 18/9/2026 Google chỉ phục vụ
// dòng 2.5 cho dự án đã từng dùng, khoá/dự án mới gọi sẽ bị 404 NOT_FOUND.
const GEMINI_FALLBACK_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.6-flash'];
const GEMINI_API_BASE = (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
// ---------- AI duyệt đề (API tương thích OpenAI — mặc định Groq) ----------
// Khi có AI_API_KEY thì nút duyệt gọi API tương thích OpenAI tại AI_API_BASE,
// mặc định Groq với model openai/gpt-oss-120b (anh Sinh chốt 1/12/2026 sau khi
// GitHub Models bị GitHub đóng cửa ngày 30/7/2026 — endpoint cũ chỉ còn trả
// chữ "OK", bản GPT-4.1 cài tối 30/11/2026 không chạy được lượt nào). Chưa có
// AI_API_KEY thì tự quay về Gemini như trước; không có khoá nào thì tính năng
// ẩn hẳn. Đổi nhà cung cấp tương thích OpenAI khác chỉ cần đổi 3 biến môi
// trường AI_API_KEY / AI_API_BASE / AI_MODEL, không sửa code.
const AI_API_KEY = process.env.AI_API_KEY || '';
const AI_API_BASE = (process.env.AI_API_BASE || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
const AI_MODEL = process.env.AI_MODEL || 'openai/gpt-oss-120b';
const AI_FALLBACK_MODELS = (process.env.AI_FALLBACK_MODELS || 'openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b')
  .split(',').map((s) => s.trim()).filter(Boolean);
const AI_PROVIDER = AI_API_KEY
  ? (AI_API_BASE.includes('groq.com') ? 'groq' : 'openai-compatible')
  : (GEMINI_API_KEY ? 'gemini' : null);
const AI_ACTIVE_MODEL = AI_API_KEY ? AI_MODEL : GEMINI_MODEL;
const AI_CONFIGURED = Boolean(AI_API_KEY || GEMINI_API_KEY);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
// Thư mục dữ liệu: mặc định là data/ trong thư mục dự án (Render/VPS/máy nhà — dữ liệu bền).
// Trên Vercel (serverless) hệ thống file của dự án chỉ đọc và là tạm thời, nên khi có biến
// môi trường VERCEL, hoặc khi data/ không ghi được, thì chuyển sang thư mục tạm của hệ điều
// hành (vẫn chạy và nhận bài nộp được trong phiên, nhưng dữ liệu có thể mất khi function nguội).
// Có thể chỉ định rõ bằng biến môi trường DATA_DIR.
function resolveDataDir() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  if (process.env.VERCEL) return path.join(os.tmpdir(), 'web-thi-thu-data');
  const local = path.join(ROOT, 'data');
  try {
    fs.mkdirSync(local, { recursive: true });
    fs.accessSync(local, fs.constants.W_OK);
    return local;
  } catch {
    return path.join(os.tmpdir(), 'web-thi-thu-data');
  }
}
const DATA_DIR = resolveDataDir();
const EXAMS_FILE = path.join(DATA_DIR, 'exams.json');
const SUBS_FILE = path.join(DATA_DIR, 'submissions.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const IMAGES_FILE = path.join(DATA_DIR, 'exam-images.json');
const SEED_FILE = path.join(ROOT, 'seed', 'exam-101.json');

// ---------- Lưu trữ dữ liệu: 2 backend ----------
// 1) Upstash Redis (qua REST API) — khi có ĐỦ cả hai biến môi trường
//    UPSTASH_REDIS_REST_URL và UPSTASH_REDIS_REST_TOKEN (hoặc cặp tương đương
//    KV_REST_API_URL và KV_REST_API_TOKEN do integration Upstash trên Vercel tạo). Dữ liệu nằm ngoài
//    function nên BỀN trên Vercel (không mất khi function nguội / đổi instance).
//    Toàn bộ mảng đề nằm ở key "web-thi-thu:exams"; bài nộp nằm trong hash
//    "web-thi-thu:subs", mỗi bài một field theo id (xem chú thích ở hằng số
//    REDIS_SUBS_HASH_KEY bên dưới — key cũ "web-thi-thu:submissions" chỉ còn
//    là bản sao lưu của cơ chế lưu cũ).
// 2) File JSON trong DATA_DIR — khi không có hai biến trên (chạy local / Render /
//    VPS như trước giờ, hành vi không đổi).
const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').replace(/\/+$/, '');
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const USE_REDIS = Boolean(UPSTASH_URL && UPSTASH_TOKEN);
const REDIS_EXAMS_KEY = 'web-thi-thu:exams';
const REDIS_SUBS_KEY = 'web-thi-thu:submissions';
const REDIS_USERS_KEY = 'web-thi-thu:users';
const REDIS_IMAGES_KEY = 'web-thi-thu:exam-images';
// Bài nộp trên Redis KHÔNG còn lưu chung một mảng JSON ở REDIS_SUBS_KEY nữa
// (đọc–ghi cả mảng khiến hai lượt nộp cùng một tích tắc có thể ghi đè nhau).
// Mỗi bài nộp là MỘT field trong hash REDIS_SUBS_HASH_KEY (field = id của bài
// nộp, value = JSON của bài nộp): thêm bài = HSET đúng một field (nguyên tử),
// xoá = HDEL đúng field đó, liệt kê = HGETALL. Key cũ REDIS_SUBS_KEY chỉ còn
// là bản sao lưu: lần đọc đầu tiên theo cơ chế mới, nếu hash đang trống mà key
// cũ có dữ liệu thì tự nhập sang hash (xem migrateLegacySubs) rồi đánh dấu
// bằng REDIS_SUBS_MIGRATED_KEY để không nhập lại (và không "hồi sinh" bài đã
// xoá). Bản file (data/submissions.json) vẫn giữ nguyên dạng mảng; việc ghi
// file đã nguyên tử sẵn nhờ writeJSON (ghi file tạm rồi đổi tên).
const REDIS_SUBS_HASH_KEY = 'web-thi-thu:subs';
const REDIS_SUBS_MIGRATED_KEY = 'web-thi-thu:subs-migrated';

// Gọi một lệnh Redis qua REST API của Upstash (POST body là mảng JSON của lệnh,
// ví dụ ["GET","key"] hoặc ["SET","key","value"]). Chỉ dùng fetch có sẵn của
// Node >= 18 — vẫn không cần thêm thư viện nào.
async function redisCmd(...args) {
  return redisCmdRaw(args, false);
}
// Biến thể đọc nhị phân an toàn: header "Upstash-Encoding: base64" khiến
// Upstash trả mọi chuỗi trong result dưới dạng base64 của đúng các byte gốc
// (không có header này, byte không hợp lệ UTF-8 — ví dụ khúc GETRANGE cắt
// giữa một ký tự tiếng Việt đa byte — sẽ bị thay bằng ký tự � và mất dữ
// liệu). Chỉ dùng cho sao lưu đọc theo khúc; nơi gọi tự giải base64 về Buffer.
async function redisCmdB64(...args) {
  return redisCmdRaw(args, true);
}
async function redisCmdRaw(args, base64) {
  const headers = { Authorization: `Bearer ${UPSTASH_TOKEN}`, 'Content-Type': 'application/json' };
  if (base64) headers['Upstash-Encoding'] = 'base64';
  const res = await fetch(UPSTASH_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`Upstash Redis trả HTTP ${res.status}`);
  const data = await res.json();
  if (data && data.error) throw new Error(`Upstash Redis: ${data.error}`);
  return data ? data.result : null;
}
const redisGetRaw = (key) => redisCmd('GET', key);
const redisSetJSON = (key, data) => redisCmd('SET', key, JSON.stringify(data));
async function redisGetJSON(key, fallback) {
  const raw = await redisGetRaw(key);
  if (raw === null || raw === undefined) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}
// --- Lệnh hash (dùng cho kho bài nộp) — cùng phong cách với các helper trên:
// HSET ghi đúng một field (nguyên tử ở phía Redis), HGETALL đọc toàn bộ hash
// (REST của Upstash trả mảng phẳng [field1, value1, field2, value2, ...]),
// HDEL xoá một hoặc nhiều field trong một lệnh.
const redisHSetJSON = (key, field, data) => redisCmd('HSET', key, field, JSON.stringify(data));
const redisHDel = (key, fields) => (fields.length ? redisCmd('HDEL', key, ...fields) : Promise.resolve(0));
async function redisHGetAllJSON(key) {
  const res = await redisCmd('HGETALL', key);
  const out = [];
  if (Array.isArray(res)) {
    for (let i = 0; i + 1 < res.length; i += 2) {
      try {
        const v = JSON.parse(res[i + 1]);
        if (v && typeof v === 'object') out.push(v);
      } catch { /* bỏ qua field hỏng, không để một field lỗi làm sập cả danh sách */ }
    }
  }
  return out;
}

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJSON(file, data) {
  // Ghi qua file tạm rồi đổi tên để tránh hỏng file khi ghi dở
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

// Khởi tạo dữ liệu lần đầu (cả hai backend đều nạp sẵn đề mẫu Hóa 12 mã 101
// khi kho còn trống).
async function ensureData() {
  if (USE_REDIS) {
    if ((await redisGetRaw(REDIS_EXAMS_KEY)) == null) {
      const seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
      seed.active = true;
      await redisSetJSON(REDIS_EXAMS_KEY, [seed]);
    }
    if ((await redisGetRaw(REDIS_SUBS_KEY)) == null) {
      await redisSetJSON(REDIS_SUBS_KEY, []);
    }
    if ((await redisGetRaw(REDIS_USERS_KEY)) == null) {
      await redisSetJSON(REDIS_USERS_KEY, []);
    }
    if ((await redisGetRaw(REDIS_IMAGES_KEY)) == null) {
      await redisSetJSON(REDIS_IMAGES_KEY, {});
    }
    return;
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(EXAMS_FILE)) {
    // Chạy lần đầu: nạp sẵn đề mẫu Hóa 12 mã 101
    const seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
    seed.active = true;
    fs.writeFileSync(EXAMS_FILE, JSON.stringify([seed], null, 2), 'utf8');
  }
  if (!fs.existsSync(SUBS_FILE)) {
    fs.writeFileSync(SUBS_FILE, '[]', 'utf8');
  }
  if (!fs.existsSync(USERS_FILE)) {
    fs.writeFileSync(USERS_FILE, '[]', 'utf8');
  }
  if (!fs.existsSync(IMAGES_FILE)) {
    fs.writeFileSync(IMAGES_FILE, '{}', 'utf8');
  }
}
// Chạy ensureData đúng một lần cho mỗi tiến trình (serverless: mỗi instance
// tự khởi tạo khi nhận request đầu tiên); nếu lỗi thì lần sau thử lại.
let readyPromise = null;
function ensureReady() {
  if (!readyPromise) {
    readyPromise = ensureData().catch((err) => { readyPromise = null; throw err; });
  }
  return readyPromise;
}

// Đệm trong tiến trình cho key exams (sửa băng thông 07/12/2026): trước
// đây MỌI lượt mở đề/nộp bài/xem lại đều GET toàn bộ key exams (~1 MB)
// từ Upstash, cuối tuần đông học sinh là ngốn băng thông. Nay tiến trình
// giữ bản thô (chuỗi JSON) tối đa 60 giây và parse mới mỗi lần gọi —
// mỗi nơi gọi vẫn nhận object riêng như trước nên việc sửa mảng rồi
// saveExams như cũ không đổi; saveExams cập nhật luôn bản đệm. Chỉ áp
// dụng khi chạy Redis (bản file đọc đĩa tại chỗ, giữ nguyên hành vi).
const EXAMS_CACHE_TTL_MS = 60000;
let examsRawCache = null; // { raw: string|null, at: number }
async function loadExams() {
  if (!USE_REDIS) return readJSON(EXAMS_FILE, []);
  const now = Date.now();
  if (examsRawCache && now - examsRawCache.at < EXAMS_CACHE_TTL_MS) {
    if (examsRawCache.raw == null) return [];
    try { return JSON.parse(examsRawCache.raw); } catch { return []; }
  }
  const raw = await redisGetRaw(REDIS_EXAMS_KEY);
  examsRawCache = { raw, at: now };
  if (raw == null) return [];
  try { return JSON.parse(raw); } catch { return []; }
}
async function saveExams(x) {
  if (!USE_REDIS) { writeJSON(EXAMS_FILE, x); return; }
  const raw = JSON.stringify(x);
  await redisCmd('SET', REDIS_EXAMS_KEY, raw);
  examsRawCache = { raw, at: Date.now() };
}
// Đặt lịch mở đề: đề đang tắt có openAt (mốc giờ mở) thì khi đến giờ, lần
// đọc danh sách đề kế tiếp tự bật đề và xoá lịch — máy chủ serverless
// không có tiến trình chạy nền nên dùng cách "kích hoạt lười" này: đề mở
// đúng từ lượt truy cập đầu tiên sau giờ hẹn (học sinh mở link, giáo
// viên mở trang quản lý, trang in...). Mọi đường đọc đề của học sinh và
// trang quản lý đều đi qua loadExamsActivated để lịch có hiệu lực.
async function activateDueExams(exams) {
  const now = Date.now();
  let changed = false;
  for (const e of exams) {
    if (e && e.active === false && e.openAt) {
      const t = new Date(e.openAt).getTime();
      if (Number.isFinite(t) && now >= t) {
        // Đề lệch thang điểm (chưa phân bổ, cấu trúc không chuẩn) không
        // tự mở theo lịch cũ — huỷ lịch, giáo viên lưu phân bổ rồi mở
        // lại (bạn chốt 15/12/2026). Thẻ đề hiện cảnh báo lệch thang.
        if (typeof offScaleExam === 'function' && offScaleExam(e)) { e.openAt = null; changed = true; }
        else { e.active = true; e.openAt = null; e.closedAt = null; changed = true; }
      }
    }
    // Lịch tắt đề (anh Sinh yêu cầu 05/12/2026, đối xứng với lịch mở):
    // đề đang mở có closeAt thì đến giờ tự tắt và xoá lịch, cùng cơ chế
    // kích hoạt lười ở lần đọc danh sách đề kế tiếp. Giữ lại mốc tắt ở
    // closedAt để học sinh đã vào làm trước giờ tắt vẫn nộp được bài
    // trong khoảng ân hạn (xem inCloseGrace).
    if (e && e.active === true && e.closeAt) {
      const t = new Date(e.closeAt).getTime();
      if (Number.isFinite(t) && now >= t) { e.active = false; e.closedAt = e.closeAt; e.closeAt = null; changed = true; }
    }
  }
  if (changed) await saveExams(exams);
  return exams;
}
// Đề tắt (theo lịch hay giáo viên tắt tay): học sinh đã vào làm trước
// giờ tắt vẫn được nộp bài trong khoảng ân hạn bằng đúng thời lượng đề
// kể từ giờ tắt (bạn chốt 13/12/2026) — vào trước hạn 1 phút vẫn đủ
// thời gian làm hết bài. Học sinh mới vào sau giờ tắt không mở được đề.
function inCloseGrace(exam, now = Date.now()) {
  if (!exam || exam.active !== false || !exam.closedAt) return false;
  const t = new Date(exam.closedAt).getTime();
  return Number.isFinite(t) && now >= t && now <= t + (exam.durationMinutes || 0) * 60000;
}
const loadExamsActivated = async () => activateDueExams(await loadExams());
// Đọc thẳng kho, bỏ qua bộ nhớ đệm 60 giây của tiến trình này. Chỉ dùng khi
// bản đệm KHÔNG thấy đề cần tìm: các tiến trình serverless khác nhau giữ đệm
// riêng, đề vừa tạo ở tiến trình này có thể chưa hiện ở tiến trình kia trong
// tối đa 60 giây (đã tái hiện 10/12/2026: ráp đề xong mở link báo "Không tìm
// thấy đề", tải lại thì được). Đọc thẳng chỉ xảy ra khi bản đệm trượt nên
// không làm tăng băng thông đáng kể.
async function loadExamsFresh() {
  if (!USE_REDIS) return readJSON(EXAMS_FILE, []);
  const raw = await redisGetRaw(REDIS_EXAMS_KEY);
  examsRawCache = { raw, at: Date.now() };
  if (raw == null) return [];
  try { return JSON.parse(raw); } catch { return []; }
}
const loadExamsActivatedFresh = async () => activateDueExams(await loadExamsFresh());

// Học sinh ĐANG THI (bạn yêu cầu 12/12/2026): trang thi gửi nhịp tim mỗi
// ~25 giây khi học sinh đang làm bài; mỗi lượt thi là một field trong hash
// presence. "Đang thi" = field có nhịp trong 70 giây gần nhất; field cũ tự
// bị dọn khi đếm. Từ 15/12/2026 nhịp kèm họ tên + lớp (+ mã học sinh nếu
// đề bật mã) để giáo viên điểm danh trực tiếp theo tên; giá trị field là
// JSON {t: nhịp gần nhất, since: lúc vào thi, name, className, code}.
// Giá trị cũ dạng số (chỉ mốc thời gian) vẫn đọc được trong lúc chuyển đổi.
const REDIS_PRESENCE_KEY = 'web-thi-thu:presence';
const PRESENCE_TTL_MS = 70000;
const presenceMem = new Map(); // backend file (chạy local)
function parsePresenceVal(v) {
  if (typeof v === 'number') return { t: v, since: v, name: '', className: '', code: '' };
  if (v && typeof v === 'object') return v;
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return { t: n, since: n, name: '', className: '', code: '' };
  try { const o = JSON.parse(v); if (o && typeof o === 'object') return o; } catch { /* bỏ qua */ }
  return { t: 0, since: 0, name: '', className: '', code: '' };
}
async function presenceBeat(examId, sid, info = {}) {
  const field = examId + '\n' + sid;
  const now = Date.now();
  let prev = null;
  if (USE_REDIS) {
    const cur = await redisCmd('HGET', REDIS_PRESENCE_KEY, field).catch(() => null);
    if (cur != null) prev = parsePresenceVal(cur);
  } else if (presenceMem.has(field)) prev = parsePresenceVal(presenceMem.get(field));
  // Giữ mốc vào thi đầu tiên của lượt này (nhịp còn tươi mới tính là cùng
  // một lượt; mất nhịp quá hạn rồi quay lại thì tính lượt vào mới).
  const since = prev && now - (prev.t || 0) <= PRESENCE_TTL_MS && prev.since ? prev.since : now;
  const val = {
    t: now, since,
    name: String(info.name || (prev && prev.name) || '').slice(0, 80),
    className: String(info.className || (prev && prev.className) || '').slice(0, 30),
    code: String(info.code || (prev && prev.code) || '').slice(0, 6),
  };
  if (USE_REDIS) await redisCmd('HSET', REDIS_PRESENCE_KEY, field, JSON.stringify(val));
  else presenceMem.set(field, val);
}
async function presenceLeave(examId, sid) {
  if (!sid) return;
  const field = examId + '\n' + sid;
  if (USE_REDIS) await redisHDel(REDIS_PRESENCE_KEY, [field]);
  else presenceMem.delete(field);
}
async function presenceCounts() {
  const now = Date.now();
  const counts = {};
  const stale = [];
  const eat = (field, raw) => {
    const v = parsePresenceVal(raw);
    if (now - (v.t || 0) <= PRESENCE_TTL_MS) {
      const id = field.split('\n')[0];
      counts[id] = (counts[id] || 0) + 1;
    } else stale.push(field);
  };
  if (USE_REDIS) {
    const res = await redisCmd('HGETALL', REDIS_PRESENCE_KEY);
    if (Array.isArray(res)) for (let i = 0; i + 1 < res.length; i += 2) eat(res[i], res[i + 1]);
    if (stale.length) redisHDel(REDIS_PRESENCE_KEY, stale).catch(() => {});
  } else {
    for (const [f, raw] of presenceMem) eat(f, raw);
    for (const f of stale) presenceMem.delete(f);
  }
  return counts;
}
// Danh sách học sinh đang làm một đề (điểm danh trực tiếp 15/12/2026):
// chỉ nhịp còn tươi; cùng một học sinh mở hai tab thì gộp một dòng, lấy
// mốc vào thi sớm nhất. Gộp theo mã học sinh nếu có, không thì họ tên+lớp.
async function presenceList(examId) {
  const now = Date.now();
  const prefix = examId + '\n';
  const stale = [];
  const byKey = new Map();
  const eat = (field, raw) => {
    if (!field.startsWith(prefix)) return;
    const v = parsePresenceVal(raw);
    if (now - (v.t || 0) > PRESENCE_TTL_MS) { stale.push(field); return; }
    const key = v.code ? 'code:' + v.code : 'name:' + String(v.name || '').toLowerCase() + '|' + String(v.className || '').toLowerCase();
    const cur = byKey.get(key);
    if (!cur || (v.since || now) < cur.since) {
      byKey.set(key, { name: v.name || '', className: v.className || '', code: v.code || '', since: v.since || v.t || now });
    }
  };
  if (USE_REDIS) {
    const res = await redisCmd('HGETALL', REDIS_PRESENCE_KEY);
    if (Array.isArray(res)) for (let i = 0; i + 1 < res.length; i += 2) eat(res[i], res[i + 1]);
    if (stale.length) redisHDel(REDIS_PRESENCE_KEY, stale).catch(() => {});
  } else {
    for (const [f, raw] of presenceMem) eat(f, raw);
    for (const f of stale) presenceMem.delete(f);
  }
  return [...byKey.values()];
}
// ---------- Kho bài nộp ----------
// Đọc tất cả bài nộp (mảng, thứ tự nộp tăng dần theo submittedAt như trước).
// Redis: đọc từ hash "web-thi-thu:subs" (HGETALL). Thứ tự field của hash
// không được Redis đảm bảo nên sắp xếp lại theo submittedAt cho khớp hành vi
// cũ (danh sách quản lý đảo ngược mảng này để hiện bài mới nhất trước).
// File: đọc data/submissions.json như trước.
// Thêm MỘT bài nộp: Redis chỉ HSET đúng field của bài đó — không đọc–ghi cả
// tập hợp nên các lượt nộp đồng thời không thể ghi đè nhau. File vẫn theo
// cách cũ đọc–thêm–ghi (máy chủ file là một tiến trình duy nhất, và writeJSON
// ghi nguyên tử qua file tạm + đổi tên).
// Xoá theo danh sách id: Redis HDEL đúng các field đó; file lọc mảng rồi ghi.
let subsMigrationPromise = null;
function migrateLegacySubs() {
  if (!USE_REDIS) return Promise.resolve();
  if (!subsMigrationPromise) {
    subsMigrationPromise = (async () => {
      if ((await redisGetRaw(REDIS_SUBS_MIGRATED_KEY)) != null) return;
      const legacy = await redisGetJSON(REDIS_SUBS_KEY, []);
      if (Array.isArray(legacy)) {
        for (const s of legacy) {
          if (s && s.id) await redisHSetJSON(REDIS_SUBS_HASH_KEY, s.id, s);
        }
      }
      // Đánh dấu đã chuyển xong: các lần chạy sau bỏ qua, kể cả khi hash bị
      // xoá bớt bài (bài đã xoá không bị "hồi sinh" từ bản sao lưu cũ). Bản
      // sao lưu ở REDIS_SUBS_KEY được GIỮ NGUYÊN, không sửa/xoá. Việc nhập
      // theo id (HSET từng field) tự nó cũng không trùng lặp nếu chạy lại:
      // cùng một id vẫn chỉ là một field.
      await redisCmd('SET', REDIS_SUBS_MIGRATED_KEY, '1');
    })().catch((err) => { subsMigrationPromise = null; throw err; });
  }
  return subsMigrationPromise;
}
async function loadSubs() {
  if (!USE_REDIS) return readJSON(SUBS_FILE, []);
  await migrateLegacySubs();
  const subs = await redisHGetAllJSON(REDIS_SUBS_HASH_KEY);
  subs.sort((a, b) => {
    const ta = String(a.submittedAt || ''); const tb = String(b.submittedAt || '');
    return ta < tb ? -1 : ta > tb ? 1 : 0;
  });
  return subs;
}
async function addSub(sub) {
  if (USE_REDIS) {
    await migrateLegacySubs();
    await redisHSetJSON(REDIS_SUBS_HASH_KEY, sub.id, sub);
    return;
  }
  // Chế độ file cũng phải là upsert theo id như HSET của Redis: cùng một
  // bài nộp ghi lại (vd giáo viên chấm điểm tự luận sau khi nộp) thì THAY
  // bản cũ, không thêm bản sao — nếu không, nơi đọc lấy bản đầu tiên sẽ
  // thấy dữ liệu cũ
  const subs = readJSON(SUBS_FILE, []);
  const ix = subs.findIndex((s) => s.id === sub.id);
  if (ix >= 0) subs[ix] = sub; else subs.push(sub);
  writeJSON(SUBS_FILE, subs);
}
async function deleteSubsByIds(ids) {
  if (!ids || !ids.length) return;
  if (USE_REDIS) {
    await migrateLegacySubs();
    await redisHDel(REDIS_SUBS_HASH_KEY, ids);
    return;
  }
  const drop = new Set(ids);
  writeJSON(SUBS_FILE, readJSON(SUBS_FILE, []).filter((s) => !drop.has(s.id)));
}
const loadUsers = () => (USE_REDIS ? redisGetJSON(REDIS_USERS_KEY, []) : Promise.resolve(readJSON(USERS_FILE, [])));
const saveUsers = (x) => (USE_REDIS ? redisSetJSON(REDIS_USERS_KEY, x) : Promise.resolve(writeJSON(USERS_FILE, x)));
// Đăng ký tài khoản giáo viên tự phục vụ: mã xác thực 6 số gửi về email.
// Đường chính: Gmail SMTP bằng Mật khẩu ứng dụng (SMTP_USER + SMTP_PASS,
// miễn phí 500 mail/ngày). Đường dự phòng: Brevo. Đăng ký chờ duyệt lưu
// tạm ở kho regcodes (mã chỉ lưu dạng băm, hết hạn 10 phút).
const BREVO_API_KEY = process.env.BREVO_API_KEY || '';
const SMTP_USER = process.env.SMTP_USER || '';
const SMTP_PASS = (process.env.SMTP_PASS || '').replace(/\s+/g, '');
const MAIL_FROM_EMAIL = process.env.MAIL_FROM_EMAIL || SMTP_USER;
const MAIL_FROM_NAME = process.env.MAIL_FROM_NAME || 'Thi thử THPT';
const MAIL_CONFIGURED = !!((SMTP_USER && SMTP_PASS) || (BREVO_API_KEY && MAIL_FROM_EMAIL));
const REDIS_REGCODES_KEY = 'web-thi-thu:regcodes';
const REGCODES_FILE = path.join(DATA_DIR, 'regcodes.json');
const loadRegcodes = () => (USE_REDIS ? redisGetJSON(REDIS_REGCODES_KEY, []) : Promise.resolve(readJSON(REGCODES_FILE, [])));
const saveRegcodes = (x) => (USE_REDIS ? redisSetJSON(REDIS_REGCODES_KEY, x) : Promise.resolve(writeJSON(REGCODES_FILE, x)));
// Mã học sinh chống nhập hộ (tuỳ chọn): object { <mã 6 số>: {name,
// className, ownerId} } do giáo viên nạp danh sách lớp một lần. Đề nào
// bật requireCode thì học sinh phải nhập mã, họ tên + lớp lấy từ mã.
const REDIS_STUCODES_KEY = 'web-thi-thu:student-codes';
const STUCODES_FILE = path.join(DATA_DIR, 'student-codes.json');
const loadStudentCodes = () => (USE_REDIS ? redisGetJSON(REDIS_STUCODES_KEY, {}) : Promise.resolve(readJSON(STUCODES_FILE, {})));
const saveStudentCodes = (x) => (USE_REDIS ? redisSetJSON(REDIS_STUCODES_KEY, x) : Promise.resolve(writeJSON(STUCODES_FILE, x)));
// Cài đặt chung của nền tảng (quản trị bật/tắt): { requireApproval } —
// true thì tài khoản GV tự đăng ký phải chờ quản trị kích hoạt, false
// (mặc định) thì đăng ký xong dùng ngay. Chủ web chốt có nút này
// 03/12/2026 để khi đông người dùng thì bật duyệt.
const REDIS_SETTINGS_KEY = 'web-thi-thu:settings';
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const loadSettings = () => (USE_REDIS ? redisGetJSON(REDIS_SETTINGS_KEY, {}) : Promise.resolve(readJSON(SETTINGS_FILE, {})));
const saveSettings = (x) => (USE_REDIS ? redisSetJSON(REDIS_SETTINGS_KEY, x) : Promise.resolve(writeJSON(SETTINGS_FILE, x)));
// Ma trận & bản đặc tả đề kiểm tra do giáo viên soạn trong tab riêng:
// mỗi ma trận thuộc về một giáo viên (ownerId), gồm thông tin đề, cấu
// trúc số câu/điểm từng phần và các dòng nội dung với số câu theo
// các phần x 3 mức độ (NB/TH/VD) + câu chữ đặc tả từng mức độ.
const REDIS_MATRICES_KEY = 'web-thi-thu:matrices';
const MATRICES_FILE = path.join(DATA_DIR, 'matrices.json');
const loadMatrices = () => (USE_REDIS ? redisGetJSON(REDIS_MATRICES_KEY, []) : Promise.resolve(readJSON(MATRICES_FILE, [])));
const saveMatrices = (x) => (USE_REDIS ? redisSetJSON(REDIS_MATRICES_KEY, x) : Promise.resolve(writeJSON(MATRICES_FILE, x)));

// ---------- Ngân hàng câu hỏi Hóa (bạn chốt 10/12/2026: đợt 1 chỉ môn ----------
// Hóa, riêng từng giáo viên như đề thi; nguồn từ đề GV khác tính sau).
// Cách lưu rút kinh nghiệm vụ tràn băng thông 07/12/2026: Redis dùng MỘT
// HASH RIÊNG cho mỗi giáo viên (key web-thi-thu:qbank:<ownerId>), mỗi câu
// là một field — thêm/sửa/xoá chạm đúng một field, liệt kê chỉ đọc hash
// của chính giáo viên đó, không đọc cả kho. Hình của câu lưu vào bucket
// hình mang chính id câu hỏi (tái dùng kho hình theo "đề" sẵn có, đường
// /img-upload/<id câu>/<file> chạy như hình đề) nên xoá đề nguồn không
// làm mất hình của câu đã nạp. Bản file: một object { ownerId: [câu] }.
const REDIS_QBANK_PREFIX = 'web-thi-thu:qbank:';
const QBANK_FILE = path.join(DATA_DIR, 'qbank.json');
const QB_LEVELS = ['NB', 'TH', 'VD'];
const qbCache = new Map(); // ownerId -> { list, at }
async function loadQBank(ownerId) {
  if (!USE_REDIS) {
    const all = readJSON(QBANK_FILE, {});
    return (Array.isArray(all[ownerId]) ? all[ownerId] : []).map((q) => ({ ...q }));
  }
  const now = Date.now();
  const hit = qbCache.get(ownerId);
  if (hit && now - hit.at < 60000) return hit.list.map((q) => ({ ...q }));
  const list = await redisHGetAllJSON(REDIS_QBANK_PREFIX + ownerId);
  qbCache.set(ownerId, { list, at: now });
  return list.map((q) => ({ ...q }));
}
async function qbPut(ownerId, rec) {
  if (!USE_REDIS) {
    const all = readJSON(QBANK_FILE, {});
    const arr = Array.isArray(all[ownerId]) ? all[ownerId] : [];
    const ix = arr.findIndex((q) => q.id === rec.id);
    if (ix >= 0) arr[ix] = rec; else arr.push(rec);
    all[ownerId] = arr;
    writeJSON(QBANK_FILE, all);
  } else await redisHSetJSON(REDIS_QBANK_PREFIX + ownerId, rec.id, rec);
  qbCache.delete(ownerId);
}
async function qbRemove(ownerId, id) {
  if (!USE_REDIS) {
    const all = readJSON(QBANK_FILE, {});
    all[ownerId] = (Array.isArray(all[ownerId]) ? all[ownerId] : []).filter((q) => q.id !== id);
    writeJSON(QBANK_FILE, all);
  } else await redisHDel(REDIS_QBANK_PREFIX + ownerId, [id]);
  qbCache.delete(ownerId);
}
// Băm nội dung câu hỏi để chống nạp trùng (chuẩn hoá: thường hoá, gộp
// khoảng trắng — cùng một câu nạp từ hai đề khác nhau vẫn nhận ra).
function qbHashOf(text) {
  return crypto.createHash('sha1').update(String(text || '').toLowerCase().replace(/\s+/g, ' ').trim()).digest('hex');
}
// Làm sạch một câu theo đúng định dạng câu của đề (Phần I/II/III). Trả
// null nếu câu không dùng được: trống nội dung, Phần I chưa có đáp án
// đúng, Phần III chưa có đáp án — ngân hàng không chứa câu thiếu đáp án
// (khác luồng tải đề, nơi câu thiếu đáp án vẫn lên được kèm cảnh báo).
function qbCleanQ(type, q) {
  q = (q && typeof q === 'object') ? q : {};
  const question = String(q.question || '').slice(0, 4000);
  if (!question.trim()) return null;
  const out = { question };
  if (q.explanation) out.explanation = String(q.explanation).slice(0, 4000);
  if (typeof q.image === 'string' && q.image) out.image = q.image.slice(0, 300);
  if (Array.isArray(q.images) && q.images.length) out.images = q.images.filter((x) => typeof x === 'string').slice(0, 8);
  if (type === 'p1') {
    if (!['A', 'B', 'C', 'D'].includes(q.answer)) return null;
    out.options = {};
    for (const L of ['A', 'B', 'C', 'D']) out.options[L] = String((q.options || {})[L] || '').slice(0, 2000);
    out.answer = q.answer;
  } else if (type === 'p2') {
    out.items = (Array.isArray(q.items) ? q.items : []).slice(0, 4).map((it) => ({ text: String((it || {}).text || '').slice(0, 2000), answer: (it || {}).answer === 'Đ' ? 'Đ' : 'S' }));
    while (out.items.length < 4) out.items.push({ text: '', answer: 'S' });
  } else {
    if (q.answer === undefined || q.answer === null || String(q.answer).trim() === '') return null;
    out.answer = typeof q.answer === 'number' ? q.answer : String(q.answer).slice(0, 200);
  }
  return out;
}
// Ngân hàng chia 5 mục (bạn chốt 10/12/2026): Lớp 10, Lớp 11, Lớp 12,
// Ôn thi TNTHPT, Ôn HSG. Mục lớp suy ra luôn khối lớp; mục Ôn thi
// TNTHPT mặc định lớp 12; Ôn HSG không gắn khối lớp.
const QB_CATEGORIES = ['lop10', 'lop11', 'lop12', 'tnthpt', 'hsg'];
function qbLabels(body) {
  body = body || {};
  const category = QB_CATEGORIES.includes(body.category) ? body.category : '';
  let grade = ['10', '11', '12'].includes(String(body.grade)) ? String(body.grade) : '';
  if (category === 'lop10') grade = '10';
  else if (category === 'lop11') grade = '11';
  else if (category === 'lop12') grade = '12';
  else if (category === 'tnthpt' && !grade) grade = '12';
  else if (category === 'hsg') grade = '';
  return {
    category, grade,
    chapter: String(body.chapter || '').slice(0, 200),
    lesson: String(body.lesson || '').slice(0, 200),
    level: QB_LEVELS.includes(body.level) ? body.level : '',
  };
}
// Các file hình một câu đang tham chiếu (đường /img-upload/<id>/<file>).
function qbImageFilesOf(q) {
  const files = new Set();
  const grab = (u) => {
    if (typeof u !== 'string') return;
    const m = u.match(/\/img-upload\/[^/]+\/([^/?#]+)/);
    if (m) { try { files.add(decodeURIComponent(m[1])); } catch { files.add(m[1]); } }
  };
  grab(q && q.image);
  ((q && q.images) || []).forEach(grab);
  return [...files];
}
function qbRewriteImages(q, fromId, toId) {
  const rw = (u) => (typeof u === 'string' ? u.split('/img-upload/' + fromId + '/').join('/img-upload/' + toId + '/') : u);
  if (q.image) q.image = rw(q.image);
  if (Array.isArray(q.images)) q.images = q.images.map(rw);
}
// Nạp toàn bộ câu Phần I/II/III của một đề (đề có sẵn trên web hoặc đề
// vừa đọc từ file Word) vào ngân hàng của giáo viên: bỏ câu trùng (theo
// băm nội dung), bỏ câu thiếu đáp án, chép hình sang bucket riêng của
// từng câu để xoá đề nguồn không ảnh hưởng.
async function qbImportFromExam(ownerId, examLike, sourceBucket, labels) {
  const existing = await loadQBank(ownerId);
  const hashes = new Set(existing.map((r) => r.hash));
  let added = 0, skippedDup = 0, skippedNoAnswer = 0;
  for (const [type, arr] of [['p1', examLike.part1], ['p2', examLike.part2], ['p3', examLike.part3]]) {
    for (const rawQ of (Array.isArray(arr) ? arr : [])) {
      const cleaned = qbCleanQ(type, rawQ);
      if (!cleaned) { skippedNoAnswer++; continue; }
      const hash = qbHashOf(cleaned.question);
      if (hashes.has(hash)) { skippedDup++; continue; }
      hashes.add(hash);
      const rec = {
        id: 'q-' + crypto.randomUUID().slice(0, 8), ownerId, subject: 'Hóa học',
        category: labels.category, grade: labels.grade, chapter: labels.chapter, lesson: labels.lesson, level: labels.level,
        type, q: cleaned, hash,
        source: String(examLike.title || examLike.id || '').slice(0, 200),
        createdAt: new Date().toISOString(),
      };
      const files = qbImageFilesOf(rawQ);
      if (files.length && sourceBucket) {
        const bucket = {};
        for (const f of files) if (sourceBucket[f]) bucket[f] = sourceBucket[f];
        if (Object.keys(bucket).length) {
          await saveExamImagesFor(rec.id, bucket);
          qbRewriteImages(rec.q, examLike.id, rec.id);
        }
      }
      await qbPut(ownerId, rec);
      added++;
    }
  }
  return { added, skippedDup, skippedNoAnswer };
}
// AI gắn nhãn (bài + mức độ) cho một loạt câu: gửi kèm danh sách bài của
// lớp để AI chỉ chọn trong danh sách đó; kết quả lọc lại ở route (bài
// phải thuộc danh sách, mức phải là NB/TH/VD) nên AI trả lạ cũng không
// lọt nhãn sai vào ngân hàng.
async function callGeminiTag(recs, lessons) {
  const lessonList = lessons.map((l, i) => `${i + 1}. ${l}`).join('\n');
  const qList = recs.map((r, i) => {
    let t = `Câu ${i + 1} [${r.type === 'p1' ? 'trắc nghiệm 4 lựa chọn' : r.type === 'p2' ? 'đúng/sai' : 'trả lời ngắn'}]: ${String(r.q.question || '').slice(0, 500)}`;
    if (r.type === 'p1' && r.q.options) t += '\n' + ['A', 'B', 'C', 'D'].map((L) => `${L}. ${String(r.q.options[L] || '').slice(0, 120)}`).join(' | ');
    if (r.type === 'p3') t += `\nĐáp án: ${r.q.answer}`;
    return t;
  }).join('\n\n');
  const prompt = `Dưới đây là danh sách các BÀI trong SGK Hóa học Kết nối tri thức (chỉ được chọn trong danh sách này):\n${lessonList}\n\nVà ${recs.length} câu hỏi. Với mỗi câu, hãy xác định: (1) câu thuộc BÀI nào trong danh sách trên (ghi đúng nguyên văn tên bài); (2) mức độ nhận thức theo Công văn 7991/BGDĐT-GDTrH: "NB" (nhận biết: nhớ và nhắc lại kiến thức), "TH" (thông hiểu: giải thích, phân loại, tính toán đơn giản áp dụng trực tiếp), "VD" (vận dụng: phân tích, tổng hợp, giải quyết vấn đề nhiều bước hoặc tình huống mới).\n\n${qList}\n\nTrả về DUY NHẤT một mảng JSON, mỗi phần tử dạng {"n": số thứ tự câu, "lesson": "tên bài nguyên văn", "level": "NB|TH|VD"}. Không thêm chữ nào ngoài JSON.`;
  const candidates = [...new Set([GEMINI_MODEL, ...GEMINI_FALLBACK_MODELS])];
  let lastErr = null;
  for (const model of candidates) {
    try {
      const res = await fetch(`${GEMINI_API_BASE}/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': GEMINI_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 8192, responseMimeType: 'application/json' } }),
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) { lastErr = new Error('AI trả HTTP ' + res.status); continue; }
      const data = await res.json().catch(() => null);
      const cand = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
      const text = cand && cand.content && Array.isArray(cand.content.parts)
        ? cand.content.parts.filter((pt) => pt && !pt.thought && typeof pt.text === 'string').map((pt) => pt.text).join('')
        : '';
      const a = text.indexOf('['), b = text.lastIndexOf(']');
      if (a < 0 || b <= a) { lastErr = new Error('AI trả về không đúng định dạng'); continue; }
      const arr = JSON.parse(text.slice(a, b + 1));
      const out = new Map();
      for (const it of (Array.isArray(arr) ? arr : [])) {
        const n = Number(it && it.n);
        if (Number.isInteger(n) && n >= 1 && n <= recs.length) out.set(n - 1, { lesson: String(it.lesson || ''), level: String(it.level || '') });
      }
      if (out.size) return out;
      lastErr = new Error('AI không gắn được nhãn nào');
    } catch (e) { lastErr = e; }
  }
  throw aiHttpError(502, 'AI gắn nhãn thất bại: ' + (lastErr ? lastErr.message : 'không rõ'));
}
// Bộ đếm sử dụng cho thống kê của quản trị: { [userId]: { shuffles } }.
// Trộn đề không lưu lại gì nên số lượt trộn phải đếm riêng tại thời điểm
// trộn; lỗi đếm không bao giờ được làm hỏng thao tác chính.
const REDIS_USAGE_KEY = 'web-thi-thu:usage-counters';
const USAGE_FILE = path.join(DATA_DIR, 'usage-counters.json');
const loadUsageCounters = () => (USE_REDIS ? redisGetJSON(REDIS_USAGE_KEY, {}) : Promise.resolve(readJSON(USAGE_FILE, {})));
const saveUsageCounters = (x) => (USE_REDIS ? redisSetJSON(REDIS_USAGE_KEY, x) : Promise.resolve(writeJSON(USAGE_FILE, x)));
// Thông báo quản trị gửi cho từng giáo viên (vd cảnh báo dung lượng —
// anh Sinh chốt tối 05/12/2026): mảng [{ id, toUserId, message,
// createdAt }]; giáo viên thấy ở đầu trang quản lý, đọc xong tự tắt.
const REDIS_NOTICES_KEY = 'web-thi-thu:notices';
const NOTICES_FILE = path.join(DATA_DIR, 'notices.json');
const loadNotices = () => (USE_REDIS ? redisGetJSON(REDIS_NOTICES_KEY, []) : Promise.resolve(readJSON(NOTICES_FILE, [])));
const saveNotices = (x) => (USE_REDIS ? redisSetJSON(REDIS_NOTICES_KEY, x) : Promise.resolve(writeJSON(NOTICES_FILE, x)));
// Tab tiếng Anh cho bé (27/12/2026): các unit phụ huynh tự thêm bằng cách
// chụp tờ báo bài; AI đọc từ/phiên âm/nghĩa + tọa độ hình, trang tự cắt
// hình thành thẻ rồi lưu tại đây: [{ id, title, createdAt, cards:[{word,
// phonetic, vi, img}] }] với img là data URL JPEG nhỏ đã cắt sẵn.
const REDIS_TIENG_ANH_KEY = 'web-thi-thu:tieng-anh';
const TIENG_ANH_FILE = path.join(DATA_DIR, 'tieng-anh.json');
const loadTiengAnh = () => (USE_REDIS ? redisGetJSON(REDIS_TIENG_ANH_KEY, []) : Promise.resolve(readJSON(TIENG_ANH_FILE, [])));
const saveTiengAnh = (x) => (USE_REDIS ? redisSetJSON(REDIS_TIENG_ANH_KEY, x) : Promise.resolve(writeJSON(TIENG_ANH_FILE, x)));
async function tiengAnhExtract(imageB64, mime) {
  if (!GEMINI_API_KEY) throw new Error('Chưa cấu hình khóa AI trên máy chủ.');
  const prompt = 'Đây là ảnh tờ báo bài tiếng Anh cho trẻ em: mỗi từ vựng có từ tiếng Anh, phiên âm, nghĩa tiếng Việt và một hình minh họa trong khung. Hãy liệt kê TẤT CẢ các từ trong ảnh. Với mỗi từ trả về: word (từ tiếng Anh, viết hoa chữ đầu), phonetic (phiên âm IPA trong dấu /.../, nếu ảnh không có thì tự ghi đúng), vi (nghĩa tiếng Việt như trong ảnh), box là tọa độ KHUNG HÌNH minh họa của từ đó dạng [ymin, xmin, ymax, xmax] theo thang 0-1000 của toàn ảnh (chỉ khung hình, không gồm chữ). Đồng thời title là tên bài, ví dụ "Unit 4: Jj Kk Ll" nếu đọc được, không đọc được thì để "Bài mới". Trả về DUY NHẤT một object JSON dạng {"title":"...","cards":[{"word":"...","phonetic":"/.../","vi":"...","box":[0,0,0,0]}]}. Không thêm chữ nào ngoài JSON.';
  const candidates = [...new Set([GEMINI_MODEL, ...GEMINI_FALLBACK_MODELS])];
  let lastErr = null;
  for (const model of candidates) {
    try {
      const res = await fetch(`${GEMINI_API_BASE}/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': GEMINI_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }, { inlineData: { mimeType: mime || 'image/jpeg', data: imageB64 } }] }], generationConfig: { maxOutputTokens: 8192, responseMimeType: 'application/json' } }),
        signal: AbortSignal.timeout(90000),
      });
      if (!res.ok) { lastErr = new Error('AI trả HTTP ' + res.status); continue; }
      const data = await res.json().catch(() => null);
      const cand = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
      const text = cand && cand.content && Array.isArray(cand.content.parts)
        ? cand.content.parts.filter((pt) => pt && !pt.thought && typeof pt.text === 'string').map((pt) => pt.text).join('')
        : '';
      const a = text.indexOf('{'), b = text.lastIndexOf('}');
      if (a < 0 || b <= a) { lastErr = new Error('AI trả về không đúng định dạng'); continue; }
      const obj = JSON.parse(text.slice(a, b + 1));
      const cards = (Array.isArray(obj.cards) ? obj.cards : []).filter((c) => c && c.word && Array.isArray(c.box) && c.box.length === 4)
        .slice(0, 40).map((c) => ({ word: String(c.word).slice(0, 60), phonetic: String(c.phonetic || '').slice(0, 60), vi: String(c.vi || '').slice(0, 120), box: c.box.map((n) => Math.max(0, Math.min(1000, Number(n) || 0))) }));
      if (cards.length) return { title: String(obj.title || 'Bài mới').slice(0, 80), cards };
      lastErr = new Error('AI không đọc được từ nào trong ảnh');
    } catch (e) { lastErr = e; }
  }
  throw new Error('Đọc ảnh thất bại: ' + (lastErr ? lastErr.message : 'không rõ') + '. Chụp lại rõ hơn rồi thử lại nhé.');
}
async function bumpUsage(userId, field) {
  try {
    const c = await loadUsageCounters();
    const row = c[userId] || {};
    row[field] = (row[field] || 0) + 1;
    c[userId] = row;
    await saveUsageCounters(c);
  } catch (e) { /* bỏ qua: thống kê là phụ */ }
}
// SMTP client tối thiểu (AUTH LOGIN) — đủ cho Gmail smtp.gmail.com:465.
function smtpSend({ host, port, secure, user, pass, from, to, subject, text }) {
  const net = require('net');
  const tls = require('tls');
  return new Promise((resolve, reject) => {
    const socket = secure ? tls.connect(port, host, { servername: host }) : net.connect(port, host);
    let buffer = '';
    let waiter = null;
    const fail = (e) => { try { socket.destroy(); } catch (_) {} reject(e); };
    socket.setTimeout(30000, () => fail(new Error('SMTP timeout')));
    socket.on('error', fail);
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let idx;
      while (waiter && (idx = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (/^\d{3}[ ]/.test(line) || /^\d{3}$/.test(line)) { const w = waiter; waiter = null; w(line); }
      }
    });
    const readReply = () => new Promise((res) => { waiter = res; });
    const cmd = async (line, expect) => {
      if (line != null) socket.write(line + '\r\n');
      const reply = await readReply();
      if (expect && !reply.startsWith(expect)) throw new Error('SMTP lỗi: ' + reply);
      return reply;
    };
    (async () => {
      try {
        await cmd(null, '220');
        await cmd('EHLO web-thi-thu', '250');
        await cmd('AUTH LOGIN', '334');
        await cmd(Buffer.from(user, 'utf8').toString('base64'), '334');
        await cmd(Buffer.from(pass, 'utf8').toString('base64'), '235');
        await cmd('MAIL FROM:<' + from + '>', '250');
        await cmd('RCPT TO:<' + to + '>', '250');
        await cmd('DATA', '354');
        const headers = [
          'From: ' + MAIL_FROM_NAME + ' <' + from + '>',
          'To: ' + to,
          'Subject: =?UTF-8?B?' + Buffer.from(subject, 'utf8').toString('base64') + '?=',
          'MIME-Version: 1.0',
          'Content-Type: text/plain; charset=UTF-8',
          '',
        ].join('\r\n');
        const body = String(text).replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
        socket.write(headers + body + '\r\n.\r\n');
        await cmd(null, '250');
        socket.write('QUIT\r\n');
        socket.end();
        resolve(true);
      } catch (e) { fail(e); }
    })();
  });
}
async function sendMail(to, subject, text) {
  if (SMTP_USER && SMTP_PASS) {
    return smtpSend({
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port: parseInt(process.env.SMTP_PORT || '465', 10),
      secure: String(process.env.SMTP_SECURE || 'true') !== 'false',
      user: SMTP_USER, pass: SMTP_PASS,
      from: MAIL_FROM_EMAIL, to, subject, text,
    });
  }
  const res = await fetch((process.env.BREVO_API_BASE || 'https://api.brevo.com') + '/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: { name: MAIL_FROM_NAME, email: MAIL_FROM_EMAIL }, to: [{ email: to }], subject, textContent: text }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error('Brevo trả mã ' + res.status);
}
// Kho hình trích từ file Word: object { <examId>: { <tên file>: {contentType, dataBase64} } }
// Từ 04/12/2026 kho hình trên Redis chuyển sang HASH
// "web-thi-thu:exam-images-h" (mỗi đề một field): kho cũ là MỘT key JSON
// chứa hình của MỌI đề, mỗi lần lưu một đề phải ghi lại toàn bộ kho, phình
// dần cho tới khi Upstash trả HTTP 413 và việc tải đề có hình bắt đầu
// thất bại. Cách đọc mới là GỘP: nền là kho cũ (key đơn — dữ liệu gốc của
// các đề đã tải trước đây, giữ nguyên không đụng vào), phủ lên bằng các
// field trong hash (hash thắng). Ghi hình mới chỉ ghi đúng field của đề
// đó (HSET), không còn ghi lại toàn bộ kho nữa.
const REDIS_IMAGES_HASH = 'web-thi-thu:exam-images-h';
async function redisHGetAllMap(key) {
  const res = await redisCmd('HGETALL', key);
  const out = {};
  if (Array.isArray(res)) {
    for (let i = 0; i + 1 < res.length; i += 2) {
      try { const v = JSON.parse(res[i + 1]); if (v && typeof v === 'object') out[res[i]] = v; } catch { /* bỏ qua field hỏng */ }
    }
  }
  return out;
}
async function loadExamImagesFresh() {
  if (!USE_REDIS) return readJSON(IMAGES_FILE, {});
  const legacy = await redisGetJSON(REDIS_IMAGES_KEY, {});
  const hashed = await redisHGetAllMap(REDIS_IMAGES_HASH).catch(() => ({}));
  return { ...legacy, ...hashed };
}
// Đệm trong tiến trình cho kho hình gộp (sửa băng thông 07/12/2026):
// bản gộp chỉ còn dùng ở vài đường quản trị tần suất thấp (xuất đề trộn,
// thống kê dung lượng) nhưng vẫn nặng ~10 MB mỗi lần đọc; đệm 120 giây
// và huỷ ngay khi có ghi hình trong cùng tiến trình.
const IMAGES_CACHE_TTL_MS = 120000;
let imagesCache = null; // { store, at }
async function loadExamImages() {
  const now = Date.now();
  if (imagesCache && now - imagesCache.at < IMAGES_CACHE_TTL_MS) return imagesCache.store;
  const store = await loadExamImagesFresh();
  imagesCache = { store, at: now };
  return store;
}
// Đọc hình của ĐÚNG một đề (sửa băng thông 07/12/2026 — đây là thủ phạm
// chính của vụ treo kho 07/12/2026: trước đây mỗi request một ảnh ở
// /img-upload đều gọi loadExamImages() tải TOÀN BỘ kho hình ~10 MB).
// Ngữ nghĩa phải khớp đúng bản gộp {...legacy, ...hashed}: hash có field
// của đề (kể cả field rỗng do deleteExamImagesFor ghi) thì field đó
// thắng tuyệt đối; hash không có field thì lấy bucket trong kho cũ.
// Đệm theo từng đề 120 giây trong tiến trình (một lớp học sinh mở cùng
// đề cùng lúc chỉ tốn một lần đọc), huỷ khi đề đó được ghi/xoá hình.
const examBucketCache = new Map(); // examId -> { bucket, at }
async function loadExamImagesFor(examId) {
  const now = Date.now();
  const hit = examBucketCache.get(examId);
  if (hit && now - hit.at < IMAGES_CACHE_TTL_MS) return hit.bucket;
  let bucket = null;
  if (!USE_REDIS) {
    const all = readJSON(IMAGES_FILE, {});
    bucket = all[examId] || null;
  } else {
    const h = await redisCmd('HGET', REDIS_IMAGES_HASH, examId).catch(() => null);
    if (h != null) {
      try { const v = JSON.parse(h); bucket = (v && typeof v === 'object') ? v : null; } catch { bucket = null; }
    } else {
      const legacy = await redisGetJSON(REDIS_IMAGES_KEY, {});
      bucket = legacy[examId] || null;
    }
  }
  examBucketCache.set(examId, { bucket, at: now });
  return bucket;
}
async function saveExamImagesFor(examId, bucket) {
  if (!USE_REDIS) { const all = readJSON(IMAGES_FILE, {}); all[examId] = bucket; writeJSON(IMAGES_FILE, all); }
  else await redisHSetJSON(REDIS_IMAGES_HASH, examId, bucket);
  imagesCache = null;
  examBucketCache.delete(examId);
}
async function deleteExamImagesFor(examId) {
  // Ghi bucket rỗng thay vì HDEL: bản đọc gộp phủ hash lên kho cũ nên chỉ
  // field rỗng mới xoá được hình của đề còn nằm trong kho cũ; HDEL sẽ làm
  // hình cũ hiện lại khi đọc gộp.
  if (!USE_REDIS) { const all = readJSON(IMAGES_FILE, {}); delete all[examId]; writeJSON(IMAGES_FILE, all); }
  else await redisHSetJSON(REDIS_IMAGES_HASH, examId, {});
  imagesCache = null;
  examBucketCache.delete(examId);
}

// ---------- Tài khoản người dùng (quản trị + giáo viên) ----------
// Quản trị chính (super-admin) KHÔNG nằm trong danh sách users: tài khoản
// "admin" luôn tồn tại, đăng nhập bằng chính biến môi trường ADMIN_PASSWORD
// như trước giờ, không khoá/xoá được. Mọi đề cũ chưa có ownerId thuộc về
// "admin". Các tài khoản giáo viên do admin tạo nằm trong kho "users", mật
// khẩu chỉ lưu dạng băm scrypt kèm salt ngẫu nhiên (không lưu mật khẩu gốc).
const SUPER_ADMIN = { id: 'admin', username: 'admin', displayName: 'Nguyễn Viết Sinh', role: 'admin' };
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64);
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  if (!salt.length || !expected.length) return false;
  const actual = crypto.scryptSync(String(pw), salt, expected.length);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
// Thông tin tài khoản trả về cho client — TUYỆT ĐỐI không kèm passwordHash
function publicUser(u) {
  return {
    id: u.id, username: u.username, displayName: u.displayName, role: u.role,
    school: u.school || '', subject: u.subject || '', email: u.email || '',
    active: u.active !== false, pendingApproval: !!u.pendingApproval, createdAt: u.createdAt || null,
  };
}
// Chủ sở hữu của một đề: trường ownerId; đề cũ chưa có thì thuộc "admin"
const ownerOf = (exam) => exam.ownerId || 'admin';

// Thông tin giáo viên chủ đề, hiện trên banner trang thi của học sinh: đề của
// ai thì hiện tên người đó. Quản trị chính hiện kèm chức danh môn học; giáo
// viên hiện tên + trường. Tài khoản chủ đề đã bị xoá thì quay về tên quản trị.
async function teacherInfoFor(exam) {
  if (ownerOf(exam) === SUPER_ADMIN.id) {
    return { teacherName: SUPER_ADMIN.displayName, teacherInfo: 'Giáo viên môn Hóa học, Trường THPT Cư M\'gar' };
  }
  const owner = (await loadUsers()).find((u) => u.id === ownerOf(exam));
  if (!owner) return { teacherName: SUPER_ADMIN.displayName, teacherInfo: '' };
  // Môn dạy và trường lấy từ hồ sơ của chính giáo viên đó (khi tạo tài khoản),
  // để trường khác, môn khác dùng nền tảng vẫn hiện đúng thông tin của họ.
  const parts = [];
  if (owner.subject) parts.push('Giáo viên môn ' + owner.subject);
  if (owner.school) parts.push(owner.school);
  return { teacherName: owner.displayName, teacherInfo: parts.join(', ') };
}

// ---------- Chuẩn hoá đáp án ----------
const isTrueVal = (v) => v === true || v === 'Đ' || v === 'D' || v === 'true' || v === 'dung' || v === 'Đúng';
function parseNum(v) {
  if (v === null || v === undefined) return NaN;
  // Bàn phím điện thoại có thể chèn dấu trừ Unicode "−" (U+2212)
  // hoặc gạch ngang "–" thay vì "-" thường: parseFloat không nhận
  // nên đáp án âm bị chấm sai (bạn báo 25/12/2026).
  let s = String(v).trim().replace(/\s/g, '').replace(/[−–—]/g, '-').replace(',', '.');
  if (/^-?\d+(?:\.\d+)?-$/.test(s)) s = '-' + s.replace(/-$/, ''); // gõ dấu trừ ở cuối: "5-" = -5
  return parseFloat(s);
}
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// Điểm Phần II theo số ý đúng trong 1 câu: 0->0, 1->0.10, 2->0.25, 3->0.50, 4->1.00
const PART2_SCALE = [0, 0.10, 0.25, 0.50, 1.00];

// Chữ ký của toàn bộ ĐÁP ÁN của đề (Phần I/II/III) — dùng để phát hiện
// lần lưu sửa đề nào có đổi đáp án so với trước (đổi lời giải/nội dung
// câu hỏi thì chữ ký không đổi).
function answersSignature(exam) {
  // Chuẩn hoá theo đúng cách gradeExam so đáp án (Phần II qua isTrueVal,
  // Phần I viết hoa, Phần III cắt khoảng trắng) để khác biệt dạng lưu trữ
  // (vd "Đ" vs true) không bị tính nhầm là đổi đáp án.
  return JSON.stringify({
    p1: (exam.part1 || []).map((q) => String(q.answer || '').toUpperCase()),
    p2: (exam.part2 || []).map((q) => (q.items || []).map((it) => (isTrueVal(it.answer) ? 'Đ' : 'S'))),
    p3: (exam.part3 || []).map((q) => String(q.answer || '').trim()),
  });
}

// Chấm lại mọi bài nộp của đề theo đáp án hiện tại của đề; chỉ cập nhật
// scorePart1/2/3 + total của bài nào lệch, điểm tự luận giữ nguyên.
// Trả { total, changed }. Dùng cho endpoint chấm lại thủ công VÀ cho cơ
// chế TỰ chấm lại khi lưu sửa đề có đổi đáp án (anh Sinh chốt tối
// 05/12/2026: sửa đáp án xong điểm phải tự chạy theo, không ấn nút).
async function regradeExamSubs(exam, allSubs) {
  let changed = 0; let total = 0;
  for (const s of allSubs.filter((x) => x.examId === exam.id)) {
    total++;
    const g = gradeExam(exam, s.answers);
    if (g.scorePart1 !== s.scorePart1 || g.scorePart2 !== s.scorePart2 || g.scorePart3 !== s.scorePart3 || g.total !== s.total) {
      s.scorePart1 = g.scorePart1; s.scorePart2 = g.scorePart2; s.scorePart3 = g.scorePart3; s.total = g.total;
      await addSub(s);
      changed++;
    }
  }
  return { total, changed };
}

// Phân bổ điểm 4 phần do giáo viên nhập cho đề CÓ Phần IV tự luận
// (exam.partScores = {p1, p2, p3, p4}, tổng đúng 10 — bạn chốt
// 07/12/2026: "yêu cầu họ nhập điểm vào 4 phần sao cho tổng là 10,
// khi nhập vào web sẽ tự chia theo đúng quy định"). Trả về null nếu
// đề chưa nhập hoặc số liệu không hợp lệ — khi đó chấm theo mặc
// định cũ (Phần I/III 0,25 điểm/câu, Phần II tối đa 1 điểm/câu,
// Phần IV thang 10 riêng).
function partScoresOf(exam) {
  const ps = exam && exam.partScores;
  if (!ps) return null;
  const v = [ps.p1, ps.p2, ps.p3, ps.p4].map((x) => (typeof x === 'number' && Number.isFinite(x) ? x : NaN));
  if (v.some((x) => !(x >= 0)) || Math.abs(v[0] + v[1] + v[2] + v[3] - 10) > 0.001) return null;
  return { p1: v[0], p2: v[1], p3: v[2], p4: v[3] };
}

// Chặn điểm vượt/hụt thang 10 (bạn chốt 15/12/2026, từ bài 11,85 điểm):
// đề chưa lưu phân bổ thì chấm mặc định chỉ đúng thang 10 với cấu trúc
// chuẩn 18–4–6. Đề mới lệch cấu trúc tự lưu điểm gợi ý quy về 10; đề cũ
// lệch thang bị cảnh báo trên thẻ và chặn mở lại/hẹn giờ tới khi giáo
// viên lưu phân bổ (đề đang mở không tắt ngang). Đề có Phần IV đã có
// chặn riêng từ trước nên không tính vào nhóm này.
function defaultMaxScore(exam) {
  return round2(0.25 * (exam.part1 || []).length + (exam.part2 || []).length + 0.25 * (exam.part3 || []).length);
}
function offScaleExam(exam) {
  if (!exam || partScoresOf(exam)) return false;
  if (Array.isArray(exam.part4) && exam.part4.length) return false;
  return Math.abs(defaultMaxScore(exam) - 10) > 0.001;
}
function suggestedPartScores(exam) {
  const l1 = (exam.part1 || []).length * 0.25, l2 = (exam.part2 || []).length, l3 = (exam.part3 || []).length * 0.25;
  const L = l1 + l2 + l3;
  if (!L) return null;
  const r = (x) => Math.round(x * 100) / 100;
  const p1 = r(10 * l1 / L), p2 = r(10 * l2 / L);
  return { p1, p2, p3: r(10 - p1 - p2), p4: 0 };
}
function offScaleError(exam) {
  return `Đề này chưa phân bổ điểm từng phần nên thang điểm đang lệch (điểm tối đa hiện là ${String(defaultMaxScore(exam)).replace('.', ',')} thay vì 10). Thầy/cô bấm lưu ở mục "Điểm từng phần" trong thẻ của đề này (điểm gợi ý đã điền sẵn, tổng đúng 10) rồi mở đề lại nhé — bài học sinh đã nộp sẽ tự chấm lại theo thang mới.`;
}

function gradeExam(exam, answers) {
  const a1 = Array.isArray(answers.part1) ? answers.part1 : [];
  const a2 = Array.isArray(answers.part2) ? answers.part2 : [];
  const a3 = Array.isArray(answers.part3) ? answers.part3 : [];
  // Có phân bổ điểm thì chia đều trong từng phần theo đúng quy
  // định: Phần I/III mỗi câu = điểm phần ÷ số câu; Phần II mỗi câu
  // tối đa = điểm phần ÷ số câu, trong câu vẫn theo thang ý đúng
  // 0,10/0,25/0,50/1,00 (tỉ lệ trên điểm tối đa của câu).
  const ps = partScoresOf(exam);
  const w1 = ps && exam.part1.length ? ps.p1 / exam.part1.length : 0.25;
  const q2max = ps && exam.part2.length ? ps.p2 / exam.part2.length : 1;
  const w3 = ps && exam.part3.length ? ps.p3 / exam.part3.length : 0.25;

  let s1 = 0;
  const detail1 = exam.part1.map((q, i) => {
    const ok = String(a1[i] || '').toUpperCase() === String(q.answer).toUpperCase();
    if (ok) s1 += w1;
    return ok;
  });

  let s2 = 0;
  const detail2 = exam.part2.map((q, i) => {
    const given = Array.isArray(a2[i]) ? a2[i] : [];
    let correctCount = 0;
    const items = q.items.map((it, j) => {
      const ok = given[j] !== null && given[j] !== undefined && isTrueVal(given[j]) === isTrueVal(it.answer);
      if (ok) correctCount++;
      return ok;
    });
    const pts = round2((PART2_SCALE[correctCount] || 0) * q2max);
    s2 += pts;
    return { correctCount, points: pts, items };
  });

  let s3 = 0;
  const detail3 = exam.part3.map((q, i) => {
    const ok = !Number.isNaN(parseNum(a3[i])) && Math.abs(parseNum(a3[i]) - parseNum(q.answer)) < 1e-9;
    if (ok) s3 += w3;
    return ok;
  });

  return {
    scorePart1: round2(s1), scorePart2: round2(s2), scorePart3: round2(s3),
    total: round2(s1 + s2 + s3),
    detail: { part1: detail1, part2: detail2, part3: detail3 },
  };
}

// Điểm tổng cuối của một bài nộp: điểm trắc nghiệm (máy chấm, trường total)
// cộng điểm tự luận do giáo viên chấm tay (trường essayScore, null khi chưa
// chấm). Đề không có Phần IV thì hai điểm bằng nhau.
function finalTotalOf(sub) {
  return round2((sub.total || 0) + (typeof sub.essayScore === 'number' ? sub.essayScore : 0));
}

// Bản đề gửi xuống trang thi: bỏ toàn bộ đáp án
// Trường shuffle (không bắt buộc, mặc định false): khi true, trang thi tự đảo
// thứ tự câu/ý/phương án ở phía học sinh; đáp án gửi lên vẫn theo thứ tự gốc
// nên server chấm như bình thường, không cần biết thứ tự đã đảo.
// Danh sách lớp được phân cho đề (tính năng Phân lớp — anh Sinh yêu cầu
// 07/12/2026): giáo viên khai sẵn các lớp của đề, học sinh CHỌN lớp
// trong danh sách thay vì gõ tay (tránh 12a4/12a04/a4/4... làm hỏng
// thống kê theo lớp). Mảng rỗng/không có trường classes = học sinh tự
// gõ lớp như trước đây.
function classListOf(exam) {
  if (!exam || !Array.isArray(exam.classes)) return [];
  return exam.classes.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim());
}
function publicExam(exam, teacher) {
  return {
    id: exam.id, title: exam.title, subject: exam.subject, grade: exam.grade,
    code: exam.code, durationMinutes: exam.durationMinutes, header: exam.header,
    shuffle: exam.shuffle === true,
    requireCode: exam.requireCode === true,
    ...(classListOf(exam).length ? { classes: classListOf(exam) } : {}),
    ...(partScoresOf(exam) ? { partScores: partScoresOf(exam) } : {}),
    ...(teacher ? { teacherName: teacher.teacherName, teacherInfo: teacher.teacherInfo } : {}),
    part1: exam.part1.map((q) => ({ question: q.question, options: q.options, ...(q.image ? { image: q.image } : {}), ...(Array.isArray(q.images) && q.images.length ? { images: q.images } : {}) })),
    part2: exam.part2.map((q) => ({ question: q.question, ...(q.image ? { image: q.image } : {}), ...(Array.isArray(q.images) && q.images.length ? { images: q.images } : {}), items: q.items.map((it) => ({ label: it.label, text: it.text })) })),
    part3: exam.part3.map((q) => ({ question: q.question, ...(q.image ? { image: q.image } : {}), ...(Array.isArray(q.images) && q.images.length ? { images: q.images } : {}) })),
    ...(Array.isArray(exam.part4) && exam.part4.length ? { part4: exam.part4.map((q) => ({ question: q.question, ...(q.image ? { image: q.image } : {}), ...(Array.isArray(q.images) && q.images.length ? { images: q.images } : {}) })) } : {}),
  };
}
// Gộp nội dung đề giáo viên sửa trực tiếp trong xem trước vào bản đang
// lưu. Chỉ nhận: nội dung câu hỏi, nội dung phương án/ý, đáp án đúng, lời
// giải. Số câu/phương án/ý phải khớp bản đang lưu; hình minh họa và mọi
// trường khác giữ nguyên từ bản đang lưu. Trả { errs, part1, part2, part3 }
// — errs khác rỗng là dữ liệu không hợp lệ, không lưu gì cả.
function mergeEditedContent(exam, body) {
  const errs = [];
  const applyExpl = (merged, e) => {
    if (typeof e.explanation === 'string') {
      const t = e.explanation.trim();
      if (t) merged.explanation = t; else delete merged.explanation;
    }
  };
  let part1 = null, part2 = null, part3 = null;
  if (!Array.isArray(body.part1) || body.part1.length !== exam.part1.length) {
    errs.push('Phần I: số câu gửi lên không khớp với đề hiện tại');
  } else {
    part1 = exam.part1.map((q, i) => {
      const e = body.part1[i] || {};
      const question = String(e.question ?? '').trim();
      if (!question) errs.push(`Phần I câu ${i + 1}: nội dung câu hỏi bị trống`);
      const keys = Object.keys(q.options || {});
      const options = {};
      for (const k of keys) {
        const t = String((e.options || {})[k] ?? '').trim();
        if (!t) errs.push(`Phần I câu ${i + 1}: phương án ${k} bị trống`);
        options[k] = t;
      }
      const answer = String(e.answer ?? '').trim().toUpperCase();
      if (!keys.includes(answer)) errs.push(`Phần I câu ${i + 1}: chưa chọn đáp án đúng hợp lệ`);
      const merged = { ...q, question, options, answer };
      // Cờ "chưa có đáp án" chỉ gỡ khi giáo viên thật sự sửa câu này ở
      // trang sửa đề (bản gửi lên không còn cờ nữa, hoặc đáp án đã đổi
      // khác đáp án tạm). Câu không đụng tới vẫn còn cờ trong bản gửi lên
      // và đáp án không đổi thì GIỮ cờ — nếu gỡ hàng loạt thì lưu một câu
      // sẽ làm mất cảnh báo của mọi câu còn thiếu khác.
      if (q.missingAnswer === true && e.missingAnswer === true && answer === q.answer) merged.missingAnswer = true;
      else delete merged.missingAnswer;
      applyExpl(merged, e);
      return merged;
    });
  }
  if (!Array.isArray(body.part2) || body.part2.length !== exam.part2.length) {
    errs.push('Phần II: số câu gửi lên không khớp với đề hiện tại');
  } else {
    part2 = exam.part2.map((q, i) => {
      const e = body.part2[i] || {};
      const question = String(e.question ?? '').trim();
      if (!question) errs.push(`Phần II câu ${i + 1}: nội dung câu hỏi bị trống`);
      const eItems = Array.isArray(e.items) ? e.items : [];
      if (eItems.length !== q.items.length) errs.push(`Phần II câu ${i + 1}: số ý gửi lên không khớp`);
      const items = q.items.map((it, j) => {
        const ei = eItems[j] || {};
        const text = String(ei.text ?? '').trim();
        if (!text) errs.push(`Phần II câu ${i + 1} ý ${it.label}: nội dung bị trống`);
        const a = String(ei.answer ?? '').trim();
        if (a !== 'Đ' && a !== 'S') errs.push(`Phần II câu ${i + 1} ý ${it.label}: đáp án phải là Đúng hoặc Sai`);
        return { ...it, text, answer: a };
      });
      const merged = { ...q, question, items };
      applyExpl(merged, e);
      return merged;
    });
  }
  if (!Array.isArray(body.part3) || body.part3.length !== exam.part3.length) {
    errs.push('Phần III: số câu gửi lên không khớp với đề hiện tại');
  } else {
    part3 = exam.part3.map((q, i) => {
      const e = body.part3[i] || {};
      const question = String(e.question ?? '').trim();
      if (!question) errs.push(`Phần III câu ${i + 1}: nội dung câu hỏi bị trống`);
      const n = typeof e.answer === 'number' ? e.answer : parseFloat(String(e.answer ?? '').replace(',', '.'));
      if (q.missingAnswer === true && !Number.isFinite(n)) {
        // Câu vẫn đang chờ bổ sung đáp án và giáo viên chưa điền: giữ
        // nguyên như bản đang lưu (kể cả cờ cảnh báo), không báo lỗi —
        // để còn lưu được các câu khác đã sửa trong cùng lần bấm Lưu.
        return { ...q };
      }
      if (!Number.isFinite(n)) errs.push(`Phần III câu ${i + 1}: đáp án phải là một số`);
      const merged = { ...q, question, answer: n };
      if (q.missingAnswer === true && e.missingAnswer === true && n === parseNum(q.answer)) merged.missingAnswer = true;
      else delete merged.missingAnswer;
      applyExpl(merged, e);
      return merged;
    });
  }
  // Phần IV tự luận (chỉ có ở đề có phần này): sửa được nội dung câu hỏi và
  // lời giải/hướng dẫn chấm; không có đáp án máy chấm
  let part4 = null;
  if (Array.isArray(exam.part4) && exam.part4.length) {
    if (!Array.isArray(body.part4) || body.part4.length !== exam.part4.length) {
      errs.push('Phần IV: số câu gửi lên không khớp với đề hiện tại');
    } else {
      part4 = exam.part4.map((q, i) => {
        const e = body.part4[i] || {};
        const question = String(e.question ?? '').trim();
        if (!question) errs.push(`Phần IV câu ${i + 1}: nội dung câu hỏi bị trống`);
        const merged = { ...q, question };
        applyExpl(merged, e);
        return merged;
      });
    }
  }
  return { errs, part1, part2, part3, part4 };
}

// Đáp án đúng — chỉ trả về sau khi đã nộp bài, hoặc trong trang admin
function answerKey(exam) {
  return {
    part1: exam.part1.map((q) => q.answer),
    part2: exam.part2.map((q) => q.items.map((it) => (isTrueVal(it.answer) ? 'Đ' : 'S'))),
    part3: exam.part3.map((q) => q.answer),
  };
}

// ---------- Cài đặt mở đáp án cho học sinh ----------
// Mỗi đề có showAnswers: "off" | "immediate" | "scheduled" và answersReleaseAt
// (thời điểm mở đáp án, dạng ISO, chỉ dùng khi "scheduled"). Đề cũ chưa có hai
// trường này thì coi như "off" (không cho xem) cho an toàn.
function answerSettings(exam) {
  const mode = ['off', 'immediate', 'scheduled'].includes(exam.showAnswers) ? exam.showAnswers : 'off';
  const at = exam.answersReleaseAt ? String(exam.answersReleaseAt) : null;
  // Điểm tối thiểu để xem đáp án (anh Sinh yêu cầu 05/12/2026, vd cài 8
  // thì học sinh đạt từ 8 trở lên mới xem được): null = không cài ngưỡng.
  const minRaw = Number(exam.answersMinScore);
  const minScore = Number.isFinite(minRaw) && minRaw > 0 ? minRaw : null;
  return { showAnswers: mode, answersReleaseAt: at, answersMinScore: minScore };
}
// Tự luận AI chấm tự động ngay khi học sinh nộp (mặc định BẬT cho đề có
// Phần IV; giáo viên tắt được ở Cài đặt đề -> essayAuto = false thì quay
// về chấm tay / AI gợi ý khi bấm nút như trước).
function essayAutoEnabled(exam) {
  return Array.isArray(exam.part4) && exam.part4.length > 0 && exam.essayAuto !== false;
}
function answersReleased(exam, now = new Date()) {
  const { showAnswers, answersReleaseAt } = answerSettings(exam);
  if (showAnswers === 'immediate') return true;
  if (showAnswers === 'scheduled' && answersReleaseAt) {
    const t = Date.parse(answersReleaseAt);
    return !Number.isNaN(t) && now.getTime() >= t;
  }
  return false;
}
// Chuẩn hoá cặp cài đặt từ dữ liệu gửi lên (file đề tải lên / trang admin).
// Trả về { showAnswers, answersReleaseAt, errs } — errs rỗng là hợp lệ.
function normalizeAnswerSettings(src) {
  const errs = [];
  let mode = src && src.showAnswers !== undefined ? src.showAnswers : 'off';
  if (!['off', 'immediate', 'scheduled'].includes(mode)) {
    errs.push('showAnswers phải là "off", "immediate" hoặc "scheduled"');
    mode = 'off';
  }
  let at = null;
  if (mode === 'scheduled') {
    at = src && src.answersReleaseAt ? String(src.answersReleaseAt) : null;
    if (!at || Number.isNaN(Date.parse(at))) errs.push('Chế độ "scheduled" cần answersReleaseAt là thời điểm hợp lệ (dạng ISO)');
    else at = new Date(at).toISOString();
  }
  let minScore = null;
  if (src && src.answersMinScore !== undefined && src.answersMinScore !== null && src.answersMinScore !== '') {
    const n = Number(src.answersMinScore);
    if (!Number.isFinite(n) || n <= 0 || n > 100) errs.push('Điểm tối thiểu để xem đáp án phải là một số lớn hơn 0 (hoặc để trống nếu không cài)');
    else minScore = n;
  }
  return { showAnswers: mode, answersReleaseAt: at, answersMinScore: minScore, errs };
}

// Chuẩn hoá một đáp án Đúng/Sai học sinh đã chọn để hiển thị khi xem lại bài
function displayTF(v) {
  if (v === null || v === undefined || v === '') return null;
  return isTrueVal(v) ? 'Đ' : 'S';
}
// Dựng nội dung xem lại bài: đáp án của học sinh cạnh đáp án đúng, đúng/sai
// từng câu/ý, kèm hướng dẫn giải (explanation) nếu đề có. Chỉ gọi khi đáp án
// đã được mở cho học sinh.
function buildReview(exam, sub) {
  const a = sub.answers || {};
  const graded = gradeExam(exam, a);
  // Nhận xét giáo viên viết riêng cho từng câu/ý của bài nộp này (bạn
  // chốt 15/12/2026): khoá "p1-<i>", "p2-<i>-<j>", "p3-<i>", "p4-<i>"
  // theo thứ tự gốc của đề; học sinh xem lại bài là thấy ngay dưới câu.
  const tc = (sub.teacherComments && typeof sub.teacherComments === 'object') ? sub.teacherComments : {};
  const a1 = Array.isArray(a.part1) ? a.part1 : [];
  const a2 = Array.isArray(a.part2) ? a.part2 : [];
  const a3 = Array.isArray(a.part3) ? a.part3 : [];
  return {
    part1: exam.part1.map((q, i) => ({
      question: q.question, options: q.options, image: q.image ?? null, images: q.images ?? null,
      studentAnswer: a1[i] === null || a1[i] === undefined ? null : String(a1[i]).toUpperCase(),
      correctAnswer: q.answer,
      correct: graded.detail.part1[i],
      explanation: q.explanation ?? null,
      teacherComment: tc['p1-' + i] || null,
    })),
    part2: exam.part2.map((q, i) => ({
      question: q.question, image: q.image ?? null, images: q.images ?? null,
      items: q.items.map((it, j) => ({
        label: it.label, text: it.text,
        studentAnswer: displayTF(Array.isArray(a2[i]) ? a2[i][j] : null),
        correctAnswer: isTrueVal(it.answer) ? 'Đ' : 'S',
        correct: graded.detail.part2[i].items[j],
        teacherComment: tc['p2-' + i + '-' + j] || null,
      })),
      explanation: q.explanation ?? null,
    })),
    part3: exam.part3.map((q, i) => ({
      question: q.question, image: q.image ?? null, images: q.images ?? null,
      studentAnswer: a3[i] === undefined ? null : a3[i],
      correctAnswer: q.answer,
      correct: graded.detail.part3[i],
      explanation: q.explanation ?? null,
      teacherComment: tc['p3-' + i] || null,
    })),
    // Phần IV tự luận: không có đáp án đúng/sai — trả bài làm của học sinh
    // (chữ + ảnh chụp) và điểm tự luận giáo viên đã chấm (null = chưa chấm)
    ...(Array.isArray(exam.part4) && exam.part4.length ? {
      part4: exam.part4.map((q, i) => {
        const e = Array.isArray(a.part4) ? a.part4[i] : null;
        return {
          question: q.question, image: q.image ?? null, images: q.images ?? null,
          studentText: e && typeof e.text === 'string' ? e.text : '',
          studentImages: e && Array.isArray(e.images) ? e.images : [],
          explanation: q.explanation ?? null,
          teacherComment: tc['p4-' + i] || null,
        };
      }),
      essayScore: typeof sub.essayScore === 'number' ? sub.essayScore : null,
    } : {}),
  };
}
function examSummary(exam, subs) {
  const settings = answerSettings(exam);
  return {
    id: exam.id, title: exam.title, subject: exam.subject, grade: exam.grade,
    code: exam.code, durationMinutes: exam.durationMinutes, header: exam.header,
    active: exam.active !== false,
    openAt: exam.openAt || null,
    closeAt: exam.closeAt || null,
    part1Count: exam.part1.length, part2Count: exam.part2.length, part3Count: exam.part3.length,
    part4Count: Array.isArray(exam.part4) ? exam.part4.length : 0,
    partScores: exam.partScores || null,
    offScale: offScaleExam(exam),
    defaultMax: defaultMaxScore(exam),
    essayAuto: exam.essayAuto !== false,
    requireCode: exam.requireCode === true,
    classes: classListOf(exam),
    showAnswers: settings.showAnswers, answersReleaseAt: settings.answersReleaseAt, answersMinScore: settings.answersMinScore,
    shuffle: exam.shuffle === true,
    submissionCount: subs ? subs.filter((s) => s.examId === exam.id).length : undefined,
  };
}

// ---------- AI duyệt đề trước khi mở cho học sinh (Google Gemini) ----------
// Luồng: giáo viên bấm "Duyệt bằng AI" -> trang quản lý gọi lần lượt 3 lượt
// POST /api/admin/ai-review (mỗi lượt MỘT phần I/II/III, tránh một request quá
// dài) -> gom các nghi vấn rồi POST /api/admin/ai-review-save để lưu báo cáo
// vào chính object đề (trường aiReview). AI CHỈ báo cáo nghi vấn, tuyệt đối
// không sửa đề; giáo viên là người quyết định cuối cùng.
const AI_REVIEW_SYSTEM_PROMPT = `Bạn là một giáo viên giàu kinh nghiệm, đang duyệt (phản biện) một đề thi trước khi cho học sinh làm. Người dùng sẽ gửi cho bạn MỘT phần của đề thi (Phần I, Phần II hoặc Phần III) kèm đáp án mà giáo viên đã đánh dấu. Nhiệm vụ của bạn là tự giải độc lập từng câu rồi đối chiếu với đáp án đã đánh dấu, và chỉ ra những chỗ nghi ngờ có sai sót.

Cách duyệt theo từng phần:
- Phần I (trắc nghiệm 4 phương án A–D): tự giải từng câu, so với đáp án chữ cái đã đánh dấu.
- Phần II (Đúng/Sai): xét TỪNG ý a, b, c, d của từng câu một cách độc lập, so với dấu Đúng/Sai đã đánh dấu; khi báo lỗi phải ghi rõ là ý nào (a/b/c/d).
- Phần III (trả lời ngắn, đáp án là một số): tự tính lại từ đầu, so với đáp án số đã đánh dấu (nếu đề có kèm lời giải, kiểm tra luôn lời giải đó).

Quy trình bắt buộc cho MỖI câu/ý, không được bỏ qua bước nào:
1) Tự giải từng bước cụ thể và chốt kết quả cuối cùng của bạn (một chữ cái, một dấu Đúng/Sai, hoặc một con số).
2) Đối chiếu kết quả đó với đáp án đã đánh dấu trong đề.
3) Chỉ khi hai kết quả KHÔNG khớp mới được kết luận là nghi vấn lệch đáp án. Nếu kết quả bạn tự giải KHỚP với đáp án đã đánh dấu thì câu/ý đó ĐÚNG — tuyệt đối không đưa vào findings vì bất kỳ lý do nào liên quan tới đáp án của câu/ý đó.

Mức độ (level) của mỗi nghi vấn:
- "error" — nhiều khả năng là lỗi thật, cần sửa trước khi cho học sinh làm. Gồm:
  + Đáp án đã đánh dấu không khớp với kết quả bạn tự giải/tự tính. Trong "detail" bắt buộc ghi rõ cả hai giá trị theo mẫu "Tôi tính ra: X; đáp án đã đánh dấu: Y" kèm lý do ngắn gọn.
  + Câu tính toán thiếu dữ kiện thiết yếu nên không giải ra được đáp án. Đặc biệt lưu ý: học sinh KHÔNG được dùng bảng tuần hoàn, nên nếu câu hỏi cần nguyên tử khối của nguyên tố mà đề không cho sẵn thì đó là thiếu dữ kiện.
  + Có hai câu trùng lặp nội dung trong cùng phần, hoặc trong một câu có hai phương án giống hệt nhau.
- "warning" — điểm cần lưu ý, giáo viên nên xem lại. Gồm:
  + Đáp án Phần III có hơn 1 chữ số thập phân (phiếu trả lời ngắn của học sinh chỉ ghi được tối đa 1 chữ số thập phân).
  + Bài tập dạng đốt cháy chất hữu cơ rồi suy ra công thức từ sản phẩm cháy (chương trình giáo dục phổ thông mới hạn chế dạng bài này).
  + Câu hỏi chỉ thiếu dữ kiện phụ, vẫn giải được nhưng phải giả định thêm.
  + Diễn đạt khó hiểu hoặc dễ gây hiểu nhầm, lỗi chính tả, ký hiệu hoá học/toán học viết sai, đáp án số thiếu đơn vị.

Nguyên tắc:
- Chỉ báo khi THẬT SỰ nghi vấn sau khi đã giải kỹ. Nếu một phần không có vấn đề gì, trả về mảng findings rỗng — đó là kết quả đúng và đáng quý, đừng cố tìm lỗi cho có.
- Tự kiểm tra trước khi chốt: với mỗi nghi vấn sắp đưa vào findings, đọc lại phần giải của chính bạn cho câu/ý đó. Nếu phần giải của bạn dẫn tới cùng đáp án đã đánh dấu, hoặc nội dung bạn sắp viết thừa nhận đáp án đã đánh dấu là đúng, thì nghi vấn đó KHÔNG hợp lệ — xoá ngay, không trả về. Nghi vấn mà phần giải và kết luận mâu thuẫn nhau là nghi vấn sai.
- Một số câu có hình minh hoạ đính kèm mà bạn không nhìn thấy được (đề sẽ ghi chú "[Câu này có hình minh hoạ đính kèm]"): bỏ qua mọi khía cạnh phụ thuộc vào hình, không báo lỗi vì "thiếu hình" hay "không đủ dữ kiện" đối với phần nội dung nằm trong hình.
- Không nhận xét về độ khó, cấu trúc đề hay những việc ngoài danh sách trên.
- Trả về DUY NHẤT một object JSON đúng định dạng sau, không thêm bất kỳ chữ nào ngoài JSON:
{"findings":[{"num":1,"level":"error","issue":"mô tả ngắn gọn vấn đề","detail":"giải thích ngắn gọn, nêu đáp án đúng nếu là lệch đáp án"}]}
Trong đó "num" là số thứ tự của câu trong phần được gửi, "level" chỉ là "error" hoặc "warning".`;

// Chuẩn hoá danh sách nghi vấn (dù đến từ AI hay từ client gửi lưu): số câu
// nguyên 1–200, level chỉ nhận "error"/"warning" (khác -> "warning"), chuỗi
// cắt tối đa 500 ký tự, tối đa 100 nghi vấn. fixedPart có giá trị khi danh
// sách chắc chắn thuộc về một phần (kết quả của một lượt gọi AI); khi lưu báo
// cáo tổng hợp thì mỗi nghi vấn tự mang trường part của nó.
// Lớp lọc cứng chống báo oan (anh Sinh chốt 01/12/2026): bản AI nhỏ đôi khi
// vẫn xếp một câu vào mục lỗi trong khi chính phần giải của nó thừa nhận đáp
// án đã đánh dấu khớp/không có lỗi (vd duyệt đề 002: detail ghi "khớp nhau,
// không có lỗi" mà vẫn báo ⛔). Lệnh duyệt đã cấm việc này nhưng AI không
// tuân thủ triệt để, nên máy chủ tự loại bỏ mọi nghi vấn mà nội dung của
// chính nó chứa cụm từ thừa nhận đáp án đúng. Các cụm từ được chọn hẹp để
// không loại nhầm nghi vấn thật (nghi vấn thật nêu hai giá trị lệch nhau, không
// bao giờ tự nhận là khớp).
const AI_ADMISSION_PHRASES = ['khớp nhau', 'không có lỗi', 'không có sai sót', 'khớp với đáp án', 'thực tế đúng', 'hoàn toàn đúng', 'đáp án chính xác'];
function findingAdmitsCorrect(issue, detail) {
  const text = (String(issue || '') + ' ' + String(detail || '')).toLowerCase();
  return AI_ADMISSION_PHRASES.some((p) => text.includes(p));
}

function sanitizeFindings(list, fixedPart) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const f of list) {
    if (!f || typeof f !== 'object') continue;
    const num = parseInt(f.num, 10);
    if (!Number.isFinite(num) || num < 1 || num > 200) continue;
    const part = fixedPart || parseInt(f.part, 10);
    if (![1, 2, 3].includes(part)) continue;
    const issue = String(f.issue ?? '').trim().slice(0, 500);
    const detail = String(f.detail ?? '').trim().slice(0, 500);
    if (findingAdmitsCorrect(issue, detail)) continue;
    out.push({
      part,
      num,
      level: f.level === 'error' ? 'error' : 'warning',
      issue,
      detail,
    });
    if (out.length >= 100) break;
  }
  return out;
}

// Chuẩn hoá map lỗi theo phần do trang quản lý gửi lên khi lưu báo cáo:
// chỉ giữ khoá '1'..'3' với chuỗi ngắn, phần nào duyệt thất bại thì có lỗi.
function sanitizePartErrors(pe) {
  const out = {};
  if (pe && typeof pe === 'object') for (const k of ['1', '2', '3']) {
    if (typeof pe[k] === 'string' && pe[k]) out[k] = pe[k].slice(0, 300);
  }
  return out;
}

// Tóm tắt báo cáo AI để gửi kèm danh sách đề cho trang quản lý (bản đầy đủ
// chỉ lấy qua endpoint riêng khi giáo viên bấm "Xem báo cáo").
function aiReviewSummary(exam) {
  const r = exam.aiReview;
  if (!r || !Array.isArray(r.findings)) return null;
  return {
    at: r.at || null, model: r.model || null, partial: !!r.partial,
    errors: r.findings.filter((f) => f.level === 'error').length,
    warnings: r.findings.filter((f) => f.level !== 'error').length,
    failedParts: r.partErrors ? Object.keys(r.partErrors).length : 0,
  };
}

// Dựng nội dung gửi cho AI: một phần của đề, kèm đáp án đã đánh dấu để AI đối
// chiếu. Câu có hình minh hoạ được ghi chú rõ để AI bỏ qua phần nội dung hình.
function buildAiReviewPrompt(exam, part) {
  const lines = [];
  lines.push(`Tên đề: ${exam.title || ''}`);
  lines.push(`Môn: ${exam.subject || ''}${exam.grade ? ' — Lớp ' + exam.grade : ''}`);
  const imgNote = (q) => (q.image || (Array.isArray(q.images) && q.images.length)) ? ' [Câu này có hình minh hoạ đính kèm]' : '';
  if (part === 1) {
    lines.push('Phần I — Trắc nghiệm: mỗi câu có 4 phương án A–D, kèm đáp án đúng do giáo viên đánh dấu.');
    (exam.part1 || []).forEach((q, i) => {
      lines.push('', `Câu ${i + 1}. ${q.question}${imgNote(q)}`);
      for (const k of ['A', 'B', 'C', 'D']) lines.push(`${k}. ${q.options ? q.options[k] ?? '' : ''}`);
      lines.push(`Đáp án đã đánh dấu: ${q.answer}`);
    });
  } else if (part === 2) {
    lines.push('Phần II — Đúng/Sai: mỗi câu có 4 ý, kèm dấu Đúng/Sai do giáo viên đánh dấu cho từng ý.');
    (exam.part2 || []).forEach((q, i) => {
      lines.push('', `Câu ${i + 1}. ${q.question}${imgNote(q)}`);
      (q.items || []).forEach((it, j) => {
        const label = it.label || 'abcd'[j] || String(j + 1);
        lines.push(`${label}) ${it.text} — Đáp án đã đánh dấu: ${isTrueVal(it.answer) ? 'Đúng' : 'Sai'}`);
      });
    });
  } else {
    lines.push('Phần III — Trả lời ngắn: đáp án là một số, kèm đáp án do giáo viên cung cấp và lời giải (nếu có).');
    (exam.part3 || []).forEach((q, i) => {
      lines.push('', `Câu ${i + 1}. ${q.question}${imgNote(q)}`);
      lines.push(`Đáp án đã đánh dấu: ${q.answer}`);
      if (q.explanation) lines.push(`Lời giải kèm theo: ${q.explanation}`);
    });
  }
  lines.push('', 'Hãy duyệt phần này theo đúng hướng dẫn và trả về JSON.');
  return lines.join('\n');
}

function aiHttpError(status, message) { const e = new Error(message); e.aiStatus = status; return e; }
// Bỏ lớp vỏ ```json ... ``` nếu mô hình bọc JSON trong khối mã markdown
function stripJsonFences(text) {
  const t = String(text || '').trim();
  const m = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return m ? m[1] : t;
}
// Đọc JSON findings từ văn bản AI trả về, chịu được các kiểu bọc ngoài mà
// model hay thêm vào: khối ```json, chữ giải thích thừa quanh JSON (cắt từ
// dấu { đầu tiên tới dấu } cuối cùng), hoặc trả thẳng một mảng findings.
// Gemini được ép JSON bằng responseMimeType nên ít gặp; GPT qua GitHub
// Models không bị ép cứng nên bản đầu chạy thật 30/11/2026 trả về dạng
// không đọc được ở cả 3 phần — hàm này là lớp cứu hộ cho trường hợp đó.
function parseFindingsText(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const tries = [stripJsonFences(raw)];
  const a = raw.indexOf('{');
  const b = raw.lastIndexOf('}');
  if (a >= 0 && b > a) tries.push(raw.slice(a, b + 1));
  for (const t of tries) {
    // Lần thử cuối: nới lỏng dấu phẩy thừa ở cuối mảng/object (model thỉnh
    // thoảng sinh JSON kiểu này, JSON.parse thuần sẽ từ chối).
    for (const cand of [t, t.replace(/,\s*([}\]])/g, '$1')]) {
      try {
        const p = JSON.parse(cand);
        if (p && Array.isArray(p.findings)) return p;
        if (Array.isArray(p)) return { findings: p };
      } catch { /* thử cách kế tiếp */ }
    }
  }
  return null;
}
// Gọi Gemini duyệt MỘT phần của đề; trả về danh sách nghi vấn đã chuẩn hoá.
// Lỗi được ném kèm aiStatus để endpoint dịch thành đúng mã HTTP theo đặc tả.
const aiDelay = (ms) => new Promise((r) => setTimeout(r, ms));

async function callGeminiReview(exam, part) {
  // Thử lần lượt: model đã cấu hình trước, rồi các model Flash hiện hành.
  // Lỗi tạm thời (404 = model không phục vụ dự án này, 429 = quá tần suất,
  // 500/503 = máy chủ AI bận, hoặc lỗi kết nối/timeout) thì thử lại 1 lần
  // sau vài giây rồi chuyển sang model kế tiếp.
  const candidates = [...new Set([GEMINI_MODEL, ...GEMINI_FALLBACK_MODELS])];
  let lastStatus = 0;
  let lastWasFormat = false;
  for (const model of candidates) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      let res = null;
      try {
        res = await fetch(`${GEMINI_API_BASE}/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': GEMINI_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: AI_REVIEW_SYSTEM_PROMPT }] },
            contents: [{ role: 'user', parts: [{ text: buildAiReviewPrompt(exam, part) }] }],
            // Không gửi temperature: các model Gemini 3.x đã bỏ tham số này.
            generationConfig: { maxOutputTokens: 16384, responseMimeType: 'application/json' },
          }),
          signal: AbortSignal.timeout(60000),
        });
      } catch { res = null; }
      // Lỗi kết nối/timeout: model đang treo, chuyển ngay model kế tiếp
      // (thử lại cùng model chỉ tốn thêm một chu kỳ chờ vô ích).
      if (!res) break;
      if (res.status === 404) { lastStatus = 404; break; }
      if ([429, 500, 503].includes(res.status)) {
        lastStatus = res.status;
        if (attempt < 2) { await aiDelay(3000); continue; }
        break;
      }
      if (!res.ok) throw aiHttpError(502, `AI đang bận hoặc lỗi (mã ${res.status}) — thử lại sau.`);
      const data = await res.json().catch(() => null);
      const cand = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
      // Bỏ qua phần "suy nghĩ" (thought) của model, chỉ lấy văn bản trả lời.
      const text = cand && cand.content && Array.isArray(cand.content.parts)
        ? cand.content.parts.filter((x) => !x.thought).map((x) => x.text || '').join('') : '';
      const parsed = parseFindingsText(text);
      if (!parsed || !Array.isArray(parsed.findings)) {
        // AI trả về định dạng không đọc được (thường do văn bản bị cắt cụt):
        // thử lại 1 lần rồi chuyển model kế tiếp, như các lỗi tạm thời khác.
        lastWasFormat = true;
        if (attempt < 2) { await aiDelay(2000); continue; }
        break;
      }
      return { findings: sanitizeFindings(parsed.findings, part), model };
    }
  }
  if (lastWasFormat && !lastStatus)
    throw aiHttpError(502, 'AI trả về định dạng không đọc được — hãy bấm duyệt lại.');
  throw aiHttpError(502, `AI đang bận hoặc lỗi (mã ${lastStatus || 'kết nối'}) — thử lại sau.`);
}

// Gọi API tương thích OpenAI (GitHub Models) duyệt MỘT phần của đề. Cùng
// chính sách thử lại/chuyển model như callGeminiReview. Khác biệt theo gói
// miễn phí của GitHub Models: mỗi request tối đa 8.000 token đầu vào (đề
// gửi theo từng phần nên vừa) và 4.000 token đầu ra (max_tokens = 4000);
// model GPT trả lời chậm hơn Gemini nên timeout nới lên 90 giây.
async function callOpenAIReview(exam, part) {
  const candidates = [...new Set([AI_MODEL, ...AI_FALLBACK_MODELS])];
  let lastStatus = 0;
  let lastWasFormat = false;
  let lastDiag = '';
  // Ép model trả JSON thuần bằng response_format khi nhà cung cấp hỗ trợ;
  // nếu bị từ chối (400) thì tự tắt cờ này và gọi lại không ép ở các lượt sau.
  let jsonMode = true;
  for (const model of candidates) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      let res = null;
      try {
        const payload = {
          model,
          messages: [
            { role: 'system', content: AI_REVIEW_SYSTEM_PROMPT },
            { role: 'user', content: buildAiReviewPrompt(exam, part) },
          ],
          max_tokens: 4000,
        };
        if (jsonMode) payload.response_format = { type: 'json_object' };
        res = await fetch(`${AI_API_BASE}/chat/completions`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${AI_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(90000),
        });
      } catch { res = null; }
      if (!res) break;
      if (res.status === 404) { lastStatus = 404; break; }
      if (res.status === 400 && jsonMode) { jsonMode = false; continue; }
      if ([429, 500, 503].includes(res.status)) {
        lastStatus = res.status;
        if (attempt < 2) { await aiDelay(3000); continue; }
        break;
      }
      if (!res.ok) throw aiHttpError(502, `AI đang bận hoặc lỗi (mã ${res.status}) — thử lại sau.`);
      // Đọc thân phản hồi dạng chữ trước rồi mới bóc JSON: nếu nhà cung cấp
      // trả thân không phải JSON thuần, res.json() nuốt mất dấu vết khiến
      // lỗi "không đọc được định dạng" không có manh mối nào để sửa.
      const rawBody = await res.text().catch(() => '');
      let data = null;
      try { data = JSON.parse(rawBody); } catch { data = null; }
      const msg = data && Array.isArray(data.choices) && data.choices[0] ? data.choices[0].message : null;
      let text = '';
      if (msg) {
        if (typeof msg.content === 'string') text = msg.content;
        else if (Array.isArray(msg.content)) text = msg.content.map((x) => (x && x.text) || '').join('');
      }
      const parsed = parseFindingsText(text);
      if (!parsed) {
        // Ghi lại manh mối của phản hồi lạ để lần duyệt sau báo cáo lỗi có
        // kèm bằng chứng (loại phản hồi, độ dài, ít chữ đầu) thay vì chỉ
        // nói "không đọc được" — phục vụ chẩn đoán từ xa qua trang quản lý.
        const fr = data && Array.isArray(data.choices) && data.choices[0] ? (data.choices[0].finish_reason || '?') : 'no-data';
        lastDiag = `finish=${fr}, len=${text.length}, head=${(text || rawBody).slice(0, 120).replace(/\s+/g, ' ')}`;
      }
      if (!parsed || !Array.isArray(parsed.findings)) {
        lastWasFormat = true;
        if (attempt < 2) { await aiDelay(2000); continue; }
        break;
      }
      return { findings: sanitizeFindings(parsed.findings, part), model };
    }
  }
  if (lastWasFormat && !lastStatus)
    throw aiHttpError(502, `AI trả về định dạng không đọc được [${lastDiag}] — hãy bấm duyệt lại.`);
  throw aiHttpError(502, `AI đang bận hoặc lỗi (mã ${lastStatus || 'kết nối'}) — thử lại sau.`);
}

// Điểm vào duy nhất của tính năng duyệt: ưu tiên GitHub Models khi đã gắn
// token, chưa có thì dùng Gemini như trước.
async function callAiReview(exam, part) {
  return AI_API_KEY ? callOpenAIReview(exam, part) : callGeminiReview(exam, part);
}

// ---------- AI chấm tự luận Phần IV (Gemini) ----------
// Khác với duyệt đề (chỉ gửi câu hỏi), chấm tự luận buộc phải gửi BÀI LÀM
// của học sinh (chữ + ảnh chụp) cho Gemini — chỉ khi giáo viên chủ động
// bấm nút chấm trong chi tiết bài nộp. AI chỉ ĐỀ XUẤT điểm kèm nhận xét;
// điểm chỉ được lưu khi giáo viên kiểm tra và bấm Lưu như chấm tay.
const AI_GRADE_SYSTEM_PROMPT = `Bạn là giáo viên chấm bài tự luận. Hãy chấm bài làm của học sinh theo từng câu, bám sát hướng dẫn chấm/đáp án tham khảo nếu đề có gửi kèm.
Nguyên tắc chấm:
- Điểm tối đa mỗi câu được ghi rõ ở từng câu; tổng điểm tối đa của cả phần được ghi ở phần mô tả đề đi kèm.
- Chấm theo ý đúng, mức độ đầy đủ và chính xác của bài làm. Bài viết tay trong ảnh có thể khó đọc — hãy cố hiểu theo ý của học sinh, đừng trừ điểm vì chữ xấu hay lỗi chính tả nhỏ.
- Câu bỏ trống hoặc lạc đề hẳn: 0 điểm.
- Cho điểm theo bước 0,25 (ví dụ 3,25; 4,5).
- Nhận xét từng câu phải CHI TIẾT, rõ ràng — không nhận xét chung chung kiểu "làm tốt". Mỗi nhận xét phải nêu cụ thể: học sinh đã làm đúng những ý nào; còn thiếu hoặc sai ý nào; và vì vậy được bao nhiêu điểm, bị trừ ở đâu. Viết 2–4 câu cho mỗi câu hỏi.
Chỉ trả về JSON thuần đúng dạng {"questions":[{"num":1,"score":4.5,"comment":"..."}],"comment":"nhận xét chung về cả phần tự luận"} — không thêm bất kỳ chữ nào ngoài JSON.`;

function buildEssayGradeParts(exam, sub) {
  const qs = Array.isArray(exam.part4) ? exam.part4 : [];
  const n = qs.length;
  // Đề đã phân bổ điểm 4 phần thì Phần IV chỉ còn p4 điểm (tổng cả
  // đề vẫn 10); chưa phân bổ thì Phần IV thang 10 riêng như cũ.
  const ps = partScoresOf(exam);
  const partTotal = ps ? ps.p4 : 10;
  const maxEach = Math.round((partTotal / n) * 100) / 100;
  const answers = (sub.answers && Array.isArray(sub.answers.part4)) ? sub.answers.part4 : [];
  const parts = [{ text: `Đề thi môn ${exam.subject || ''}${exam.grade ? ' — ' + exam.grade : ''}. Phần IV tự luận có ${n} câu, mỗi câu tối đa ${maxEach} điểm, tổng cả phần tối đa ${partTotal} điểm. Hãy chấm bài làm của học sinh dưới đây.` }];
  qs.forEach((q, i) => {
    const e = answers[i] || {};
    let t = `\n--- Câu ${i + 1} (tối đa ${maxEach} điểm) ---\nĐề bài: ${q.question}`;
    if (q.explanation) t += `\nHướng dẫn chấm / đáp án tham khảo: ${q.explanation}`;
    const text = typeof e.text === 'string' ? e.text.trim() : '';
    t += `\nBài làm của học sinh (phần gõ chữ): ${text || '(không gõ chữ)'}`;
    const imgs = Array.isArray(e.images) ? e.images : [];
    if (imgs.length) t += `\nHọc sinh còn nộp ${imgs.length} ảnh bài làm viết tay, đính kèm ngay dưới đây — hãy đọc cả ảnh để chấm câu này.`;
    else if (!text) t += '\nHọc sinh bỏ trống câu này.';
    parts.push({ text: t });
    for (const src of imgs) {
      const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(src || '');
      if (m) parts.push({ inline_data: { mime_type: m[1], data: m[2] } });
    }
  });
  return { parts, maxEach, count: n };
}

function parseJsonObjectText(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const tries = [stripJsonFences(raw)];
  const a = raw.indexOf('{');
  const b = raw.lastIndexOf('}');
  if (a >= 0 && b > a) tries.push(raw.slice(a, b + 1));
  for (const t of tries) {
    for (const cand of [t, t.replace(/,\s*([}\]])/g, '$1')]) {
      try {
        const p = JSON.parse(cand);
        if (p && typeof p === 'object' && !Array.isArray(p)) return p;
      } catch { /* thử cách kế tiếp */ }
    }
  }
  return null;
}

function sanitizeEssayGrade(parsed, count, maxEach) {
  if (!parsed || !Array.isArray(parsed.questions)) return null;
  const byNum = new Map();
  for (const q of parsed.questions) {
    const num = Number(q && q.num);
    if (!Number.isInteger(num) || num < 1 || num > count || byNum.has(num)) continue;
    let score = typeof q.score === 'number' ? q.score : parseFloat(String((q && q.score) || '').replace(',', '.'));
    if (!Number.isFinite(score)) score = 0;
    score = Math.min(maxEach, Math.max(0, Math.round(score * 4) / 4));
    byNum.set(num, { num, score, maxScore: maxEach, comment: String((q && q.comment) || '').slice(0, 600) });
  }
  if (!byNum.size) return null;
  const questions = [];
  for (let i = 1; i <= count; i++) questions.push(byNum.get(i) || { num: i, score: 0, maxScore: maxEach, comment: 'AI không chấm được câu này — thầy/cô tự chấm.' });
  const totalScore = Math.round(questions.reduce((a, q) => a + q.score, 0) * 100) / 100;
  return { questions, totalScore: Math.min(10, totalScore), comment: String(parsed.comment || '').slice(0, 800) };
}

// Gọi Gemini chấm tự luận: cùng chính sách thử lại/chuyển model như duyệt
// đề, nhưng nội dung gửi kèm cả ảnh bài làm (inline_data) và thời gian
// chờ nới lên 90 giây vì đọc ảnh chậm hơn.
async function callGeminiGrade(parts, count, maxEach, opts = {}) {
  const timeoutMs = opts.timeoutMs || 90000;
  const maxAttempts = opts.attempts || 2;
  const candidates = [...new Set([GEMINI_MODEL, ...GEMINI_FALLBACK_MODELS])];
  let lastStatus = 0;
  let lastWasFormat = false;
  for (const model of candidates) {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let res = null;
      try {
        res = await fetch(`${GEMINI_API_BASE}/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': GEMINI_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: AI_GRADE_SYSTEM_PROMPT }] },
            contents: [{ role: 'user', parts }],
            generationConfig: { maxOutputTokens: 8192, responseMimeType: 'application/json' },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch { res = null; }
      if (!res) break;
      if (res.status === 404) { lastStatus = 404; break; }
      if ([429, 500, 503].includes(res.status)) {
        lastStatus = res.status;
        if (attempt < 2) { await aiDelay(3000); continue; }
        break;
      }
      if (!res.ok) throw aiHttpError(502, `AI đang bận hoặc lỗi (mã ${res.status}) — thử lại sau.`);
      const data = await res.json().catch(() => null);
      const cand = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
      const text = cand && cand.content && Array.isArray(cand.content.parts)
        ? cand.content.parts.filter((x) => !x.thought).map((x) => x.text || '').join('') : '';
      const grade = sanitizeEssayGrade(parseJsonObjectText(text), count, maxEach);
      if (!grade) {
        lastWasFormat = true;
        if (attempt < 2) { await aiDelay(2000); continue; }
        break;
      }
      return { grade, model };
    }
  }
  if (lastWasFormat && !lastStatus)
    throw aiHttpError(502, 'AI trả về định dạng không đọc được — hãy bấm chấm lại.');
  throw aiHttpError(502, `AI đang bận hoặc lỗi (mã ${lastStatus || 'kết nối'}) — thử lại sau.`);
}

// ---------- Kiểm tra đề tải lên ----------
function validateExam(e) {
  const errs = [];
  if (!e || typeof e !== 'object') return ['File không phải JSON hợp lệ'];
  if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(e.id || '')) errs.push('id phải là slug ngắn: chữ thường, số, dấu - (ví dụ hoa12-101)');
  if (!e.title) errs.push('Thiếu title');
  if (!Number(e.durationMinutes)) errs.push('Thiếu durationMinutes (số phút)');
  if (!Array.isArray(e.part1) || !e.part1.length) errs.push('part1 phải là mảng có câu hỏi');
  // Phần II/III được phép rỗng: nhiều môn theo chương trình 2018
  // không có đủ ba phần (vd Lịch sử chỉ có Phần I + II, đề THCS chỉ
  // có trắc nghiệm + tự luận). Nội dung từng câu vẫn kiểm như thường.
  if (!Array.isArray(e.part2)) errs.push('part2 phải là mảng');
  if (!Array.isArray(e.part3)) errs.push('part3 phải là mảng');
  (e.part1 || []).forEach((q, i) => {
    if (!q.question || !q.options || !['A', 'B', 'C', 'D'].every((k) => q.options[k]) || !/^[ABCD]$/.test(q.answer || ''))
      errs.push(`part1 câu ${i + 1}: cần question, options đủ A–D và answer là A/B/C/D`);
  });
  (e.part2 || []).forEach((q, i) => {
    if (!q.question || !Array.isArray(q.items) || q.items.length !== 4) errs.push(`part2 câu ${i + 1}: cần question và đúng 4 ý`);
    else q.items.forEach((it, j) => { if (it.answer === undefined) errs.push(`part2 câu ${i + 1} ý ${j + 1}: thiếu answer (Đ/S)`); });
  });
  (e.part3 || []).forEach((q, i) => {
    // Câu đang chờ giáo viên bổ sung đáp án (cờ missingAnswer từ luồng tải
    // đề nới lỏng) thì chưa cần answer là số; giáo viên sửa ở trang sửa đề.
    if (!q.question || (q.missingAnswer !== true && Number.isNaN(parseNum(q.answer)))) errs.push(`part3 câu ${i + 1}: cần question và answer là số`);
  });
  // Phần IV tự luận (không bắt buộc): mỗi câu chỉ cần nội dung câu hỏi —
  // đáp án do học sinh làm bài và giáo viên chấm tay, không có đáp án máy
  if (e.part4 !== undefined) {
    if (!Array.isArray(e.part4)) errs.push('part4 phải là mảng câu hỏi tự luận');
    else e.part4.forEach((q, i) => { if (!q.question) errs.push(`part4 câu ${i + 1}: cần question`); });
  }
  // Hình minh họa (không bắt buộc) ở bất kỳ phần nào: trường image (một hình)
  // phải là đường dẫn dạng "/img/..." tới file trong public/img; trường
  // images (nhiều hình) là mảng đường dẫn "/img-upload/..." (hình trích từ
  // file Word, lưu trong kho dữ liệu) hoặc "/img/..."
  [['part1', e.part1], ['part2', e.part2], ['part3', e.part3], ['part4', e.part4]].forEach(([name, part]) => {
    (part || []).forEach((q, i) => {
      if (q.image !== undefined && (typeof q.image !== 'string' || !q.image.startsWith('/img/')))
        errs.push(`${name} câu ${i + 1}: image phải là đường dẫn bắt đầu bằng /img/`);
      if (q.images !== undefined && (!Array.isArray(q.images) || q.images.some((s) => typeof s !== 'string' || !(s.startsWith('/img-upload/') || s.startsWith('/img/')))))
        errs.push(`${name} câu ${i + 1}: images phải là mảng các đường dẫn bắt đầu bằng /img-upload/ hoặc /img/`);
    });
  });
  // Cài đặt mở đáp án (không bắt buộc): nếu có thì phải hợp lệ
  if (e.showAnswers !== undefined && !['off', 'immediate', 'scheduled'].includes(e.showAnswers))
    errs.push('showAnswers phải là "off", "immediate" hoặc "scheduled"');
  if (e.showAnswers === 'scheduled' && (!e.answersReleaseAt || Number.isNaN(Date.parse(e.answersReleaseAt))))
    errs.push('showAnswers là "scheduled" thì cần answersReleaseAt (thời điểm mở đáp án, dạng ISO)');
  // Đảo đề (không bắt buộc): nếu có thì phải là true/false
  if (e.shuffle !== undefined && typeof e.shuffle !== 'boolean')
    errs.push('shuffle phải là true hoặc false');
  return errs;
}

// Thông tin đề do giáo viên nhập ở form tải đề trên trang quản lý (trường
// "meta" gửi kèm khi tải file Word): tên đề, môn và thời gian KHÔNG lấy từ
// file mà lấy từ form, và ghi đè các dòng thông tin tương ứng trong file.
// Không có meta (tải lên trực tiếp qua API như trước) -> { meta: null }.
// Có meta nhưng không hợp lệ -> { error } để handler trả HTTP 400.
function validateFormMeta(meta) {
  if (meta === undefined || meta === null) return { meta: null };
  if (typeof meta !== 'object' || Array.isArray(meta)) return { error: 'Thông tin đề nhập ở form (meta) không hợp lệ' };
  const title = typeof meta.title === 'string' ? meta.title.trim() : '';
  const subject = typeof meta.subject === 'string' ? meta.subject.trim() : '';
  const durationMinutes = Number(meta.durationMinutes);
  if (!title) return { error: 'Thiếu Tên đề — hãy nhập Tên đề ở form tải đề' };
  if (title.length > 200) return { error: 'Tên đề quá dài (tối đa 200 ký tự)' };
  if (!subject) return { error: 'Thiếu Môn — hãy nhập Môn ở form tải đề' };
  if (subject.length > 60) return { error: 'Tên môn quá dài (tối đa 60 ký tự)' };
  if (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 600)
    return { error: 'Thời gian làm bài phải là số nguyên từ 5 đến 600 phút' };
  // ID đề ở form (không bắt buộc): có nhập thì ghi đè dòng "ID đề:" trong
  // file Word; để trống thì lấy ID từ file như trước.
  const idRaw = typeof meta.id === 'string' ? meta.id.trim() : '';
  const idSlug = idRaw ? slugifyId(idRaw) : '';
  if (idRaw && !idSlug)
    return { error: 'ID đề không dùng được — hãy gõ ID có chữ hoặc số (ví dụ de-ly-10); web tự chuyển thành dạng hợp lệ cho link thi' };
  // Lớp ở form (không bắt buộc): có nhập thì ghi đè dòng "Lớp:" trong file.
  const grade = typeof meta.grade === 'string' ? meta.grade.trim() : '';
  if (grade.length > 30) return { error: 'Lớp quá dài (tối đa 30 ký tự)' };
  return { meta: { title, subject, durationMinutes, id: idSlug || null, grade: grade || null } };
}

// Tự chuyển ID đề giáo viên gõ thành dạng hợp lệ cho link thi: chữ thường
// không dấu, số và dấu gạch ngang — giáo viên gõ sao cũng được, ví dụ
// "Đề Lý 10" -> "de-ly-10", "Hóa 12 (mã 101)" -> "hoa-12-ma-101". Trả ''
// nếu không còn ký tự chữ/số nào dùng được.
function slugifyId(raw) {
  let s = String(raw || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  s = s.replace(/[đĐ]/g, 'd').toLowerCase();
  s = s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length > 61) s = s.slice(0, 61).replace(/-+$/g, '');
  return s.length >= 2 ? s : '';
}

// ===== Tự giảm dung lượng hình khi tải đề =====
// Web chỉ dùng module sẵn của Node (zlib cho PNG) nên bộ giải mã/nén hình
// viết thuần JS tại đây: giải mã PNG (mọi kiểu màu phổ biến, cả ảnh xen
// kẽ Adam7) và JPEG baseline, thu nhỏ bằng nội suy song tuyến tính, rồi
// mã hóa lại thành JPEG baseline chất lượng 85. Hình nào giải mã không
// được (JPEG progressive, WebP, GIF...) thì trả null để nơi gọi báo lỗi
// như cũ. Ảnh trong suốt được ghép lên nền trắng khi chuyển sang JPEG.

const IMG_MAX_DIM = 4096;          // quá cỡ này coi như dữ liệu lỗi
const IMG_MAX_PIXELS = 40 * 1024 * 1024;

// ---------- PNG ----------
function pngDecode(buf) {
  if (!buf || buf.length < 8) return null;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) return null;
  let pos = 8, width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  let palette = null, trns = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const dataStart = pos + 8;
    if (dataStart + len > buf.length) return null;
    if (type === 'IHDR') {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlace = buf[dataStart + 12];
      if (buf[dataStart + 10] !== 0 || buf[dataStart + 11] !== 0) return null;
    } else if (type === 'PLTE') {
      palette = buf.subarray(dataStart, dataStart + len);
    } else if (type === 'tRNS') {
      trns = buf.subarray(dataStart, dataStart + len);
    } else if (type === 'IDAT') {
      idat.push(buf.subarray(dataStart, dataStart + len));
    } else if (type === 'IEND') {
      break;
    }
    pos = dataStart + len + 4;
  }
  if (!width || !height || width > IMG_MAX_DIM || height > IMG_MAX_DIM) return null;
  if (width * height > IMG_MAX_PIXELS) return null;
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) return null;
  if (![1, 2, 4, 8, 16].includes(bitDepth)) return null;
  if (colorType === 3 && bitDepth === 16) return null;
  if ((colorType === 2 || colorType === 4 || colorType === 6) && ![8, 16].includes(bitDepth)) return null;
  let raw;
  try { raw = zlib.inflateSync(Buffer.concat(idat)); } catch (e) { return null; }
  const out = Buffer.alloc(width * height * 4);
  // Đọc một mẫu (sample) tại hàng y, cột x của một pass: trả về mảng kênh
  // theo thang 0–255 (chưa áp palette).
  const bitsPerPixel = channels * bitDepth;
  function passParams(p) {
    // [xStart, yStart, xStep, yStep] theo Adam7; pass 0 = không xen kẽ
    const T = [[0, 0, 1, 1], [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
    return T[p];
  }
  function decodePass(passIdx, offset) {
    const [xs, ys, xStep, yStep] = passParams(passIdx);
    const pw = Math.ceil((width - xs) / xStep);
    const ph = Math.ceil((height - ys) / yStep);
    if (pw <= 0 || ph <= 0) return offset;
    const rowBits = pw * bitsPerPixel;
    const rowBytes = Math.ceil(rowBits / 8);
    const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8)); // byte cho bộ lọc
    let prev = Buffer.alloc(rowBytes);
    for (let row = 0; row < ph; row++) {
      if (offset + 1 + rowBytes > raw.length) return -1;
      const filter = raw[offset];
      const line = Buffer.from(raw.subarray(offset + 1, offset + 1 + rowBytes));
      offset += 1 + rowBytes;
      for (let i = 0; i < rowBytes; i++) {
        const a = i >= bpp ? line[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        let v = line[i];
        if (filter === 1) v = (v + a) & 0xff;
        else if (filter === 2) v = (v + b) & 0xff;
        else if (filter === 3) v = (v + ((a + b) >> 1)) & 0xff;
        else if (filter === 4) {
          const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
        } else if (filter !== 0) return -1;
        line[i] = v;
      }
      // Gỡ mẫu khỏi hàng đã bỏ lọc
      const y = ys + row * yStep;
      for (let col = 0; col < pw; col++) {
        const x = xs + col * xStep;
        const samples = [];
        if (bitDepth === 8) {
          for (let ch = 0; ch < channels; ch++) samples.push(line[col * channels + ch]);
        } else if (bitDepth === 16) {
          for (let ch = 0; ch < channels; ch++) samples.push(line[col * channels * 2 + ch * 2]);
        } else {
          // bitDepth 1/2/4: một kênh (xám hoặc palette)
          const bitPos = col * bitDepth;
          const byte = line[bitPos >> 3];
          const shift = 8 - bitDepth - (bitPos & 7);
          const v = (byte >> shift) & ((1 << bitDepth) - 1);
          samples.push(bitDepth === 8 ? v : Math.round(v * 255 / ((1 << bitDepth) - 1)));
        }
        const o = (y * width + x) * 4;
        if (colorType === 6) { out[o] = samples[0]; out[o + 1] = samples[1]; out[o + 2] = samples[2]; out[o + 3] = samples[3]; }
        else if (colorType === 2) { out[o] = samples[0]; out[o + 1] = samples[1]; out[o + 2] = samples[2]; out[o + 3] = 255; }
        else if (colorType === 4) { out[o] = out[o + 1] = out[o + 2] = samples[0]; out[o + 3] = samples[1]; }
        else if (colorType === 0) {
          let a = 255;
          if (trns && trns.length >= 2 && bitDepth === 8 && samples[0] === trns.readUInt16BE(0)) a = 0;
          else if (trns && trns.length >= 2 && bitDepth === 16 && samples[0] === (trns.readUInt16BE(0) >> 8)) a = 0;
          out[o] = out[o + 1] = out[o + 2] = samples[0]; out[o + 3] = a;
        } else if (colorType === 3) {
          const idx = samples[0];
          if (!palette || idx * 3 + 2 >= palette.length) return -1;
          out[o] = palette[idx * 3]; out[o + 1] = palette[idx * 3 + 1]; out[o + 2] = palette[idx * 3 + 2];
          out[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
        }
      }
      prev = line;
    }
    return offset;
  }
  if (interlace === 0) {
    if (decodePass(0, 0) < 0) return null;
  } else if (interlace === 1) {
    let off = 0;
    for (let p = 1; p <= 7; p++) { off = decodePass(p, off); if (off < 0) return null; }
  } else return null;
  return { width, height, data: out };
}

// ---------- JPEG: bảng chuẩn (Phụ lục K của đặc tả JPEG) ----------
const JPG_ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const JPG_Q_LUM = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const JPG_Q_CHR = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99];
const JPG_H_DC_L_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const JPG_H_DC_L_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const JPG_H_DC_C_BITS = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const JPG_H_DC_C_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const JPG_H_AC_L_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const JPG_H_AC_L_VALS = [0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa];
const JPG_H_AC_C_BITS = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const JPG_H_AC_C_VALS = [0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa];

function jpgBuildCodes(bits, vals) {
  // Trả về Map: symbol -> {code, len}
  const map = new Map();
  let code = 0, k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len - 1]; i++) { map.set(vals[k++], { code, len }); code++; }
    code <<= 1;
  }
  return map;
}
function jpgScaledQuant(base, quality) {
  let q = Math.max(1, Math.min(100, quality | 0));
  const scale = q < 50 ? 5000 / q : 200 - q * 2;
  return base.map((v) => Math.max(1, Math.min(255, Math.floor((v * scale + 50) / 100))));
}
// FDCT 8x8 (số thực, theo đúng định nghĩa) trên mảng 64 phần tử hàng-chính,
// ghi kết quả đã lượng tử hóa vào out (thứ tự zigzag).
const JPG_COS = [];
for (let i = 0; i < 8; i++) { JPG_COS.push([]); for (let x = 0; x < 8; x++) JPG_COS[i].push(Math.cos((2 * x + 1) * i * Math.PI / 16)); }
const JPG_ZZ_INV = new Array(64);
JPG_ZIGZAG.forEach((raster, zz) => { JPG_ZZ_INV[raster] = zz; });
function jpgFdctQuant(block, quant, out) {
  const tmp = new Float64Array(64);
  for (let y = 0; y < 8; y++) {
    for (let u = 0; u < 8; u++) {
      let s = 0;
      for (let x = 0; x < 8; x++) s += block[y * 8 + x] * JPG_COS[u][x];
      tmp[y * 8 + u] = s;
    }
  }
  for (let v = 0; v < 8; v++) {
    for (let u = 0; u < 8; u++) {
      let s = 0;
      for (let y = 0; y < 8; y++) s += tmp[y * 8 + u] * JPG_COS[v][y];
      const cu = u === 0 ? Math.SQRT1_2 : 1, cv = v === 0 ? Math.SQRT1_2 : 1;
      const coef = 0.25 * cu * cv * s;
      const rasterIdx = v * 8 + u;
      out[JPG_ZZ_INV[rasterIdx]] = Math.round(coef / quant[rasterIdx]);
    }
  }
}
function jpegEncode(img, quality) {
  const { width, height, data } = img;
  if (!width || !height || width > IMG_MAX_DIM || height > IMG_MAX_DIM) return null;
  const qLum = jpgScaledQuant(JPG_Q_LUM, quality);
  const qChr = jpgScaledQuant(JPG_Q_CHR, quality);
  const dcL = jpgBuildCodes(JPG_H_DC_L_BITS, JPG_H_DC_L_VALS);
  const dcC = jpgBuildCodes(JPG_H_DC_C_BITS, JPG_H_DC_C_VALS);
  const acL = jpgBuildCodes(JPG_H_AC_L_BITS, JPG_H_AC_L_VALS);
  const acC = jpgBuildCodes(JPG_H_AC_C_BITS, JPG_H_AC_C_VALS);
  const bytes = [];
  const push16 = (v) => { bytes.push((v >> 8) & 255, v & 255); };
  const marker = (m) => { bytes.push(0xff, m); };
  marker(0xd8); // SOI
  marker(0xe0); push16(16); // APP0 JFIF
  bytes.push(0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0);
  const writeDqt = (id, q) => { marker(0xdb); push16(3 + 64); bytes.push(id); for (let i = 0; i < 64; i++) bytes.push(q[JPG_ZIGZAG[i]]); };
  writeDqt(0, qLum); writeDqt(1, qChr);
  marker(0xc0); push16(8 + 3 * 3); bytes.push(8); push16(height); push16(width); bytes.push(3);
  bytes.push(1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1); // SOF0: 3 thành phần, lấy mẫu 4:4:4
  const writeDht = (cls, id, bits, vals) => {
    marker(0xc4); push16(3 + 16 + vals.length); bytes.push((cls << 4) | id);
    for (const b of bits) bytes.push(b);
    for (const v of vals) bytes.push(v);
  };
  writeDht(0, 0, JPG_H_DC_L_BITS, JPG_H_DC_L_VALS);
  writeDht(1, 0, JPG_H_AC_L_BITS, JPG_H_AC_L_VALS);
  writeDht(0, 1, JPG_H_DC_C_BITS, JPG_H_DC_C_VALS);
  writeDht(1, 1, JPG_H_AC_C_BITS, JPG_H_AC_C_VALS);
  marker(0xda); push16(6 + 2 * 3); bytes.push(3);
  bytes.push(1, 0x00, 2, 0x11, 3, 0x11); bytes.push(0, 63, 0); // SOS
  // --- dữ liệu quét ---
  let bitBuf = 0, bitCnt = 0;
  const scan = [];
  function putBits(code, len) {
    code &= (1 << len) - 1;
    bitBuf = (bitBuf << len) | code; bitCnt += len;
    while (bitCnt >= 8) {
      const b = (bitBuf >> (bitCnt - 8)) & 255;
      scan.push(b); if (b === 0xff) scan.push(0);
      bitCnt -= 8; bitBuf &= (1 << bitCnt) - 1;
    }
  }
  function putVal(v, len) { if (len) putBits(v, len); }
  function encodeBlock(coefs, prevDc, dcTab, acTab) {
    const diff = coefs[0] - prevDc;
    let size = 0; { let t = Math.abs(diff); while (t) { size++; t >>= 1; } }
    const dcE = dcTab.get(size); putBits(dcE.code, dcE.len);
    if (size) putVal(diff >= 0 ? diff : diff - 1, size);
    let run = 0;
    for (let i = 1; i < 64; i++) {
      if (coefs[i] === 0) { run++; continue; }
      while (run > 15) { const e = acTab.get(0xf0); putBits(e.code, e.len); run -= 16; }
      let sz = 0; { let t = Math.abs(coefs[i]); while (t) { sz++; t >>= 1; } }
      const e = acTab.get((run << 4) | sz); putBits(e.code, e.len);
      putVal(coefs[i] >= 0 ? coefs[i] : coefs[i] - 1, sz);
      run = 0;
    }
    if (run) { const e = acTab.get(0); putBits(e.code, e.len); }
    return coefs[0];
  }
  let prevY = 0, prevCb = 0, prevCr = 0;
  const blk = new Float64Array(64);
  const coef = new Int32Array(64);
  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      for (let comp = 0; comp < 3; comp++) {
        for (let y = 0; y < 8; y++) {
          for (let x = 0; x < 8; x++) {
            const px = Math.min(bx + x, width - 1), py = Math.min(by + y, height - 1);
            const o = (py * width + px) * 4;
            const a = data[o + 3] / 255;
            const r = data[o] * a + 255 * (1 - a);
            const g = data[o + 1] * a + 255 * (1 - a);
            const b = data[o + 2] * a + 255 * (1 - a);
            let v;
            if (comp === 0) v = 0.299 * r + 0.587 * g + 0.114 * b;
            else if (comp === 1) v = -0.16873589 * r - 0.33126411 * g + 0.5 * b + 128;
            else v = 0.5 * r - 0.41868759 * g - 0.08131241 * b + 128;
            blk[y * 8 + x] = v - 128;
          }
        }
        jpgFdctQuant(blk, comp === 0 ? qLum : qChr, coef);
        if (comp === 0) prevY = encodeBlock(coef, prevY, dcL, acL);
        else if (comp === 1) prevCb = encodeBlock(coef, prevCb, dcC, acC);
        else prevCr = encodeBlock(coef, prevCr, dcC, acC);
      }
    }
  }
  if (bitCnt) putBits((1 << (8 - bitCnt)) - 1, 8 - bitCnt); // đệm bit 1
  const out = Buffer.concat([Buffer.from(bytes), Buffer.from(scan), Buffer.from([0xff, 0xd9])]);
  return out;
}

// ---------- JPEG giải mã (baseline, Huffman, có restart marker) ----------
function jpgHuffTable(bits, vals) {
  // Bảng tra: khóa (len<<16)|code -> symbol; và maxCode theo len
  const map = new Map(); const maxCode = new Array(17).fill(-1); const valPtr = new Array(17).fill(0);
  let code = 0, k = 0;
  for (let len = 1; len <= 16; len++) {
    if (bits[len - 1]) { valPtr[len] = k; }
    for (let i = 0; i < bits[len - 1]; i++) { map.set((len << 20) | code, vals[k++]); code++; }
    if (bits[len - 1]) maxCode[len] = code - 1;
    code <<= 1;
  }
  return { map, maxCode, valPtr, bits, vals };
}
function jpegDecode(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let pos = 2;
  const quantTables = {};
  const dcTables = {}, acTables = {};
  let frame = null;
  let restartInterval = 0;
  let scanData = null;
  const read16 = (p) => (buf[p] << 8) | buf[p + 1];
  while (pos + 1 < buf.length) {
    if (buf[pos] !== 0xff) return null;
    let m = buf[pos + 1];
    while (m === 0xff) { pos++; m = buf[pos + 1]; } // byte đệm
    if (m === 0xd8) { pos += 2; continue; }
    if (m === 0xd9) break;
    if (m >= 0xd0 && m <= 0xd7) { pos += 2; continue; }
    if (m === 0x01) { pos += 2; continue; }
    const segLen = read16(pos + 2);
    if (segLen < 2 || pos + 2 + segLen > buf.length) return null;
    const seg = pos + 4;
    if (m === 0xdb) { // DQT
      let p = seg; const end = seg + segLen - 2;
      while (p < end) {
        const pq = buf[p] >> 4, tq = buf[p] & 15; p++;
        const table = new Float64Array(64);
        if (pq === 0) { for (let i = 0; i < 64; i++) table[JPG_ZIGZAG[i]] = buf[p++]; }
        else { for (let i = 0; i < 64; i++) { table[JPG_ZIGZAG[i]] = (buf[p] << 8) | buf[p + 1]; p += 2; } }
        quantTables[tq] = table;
      }
    } else if (m === 0xc4) { // DHT
      let p = seg; const end = seg + segLen - 2;
      while (p < end) {
        const cls = buf[p] >> 4, id = buf[p] & 15; p++;
        const bits = Array.from(buf.subarray(p, p + 16)); p += 16;
        const total = bits.reduce((a, b) => a + b, 0);
        const vals = Array.from(buf.subarray(p, p + total)); p += total;
        const tab = jpgHuffTable(bits, vals);
        if (cls === 0) dcTables[id] = tab; else acTables[id] = tab;
      }
    } else if (m === 0xc0 || m === 0xc1) { // SOF0 / SOF1
      const prec = buf[seg];
      if (prec !== 8) return null;
      const height = read16(seg + 1), width = read16(seg + 3);
      if (!width || !height || width > IMG_MAX_DIM || height > IMG_MAX_DIM || width * height > IMG_MAX_PIXELS) return null;
      const n = buf[seg + 5];
      const comps = [];
      for (let i = 0; i < n; i++) {
        const o = seg + 6 + i * 3;
        comps.push({ id: buf[o], h: buf[o + 1] >> 4, v: buf[o + 1] & 15, tq: buf[o + 2] });
      }
      frame = { width, height, comps };
    } else if (m === 0xc2 || m === 0xc3 || m === 0xc5 || m === 0xc6 || m === 0xc7 || m === 0xc9 || m === 0xca || m === 0xcb || m === 0xcd || m === 0xce || m === 0xcf) {
      return null; // progressive / lossless / 12-bit... — chưa hỗ trợ
    } else if (m === 0xdd) { // DRI
      restartInterval = read16(seg);
    } else if (m === 0xda) { // SOS
      const ns = buf[seg];
      const scanComps = [];
      for (let i = 0; i < ns; i++) {
        const o = seg + 1 + i * 2;
        scanComps.push({ id: buf[o], td: buf[o + 1] >> 4, ta: buf[o + 1] & 15 });
      }
      scanData = { comps: scanComps, start: pos + 2 + segLen };
      break;
    }
    pos += 2 + segLen;
  }
  if (!frame || !scanData) return null;
  if (frame.comps.length !== 1 && frame.comps.length !== 3 && frame.comps.length !== 4) return null;
  const comps = frame.comps.map((c) => {
    const sc = scanData.comps.find((s) => s.id === c.id);
    if (!sc) return null;
    return { ...c, dc: dcTables[sc.td], ac: acTables[sc.ta], q: quantTables[c.tq], predDc: 0 };
  });
  if (comps.some((c) => !c || !c.dc || !c.ac || !c.q)) return null;
  const maxH = Math.max(...comps.map((c) => c.h));
  const maxV = Math.max(...comps.map((c) => c.v));
  const mcux = Math.ceil(frame.width / (8 * maxH));
  const mcuy = Math.ceil(frame.height / (8 * maxV));
  // Bộ đọc bit trên dữ liệu quét (xử lý 0xff00 và marker restart)
  let bp = scanData.start, bitBuf = 0, bitCnt = 0;
  function fill() {
    while (bitCnt <= 24 && bp < buf.length) {
      let b = buf[bp];
      if (b === 0xff) {
        const nb = buf[bp + 1];
        if (nb === 0x00) { bp += 2; }
        else break; // marker — dừng nạp
      } else bp++;
      bitBuf = (bitBuf << 8) | b; bitCnt += 8;
    }
  }
  function getBits(n) {
    if (!n) return 0;
    fill();
    if (bitCnt < n) return -1;
    const v = (bitBuf >> (bitCnt - n)) & ((1 << n) - 1);
    bitCnt -= n; bitBuf &= (1 << bitCnt) - 1;
    return v;
  }
  function huffDecode(tab) {
    let code = 0;
    for (let len = 1; len <= 16; len++) {
      const bit = getBits(1);
      if (bit < 0) return -1;
      code = (code << 1) | bit;
      const sym = tab.map.get((len << 20) | code);
      if (sym !== undefined) return sym;
    }
    return -1;
  }
  function receiveExtend(n) {
    if (!n) return 0;
    const v = getBits(n);
    if (v < 0) return null;
    return v < (1 << (n - 1)) ? v - ((1 << n) - 1) : v;
  }
  const coef = new Float64Array(64);
  function decodeBlock(comp, out) {
    const dcSym = huffDecode(comp.dc);
    if (dcSym < 0) return false;
    const diff = receiveExtend(dcSym);
    if (diff === null) return false;
    comp.predDc += diff;
    out[JPG_ZIGZAG[0]] = comp.predDc * comp.q[0];
    for (let i = 1; i < 64; i++) out[JPG_ZIGZAG[i]] = 0;
    let k = 1;
    while (k < 64) {
      const sym = huffDecode(comp.ac);
      if (sym < 0) return false;
      const run = sym >> 4, size = sym & 15;
      if (size === 0) {
        if (run !== 15) break; // EOB
        k += 16; continue;
      }
      k += run;
      if (k >= 64) return false;
      const v = receiveExtend(size);
      if (v === null) return false;
      const raster = JPG_ZIGZAG[k];
      out[raster] = v * comp.q[raster];
      k++;
    }
    return true;
  }
  function idctBlock(inp, outArr, stride, ox, oy, cw, chh) {
    // IDCT số thực, ghi vào mặt phẳng outArr (stride = chiều rộng mặt phẳng)
    const tmp = new Float64Array(64);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        let s = 0;
        for (let u = 0; u < 8; u++) s += (u === 0 ? Math.SQRT1_2 : 1) * inp[y * 8 + u] * JPG_COS[u][x];
        tmp[y * 8 + x] = s * 0.5;
      }
    }
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        let s = 0;
        for (let v = 0; v < 8; v++) s += (v === 0 ? Math.SQRT1_2 : 1) * tmp[v * 8 + x] * JPG_COS[v][y];
        const val = s * 0.5 + 128;
        const px = ox + x, py = oy + y;
        if (px < cw && py < chh) outArr[py * stride + px] = val;
      }
    }
  }
  // Mặt phẳng từng thành phần (kích thước theo lấy mẫu của chính nó)
  for (const c of comps) {
    c.planeW = Math.ceil(frame.width * c.h / maxH);
    c.planeH = Math.ceil(frame.height * c.v / maxV);
    c.plane = new Float64Array(Math.ceil(c.planeW / 8) * 8 * Math.ceil(c.planeH / 8) * 8);
    c.stride = Math.ceil(c.planeW / 8) * 8;
  }
  let restartsLeft = restartInterval;
  const block = new Float64Array(64);
  for (let my = 0; my < mcuy; my++) {
    for (let mx = 0; mx < mcux; mx++) {
      if (restartInterval && restartsLeft === 0) {
        // Bỏ qua marker restart tại vị trí hiện tại
        while (bp + 1 < buf.length && !(buf[bp] === 0xff && buf[bp + 1] >= 0xd0 && buf[bp + 1] <= 0xd7)) bp++;
        if (bp + 1 >= buf.length) return null;
        bp += 2; bitBuf = 0; bitCnt = 0;
        for (const c of comps) c.predDc = 0;
        restartsLeft = restartInterval;
      }
      for (const c of comps) {
        for (let byy = 0; byy < c.v; byy++) {
          for (let bxx = 0; bxx < c.h; bxx++) {
            if (!decodeBlock(c, block)) return null;
            idctBlock(block, c.plane, c.stride, (mx * c.h + bxx) * 8, (my * c.v + byy) * 8, c.planeW, c.planeH);
          }
        }
      }
      if (restartInterval) restartsLeft--;
    }
  }
  // Ghép thành RGBA (lấy mẫu lên bằng nội suy song tuyến tính đơn giản:
  // ánh xạ tọa độ tỉ lệ về mặt phẳng của thành phần)
  const out = Buffer.alloc(frame.width * frame.height * 4);
  function sampleAt(c, x, y) {
    const sx = (x + 0.5) * c.planeW / frame.width - 0.5;
    const sy = (y + 0.5) * c.planeH / frame.height - 0.5;
    const x0 = Math.floor(sx), y0 = Math.floor(sy);
    const fx = sx - x0, fy = sy - y0;
    function px(xx, yy) {
      xx = Math.max(0, Math.min(c.planeW - 1, xx)); yy = Math.max(0, Math.min(c.planeH - 1, yy));
      return c.plane[yy * c.stride + xx];
    }
    return px(x0, y0) * (1 - fx) * (1 - fy) + px(x0 + 1, y0) * fx * (1 - fy) + px(x0, y0 + 1) * (1 - fx) * fy + px(x0 + 1, y0 + 1) * fx * fy;
  }
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  for (let y = 0; y < frame.height; y++) {
    for (let x = 0; x < frame.width; x++) {
      const o = (y * frame.width + x) * 4;
      if (comps.length === 1) {
        const g = clamp(sampleAt(comps[0], x, y));
        out[o] = out[o + 1] = out[o + 2] = g; out[o + 3] = 255;
      } else if (comps.length === 3) {
        const yy = sampleAt(comps[0], x, y);
        const cb = sampleAt(comps[1], x, y) - 128;
        const cr = sampleAt(comps[2], x, y) - 128;
        out[o] = clamp(yy + 1.402 * cr);
        out[o + 1] = clamp(yy - 0.344136286 * cb - 0.714136286 * cr);
        out[o + 2] = clamp(yy + 1.772 * cb);
        out[o + 3] = 255;
      } else {
        // CMYK Adobe: đảo ngược
        const c0 = 255 - sampleAt(comps[0], x, y), c1 = 255 - sampleAt(comps[1], x, y);
        const c2 = 255 - sampleAt(comps[2], x, y), k = 255 - sampleAt(comps[3], x, y);
        out[o] = clamp(255 - Math.min(255, c0 + k));
        out[o + 1] = clamp(255 - Math.min(255, c1 + k));
        out[o + 2] = clamp(255 - Math.min(255, c2 + k));
        out[o + 3] = 255;
      }
    }
  }
  return { width: frame.width, height: frame.height, data: out };
}

// ---------- Thu nhỏ + hàm gộp ----------
function imgResize(img, newW, newH) {
  const { width, height, data } = img;
  const out = Buffer.alloc(newW * newH * 4);
  const xRatio = width / newW, yRatio = height / newH;
  for (let y = 0; y < newH; y++) {
    const sy = (y + 0.5) * yRatio - 0.5;
    const y0 = Math.floor(sy), fy = sy - y0;
    for (let x = 0; x < newW; x++) {
      const sx = (x + 0.5) * xRatio - 0.5;
      const x0 = Math.floor(sx), fx = sx - x0;
      const o = (y * newW + x) * 4;
      for (let ch = 0; ch < 4; ch++) {
        function px(xx, yy) {
          xx = Math.max(0, Math.min(width - 1, xx)); yy = Math.max(0, Math.min(height - 1, yy));
          return data[(yy * width + xx) * 4 + ch];
        }
        out[o + ch] = Math.round(px(x0, y0) * (1 - fx) * (1 - fy) + px(x0 + 1, y0) * fx * (1 - fy) + px(x0, y0 + 1) * (1 - fx) * fy + px(x0 + 1, y0 + 1) * fx * fy);
      }
    }
  }
  return { width: newW, height: newH, data: out };
}
// Tự giảm dung lượng một hình về tối đa maxBytes: giải mã (PNG/JPEG),
// mã lại JPEG q85; nếu vẫn lớn thì thu nhỏ dần (x0,8 mỗi vòng, tối thiểu
// 480px chiều rộng). Trả {data, ext:'jpg'} hoặc null nếu không xử lý được.
function shrinkImage(data, ext, maxBytes) {
  const e = (ext || '').toLowerCase();
  let img = null;
  if (e === 'png') img = pngDecode(data);
  else if (e === 'jpg' || e === 'jpeg') img = jpegDecode(data);
  if (!img) return null;
  let cur = img;
  for (let round = 0; round < 8; round++) {
    const enc = jpegEncode(cur, 85);
    if (!enc) return null;
    if (enc.length <= maxBytes) return { data: enc, ext: 'jpg' };
    if (cur.width <= 480) break;
    const nw = Math.max(480, Math.floor(cur.width * 0.8));
    const nh = Math.max(1, Math.floor(cur.height * nw / cur.width));
    cur = imgResize(cur, nw, nh);
  }
  const enc = jpegEncode(cur, 85);
  return enc && enc.length <= maxBytes ? { data: enc, ext: 'jpg' } : null;
}

// ---------- Đọc file Word (.docx) theo file mẫu ----------
// Giáo viên soạn đề trong file Word mẫu (mau-de-thi.docx): đáp án đúng được
// TÔ ĐỎ hoặc GẠCH CHÂN. Riêng Phần II: ý ĐÚNG thì tô đỏ/gạch chân ngay trên
// nội dung của ý, ý SAI thì để nguyên không đánh dấu (cách ghi cũ — cuối ý
// có "— Đúng / Sai" và đánh dấu vào chữ đúng — vẫn được nhận). Phần III ghi
// đáp án (bắt buộc là số) ở dòng "Đáp án: ..."; dòng "Lời giải: ..." (không
// bắt buộc) thành hướng dẫn giải của câu. Hình minh họa chèn trong file
// Word (ở bất kỳ dòng nào thuộc một câu hỏi) được tự trích ra và gắn vào
// câu đó; hình ở khu vực hướng dẫn/thông tin đầu file thì bỏ qua. Bộ đọc
// dưới đây chỉ dùng module có sẵn của Node: tự giải nén zip (zlib) và đọc
// word/document.xml, giữ lại định dạng đỏ/gạch chân của từng run chữ.
// Đọc toàn bộ các phần (entry) của file zip .docx thành Map tên -> Buffer
function docxEntries(buf, requireDocument = true) {
  // Tìm bản ghi End Of Central Directory ở cuối file zip
  let eocd = -1;
  const scanFrom = Math.max(0, buf.length - 66000);
  for (let i = buf.length - 22; i >= scanFrom; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('file không đúng định dạng .docx (không đọc được cấu trúc zip)');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28);
    const elen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const lhOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    const lnLen = buf.readUInt16LE(lhOff + 26);
    const leLen = buf.readUInt16LE(lhOff + 28);
    const start = lhOff + 30 + lnLen + leLen;
    const comp = buf.subarray(start, start + csize);
    let data;
    if (method === 0) data = Buffer.from(comp);
    else if (method === 8) data = zlib.inflateRawSync(comp);
    else throw new Error('file .docx dùng kiểu nén không hỗ trợ');
    entries.set(name, data);
    off += 46 + nlen + elen + clen;
  }
  if (requireDocument && !entries.has('word/document.xml'))
    throw new Error('file .docx thiếu phần nội dung (word/document.xml) — hãy dùng file Word mẫu của hệ thống');
  return entries;
}
// Đọc word/_rels/document.xml.rels: ánh xạ Id quan hệ -> tên entry trong
// zip. Target của hình thường có dạng "media/image1.png" (tương đối từ
// thư mục word/) hoặc "/word/media/image1.png" (tuyệt đối trong gói).
function docxImageTargets(entries) {
  const map = new Map();
  const relsBuf = entries.get('word/_rels/document.xml.rels');
  if (!relsBuf) return map;
  const xml = relsBuf.toString('utf8');
  const re = /<Relationship\b[^>]*>/g;
  let m;
  while ((m = re.exec(xml))) {
    const id = (m[0].match(/\bId="([^"]+)"/) || [])[1];
    const target = (m[0].match(/\bTarget="([^"]+)"/) || [])[1];
    if (!id || !target) continue;
    const raw = target.startsWith('/') ? target.slice(1) : 'word/' + target;
    const segs = [];
    for (const seg of raw.split('/')) {
      if (seg === '..') segs.pop();
      else if (seg !== '.' && seg !== '') segs.push(seg);
    }
    map.set(id, segs.join('/'));
  }
  return map;
}
function xmlUnescape(s) {
  return s.replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (whole, g) => {
    if (g === 'amp') return '&';
    if (g === 'lt') return '<';
    if (g === 'gt') return '>';
    if (g === 'quot') return '"';
    if (g === 'apos') return "'";
    const code = (g[1] === 'x' || g[1] === 'X') ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
  });
}
// Màu được coi là "đỏ": kênh đỏ cao, hai kênh xanh lá/xanh dương thấp
// (bắt được FF0000, C00000, E00000... mà Word hay dùng cho chữ đỏ).
function isRedColor(val) {
  if (!/^[0-9a-fA-F]{6}$/.test(val || '')) return false;
  const r = parseInt(val.slice(0, 2), 16);
  const g = parseInt(val.slice(2, 4), 16);
  const b = parseInt(val.slice(4, 6), 16);
  return r >= 0xC0 && g <= 0x60 && b <= 0x60;
}
// ----- Chuyển công thức Word thành chữ thường -----
// Ánh xạ ký tự thường -> chỉ số dưới / chỉ số trên Unicode, dùng cho cả hai
// trường hợp: chỉ số trong công thức Equation Editor (OMML) và run chữ thường
// được định dạng hạ/thăng chỉ số bằng <w:vertAlign>. Ký tự nào không có dạng
// chỉ số trong Unicode thì giữ nguyên.
const SUB_CHARS = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
  '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎',
  'a': 'ₐ', 'e': 'ₑ', 'h': 'ₕ', 'i': 'ᵢ', 'j': 'ⱼ', 'k': 'ₖ', 'l': 'ₗ', 'm': 'ₘ',
  'n': 'ₙ', 'o': 'ₒ', 'p': 'ₚ', 'r': 'ᵣ', 's': 'ₛ', 't': 'ₜ', 'u': 'ᵤ', 'v': 'ᵥ', 'x': 'ₓ',
};
const SUP_CHARS = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾',
  'a': 'ᵃ', 'b': 'ᵇ', 'c': 'ᶜ', 'd': 'ᵈ', 'e': 'ᵉ', 'g': 'ᵍ', 'h': 'ʰ', 'i': 'ⁱ', 'j': 'ʲ',
  'k': 'ᵏ', 'l': 'ˡ', 'm': 'ᵐ', 'n': 'ⁿ', 'o': 'ᵒ', 'p': 'ᵖ', 'r': 'ʳ', 's': 'ˢ', 't': 'ᵗ',
  'u': 'ᵘ', 'v': 'ᵛ', 'w': 'ʷ', 'x': 'ˣ', 'y': 'ʸ', 'z': 'ᶻ',
};
function mapScriptChars(text, table) {
  let out = '';
  for (const ch of text) out += table[ch] || ch;
  return out;
}
// Ký hiệu chèn bằng Insert → Symbol với font "Symbol" cổ điển KHÔNG nằm
// trong <w:t> mà là phần tử <w:sym w:font="Symbol" w:char="F061"/> — mã
// char dạng hex, thường ở vùng F0xx (trừ 0xF000 được byte gốc). Bảng ánh xạ
// byte gốc -> ký tự Unicode cho font Symbol (chữ Hy Lạp + ký hiệu toán);
// mã nào ngoài bảng thì quay về ký tự ASCII in được nếu có, không thì bỏ
// qua — không bao giờ làm hỏng cả file vì một <w:sym>.
const SYMBOL_FONT_MAP = {
  0x61: 'α', 0x62: 'β', 0x63: 'χ', 0x64: 'δ', 0x65: 'ε', 0x66: 'φ', 0x67: 'γ',
  0x68: 'η', 0x69: 'ι', 0x6A: 'ϕ', 0x6B: 'κ', 0x6C: 'λ', 0x6D: 'μ', 0x6E: 'ν',
  0x6F: 'ο', 0x70: 'π', 0x71: 'θ', 0x72: 'ρ', 0x73: 'σ', 0x74: 'τ', 0x75: 'υ',
  0x76: 'ϖ', 0x77: 'ω', 0x78: 'ξ', 0x79: 'ψ', 0x7A: 'ζ',
  0x41: 'Α', 0x42: 'Β', 0x43: 'Χ', 0x44: 'Δ', 0x45: 'Ε', 0x46: 'Φ', 0x47: 'Γ',
  0x48: 'Η', 0x49: 'Ι', 0x4B: 'Κ', 0x4C: 'Λ', 0x4D: 'Μ', 0x4E: 'Ν', 0x4F: 'Ο',
  0x50: 'Π', 0x51: 'Θ', 0x52: 'Ρ', 0x53: 'Σ', 0x54: 'Τ', 0x55: 'Υ', 0x57: 'Ω',
  0x58: 'Ξ', 0x59: 'Ψ', 0x5A: 'Ζ',
  0xA5: '∞', 0xB1: '±', 0xB3: '≥', 0xA3: '≤', 0xB9: '≠', 0xBB: '≈', 0xB0: '°',
  0xAE: '→', 0xAB: '↔', 0xAD: '↑', 0xAF: '↓', 0xB6: '∂', 0xD6: '√', 0xF2: '∫',
  0xE5: '∑', 0xD5: '∏', 0xCE: '∈', 0xCF: '∉', 0xC7: '∩', 0xC8: '∪', 0xCC: '⊂',
  0xC9: '⊃', 0xD0: '∠', 0xA2: '′', 0xA7: '§', 0xD7: '×', 0xF7: '÷',
};
function symChar(font, charHex) {
  const cp = parseInt(charHex, 16);
  if (Number.isNaN(cp)) return '';
  const base = cp >= 0xF000 ? cp - 0xF000 : cp;
  if (font === 'Symbol' && SYMBOL_FONT_MAP[base]) return SYMBOL_FONT_MAP[base];
  if (base >= 0x21 && base <= 0x7E) return String.fromCharCode(base);
  return '';
}
// Bộ phân tích XML tối giản cho riêng mảnh công thức OMML (cấu trúc đều đặn
// nên không cần bộ phân tích XML đầy đủ): dựng cây {tag, attrs, children},
// nút chữ là {text}.
function ommlParse(xml) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const re = /<[^>]+>|[^<]+/g;
  let m;
  while ((m = re.exec(xml))) {
    const tok = m[0];
    const top = stack[stack.length - 1];
    if (tok[0] !== '<') { top.children.push({ text: xmlUnescape(tok) }); continue; }
    if (tok.startsWith('</')) { if (stack.length > 1) stack.pop(); continue; }
    if (tok.startsWith('<?') || tok.startsWith('<!')) continue;
    const nameM = tok.match(/^<([^\s/>]+)/);
    if (!nameM) continue;
    const attrs = {};
    const aRe = /([\w:.-]+)="([^"]*)"/g;
    let am;
    while ((am = aRe.exec(tok))) attrs[am[1]] = xmlUnescape(am[2]);
    const node = { tag: nameM[1], attrs, children: [] };
    top.children.push(node);
    if (!tok.endsWith('/>')) stack.push(node);
  }
  return root;
}
function ommlChild(node, name) {
  return (node.children || []).find((c) => c.tag === 'm:' + name) || null;
}
// Đổi một nút OMML thành chữ thường. Mọi phần tử lạ đều được duyệt đệ quy vào
// trong để không chữ nào bị mất lặng lẽ; các phần tử thuộc tính (...Pr) không
// đóng góp chữ.
function ommlText(node) {
  if (!node) return '';
  if (node.text !== undefined) return node.text;
  const tag = (node.tag || '').replace(/^m:/, '');
  if (tag.endsWith('Pr')) return ''; // m:rPr, m:sSubPr, m:dPr... là thuộc tính
  const kids = () => (node.children || []).map(ommlText).join('');
  const part = (name) => { const c = ommlChild(node, name); return c ? ommlText(c) : ''; };
  switch (tag) {
    case 'sSub': return part('e') + mapScriptChars(part('sub'), SUB_CHARS);
    case 'sSup': return part('e') + mapScriptChars(part('sup'), SUP_CHARS);
    case 'sSubSup': return part('e') + mapScriptChars(part('sub'), SUB_CHARS) + mapScriptChars(part('sup'), SUP_CHARS);
    case 'sPre': return mapScriptChars(part('sub'), SUB_CHARS) + mapScriptChars(part('sup'), SUP_CHARS) + part('e');
    case 'f': { // phân số: tử/mẫu; phía nào dài hoặc có toán tử thì bọc ngoặc
      const num = part('num'); const den = part('den');
      const wrap = num.length > 2 || den.length > 2 || /[+\-−= ]/.test(num) || /[+\-−= ]/.test(den);
      return wrap ? `(${num})/(${den})` : `${num}/${den}`;
    }
    case 'rad': { // căn: độ 3 -> ∛, còn lại √; biểu thức dài/có toán tử thì bọc ngoặc
      const deg = part('deg'); const base = part('e');
      const sym = deg === '3' ? '∛' : '√';
      return sym + (base.length > 1 || /[+\-−= ]/.test(base) ? `(${base})` : base);
    }
    case 'd': { // cặp ngoặc phân cách: ký tự mở/đóng lấy từ dPr, mặc định ( )
      const pr = ommlChild(node, 'dPr');
      const chrVal = (name, dflt) => {
        const el = pr ? ommlChild(pr, name) : null;
        const v = el ? (el.attrs['m:val'] !== undefined ? el.attrs['m:val'] : el.attrs.val) : undefined;
        return v ? v : dflt;
      };
      const inner = (node.children || []).filter((c) => c.tag !== 'm:dPr' && c.tag !== 'm:ctrlPr').map(ommlText).join('');
      return chrVal('begChr', '(') + inner + chrVal('endChr', ')');
    }
    case 'nary': { // toán tử lớn (∑ ∫ ∏...): ký hiệu + chỉ số dưới/trên + thân
      const pr = ommlChild(node, 'naryPr');
      const chrEl = pr ? ommlChild(pr, 'chr') : null;
      const chr = (chrEl && (chrEl.attrs['m:val'] || chrEl.attrs.val)) || '∑';
      const sub = part('sub'); const sup = part('sup');
      return chr + (sub ? mapScriptChars(sub, SUB_CHARS) : '') + (sup ? mapScriptChars(sup, SUP_CHARS) : '') + part('e');
    }
    case 'limUpp': { // chữ nằm TRÊN thân — mũi tên phản ứng (xúc tác/t°) hoặc số oxi hoá trên ký hiệu nguyên tố
      const base = part('e'); const lim = part('lim');
      if (/[→⟶⇌↔←]/.test(base)) {
        if (base === '→' || base === '⟶') return `—${lim}→`;
        return `${base}(${lim})`;
      }
      // Số oxi hoá ghi trên đầu ký hiệu nguyên tố (vd "+5" trên N, "−2"
      // trên O): thân là ký hiệu ngắn (1–3 chữ cái) và phần trên là số có
      // tối đa 2 chữ số kèm dấu -> hiện thành chỉ số trên ngay sau ký hiệu
      // (N⁺⁵) cho sát cách ghi chuẩn, thay vì "N (+5)".
      const lt = lim.trim(); const bt = base.trim();
      if (/^[+\-−]?\d{1,2}$/.test(lt) && /^[A-Za-z]{1,3}$/.test(bt)) {
        return bt + mapScriptChars(lt, SUP_CHARS);
      }
      return `${base} (${lim})`;
    }
    case 'limLow': { // chữ nằm DƯỚI thân — cũng hay gặp ở mũi tên phản ứng
      const base = part('e'); const lim = part('lim');
      if (/[→⟶⇌↔←]/.test(base)) {
        if (base === '→' || base === '⟶') return `—${lim}→`;
        return `${base}(${lim})`;
      }
      return `${base} (${lim})`;
    }
    case 'acc': return part('e'); // dấu phụ trên ký tự: chỉ giữ thân
    case 'eqArr': // nhiều dòng công thức: nối bằng "; "
      return (node.children || []).filter((c) => c.tag === 'm:e').map(ommlText).join('; ');
    case 'm': // ma trận: hàng nối bằng "; ", ô trong hàng nối bằng khoảng trắng
      return (node.children || []).filter((c) => c.tag === 'm:mr')
        .map((row) => (row.children || []).filter((c) => c.tag === 'm:e').map(ommlText).join(' ')).join('; ');
    default: return kids();
  }
}
function ommlToText(xml) {
  return ommlText(ommlParse(xml));
}
// Đánh dấu đáp án nằm TRONG khối công thức Equation Editor: giáo viên có
// thể tô đỏ/gạch chân ngay trong công thức — Word ghi màu/gạch chân vào
// <w:rPr> lồng trong từng <m:r> của công thức. Quét các <m:r> của khối:
// chỉ cần một run công thức được đánh dấu thì cả khối mang cờ đó (khối được
// gộp thành một run chữ duy nhất nên độ chi tiết là tới mức cả khối). Quy
// tắc nhận diện màu đỏ/gạch chân giống hệt run chữ thường.
function ommlMarkFlags(blockXml) {
  let red = false;
  let underline = false;
  const rRe = /<m:r(?:\s[^>]*)?>([\s\S]*?)<\/m:r>/g;
  let m;
  while ((m = rRe.exec(blockXml))) {
    const rPr = (m[1].match(/<w:rPr>([\s\S]*?)<\/w:rPr>/) || [, ''])[1];
    if (!rPr) continue;
    const cm = rPr.match(/<w:color[^>]*w:val="([0-9a-fA-F]{6})"/);
    if (cm && isRedColor(cm[1])) red = true;
    const um = rPr.match(/<w:u(?:\s[^>]*)?\/?>/);
    if (um && !/w:val="none"/.test(um[0])) underline = true;
    if (red && underline) break;
  }
  return { red, underline };
}
// Tách XML thành các đoạn (paragraph); mỗi đoạn gồm các run {text, red,
// underline} và imageIds: danh sách Id quan hệ của các hình chèn trong đoạn
// (theo đúng thứ tự xuất hiện — hình vẽ DrawingML qua <a:blip r:embed>,
// hình dạng VML cũ qua <v:imagedata r:id>). Khối công thức Equation Editor
// (<m:oMath>) nằm xen giữa các run chữ được đổi thành run chữ thường theo
// đúng thứ tự xuất hiện trong đoạn.
// =====================================================================
// Công thức MathType / Equation Editor 3.0 (đối tượng OLE trong file
// Word): dữ liệu công thức nằm ở luồng "Equation Native" bên trong file
// OLE (word/embeddings/oleObject*.bin), mã hoá theo định dạng MTEF.
// Hai hàm dưới đây: (1) đọc luồng đó ra khỏi file OLE (định dạng CFB);
// (2) chuyển MTEF v3/v4 thành chữ thường theo đúng quy ước của
// ommlToText (chỉ số Unicode, phân số (a)/(b) khi dài, căn √, mũi tên
// —nhãn→, ⇌(nhãn)...). Công thức không chuyển được (MathType 6/7 dùng
// MTEF v5, dữ liệu hỏng, ký tự ngoài bảng) thì trả về null để nơi gọi
// giữ đường cũ: dùng hình xem trước nếu là hình hỗ trợ, không thì báo
// lỗi rõ ràng như trước.
// =====================================================================
// Đọc một luồng (stream) theo tên ra khỏi file OLE/CFB. Hỗ trợ cả luồng
// thường (sector 512) lẫn luồng mini (sector 64, qua MiniFAT) — luồng
// "Equation Native" của công thức thường nhỏ nên nằm ở mini. Mọi bất
// thường về cấu trúc đều trả về null thay vì ném lỗi.
function cfbReadStream(buf, wantName) {
  try {
    if (!buf || buf.length < 512) return null;
    if (buf.readUInt32LE(0) !== 0xE011CFD0 || buf.readUInt32LE(4) !== 0xE11AB1A1) return null;
    const sectorSize = 1 << buf.readUInt16LE(30);
    const miniSectorSize = 1 << buf.readUInt16LE(32);
    if (sectorSize < 128 || miniSectorSize < 16) return null;
    const numFat = buf.readUInt32LE(44);
    const firstDirSector = buf.readUInt32LE(48);
    const miniCutoff = buf.readUInt32LE(56) || 4096;
    const firstMiniFatSector = buf.readUInt32LE(60);
    const END = 0xFFFFFFFE;
    const FREE = 0xFFFFFFFF;
    const sector = (sid) => {
      const off = (sid + 1) * sectorSize;
      return off >= buf.length ? Buffer.alloc(0) : buf.subarray(off, Math.min(off + sectorSize, buf.length));
    };
    // DIFAT: 109 mục đầu nằm ngay trong header, phần còn lại nối chuỗi.
    const difat = [];
    for (let i = 0; i < 109; i++) {
      const v = buf.readUInt32LE(76 + i * 4);
      if (v !== FREE) difat.push(v);
    }
    let difatSid = buf.readUInt32LE(68);
    for (let g = 0; difatSid !== END && difatSid !== FREE && g < 200; g++) {
      const s = sector(difatSid);
      if (!s.length) break;
      const n = sectorSize / 4 - 1;
      for (let i = 0; i < n; i++) {
        const v = s.readUInt32LE(i * 4);
        if (v !== FREE) difat.push(v);
      }
      difatSid = s.readUInt32LE(sectorSize - 4);
    }
    const fat = [];
    for (const fsid of difat.slice(0, numFat > 0 ? numFat : difat.length)) {
      const s = sector(fsid);
      for (let i = 0; i + 4 <= s.length; i += 4) fat.push(s.readUInt32LE(i));
    }
    if (!fat.length) return null;
    const chainOf = (startSid, table) => {
      const out = [];
      let sid = startSid;
      for (let g = 0; sid !== END && sid !== FREE && sid < table.length && g < 100000; g++) {
        out.push(sid);
        sid = table[sid];
      }
      return out;
    };
    const readBig = (startSid, size) => {
      const b = Buffer.concat(chainOf(startSid, fat).map(sector));
      return size !== undefined ? b.subarray(0, size) : b;
    };
    // Thư mục (directory): mỗi mục 128 byte, tên UTF-16LE.
    const dirBuf = readBig(firstDirSector);
    const dirEntries = [];
    for (let off = 0; off + 128 <= dirBuf.length; off += 128) {
      const nameLen = dirBuf.readUInt16LE(off + 64);
      if (nameLen < 2 || off + nameLen > dirBuf.length + 64) continue;
      const name = dirBuf.toString('utf16le', off, off + nameLen - 2);
      dirEntries.push({
        name,
        type: dirBuf[off + 66],
        start: dirBuf.readUInt32LE(off + 116),
        size: Number(dirBuf.readBigUInt64LE(off + 120)),
      });
    }
    const target = dirEntries.find((e) => e.type === 2 && e.name === wantName);
    if (!target) return null;
    if (target.size >= miniCutoff) return readBig(target.start, target.size);
    // Luồng mini: chuỗi sector lớn của mục gốc (root) là "thùng chứa",
    // MiniFAT cho biết thứ tự các mini-sector của từng luồng.
    const root = dirEntries.find((e) => e.type === 5);
    if (!root) return null;
    const miniFat = [];
    {
      const parts = [];
      let sid = firstMiniFatSector;
      for (let g = 0; sid !== END && sid !== FREE && sid < fat.length && g < 10000; g++) {
        parts.push(sector(sid));
        sid = fat[sid];
      }
      const mb = Buffer.concat(parts);
      for (let i = 0; i + 4 <= mb.length; i += 4) miniFat.push(mb.readUInt32LE(i));
    }
    const container = readBig(root.start, root.size);
    const parts = [];
    let msid = target.start;
    for (let g = 0; msid !== END && msid !== FREE && msid < miniFat.length && g < 100000; g++) {
      const off = msid * miniSectorSize;
      parts.push(container.subarray(off, Math.min(off + miniSectorSize, container.length)));
      msid = miniFat[msid];
    }
    return Buffer.concat(parts).subarray(0, target.size);
  } catch {
    return null;
  }
}
// ---------- MTEF v5 (MathType 4.0–7.x, khóa ứng dụng DSMT4–DSMT7) ----------
// Ngữ pháp bản ghi v5 khác hẳn v3/v4: thẻ bản ghi là cả byte (không nén
// options vào nibble cao), sau thẻ là byte options riêng; template được
// đánh số lại (gốc 10, phân số 11, chỉ số dưới/trên là template 27/28/29);
// ký tự mang MTCode gần như trùng Unicode. Chuyển theo cùng quy ước chữ
// như bộ chuyển OMML/v3 ở trên. Lỗi cấu trúc nào cũng trả về null.
const mtef5ToText = (() => {

// MTCode private-use values that have a plain Unicode equivalent
const MT_PUA_MAP = {
  0xE901: '⩲', 0xE902: '⩱', 0xE903: '⩦', 0xE904: '⩤', 0xE90B: '⊇', 0xE90C: '⊆',
  0xE922: '⋚', 0xE92D: '⋛', 0xE932: '≲', 0xE933: '≳', 0xE98F: '·',
  // 0xEC07/0xEC08: vạch đứng trái/phải của trị tuyệt đối |x| trong
  // MathType (thiếu hai mã này, đề Toán có |AB|, |u| là báo "không tự
  // chuyển được" — gặp thật ở file Test chương 2 ngày 06/12/2026, đối
  // chiếu ảnh WMF kèm công thức: |A⃗B|=|C⃗D|, u⃗.v⃗=|u⃗|.|v⃗|.sin(u⃗; v⃗)).
  0xEC07: '|', 0xEC08: '|',
  // 0xEF00: ký tự giãn cách vô hình cùng họ 0xEF01–0xEF06 ở dưới.
  0xEF00: ' ',
  // 0xEF0A: cũng là ký tự giãn cách cùng họ EF (gặp ở công thức tích
  // phân ∫₁⁴ [f(x)+2]dx trong đề Toán Sở Ninh Bình 06/12/2026 — thiếu
  // mã này là cả công thức bị báo "không tự chuyển được").
  0xEF0A: ' ',
  // 0xEF08: thêm một ký tự giãn cách cùng họ EF (đề Toán THCS sưu
  // tầm 07/12/2026).
  0xEF08: ' ',
  // 0xF10F: chữ P in nghiêng trong font Euclid của MathType (đối
  // chiếu ảnh WMF kèm công thức: "P = 2I₀²R" — đề Lý Sở Lạng Sơn
  // 07/12/2026; họ F100+ là chữ hoa in nghiêng, F10F ứng chữ P).
  0xF10F: 'P',
};

const T_END = 0, T_LINE = 1, T_CHAR = 2, T_TMPL = 3, T_PILE = 4, T_MATRIX = 5,
  T_EMBELL = 6, T_RULER = 7, T_FONT_STYLE_DEF = 8, T_SIZE = 9, T_COLOR = 15,
  T_COLOR_DEF = 16, T_FONT_DEF = 17, T_EQN_PREFS = 18, T_ENCODING_DEF = 19;

function mtef5ToText(buf) {
  try {
    return convert(buf);
  } catch (e) {
    return null;
  }
}

function convert(buf) {
  let start = buf.length >= 2 ? buf.readUInt16LE(0) : 0;
  if (!(start > 0 && start < buf.length) || start + 6 >= buf.length) start = 28;
  if (buf[start] !== 5) return null;
  const S = {
    buf, p: start + 5, nib: -1, budget: 60000,
    fontDefs: [],    // font names, 1-based by definition order
    styleFonts: [],  // font name per typeface/style index (from prefs + inline defs)
    stats: { noMt: 0 },
  };
  // application key (null-terminated) + options byte
  while (S.p < buf.length && buf[S.p] !== 0) S.p++;
  S.p += 2;
  if (S.p >= buf.length) return null;

  // Top level: consume definition/setup records until the equation body.
  let root = null;
  while (S.p < buf.length) {
    const tag = u8(S);
    if (tag === T_END) break;
    if (tag === T_LINE || tag === T_PILE || tag === T_TMPL || tag === T_CHAR || tag === T_MATRIX) {
      root = parseRecord(S, tag, true);
      break;
    }
    parseRecord(S, tag, false); // definitions, sizes, colors... consumed
  }
  if (!root) return null;
  const text = renderNode(S, root).replace(/\s+/g, ' ').trim();
  return text || null;
}

// ---------- byte stream (nibble-aware, mirrors the MTEF reference reader) ----------
function u8(S) {
  if (--S.budget < 0) throw new Error('budget');
  if (S.p >= S.buf.length) throw new Error('eof');
  if (S.nib >= 0) {
    const low = S.nib; S.nib = -1;
    const high = S.buf[S.p++];
    return ((high << 4) | low) & 0xFF;
  }
  return S.buf[S.p++];
}
function i8(S) { const v = u8(S); return v >= 128 ? v - 256 : v; }
function u16(S) { return u8(S) | (u8(S) << 8); }
function mtUint(S) {
  const first = u8(S);
  if (first < 0xFF) return first;
  return u8(S) | (u8(S) << 8);
}
function nibble(S) {
  if (S.nib >= 0) { const v = S.nib; S.nib = -1; return v; }
  if (S.p >= S.buf.length) throw new Error('eof');
  const b = S.buf[S.p++];
  S.nib = b & 0x0F;
  return (b >> 4) & 0x0F;
}
function stringz(S) {
  let out = '';
  while (S.p < S.buf.length) {
    const b = u8(S);
    if (b === 0) break;
    out += String.fromCharCode(b);
  }
  return out;
}
function nudge(S) {
  const dx = i8(S), dy = i8(S);
  if (dx === -128 && dy === -128) { u16(S); u16(S); }
}
function ruler(S) {
  let n = i8(S);
  if (n < 0) n = 0;
  if (n > 40) throw new Error('ruler');
  for (let i = 0; i < n; i++) { i8(S); u16(S); }
}

// ---------- record parsing -> node tree ----------
function parseList(S) {
  const out = [];
  while (S.p < S.buf.length) {
    const tag = u8(S);
    if (tag === T_END) break;
    const node = parseRecord(S, tag, false);
    if (node) out.push(node);
  }
  return out;
}

function parseRecord(S, tag, isTop) {
  switch (tag) {
    case T_LINE: {
      const opts = u8(S);
      if (opts & 0x08) nudge(S);
      if (opts & 0x04) u16(S); // line spacing
      if (opts & 0x02) ruler(S);
      const items = (opts & 0x01) && !isTop ? [] : parseList(S);
      return { t: 'line', items };
    }
    case T_CHAR: return parseChar(S);
    case T_TMPL: {
      const opts = u8(S);
      if (opts & 0x08) nudge(S);
      const sel = i8(S);
      let varCode = u8(S);
      if (varCode & 0x80) varCode = (varCode & 0x7F) | (u8(S) << 8);
      u8(S); // template-specific options
      const items = parseList(S);
      return { t: 'tmpl', sel, var: varCode, items };
    }
    case T_PILE: {
      const opts = u8(S);
      if (opts & 0x08) nudge(S);
      i8(S); i8(S); // halign, valign
      if (opts & 0x02) ruler(S);
      return { t: 'pile', items: parseList(S) };
    }
    case T_MATRIX: {
      const opts = u8(S);
      if (opts & 0x08) nudge(S);
      i8(S); i8(S); i8(S); // valign, h_just, v_just
      const rows = Math.max(0, i8(S));
      const cols = Math.max(0, i8(S));
      const rb = Math.floor((rows + 4) / 4), cb = Math.floor((cols + 4) / 4);
      for (let i = 0; i < rb + cb; i++) u8(S);
      return { t: 'matrix', rows, cols, items: parseList(S) };
    }
    case T_EMBELL: {
      u8(S); // options (unused)
      return { t: 'embell', code: u8(S) };
    }
    case T_RULER: ruler(S); return null;
    case T_FONT_STYLE_DEF: {
      const fd = mtUint(S); i8(S);
      S.styleFonts.push(S.fontDefs[fd - 1] || '');
      return null;
    }
    case T_SIZE: {
      const sel = i8(S);
      if (sel === 101) u16(S);
      else if (sel === 100) { u8(S); u16(S); }
      else u8(S);
      return null;
    }
    case 10: case 11: case 12: case 13: case 14: return null; // typesize markers
    case T_COLOR: mtUint(S); return null;
    case T_COLOR_DEF: {
      const opts = u8(S);
      const n = (opts & 0x01) ? 4 : 3;
      for (let i = 0; i < n; i++) u16(S);
      if (opts & 0x04) stringz(S);
      return null;
    }
    case T_FONT_DEF: {
      mtUint(S); // encoding def index
      S.fontDefs.push(stringz(S));
      return null;
    }
    case T_EQN_PREFS: parseEqnPrefs(S); return null;
    case T_ENCODING_DEF: stringz(S); return null;
    default: {
      if (tag >= 20) { // future / comment records: length-prefixed
        const len = mtUint(S);
        for (let i = 0; i < len; i++) u8(S);
        return null;
      }
      throw new Error('unknown tag ' + tag);
    }
  }
}

function parseEqnPrefs(S) {
  u8(S); // options
  const nibDim = () => {
    nibble(S); // unit
    for (let i = 0; i < 20; i++) { if (nibble(S) === 0xF) break; }
  };
  const sizes = Math.min(u8(S), 30);
  for (let i = 0; i < sizes; i++) nibDim();
  S.nib = -1;
  const spaces = Math.min(u8(S), 50);
  for (let i = 0; i < spaces; i++) nibDim();
  S.nib = -1;
  const styles = Math.min(u8(S), 20);
  for (let i = 0; i < styles; i++) {
    const fd = u8(S);
    if (fd !== 0) { u8(S); S.styleFonts.push(S.fontDefs[fd - 1] || ''); }
    else S.styleFonts.push('');
  }
}

function parseChar(S) {
  const opts = u8(S);
  if (opts & 0x08) nudge(S);
  const tf = i8(S) + 128;
  let mtCode = null, fontPos = null;
  if (!(opts & 0x20)) mtCode = u16(S);
  if (opts & 0x04) fontPos = u8(S);
  else if (opts & 0x10) fontPos = u16(S);
  let text;
  if (mtCode !== null) {
    if (MT_PUA_MAP[mtCode]) text = MT_PUA_MAP[mtCode];
    else if (mtCode >= 0xEF01 && mtCode <= 0xEF06) text = mtCode === 0xEF01 ? '' : ' ';
    else if (mtCode >= 0xE000 && mtCode <= 0xF8FF) throw new Error('pua char');
    else if (mtCode === 0) throw new Error('nul char');
    else text = String.fromCharCode(mtCode);
  } else {
    S.stats.noMt++;
    if (fontPos === null) throw new Error('no char value');
    const fontName = S.styleFonts[tf] || '';
    const style = tf - 128;
    if (/symbol/i.test(fontName) || style === 6 || style === 4 || style === 5) {
      const ch = fontPos < 0x100 ? SYMBOL_FONT_MAP[fontPos] : undefined;
      if (!ch) throw new Error('symbol char unmapped');
      text = ch;
    } else if (/extra/i.test(fontName)) {
      throw new Error('mt extra char');
    } else if (fontPos >= 0x20 && fontPos < 0x100) {
      text = String.fromCharCode(fontPos);
    } else throw new Error('font char unmapped');
  }
  const embell = [];
  if (opts & 0x01) {
    for (const n of parseList(S)) if (n.t === 'embell') embell.push(n.code);
  }
  return { t: 'char', text, embell };
}

// ---------- rendering ----------
function slotLines(node) {
  return node.items.filter((n) => n.t === 'line');
}
function slotText(S, node, idx) {
  const lines = slotLines(node);
  return lines[idx] ? renderNode(S, lines[idx]) : '';
}
function needsParens(s) {
  return s.length > 3 || /[+\-−=<>≤≥±·×÷/]/.test(s) || s.includes(' ');
}
function overEach(text, combining) {
  return [...text].map((c) => c + combining).join('');
}
function firstCharOver(text, combining) {
  if (!text) return text;
  const chars = [...text];
  chars[0] += combining;
  return chars.join('');
}

function renderNode(S, node) {
  switch (node.t) {
    case 'line': return renderList(S, node.items);
    case 'pile': return node.items.filter((n) => n.t === 'line').map((n) => renderNode(S, n)).join('; ');
    case 'matrix': {
      const cells = node.items.filter((n) => n.t === 'line').map((n) => renderNode(S, n));
      const rows = [];
      const cols = Math.max(1, node.cols);
      for (let i = 0; i < cells.length; i += cols) rows.push(cells.slice(i, i + cols).join(' '));
      return rows.join('; ');
    }
    case 'char': {
      let out = node.text;
      for (const code of node.embell) {
        if (code === 2) out += '\u0307';
        else if (code === 3) out += '\u0308';
        else if (code === 5) out += '′';
        else if (code === 6) out += '″';
        else if (code === 7) out = '‵' + out;
        else if (code === 8) out += '\u0303';
        else if (code === 9) out += '\u0302';
        else if (code === 11) out += '\u20D7';
        else if (code === 17) out += '\u0305';
        else if (code === 18) out += '‴';
        else if (code === 29) out += '\u0332';
      }
      return out;
    }
    case 'tmpl': return renderTmpl(S, node);
    default: return '';
  }
}

function renderList(S, items) {
  const atoms = [];
  let pendingPre = null; // {sub, sup} waiting to precede the next atom
  const applyPre = (txt) => {
    if (!pendingPre) return txt;
    let pre = '';
    if (pendingPre.sub) pre += mapScriptChars(pendingPre.sub, SUB_CHARS);
    if (pendingPre.sup) pre += mapScriptChars(pendingPre.sup, SUP_CHARS);
    pendingPre = null;
    return pre + txt;
  };
  for (const node of items) {
    if (node.t === 'tmpl' && (node.sel === 27 || node.sel === 28 || node.sel === 29)) {
      const sub = node.sel === 28 ? '' : slotText(S, node, 0);
      // Ô của template chỉ số luôn là [dưới, trên]: sel 28 (chỉ số
      // trên đơn) cũng lấy ô 1 — trước đây lấy ô 0 (luôn rỗng) nên
      // MỌI chỉ số trên đơn (số mũ, điện tích 2+...) bị mất lặng lẽ
      // (phát hiện 06/12/2026 ở đề Hóa Sở: Mn²⁺ đọc thành "Mn").
      const sup = node.sel === 27 ? '' : slotText(S, node, 1);
      if (node.var & 0x0001) { pendingPre = { sub, sup }; continue; }
      if (!atoms.length) { atoms.push(applyPre('') + mapScriptChars(sub, SUB_CHARS) + mapScriptChars(sup, SUP_CHARS)); continue; }
      let last = atoms[atoms.length - 1];
      if (sub) last += mapScriptChars(sub, SUB_CHARS);
      if (sup) last += mapScriptChars(sup, SUP_CHARS);
      atoms[atoms.length - 1] = last;
      continue;
    }
    atoms.push(applyPre(renderNode(S, node)));
  }
  if (pendingPre) atoms.push(mapScriptChars(pendingPre.sub || '', SUB_CHARS) + mapScriptChars(pendingPre.sup || '', SUP_CHARS));
  return atoms.join('');
}

const FENCES = {
  0: ['⟨', '⟩'], 1: ['(', ')'], 2: ['{', '}'], 3: ['[', ']'], 4: ['|', '|'],
  5: ['‖', '‖'], 6: ['⌊', '⌋'], 7: ['⌈', '⌉'], 8: ['⟦', '⟧'],
};
const BIGOPS = { 15: '∫', 16: '∑', 17: '∏', 18: '∐', 19: '∪', 20: '∩', 21: '∫', 22: '∑' };

function renderTmpl(S, node) {
  const sel = node.sel, v = node.var;
  if (sel >= 0 && sel <= 8) {
    const [l, r] = FENCES[sel];
    const main = slotText(S, node, 0);
    const hasL = v & 0x0001, hasR = v & 0x0002;
    if (hasL && !hasR) return l + main;
    if (hasR && !hasL) return main + r;
    return l + main + r;
  }
  switch (sel) {
    case 9: { // interval
      const kinds = ['(', ')', '[', ']'];
      const l = kinds[v & 0x3] || '(', r = kinds[(v >> 4) & 0x3] || ']';
      return l + slotText(S, node, 0) + r;
    }
    case 10: { // root: slots [radicand, degree]
      const rad = slotText(S, node, 0);
      const deg = slotText(S, node, 1);
      const wrap = rad.length > 2 || /[+\-−=<> ]/.test(rad);
      const body = wrap ? '(' + rad + ')' : rad;
      if (!deg) return '√' + body;
      if (deg === '3') return '∛' + body;
      return '√[' + deg + ']' + body;
    }
    case 11: { // fraction
      const num = slotText(S, node, 0), den = slotText(S, node, 1);
      if (v & 0x0002) return num + '/' + den;
      return (needsParens(num) || needsParens(den)) ? '(' + num + ')/(' + den + ')' : num + '/' + den;
    }
    case 12: return overEach(slotText(S, node, 0), '\u0332');
    case 13: return overEach(slotText(S, node, 0), '\u0305');
    case 14: { // arrow with optional label slots
      const lines = slotLines(node).map((n) => renderNode(S, n)).filter((x) => x !== '');
      const above = (v & 0x0004) ? (lines[0] || '') : '';
      const below = (v & 0x0008) ? (lines[lines.length - 1] || '') : '';
      let arrow;
      if (v & 0x0002) arrow = '⇌';
      else if (v & 0x0001) arrow = (v & 0x0010) ? '⇐' : (v & 0x0020) ? '⇒' : '⇔';
      else arrow = (v & 0x0010) ? '←' : (v & 0x0020) ? '→' : '→';
      const label = above || below;
      if (arrow === '⇌') return label ? '⇌(' + label + ')' : '⇌';
      return label ? '—' + label + arrow : arrow;
    }
    case 15: case 16: case 17: case 18: case 19: case 20: case 21: case 22: {
      let sym = BIGOPS[sel];
      if (sel === 15) {
        if (v & 0x0004 || v & 0x0008) sym = '∮';
        else if ((v & 0x3) === 2) sym = '∬';
        else if ((v & 0x3) === 3) sym = '∭';
      }
      const main = slotText(S, node, 0);
      const upper = slotText(S, node, 1);
      const lower = slotText(S, node, 2);
      let out = sym;
      if (lower) out += mapScriptChars(lower, SUB_CHARS);
      if (upper) out += mapScriptChars(upper, SUP_CHARS);
      return out + main;
    }
    case 23: { // limits
      const main = slotText(S, node, 0);
      const lower = slotText(S, node, 1);
      return 'lim' + (lower ? mapScriptChars(lower, SUB_CHARS) : '') + (main ? ' ' + main : '');
    }
    case 24: case 25: { // horizontal brace/bracket
      const main = slotText(S, node, 0);
      const small = slotText(S, node, 1);
      return main + (small ? ' (' + small + ')' : '');
    }
    case 26: { // long division: [dividend, quotient]
      const dividend = slotText(S, node, 0), quotient = slotText(S, node, 1);
      return quotient ? quotient + '⟌' + dividend : dividend;
    }
    case 30: { // Dirac bra-ket
      const left = slotText(S, node, 0), right = slotText(S, node, 1);
      return '⟨' + left + '|' + right + '⟩';
    }
    case 31: return firstCharOver(slotText(S, node, 0), '\u20D7');
    case 32: return firstCharOver(slotText(S, node, 0), '\u0303');
    case 33: return firstCharOver(slotText(S, node, 0), '\u0302');
    case 34: return firstCharOver(slotText(S, node, 0), '\u0361');
    default: // strike, box, joint status, unknown: keep the contents
      return slotLines(node).map((n) => renderNode(S, n)).join('');
  }
}
  return mtef5ToText;
})();

// Chuyển luồng "Equation Native" (header OLE 28 byte + MTEF) thành chữ.
// Nhận MTEF v3 (Equation Editor 3.0, MathType 3.5) và v4 (cùng ngữ
// pháp bản ghi); MTEF v5 (MathType 4.0–7.x) do mtef5ToText xử lý.
// Mọi lỗi cấu trúc đều trả về null.
function mtefToText(nativeBuf) {
  try {
    if (!nativeBuf || nativeBuf.length < 34) return null;
    const hdrLen = nativeBuf.readUInt16LE(0);
    const start = hdrLen > 0 && hdrLen < nativeBuf.length ? hdrLen : 28;
    const version = nativeBuf[start];
    if (version === 5) return mtef5ToText(nativeBuf);
    if (version !== 3 && version !== 4) return null;
    if (nativeBuf[start + 1] !== 1) return null; // chỉ xử lý bản Windows
    const buf = nativeBuf;
    const end = buf.length;
    let pos = start + 5; // bỏ qua header MTEF 5 byte
    let budget = 0;
    const fontDefs = new Map(); // byte typeface -> tên font (bản ghi FONT)
    function byte() { if (pos >= end) throw new Error('mtef-eof'); return buf[pos++]; }
    function u16() { return byte() | (byte() << 8); }
    function skipNudge() {
      const dx = byte(); const dy = byte();
      if (dx === 128 && dy === 128) { u16(); u16(); }
    }
    function skipRulerBody() { const n = byte(); for (let i = 0; i < n; i++) { byte(); u16(); } }
    function skipRulerRecord() { if (pos < end && (buf[pos] & 0x0f) === 7) { byte(); skipRulerBody(); } }
    // Đọc một danh sách đối tượng cho tới bản ghi END (hoặc hết luồng ở
    // tầng cao nhất). Nút: line / char / tmpl / pile / matrix.
    function parseList(depth) {
      if (depth > 60) throw new Error('mtef-deep');
      const nodes = [];
      while (pos < end) {
        if (++budget > 20000) throw new Error('mtef-big');
        const tag = byte();
        const type = tag & 0x0f;
        const opts = (tag >> 4) & 0x0f;
        if (type === 0) return nodes; // END
        switch (type) {
          case 1: // LINE
            if (opts & 8) skipNudge();
            if (opts & 4) byte(); // khoảng cách dòng
            if (opts & 2) skipRulerRecord();
            nodes.push({ k: 'line', kids: (opts & 1) ? [] : parseList(depth + 1) });
            break;
          case 2: { // CHAR: typeface + mã ký tự 16 bit + danh sách dấu phụ
            if (opts & 8) skipNudge();
            const tf = byte();
            const code = u16();
            const emb = [];
            if (opts & 2) {
              for (;;) {
                if (++budget > 20000) throw new Error('mtef-big');
                const et = byte();
                const etype = et & 0x0f;
                const eopts = (et >> 4) & 0x0f;
                if (etype === 0) break;
                if (etype !== 6) throw new Error('mtef-embell');
                if (eopts & 8) skipNudge();
                emb.push(byte());
              }
            }
            nodes.push({ k: 'char', tf, code, emb });
            break;
          }
          case 3: { // TMPL: selector + variation + options + danh sách con
            if (opts & 8) skipNudge();
            const sel = byte();
            const vr = byte();
            byte(); // template options
            nodes.push({ k: 'tmpl', sel, vr, kids: parseList(depth + 1) });
            break;
          }
          case 4: // PILE: chồng dòng dọc
            if (opts & 8) skipNudge();
            byte(); byte(); // halign, valign
            if (opts & 2) skipRulerRecord();
            nodes.push({ k: 'pile', kids: parseList(depth + 1) });
            break;
          case 5: { // MATRIX
            if (opts & 8) skipNudge();
            byte(); byte(); byte(); // valign, h_just, v_just
            const rows = byte();
            const cols = byte();
            const partBytes = Math.ceil(((rows + 1) * 2) / 8) + Math.ceil(((cols + 1) * 2) / 8);
            for (let i = 0; i < partBytes; i++) byte();
            nodes.push({ k: 'matrix', rows, cols, kids: parseList(depth + 1) });
            break;
          }
          case 6: // EMBELL đứng riêng (hiếm): bỏ qua dữ liệu của nó
            if (opts & 8) skipNudge();
            byte();
            break;
          case 7: // RULER
            skipRulerBody();
            break;
          case 8: { // FONT: định nghĩa font người dùng (tface, style, tên)
            const tfb = byte();
            byte();
            let name = '';
            for (;;) {
              if (pos >= end) break;
              const c = byte();
              if (c === 0) break;
              name += String.fromCharCode(c);
            }
            fontDefs.set(tfb, name);
            break;
          }
          case 9: { // SIZE: ba dạng theo byte đầu
            const form = byte();
            if (form === 101) u16();
            else if (form === 100) { byte(); u16(); }
            else byte();
            break;
          }
          default:
            if (type >= 10 && type <= 14) break; // FULL/SUB/SUB2/SYM/SUBSYM
            throw new Error('mtef-tag-' + type);
        }
      }
      if (depth > 0) throw new Error('mtef-truncated');
      return nodes;
    }
    // --- Chuyển ký tự: mã trong MTEF là mã Unicode (MTCode) với ký tự
    // thường; riêng các style Hy Lạp/Symbol (typeface 4/5/6) và font
    // Symbol thì mã < 0x100 là mã theo bảng font Symbol cổ điển.
    function charText(node) {
      const style = node.tf - 128;
      const fontName = fontDefs.get(node.tf) || '';
      let out;
      const fontLocal = node.code < 0x100 && (style === 4 || style === 5 || style === 6 || fontName === 'Symbol');
      if (fontLocal) {
        if (SYMBOL_FONT_MAP[node.code]) out = SYMBOL_FONT_MAP[node.code];
        else if (node.code >= 0x20 && node.code < 0x7f) out = String.fromCharCode(node.code);
        else return null; // glyph lạ của font Symbol: bỏ cuộc, dùng dự phòng
      } else if (style === 7 || fontName === 'MT Extra') {
        if (node.code < 0x100) return null; // MT Extra chưa có bảng ánh xạ
        out = String.fromCharCode(node.code);
      } else if (node.code >= 32) {
        out = String.fromCharCode(node.code);
      } else {
        out = ' ';
      }
      for (const e of node.emb) {
        if (e === 5) out += '′';
        else if (e === 6) out += '″';
        else if (e === 18) out += '‴';
        else if (e === 2) out += '̇';
        else if (e === 3) out += '̈';
        else if (e === 8) out += '̃';
        else if (e === 9) out += '̂';
        else if (e === 17) out += '̄';
        // dấu phụ khác (mũi tên trên ký tự...): bỏ qua, giữ thân ký tự
      }
      return out;
    }
    // Các "ô" (LINE con) của một template, đã chuyển thành chữ; null nếu
    // bất kỳ ô nào không chuyển được.
    function lineParts(kids) {
      const parts = [];
      for (const n of kids) {
        if (n.k !== 'line') continue;
        const t = renderList(n.kids);
        if (t === null) return null;
        parts.push(t);
      }
      return parts;
    }
    // Chỉ số dưới/trên của template SCRIPT/LSCRIPT: trả {sub, sup} dạng
    // chữ thường (chưa ánh xạ ký tự chỉ số).
    function scriptParts(node) {
      const parts = lineParts(node.kids);
      if (parts === null) return null;
      let sub = '';
      let sup = '';
      if (node.sel === 44) { // LSCRIPT: thứ tự ô [sub, sup]
        if (node.vr === 0) sup = parts.length >= 2 ? parts[1] : (parts[0] || '');
        else if (node.vr === 1) sub = parts[0] || '';
        else { sub = parts[0] || ''; sup = parts[1] || ''; }
      } else { // SCRIPT: ô [sub, sup], ô không dùng là LINE rỗng/bỏ hẳn
        if (node.vr === 0) sup = parts.length >= 2 ? parts[1] : (parts[0] || '');
        else if (node.vr === 1) sub = parts.find((p) => p) || '';
        else { sub = parts[0] || ''; sup = parts[1] || ''; }
      }
      return { sub, sup };
    }
    function scriptSuffix(node) {
      const sp = scriptParts(node);
      if (sp === null) return null;
      return mapScriptChars(sp.sub, SUB_CHARS) + mapScriptChars(sp.sup, SUP_CHARS);
    }
    const FENCES = {
      0: ['⟨', '⟩'], 1: ['(', ')'], 2: ['{', '}'], 3: ['[', ']'], 4: ['|', '|'],
      5: ['‖', '‖'], 6: ['⌊', '⌋'], 7: ['⌈', '⌉'], 8: ['[', '['], 9: [']', ']'],
      10: [']', '['], 11: ['[', ')'], 12: ['(', ']'], 45: ['⟨', '⟩'],
    };
    const BIG_OPS = {
      21: '∫', 22: '∬', 23: '∭', 24: '∫', 25: '∬', 26: '∭',
      29: '∑', 30: '∑', 31: '∏', 32: '∏', 35: '∪', 36: '∪', 37: '∩', 38: '∩',
      42: '∫', 43: '∑',
    };
    // Giới hạn trên/dưới của toán tử lớn theo selector + variation (bảng
    // variation của MTEF v3).
    function bigOpLimits(sel, vr) {
      switch (sel) {
        case 21: return { lower: vr === 1 || vr === 2 || vr === 4, upper: vr === 2 };
        case 22: case 23: return { lower: vr === 1 || vr === 3, upper: false };
        case 24: return { lower: true, upper: vr === 0 };
        case 25: case 26: return { lower: true, upper: false };
        case 29: case 31: case 33: case 35: case 37:
        case 30: case 32: case 34: case 36: case 38:
          return { lower: vr === 0 || vr === 1, upper: vr === 1 };
        case 42: case 43:
          return { lower: vr === 1 || vr === 2, upper: vr === 0 || vr === 2 };
        default: return { lower: false, upper: false };
      }
    }
    function renderAtom(n) {
      if (n.k === 'char') return charText(n);
      if (n.k === 'pile') {
        const parts = lineParts(n.kids);
        return parts === null ? null : parts.join('; ');
      }
      if (n.k === 'matrix') {
        const parts = lineParts(n.kids);
        if (parts === null) return null;
        const cols = Math.max(1, n.cols || 1);
        const rowsOut = [];
        for (let r = 0; r < parts.length; r += cols) rowsOut.push(parts.slice(r, r + cols).join(' '));
        return rowsOut.join('; ');
      }
      if (n.k !== 'tmpl') return '';
      const sel = n.sel;
      if (FENCES[sel]) {
        const parts = lineParts(n.kids);
        if (parts === null) return null;
        const inner = parts[0] || '';
        const open = n.vr === 2 ? '' : FENCES[sel][0];
        const close = n.vr === 1 ? '' : FENCES[sel][1];
        return open + inner + close;
      }
      if (sel === 14 || sel === 41) { // phân số (đứng / xiên)
        const parts = lineParts(n.kids);
        if (parts === null) return null;
        const num = parts[0] || '';
        const den = parts[1] || '';
        const wrap = num.length > 2 || den.length > 2 || /[+\-−= ]/.test(num) || /[+\-−= ]/.test(den);
        return wrap ? `(${num})/(${den})` : `${num}/${den}`;
      }
      if (sel === 13) { // căn: ô [biểu thức, bậc (nếu có)]
        const all = lineParts(n.kids);
        if (all === null) return null;
        const parts = all.filter((p) => p);
        const radicand = parts[0] || '';
        const degree = (n.vr === 1 && parts.length >= 2) ? parts[1] : '';
        const wrap = radicand.length > 1 || /[+\-−= ]/.test(radicand);
        const body = wrap ? `(${radicand})` : radicand;
        if (degree === '3') return '∛' + body;
        if (degree && degree !== '2') return `√[${degree}](${radicand})`;
        return '√' + body;
      }
      if (sel === 15) { // SCRIPT đứng một mình (không có thân trước): chỉ lấy chỉ số
        return scriptSuffix(n);
      }
      if (sel === 16 || sel === 17) { // gạch dưới / gạch trên: giữ thân
        const parts = lineParts(n.kids);
        return parts === null ? null : (parts[0] || '');
      }
      if (sel === 18 || sel === 19 || sel === 20 || sel === 46 || sel === 47) {
        // Mũi tên (phản ứng hoá học): ô chứa là nhãn trên mũi tên.
        const parts = lineParts(n.kids);
        if (parts === null) return null;
        const label = parts[0] || '';
        if (sel === 18) return label ? `—${label}←` : '←';
        if (sel === 20) return label ? `⇌(${label})` : '⇌';
        return label ? `—${label}→` : '→';
      }
      if (sel === 39) { // giới hạn (lim...): ô [thân, dưới, trên]
        const parts = lineParts(n.kids);
        if (parts === null) return null;
        const sub = (n.vr === 1 || n.vr === 2) ? (parts[1] || '') : '';
        const sup = n.vr === 0 ? (parts[2] || parts[1] || '') : (n.vr === 2 ? (parts[2] || '') : '');
        return (parts[0] || '') + mapScriptChars(sub, SUB_CHARS) + mapScriptChars(sup, SUP_CHARS);
      }
      if (BIG_OPS[sel]) { // toán tử lớn: ô [thân, giới hạn dưới, giới hạn trên]
        const parts = lineParts(n.kids);
        if (parts === null) return null;
        const lim = bigOpLimits(sel, n.vr);
        const sub = lim.lower ? (parts[1] || '') : '';
        const sup = lim.upper ? (parts[2] || (lim.lower ? '' : (parts[1] || ''))) : '';
        return BIG_OPS[sel] + mapScriptChars(sub, SUB_CHARS) + mapScriptChars(sup, SUP_CHARS) + (parts[0] || '');
      }
      // Template lạ: nối nội dung các ô để không mất ký tự.
      const parts = lineParts(n.kids);
      return parts === null ? null : parts.join('');
    }
    function renderList(nodes) {
      let out = '';
      let pendingPre = ''; // chỉ số đứng trước (LSCRIPT) chờ nguyên tử sau
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n.k === 'line') {
          const t = renderList(n.kids);
          if (t === null) return null;
          out += pendingPre + t;
          pendingPre = '';
          continue;
        }
        if (n.k === 'tmpl' && n.sel === 44) { // LSCRIPT: chỉ số đứng trước
          const s = scriptSuffix(n);
          if (s === null) return null;
          pendingPre = s;
          continue;
        }
        let atom = renderAtom(n);
        if (atom === null) return null;
        const next = nodes[i + 1];
        if (next && next.k === 'tmpl' && next.sel === 15) { // SCRIPT bám theo thân trước
          const s = scriptSuffix(next);
          if (s === null) return null;
          atom += s;
          i++;
        }
        out += pendingPre + atom;
        pendingPre = '';
      }
      return out + pendingPre;
    }
    const nodes = parseList(0);
    const text = renderList(nodes);
    if (text === null) return null;
    const cleaned = text.replace(/\s+/g, ' ').trim();
    return cleaned || null;
  } catch {
    return null;
  }
}
// Ngữ cảnh đánh số tự động của Word: đọc word/numbering.xml (ánh xạ
// numId -> định dạng + số bắt đầu của cấp 0) và word/styles.xml (kiểu
// đoạn nào gắn sẵn đánh số). Đề chính thức BGD và nhiều đề sưu tầm
// đánh số câu bằng Numbering của Word: số câu KHÔNG nằm trong chữ mà
// nằm ở đây — không dựng lại thì web không thấy nhãn "Câu N." nào.
function buildNumContext(entries) {
  const ctx = { byNum: new Map(), byStyle: new Map() };
  const nbBuf = entries.get('word/numbering.xml');
  if (nbBuf) {
    const nb = nbBuf.toString('utf8');
    const abstracts = new Map();
    for (const am of nb.matchAll(/<w:abstractNum[^>]*w:abstractNumId="(\d+)"[^>]*>([\s\S]*?)<\/w:abstractNum>/g)) {
      const lvl0 = (am[2].match(/<w:lvl w:ilvl="0"[^>]*>([\s\S]*?)<\/w:lvl>/) || [])[1] || '';
      const fmt = (lvl0.match(/<w:numFmt w:val="(\w+)"/) || [])[1] || 'decimal';
      const start = parseInt((lvl0.match(/<w:start w:val="(\d+)"/) || [])[1] || '1', 10);
      abstracts.set(am[1], { fmt, start });
    }
    for (const nm of nb.matchAll(/<w:num w:numId="(\d+)"[^>]*>([\s\S]*?)<\/w:num>/g)) {
      const abs = abstracts.get((nm[2].match(/<w:abstractNumId w:val="(\d+)"/) || [])[1]);
      if (!abs) continue;
      let start = abs.start;
      const so = nm[2].match(/<w:lvlOverride w:ilvl="0"[^>]*>[\s\S]*?<w:startOverride w:val="(\d+)"/);
      if (so) start = parseInt(so[1], 10);
      ctx.byNum.set(nm[1], { fmt: abs.fmt, start });
    }
  }
  const stBuf = entries.get('word/styles.xml');
  if (stBuf) {
    const st = stBuf.toString('utf8');
    for (const sm of st.matchAll(/<w:style [^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
      const np = sm[2].match(/<w:numPr>([\s\S]*?)<\/w:numPr>/);
      if (!np) continue;
      const numId = (np[1].match(/<w:numId w:val="(\d+)"/) || [])[1];
      const ilvl = parseInt((np[1].match(/<w:ilvl w:val="(\d+)"/) || [])[1] || '0', 10);
      if (numId && numId !== '0') ctx.byStyle.set(sm[1], { numId, ilvl });
    }
  }
  return ctx;
}
function docxParagraphs(xml, oleText, numCtx) {
  const paras = [];
  const numCounters = {}; // numId -> số thứ tự hiện tại (chỉ cấp 0)
  const convertedOle = new Set(); // r:id của các đối tượng OLE đã chuyển thành chữ
  const pRe = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>|<w:p(?:\s[^>]*)?\/>/g;
  let pm;
  while ((pm = pRe.exec(xml))) {
    const inner = pm[1] || '';
    const imageIds = [];
    const iRe = /<a:blip[^>]*?r:embed="([^"]+)"|<v:imagedata[^>]*?r:id="([^"]+)"/g;
    let im;
    while ((im = iRe.exec(inner))) imageIds.push(im[1] || im[2]);
    const runs = [];
    // Quét tuần tự theo đúng thứ tự trong đoạn: run chữ <w:r> và khối công
    // thức <m:oMath>/<m:oMathPara> xen kẽ nhau.
    const tokRe = /<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>|<w:r(?:\s[^>]*)?\/>|<m:oMathPara(?:\s[^>]*)?>([\s\S]*?)<\/m:oMathPara>|<m:oMath(?:\s[^>]*)?>([\s\S]*?)<\/m:oMath>/g;
    let rm;
    while ((rm = tokRe.exec(inner))) {
      if (rm[1] !== undefined) {
        const rxml = rm[1];
        const rPr = (rxml.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/) || [, ''])[1];
        const cm = rPr.match(/<w:color[^>]*w:val="([0-9a-fA-F]{6})"/);
        const red = cm ? isRedColor(cm[1]) : false;
        const um = rPr.match(/<w:u(?:\s[^>]*)?\/?>/);
        const underline = Boolean(um) && !/w:val="none"/.test(um[0]);
        // Tô sáng (highlight) cũng là một cách đánh dấu đáp án — đề
        // Tiếng Anh sưu tầm hay tô vàng đáp án đúng thay vì tô đỏ chữ.
        const hm = rPr.match(/<w:highlight w:val="(\w+)"/);
        const highlight = Boolean(hm) && hm[1] !== 'none';
        let text = '';
        // Quét <w:t> và <w:sym> theo đúng thứ tự xuất hiện trong run: ký
        // hiệu font Symbol (<w:sym>) được đổi thành ký tự Unicode tương
        // ứng thay vì bị bỏ mất lặng lẽ như trước.
        const segRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:sym\b[^>]*>/g;
        let tm;
        while ((tm = segRe.exec(rxml))) {
          if (tm[1] !== undefined) { text += xmlUnescape(tm[1]); continue; }
          const fontM = tm[0].match(/w:font="([^"]*)"/);
          const charM = tm[0].match(/w:char="([^"]*)"/);
          if (charM) text += symChar(fontM ? fontM[1] : '', charM[1]);
        }
        // Run được định dạng chỉ số dưới/trên (vertAlign): đổi chữ trong run
        // sang ký tự chỉ số Unicode để lên web không bị "phẳng" (H2SO4).
        const va = rPr.match(/<w:vertAlign[^>]*w:val="(subscript|superscript)"/);
        if (va && text) text = mapScriptChars(text, va[1] === 'subscript' ? SUB_CHARS : SUP_CHARS);
        // Run chứa đối tượng công thức MathType/Equation Editor (OLE): nếu
        // bộ chuyển MTEF (oleText do parseDocxExam cấp) chuyển được thì
        // lấy luôn chữ của công thức, gắn đúng vị trí của run này và mang
        // cờ tô đỏ/gạch chân của run (đáp án có thể nằm trong công thức).
        if (oleText) {
          const om = rxml.match(/<o:OLEObject\b[^>]*>/);
          if (om && /ProgID="Equation/.test(om[0])) {
            const ridM = om[0].match(/\br:id="([^"]+)"/);
            if (ridM) {
              const t = oleText(ridM[1]);
              if (t) { text += t; convertedOle.add(ridM[1]); }
            }
          }
        }
        // Chuẩn hoá NFC ngay ở từng run: file gõ tiếng Việt tách dấu
        // (NFD) làm các NHÃN "Câu"/"PHẦN"/"Đáp án:" không khớp mẫu
        // nhận dạng (đề Hóa sưu tầm 07/12/2026: "Câu" tách dấu bị bỏ
        // qua như không có nhãn) và dấu thanh hiển thị lơ lửng.
        if (text) runs.push({ text: text.normalize('NFC'), red, underline, highlight });
      } else if (rm[2] !== undefined || rm[3] !== undefined) {
        // Khối công thức Equation Editor: đổi thành run chữ thường. Đánh
        // dấu đáp án (tô đỏ/gạch chân) nằm ngay trong công thức — nếu có —
        // được ghi nhận cho cả run qua ommlMarkFlags.
        const txt = ommlToText(rm[0]);
        if (txt) {
          const mf = ommlMarkFlags(rm[0]);
          runs.push({ text: txt.normalize('NFC'), red: mf.red, underline: mf.underline });
        }
      }
      // <w:r/> tự đóng không có chữ — bỏ qua
    }
    // Công thức MathType dạng OLE (<w:object> + Equation...): ghi lại Id của
    // hình xem trước (fallback) của từng đối tượng để attachImages quyết
    // định: fallback là hình hỗ trợ thì gắn như hình thường, là .wmf/.emf
    // hoặc không có thì báo lỗi riêng rõ ràng cho MathType.
    const mathTypeFallbackRids = [];
    const dropImgRids = new Set(); // r:id hình xem trước của đối tượng đã chuyển thành chữ
    const objRe = /<w:object(?:\s[^>]*)?>([\s\S]*?)<\/w:object>/g;
    let obm;
    while ((obm = objRe.exec(inner))) {
      const block = obm[1];
      if (!/<o:OLEObject\b[^>]*\bProgID="Equation/.test(block)) continue;
      // Đối tượng đã chuyển thành chữ ở vòng run phía trên thì không cần
      // đường hình xem trước nữa — và phải gỡ r:id của hình xem trước
      // khỏi imageIds, kẻo nó bị gắn như hình minh hoạ của câu (định dạng
      // .emf/.wmf sẽ làm hỏng cả lần tải).
      const oleM = block.match(/<o:OLEObject\b[^>]*>/);
      const oleRid = oleM ? (oleM[0].match(/\br:id="([^"]+)"/) || [])[1] : null;
      const idm = block.match(/<v:imagedata[^>]*?r:id="([^"]+)"/);
      if (oleRid && convertedOle.has(oleRid)) {
        if (idm) dropImgRids.add(idm[1]);
        continue;
      }
      const progM = block.match(/ProgID="([^"]+)"/);
      mathTypeFallbackRids.push({ imgRid: idm ? idm[1] : null, progId: progM ? progM[1] : '' });
    }
    // Đánh số tự động của Word gắn trên đoạn (trực tiếp qua numPr hoặc
    // qua kiểu đoạn): đếm thứ tự theo từng numId ở cấp 0 để biết đoạn
    // này mang số mấy — vòng lặp chính dùng số đó nhận diện đầu câu hỏi
    // ở các file không gõ tay nhãn "Câu N.".
    let autoNum = null, autoFmt = null;
    if (numCtx) {
      const pPr = (inner.match(/<w:pPr>([\s\S]*?)<\/w:pPr>/) || [])[1] || '';
      let numId = null, ilvl = 0;
      const np = pPr.match(/<w:numPr>([\s\S]*?)<\/w:numPr>/);
      if (np) {
        numId = (np[1].match(/<w:numId w:val="(\d+)"/) || [])[1] || null;
        ilvl = parseInt((np[1].match(/<w:ilvl w:val="(\d+)"/) || [])[1] || '0', 10);
      } else {
        const ps = pPr.match(/<w:pStyle w:val="([^"]+)"/);
        if (ps && numCtx.byStyle.has(ps[1])) { const sn = numCtx.byStyle.get(ps[1]); numId = sn.numId; ilvl = sn.ilvl; }
      }
      if (numId && numId !== '0' && ilvl === 0 && numCtx.byNum.has(numId)) {
        const info = numCtx.byNum.get(numId);
        numCounters[numId] = (numCounters[numId] === undefined ? info.start - 1 : numCounters[numId]) + 1;
        if (info.fmt === 'decimal' || info.fmt === 'upperLetter' || info.fmt === 'lowerLetter') { autoNum = numCounters[numId]; autoFmt = info.fmt; }
      }
    }
    paras.push({ runs, text: runs.map((r) => r.text).join(''), imageIds: imageIds.filter((x) => !dropImgRids.has(x)), mathTypeFallbackRids, autoNum, autoFmt });
  }
  return paras;
}
// Trong đoạn para, đoạn chữ [from, to) có chứa ký tự (khác khoảng trắng) nằm
// trong một run được tô đỏ hoặc gạch chân hay không.
function spanMarked(para, from, to) {
  // Đoạn tổng hợp cắt từ một đoạn gốc (vd ý đúng/sai dính liền nhau
  // được tách ra) mang _segOff là vị trí bắt đầu của đoạn con trong
  // dòng gốc — vùng đánh dấu phải cộng thêm độ lệch này mới khớp
  // với tọa độ của các run gốc.
  const off = para._segOff || 0;
  from += off; to += off;
  let pos = 0;
  for (const r of para.runs) {
    const start = pos;
    const end = pos + r.text.length;
    pos = end;
    if (!(r.red || r.underline || r.highlight)) continue;
    const s = Math.max(start, from);
    const e = Math.min(end, to);
    if (e > s && r.text.slice(s - start, e - start).trim()) return true;
  }
  return false;
}
// Phân tích file .docx theo mẫu thành object đề (cùng dạng file JSON đề).
// Ném Error với thông báo tiếng Việt rõ ràng, nêu đúng câu/ý bị lỗi.
// Chuyển công thức hóa học gõ PHẲNG trong chữ đề (Fe2+, H2SO4, SO42-)
// sang chữ chỉ số Unicode (Fe²⁺, H₂SO₄, SO₄²⁻) để web và bản in hiển
// thị đúng. Chỉ đổi khi TOÀN BỘ token đọc được như một công thức hóa
// học (nguyên tố có thật + ít nhất một chỉ số hoặc một điện tích) —
// số thường, lớp 12A1, số thập phân… không đọc được thành công thức
// nên giữ nguyên. Áp cho chữ câu hỏi/phương án/ý/lời giải khi đọc
// file Word; KHÔNG áp cho đáp án Phần III (chuỗi số so khớp tuyệt đối).
const EL_SET = new Set(('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og').split(' '));
const SUB_D = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉' };
const SUP_D = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻' };
function parseUnits(s, i, inGroup) {
  // Đọc dãy đơn vị từ vị trí i; trả {out, i, converted} hoặc null.
  let out = '', converted = false, units = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === ')') { if (inGroup) break; return null; }
    if (ch === '(') {
      const inner = parseUnits(s, i + 1, true);
      if (!inner || s[inner.i] !== ')') return null;
      i = inner.i + 1;
      let d = '';
      while (i < s.length && /\d/.test(s[i])) d += s[i++];
      out += '(' + inner.out + ')' + (d ? d.split('').map((c) => SUB_D[c]).join('') : '');
      if (d || inner.converted) converted = true;
      units++;
      continue;
    }
    if (!/[A-Z]/.test(ch)) return null;
    let el = null;
    const two = s.slice(i, i + 2);
    if (two.length === 2 && /[a-z]/.test(two[1]) && EL_SET.has(two)) el = two;
    else if (EL_SET.has(ch)) el = ch;
    if (!el) return null;
    i += el.length;
    let d = '';
    while (i < s.length && /\d/.test(s[i])) d += s[i++];
    out += el + (d ? d.split('').map((c) => SUB_D[c]).join('') : '');
    if (d) converted = true;
    units++;
  }
  if (!units) return null;
  return { out, i, converted };
}
function parseSegment(seg) {
  // [hệ số] đơn vị… — hệ số đứng đầu giữ nguyên, đoạn chỉ gồm số thì hỏng.
  let i = 0, coeff = '';
  while (i < seg.length && /\d/.test(seg[i])) coeff += seg[i++];
  if (i >= seg.length) return null;
  const u = parseUnits(seg, i, false);
  if (!u || u.i !== seg.length) return null;
  return { out: coeff + u.out, converted: u.converted };
}
function parseFormulaToken(core) {
  // Tách điện tích ở cuối chuỗi: phần thân phải đọc được thành công
  // thức, chữ số ngay trước dấu +/- thuộc về điện tích hay chỉ số thì
  // xét theo thân: thân chỉ gồm MỘT nguyên tố (Fe, Al, Ca…) thì chữ số
  // là điện tích (Fe2+, Al3+); thân còn nguyên tố/chỉ số khác thì chữ
  // số là chỉ số (HCO3-, NO3-, NH4+). Dãy số cuối dài từ 2 chữ số thì
  // chữ số cuối là điện tích (SO42-, Cr2O72-, Hg22+).
  let body = core, chargeStr = '';
  const sm = core.match(/([+-])$/);
  if (sm && core.length > 1) {
    const sign = sm[1];
    const rest = core.slice(0, -1);
    const runM = rest.match(/(\d+)$/);
    const run = runM ? runM[1] : '';
    const beforeRun = run ? rest.slice(0, -run.length) : rest;
    body = rest;
    if (run.length >= 2) { chargeStr = run[run.length - 1] + sign; body = beforeRun + run.slice(0, -1); }
    else if (run.length === 1 && /^[A-Z][a-z]?$/.test(beforeRun) && EL_SET.has(beforeRun)) { chargeStr = run + sign; body = beforeRun; }
    else chargeStr = sign;
  }
  const segs = body.split('.');
  let converted = !!chargeStr, outSegs = [];
  for (const seg of segs) {
    if (!seg) return null;
    const r = parseSegment(seg);
    if (!r) return null;
    if (r.converted) converted = true;
    outSegs.push(r.out);
  }
  if (!converted) return null;
  return outSegs.join('.') + (chargeStr ? chargeStr.split('').map((c) => SUP_D[c]).join('') : '');
}
function fixToken(tok) {
  if (!tok || !/[A-Za-z]/.test(tok) || /[₀-₉⁰-⁹₊₋⁺⁻]/.test(tok)) return tok;
  let pre = '', post = '', core = tok;
  while (core && `"'“”‘’`.includes(core[0])) { pre += core[0]; core = core.slice(1); }
  while (core && `.,;:!?"'”’`.includes(core[core.length - 1])) { post = core[core.length - 1] + post; core = core.slice(0, -1); }
  if (!core) return tok;
  const tries = [core];
  if (core.startsWith('(')) tries.push(core.slice(1));
  for (const t of tries) {
    const parts = t.split('/');
    let ok = true, anyConv = false; const outs = [];
    for (const part of parts) {
      if (!part) { ok = false; break; }
      const r = parseFormulaToken(part);
      if (r) { outs.push(r); anyConv = true; continue; }
      // Phần không cần đổi vẫn phải đọc được như công thức (vd Fe trong Fe2+/Fe)
      const chk = parseSegment(part.replace(/(\d*)([+-])$/, ''));
      if (chk) { outs.push(part); continue; }
      ok = false; break;
    }
    if (ok && anyConv) return pre + (t === core ? '' : '(') + outs.join('/') + post;
  }
  return tok;
}
function fixFlatFormulas(text) {
  if (typeof text !== 'string' || !text) return text;
  return text.split(/(\s+)/).map((w) => (/\s/.test(w) || !w ? w : fixToken(w))).join('');
}

function fixExamFormulas(exam) {
  if (!exam) return exam;
  for (const q of exam.part1 || []) {
    q.question = fixFlatFormulas(q.question);
    if (q.options) for (const k of Object.keys(q.options)) q.options[k] = fixFlatFormulas(q.options[k]);
    if (q.explanation) q.explanation = fixFlatFormulas(q.explanation);
  }
  for (const q of exam.part2 || []) {
    q.question = fixFlatFormulas(q.question);
    for (const it of q.items || []) it.text = fixFlatFormulas(it.text);
    if (q.explanation) q.explanation = fixFlatFormulas(q.explanation);
  }
  for (const q of exam.part3 || []) {
    q.question = fixFlatFormulas(q.question);
    if (q.explanation) q.explanation = fixFlatFormulas(q.explanation);
    // KHÔNG đụng q.answer: đáp án Phần III so khớp tuyệt đối khi chấm.
  }
  for (const q of exam.part4 || []) q.question = fixFlatFormulas(q.question);
  return exam;
}

function parseDocxExam(buf, formMeta, opts) {
  const entries = docxEntries(buf);
  const imgTargets = docxImageTargets(entries);
  // Bộ chuyển công thức MathType/Equation Editor (OLE) thành chữ, theo
  // r:id của đối tượng nhúng: r:id -> file oleObject*.bin -> luồng
  // "Equation Native" -> MTEF -> chữ. Chuyển không được thì trả về null
  // (docxParagraphs tự rơi về đường hình xem trước / báo lỗi như cũ).
  const oleCache = new Map();
  const oleText = (rid) => {
    if (oleCache.has(rid)) return oleCache.get(rid);
    let out = null;
    try {
      const entryName = imgTargets.get(rid);
      const bin = entryName ? entries.get(entryName) : null;
      if (bin) {
        const native = cfbReadStream(bin, 'Equation Native');
        if (native) out = mtefToText(native);
      }
    } catch { out = null; }
    oleCache.set(rid, out);
    return out;
  };
  const paras = docxParagraphs(entries.get('word/document.xml').toString('utf8'), oleText, buildNumContext(entries));
  const fail = (msg) => { throw new Error(msg); };
  // Chế độ nới lỏng đáp án (chỉ luồng TẢI ĐỀ dùng): câu chưa có đáp án vẫn
  // cho qua kèm cảnh báo để giáo viên vào trang sửa đề bổ sung, thay vì
  // chặn cả file. Luồng trộn đề in giấy giữ nghiêm như cũ (bảng đáp án in
  // ra mà sai thì không sửa được nữa).
  const allowMissingAnswers = !!(opts && opts.allowMissingAnswers);
  const warnings = [];
  const meta = {};
  // ID đề lấy từ form phải có NGAY từ đầu: đường dẫn hình /img-upload/<id>/…
  // được ghi vào câu hỏi trong lúc đọc, nếu để cuối mới gán thì file không
  // có dòng "ID đề:" sẽ sinh đường dẫn ".../undefined/..." và hình không
  // hiển thị. Dòng "ID đề:" trong file (nếu có) vẫn ghi đè như cũ vì phần
  // thông tin luôn nằm trước các câu hỏi.
  if (formMeta && formMeta.id) meta.id = slugifyId(formMeta.id);
  const part1 = [];
  const part2 = [];
  const part3 = [];
  const part4 = [];
  // Số thứ tự câu đã chốt theo từng phần — dùng cho bước kiểm tra cấu trúc
  // sau khi đọc xong (mỗi phần phải có câu và số câu phải liên tục từ 1).
  const partNums = { 1: [], 2: [], 3: [], 4: [] };
  // Số câu vốn đánh trong Phần I nhưng được chuyển sang Phần III/IV
  // (câu trả lời ngắn/tự luận trộn trong phần trắc nghiệm): khi kiểm
  // tra tính liên tục của Phần I, các số này được coi là đã có mặt.
  const movedOutNums = new Set();
  // Phần nào đã gặp câu hỏi có nhãn gõ tay "Câu N." — phần đó không
  // dùng đường đánh số tự động nữa (tránh bắt nhầm danh sách con
  // trong thân câu thành câu hỏi ở file dùng cả hai cách).
  const typedSeen = { 1: false, 2: false, 3: false, 4: false };
  // Mốc đánh số tự động của từng phần: file đánh số liên tục qua các
  // phần (Phần I câu 1–12, Phần II câu 13–16...) thì câu tự động đầu
  // tiên của phần đặt mốc, các câu sau phải nối tiếp đúng mốc đó.
  const autoBase = {};
  let part = 0;
  let cur = null;      // câu đang đọc
  let pendingShared = ''; // dòng hướng dẫn dùng chung chờ gắn vào câu tiếp theo
  let curItem = null;  // ý đang đọc (Phần II)
  let sink = null;     // dòng tiếp nối thuộc về: 'question' | 'item' | 'option' | 'explanation'
  let curOptKey = null;

  // ----- Hình minh họa chèn trong file Word -----
  // Hình thuộc về câu đang đọc tại thời điểm gặp đoạn chứa hình (dòng thân
  // câu, dòng phương án/ý, dòng tiếp nối, đoạn chỉ có hình — đều tính).
  // Giới hạn: mỗi hình tối đa 2 MB, tổng hình cả đề tối đa 15 MB, chỉ nhận
  // png/jpg/jpeg/gif/webp. Dữ liệu hình gom vào pendingImages để handler
  // lưu vào kho hình SAU khi đề được tạo thành công.
  const IMG_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
  const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
  const MAX_IMAGES_TOTAL = 15 * 1024 * 1024;
  let totalImageBytes = 0;
  const pendingImages = []; // [{fileName, contentType, data}]
  function attachImages(para) {
    if (!cur) return;
    const partName = part === 1 ? 'Phần I' : part === 2 ? 'Phần II' : 'Phần III';
    // Công thức MathType dạng OLE: hình xem trước (fallback) của nó thường
    // là .wmf/.emf — định dạng trình duyệt không hiển thị được. Nếu fallback
    // không giải quyết được thành hình hỗ trợ (png/jpg/jpeg/gif/webp) thì
    // báo lỗi riêng, rõ ràng cho MathType thay vì lỗi định dạng hình chung
    // chung hoặc để công thức mất lặng lẽ. Fallback là hình hỗ trợ thì đối
    // tượng được gắn như hình thường ở vòng lặp dưới, không báo lỗi này.
    if (para.mathTypeFallbackRids && para.mathTypeFallbackRids.length) {
      for (const fb of para.mathTypeFallbackRids) {
        const entryName = fb.imgRid ? imgTargets.get(fb.imgRid) : null;
        const data = entryName ? entries.get(entryName) : null;
        const ext = entryName ? (entryName.split('.').pop() || '').toLowerCase() : '';
        if (!data || !IMG_TYPES[ext]) {
          fail(`${partName} Câu ${cur.num}: có công thức MathType/Equation Editor mà web không tự chuyển được (công thức quá phức tạp hoặc dữ liệu lỗi). Thầy/cô mở file trong Word có cài MathType, dùng lệnh Convert Equations chuyển công thức sang dạng Equation của Word rồi tải lại, hoặc gõ lại công thức dạng chữ thường (dùng ký tự ⇌, chỉ số Unicode).`);
        }
      }
    }
    if (!para.imageIds || !para.imageIds.length) return;
    for (const rid of para.imageIds) {
      const entryName = imgTargets.get(rid);
      const data = entryName ? entries.get(entryName) : null;
      if (!data) continue; // quan hệ không trỏ tới file hình trong gói — bỏ qua
      const ext = (entryName.split('.').pop() || '').toLowerCase();
      if (!IMG_TYPES[ext]) {
        // Hình định dạng lạ (hay gặp .emf ở đề sưu tầm): bỏ qua hình đó
        // kèm cảnh báo thay vì làm hỏng cả lần tải đề (trước đây báo lỗi
        // và chặn luôn — gặp thật ở đề Toán Sở Ninh Bình 06/12/2026).
        warnings.push(`${partName} Câu ${cur.num}: đã bỏ qua 1 hình định dạng .${ext} vì web không hiển thị được định dạng này — thầy/cô vào trang sửa đề thay hình đó bằng bản PNG/JPG`);
        continue;
      }
      let imgData = data, imgExt = ext;
      if (data.length > MAX_IMAGE_BYTES) {
        // Hình quá lớn: web tự giảm dung lượng (giải mã PNG/JPEG rồi nén
        // lại thành JPEG, thu nhỏ dần nếu cần) thay vì bắt giáo viên tự nén.
        const shrunk = shrinkImage(data, ext, MAX_IMAGE_BYTES);
        if (!shrunk) fail(`${partName} Câu ${cur.num}: file hình quá lớn (${(data.length / 1048576).toFixed(1)} MB — tối đa 2 MB cho mỗi hình) và web chưa tự giảm được định dạng này. Thầy/cô giảm dung lượng hình trước khi chèn vào file Word rồi tải lại.`);
        imgData = shrunk.data; imgExt = shrunk.ext;
      }
      totalImageBytes += imgData.length;
      (cur._imgs = cur._imgs || []).push({ data: imgData, ext: imgExt });
    }
  }
  // Khi chốt một câu: sinh đường dẫn /img-upload/<id đề>/p<phần>-cau<n>-<k>
  // cho các hình của câu và ghi dữ liệu hình vào pendingImages.
  function applyImages(q) {
    if (!cur._imgs || !cur._imgs.length) return;
    const arr = part === 1 ? part1 : part === 2 ? part2 : part3;
    const n = arr.length + 1;
    q.images = cur._imgs.map((im, k) => {
      const fileName = `p${part}-cau${n}-${k + 1}.${im.ext}`;
      pendingImages.push({ fileName, contentType: IMG_TYPES[im.ext], data: im.data });
      return `/img-upload/${meta.id}/${fileName}`;
    });
  }

  function finishQuestion() {
    if (!cur) return;
    // Câu ghi là trắc nghiệm nhưng không có phương án nào và thân
    // câu ghi số điểm "(2 điểm)" (đề Công nghệ/THCS sưu tầm: các câu
    // tự luận cuối đề đánh số tiếp nối phần trắc nghiệm, không có
    // tiêu đề TỰ LUẬN) — đó là câu tự luận, chuyển sang Phần IV.
    // Câu nằm trong phần trắc nghiệm nhưng thân câu có dòng
    // "Trả lời: …" và không có phương án nào (đề LS&ĐL THCS hay trộn
    // câu trả lời ngắn vào phần trắc nghiệm): đó là câu Phần III —
    // chuyển sang Phần III, đáp án để trống chờ GV điền (luồng nới
    // lỏng; luồng nghiêm giữ nguyên để báo lỗi như trước).
    if (allowMissingAnswers && part === 1 && cur.options && Object.keys(cur.options).length === 0
        && /\ntrả lời\s*:/i.test('\n' + (cur.question || ''))) {
      const qtext = cur.question.split('\n').filter((l) => !/^trả lời\s*:/i.test(l.trim())).join('\n').trim();
      const sq = { num: cur.num, question: qtext, answer: '', explanation: cur.explanation || '', missingAnswer: true };
      if (cur.images) sq.images = cur.images;
      if (cur.image) sq.image = cur.image;
      part3.push(sq);
      partNums[3].push(cur.num);
      movedOutNums.add(cur.num);
      warnings.push(`Phần I Câu ${cur.num}: là câu trả lời ngắn (có dòng "Trả lời:") — đã chuyển sang Phần III, hãy điền đáp án ở trang sửa đề`);
      cur = null; curItem = null; curOptKey = null;
      return;
    }
    if (part === 1 && cur.options && Object.keys(cur.options).length === 0
        && /\(\d+(?:[.,]\d+)?\s*điểm\)/.test(cur.question || '')) {
      const essay = { num: cur.num, question: cur.question, explanation: cur.explanation || '' };
      if (cur.images) essay.images = cur.images;
      if (cur.image) essay.image = cur.image;
      part4.push(essay);
      partNums[4].push(cur.num);
      movedOutNums.add(cur.num);
      cur = null; curItem = null; curOptKey = null;
      return;
    }
    if (partNums[part]) partNums[part].push(cur.num);
    if (part === 1) {
      let marked = ['A', 'B', 'C', 'D'].filter((k) => cur.marks[k]);
      // Ưu tiên đánh dấu ở NỘI DUNG phương án: chỉ một phương án có
      // nội dung được tô (đáp án thật) trong khi phương án khác chỉ bị
      // tô lạc ở chữ cái nhãn (kiểu trình bày của file, vd nhãn A bị
      // gạch chân ở đề Lý Thanh Hóa) → lấy phương án có nội dung được tô.
      const contentMarked = ['A', 'B', 'C', 'D'].filter((k) => cur.marksContent && cur.marksContent[k]);
      if (contentMarked.length === 1 && marked.length > 1) marked = contentMarked;
      // Cả 4 phương án cùng được tô đỏ/gạch chân = kiểu trình bày của
      // file (đề chính thức BGD tô đỏ mọi nhãn phương án), không phải
      // đánh dấu đáp án — coi như chưa đánh dấu.
      if (marked.length === 4) marked = [];
      if (marked.length === 0 && !allowMissingAnswers) fail(`Phần I Câu ${cur.num}: chưa thấy đáp án được tô đỏ/gạch chân`);
      if (marked.length > 1) fail(`Phần I Câu ${cur.num}: có nhiều phương án cùng được tô đỏ/gạch chân — mỗi câu chỉ đánh dấu đúng một đáp án`);
      const q = { question: cur.question, options: cur.options, answer: marked.length ? marked[0] : 'A' };
      if (!marked.length) {
        q.missingAnswer = true;
        warnings.push(`Phần I Câu ${cur.num}: chưa đánh dấu đáp án đúng (chưa tô đỏ/gạch chân phương án nào) — đang tạm để đáp án A, hãy sửa lại ở trang sửa đề`);
      }
      if (cur.explanation) q.explanation = cur.explanation;
      applyImages(q);
      part1.push(q);
    } else if (part === 2) {
      // Ý không có nhãn a/b/c/d (đề Sinh sưu tầm: 4 phát biểu là 4
      // đoạn rời đứng cuối câu): ở luồng tải đề, tách 4 đoạn cuối của
      // thân câu thành 4 ý — đáp án chưa có nên câu được gắn cờ chờ
      // bổ sung như các câu thiếu đáp án khác. Luồng trộn đề (nghiêm)
      // không tách, để bước kiểm tra cấu trúc báo rõ câu thiếu ý.
      if (allowMissingAnswers && cur.items.length === 0) {
        const qParas = cur.question.split('\n');
        if (qParas.length >= 5) {
          const itemTexts = qParas.slice(-4);
          cur.question = qParas.slice(0, -4).join('\n');
          cur.items = itemTexts.map((txt, i) => ({ label: 'abcd'[i], text: txt.trim(), answer: 'S', _marked: false }));
        }
      }
      // Câu không có ý nào được đánh dấu (đề để đáp án ở mục riêng,
      // vd đề BGD): ở luồng tải đề, gắn cờ chờ bổ sung đáp án như
      // Phần I/III thay vì lặng lẽ coi mọi ý là Sai.
      const noMarks = cur.items.length > 0 && cur.items.every((it) => it._marked === false);
      cur.items.forEach((it) => { delete it._marked; if (typeof it.text === 'string') it.text = it.text.trim(); }); // bỏ cờ tạm theo dõi đánh dấu (cách ghi mới)
      const q = { question: cur.question, items: cur.items };
      if (allowMissingAnswers && noMarks) {
        q.missingAnswer = true;
        warnings.push(`Phần II Câu ${cur.num}: chưa có đáp án đúng/sai cho các ý (file không đánh dấu ý đúng nào) — đang tạm coi mọi ý là Sai, hãy sửa lại ở trang sửa đề`);
      }
      if (cur.explanation) q.explanation = cur.explanation;
      applyImages(q);
      part2.push(q);
    } else if (part === 3) {
      if (cur.answer === undefined && !allowMissingAnswers) fail(`Phần III Câu ${cur.num}: thiếu dòng "Đáp án: ..."`);
      const q = { question: cur.question, answer: cur.answer === undefined ? '' : cur.answer };
      if (cur.answer === undefined) {
        q.missingAnswer = true;
        warnings.push(`Phần III Câu ${cur.num}: thiếu dòng "Đáp án: ..." — hãy điền đáp án ở trang sửa đề`);
      }
      if (cur.explanation) q.explanation = cur.explanation;
      applyImages(q);
      part3.push(q);
    } else if (part === 4) {
      // Tự luận: học sinh gõ bài làm hoặc chụp ảnh nộp; giáo viên chấm tay
      // sau, nên câu hỏi không kèm đáp án
      const q = { question: cur.question };
      if (cur.explanation) q.explanation = cur.explanation;
      applyImages(q);
      part4.push(q);
    }
    cur = null; curItem = null; sink = null; curOptKey = null;
  }

  for (let pi = 0; pi < paras.length; pi++) {
    const para = paras[pi];
    let line = para.text;
    let t = line.trim();
    const lead = line.length - line.trimStart().length; // vị trí bắt đầu của t trong line
    let smBase = lead; // mốc tính vùng đánh dấu cho bộ tách phương án (đổi khi rơi xuống từ dòng câu hỏi)
    let stemLine = false; // đoạn này là dòng "Câu N." có phương án dính liền thân câu
    let m;
    // Câu mới dính giữa đoạn (đề Tiếng Anh sưu tầm hay gộp hai câu vào
    // một đoạn kiểu "…D. haveQuestion 8.…"): cắt đoạn làm hai, nửa sau
    // thành đoạn riêng xử lý ở vòng lặp kế tiếp. Điều kiện chặt để
    // không cắt nhầm dòng hướng dẫn dùng chung ("Sử dụng thông tin
    // sau để trả lời các câu 17 – 18" — chữ "câu" thường): nhãn dính
    // phải viết hoa "Câu"/"Question" đúng số kế tiếp (hoặc số kế tiếp
    // nữa nếu đoạn đã bắt đầu bằng nhãn của câu đang chờ), và phần
    // đầu đoạn phải chứa trọn một câu (có nhãn phương án/ý/đáp án).
    if (cur && t.length > 8) {
      const startsQ = t.match(/^(?:Câu|Question)\s+(\d+)(?:\s*[.):]\s*|\s+)/);
      let target = cur.num + 1, fromIdx = 1;
      if (startsQ && parseInt(startsQ[1], 10) === cur.num + 1) { target = cur.num + 2; fromIdx = startsQ[0].length; }
      const midM = t.slice(fromIdx).match(new RegExp(`(?:Câu|Question)\\s+${target}(?:\\s*[.):]\\s*|\\s+)`));
      if (midM) {
        const cut = fromIdx + midM.index;
        if (cut >= 8 && /(?:[A-D][.:]\s|[a-d][.)]\s|đáp án\s*:)/i.test(t.slice(0, cut))) {
          paras.splice(pi + 1, 0, { text: t.slice(cut), runs: [], imageIds: [], mathTypeFallbackRids: [], autoNum: null, autoFmt: null });
          line = line.slice(0, lead + cut);
          t = line.trim();
        }
      }
    }
    // Tiêu đề phần thi: nhận cả số La Mã (Phần I/II/III/IV) lẫn số thường
    // (Phần 1/2/3/4), có hay không có chữ phía sau đều được. Đề cấu trúc
    // tiếng Anh dùng "Part I / Part 1..." cũng nhận như "Phần".
    if (t && (m = t.match(/^(?:phần|part)\s+(iv|iii|ii|i|4|3|2|1)\b/i))) {
      finishQuestion();
      const rn = m[1].toLowerCase();
      let target = (rn === 'i' || rn === '1') ? 1 : (rn === 'ii' || rn === '2') ? 2 : (rn === 'iii' || rn === '3') ? 3 : 4;
      // Phần mang tên TỰ LUẬN (đề THCS hay ghi "PHẦN II. TỰ LUẬN",
      // "Phần 2: Tự luận") là phần tự luận của web (Phần IV) dù số
      // phần trong file là II hay III.
      if (/tự luận/i.test(t)) target = 4;
      // Nhưng tiêu đề "PHẦN III. Câu hỏi trả lời ngắn và tự luận"
      // (đề Hóa sưu tầm 07/12/2026) là phần TRẢ LỜI NGẮN có kèm chữ
      // tự luận trong tên gọi — chữ "trả lời ngắn" thắng, về Phần III.
      if (/trả lời ngắn/i.test(t)) target = 3;
      // Tiêu đề phần LẶP LẠI một phần đã có câu: đó là mục đáp án/lời
      // giải ở cuối file lặp lại khung đề (đề Lý sưu tầm) — thân đề đã
      // hết, dừng đọc tại đây.
      if (partNums[target].length) break;
      part = target;
      continue;
    }
    // Tiêu đề mục kiểu THCS: "I. TRẮC NGHIỆM: (3,0 điểm)" /
    // "II. TỰ LUẬN: (7,0 điểm)" — số La Mã + tên dạng câu hỏi, không
    // có chữ "Phần". Mục trắc nghiệm coi là Phần I, mục tự luận là
    // Phần IV; mục lặp lại (phần đáp án ở cuối file) thì dừng đọc.
    if (t && (m = t.match(/^(iv|iii|ii|i)\s*[.):]\s*(trắc nghiệm|tự luận)\b/i))) {
      finishQuestion();
      const target = /tự luận/i.test(m[2]) ? 4 : 1;
      if (partNums[target].length) break;
      part = target;
      continue;
    }
    // Tiêu đề mục đánh số thường: "2. Trắc nghiệm đúng – sai (HS trả
    // lời từ câu 1 đến câu 4)" — hay nằm giữa thân đề KHTN THCS ngay
    // sau câu cuối của mục trước; trước đây bị dính vào phương án
    // cuối của câu trước (kiểm tra vai trò học sinh 07/12/2026).
    if (t && cur && (m = t.match(/^\d+\s*[.)]\s*(trắc nghiệm|tự luận)\b/i))) {
      finishQuestion();
      const tail = t.toLowerCase();
      const target = /tự luận/.test(tail) ? 4 : /đúng\s*[–-]?\s*sai/.test(tail) ? 2 : /trả lời ngắn/.test(tail) ? 3 : 1;
      if (partNums[target].length) break;
      part = target;
      continue;
    }
    // Tiêu đề mục kiểu đề chính thức BGD: "A. Câu hỏi – Trả lời trắc
    // nghiệm", "B. Câu hỏi – Trả lời đúng/sai", "C. Câu hỏi – Trả lời
    // ngắn" — chữ cái A/B/C là thứ tự mục, không phải nhãn phương án.
    if (t && (m = t.match(/^[abc]\s*[.):]\s*câu hỏi\s*[–—-]\s*trả lời\s+(.+)$/i))) {
      finishQuestion();
      const tail = m[1].toLowerCase();
      const target = /đúng/.test(tail) ? 2 : /ngắn/.test(tail) ? 3 : /tự luận/.test(tail) ? 4 : 1;
      if (partNums[target].length) break; // mục lặp lại trong phần đáp án/lời giải
      part = target;
      continue;
    }
    // Tiêu đề phần không đánh số: "Phần trắc nghiệm" / "Phần tự
    // luận" (đề THCS hay dùng, kể cả trong mục đáp án ở cuối file —
    // gặp lại phần đã có câu thì dừng đọc như tiêu đề lặp).
    if (t && (m = t.match(/^phần\s+(trắc nghiệm|tự luận)\b/i))) {
      finishQuestion();
      const target = /tự luận/i.test(m[1]) ? 4 : 1;
      if (partNums[target].length) break;
      part = target;
      continue;
    }
    // Tiêu đề "Dạng thức 1/2/3" (đề KHTN THCS theo chương trình
    // 2018 hay chia đề theo dạng thức thay vì PHẦN I/II/III).
    if (t && (m = t.match(/^dạng(?:\s*thức)?\s*(\d)\b/i)) && /trắc nghiệm|tự luận|câu hỏi/.test(t.toLowerCase())) {
      finishQuestion();
      const tail = t.toLowerCase();
      const target = /tự luận/.test(tail) ? 4 : /đúng\s*sai/.test(tail) ? 2 : /trả lời ngắn/.test(tail) ? 3
        : (m[1] === '2' ? 2 : m[1] === '3' ? 3 : m[1] === '4' ? 4 : 1);
      if (partNums[target].length) break;
      part = target;
      continue;
    }
    // Phần đáp án / lời giải ở cuối file (đề sưu tầm hay có "PHẦN ĐÁP
    // ÁN", "HƯỚNG DẪN GIẢI/CHẤM", "BẢNG ĐÁP ÁN" sau phần câu hỏi): tới
    // đó là hết thân đề — dừng đọc, kẻo các dòng "Câu 1:" trong phần
    // lời giải bị đọc thành câu hỏi mới. Chỉ dừng khi đã đọc được ít
    // nhất một câu; dòng "Đáp án: <số>" của Phần III không khớp các mẫu
    // này (đòi cụm từ đầy đủ, hoặc cả dòng chỉ gồm chữ "Đáp án").
    if (t && (part1.length || part2.length || part3.length || part4.length || cur) &&
        (/^(?:phần\s+đáp án|đáp án\s+(?:và|&|đề|chi tiết|tham khảo)|hướng dẫn\s+(?:giải|chấm)|lời giải chi tiết|bảng đáp án)(?=\s|$|[.:;…])/i.test(t) || /^đáp án\s*:?\s*$/i.test(t))) {
      finishQuestion();
      break;
    }
    // Phần thông tin đề (trước PHẦN I)
    if (part === 0) {
      // File không có dòng tiêu đề "PHẦN I" (rất hay gặp ở đề sưu tầm
      // kiểu cũ): gặp nhãn câu hỏi đầu tiên thì coi như đã vào Phần I,
      // thay vì bỏ qua mọi câu rồi báo "không đọc được câu nào".
      if (/^(?:câu|question)\s+\d+(?:\s*[.):]|\s)/i.test(t) || (para.autoFmt === 'decimal' && para.autoNum === 1)) part = 1;
      else if ((m = t.match(/^tiêu đề\s*:\s*(.+)$/i))) meta.title = m[1].trim();
      else if ((m = t.match(/^môn\s*:\s*(.+)$/i))) meta.subject = m[1].trim();
      else if ((m = t.match(/^lớp\s*:\s*(.+)$/i))) meta.grade = m[1].trim();
      // Dòng "Mã đề:" trong file nguồn có khi dính liền "Họ và tên: ..."
      // trên cùng một đoạn (đề sưu tầm mã 110, 05/12/2026: mã thành
      // "110Họ và tên: ...") — cắt tại "Họ và tên" hoặc 2 dấu cách liền.
      else if ((m = t.match(/^mã đề\s*:\s*(.+)$/i))) meta.code = m[1].trim().split(/\s*họ và tên/i)[0].split(/\s{2,}/)[0].trim();
      else if ((m = t.match(/^thời gian\s*\(phút\)\s*:\s*(\d+)/i))) meta.durationMinutes = parseInt(m[1], 10);
      else if ((m = t.match(/^id đề\s*:\s*(.+)$/i))) meta.id = m[1].trim();
      if (part === 0) continue; // vẫn ở phần thông tin: bỏ qua đoạn này
      // part vừa chuyển thành 1 ở trên: rơi xuống xử lý câu hỏi bên dưới
    }
    // Bắt đầu câu mới ("Câu 1." / "Câu 1:" — đề tiếng Anh: "Question 1.")
    let qStart = t ? t.match(/^(?:câu|question)\s+(\d+)(?:\s*[.):]\s*|\s+)(.*)$/i) : null;
    if (qStart) typedSeen[part] = true;
    // Đầu câu theo đánh số tự động của Word (đề BGD và đề sưu tầm dùng
    // Numbering): đoạn mang số thập phân đúng số thứ tự đang chờ của
    // phần, phần chưa từng gặp nhãn gõ tay, và đoạn không bắt đầu bằng
    // nhãn phương án/ý — coi như đầu câu với số đó.
    if (!qStart && t && part >= 1 && !typedSeen[part] && para.autoFmt === 'decimal' && para.autoNum != null
        && !/^[A-Da-d][.):]\s/.test(t)) {
      const arrLen = (part === 1 ? part1 : part === 2 ? part2 : part === 3 ? part3 : part4).length;
      const posInPart = arrLen + (cur ? 1 : 0);
      if (posInPart === 0 && autoBase[part] === undefined) autoBase[part] = para.autoNum - 1;
      if (autoBase[part] !== undefined && para.autoNum === autoBase[part] + posInPart + 1) qStart = [null, String(para.autoNum), t];
    }
    if (qStart) {
      const qNum = parseInt(qStart[1], 10);
      // Phần III thiếu tiêu đề (gặp ở đề Sinh sưu tầm): đang ở Phần II,
      // câu hiện tại đã đủ 4 ý mà lại thấy "Câu 1" — đó là Phần III bắt
      // đầu không có tiêu đề, không phải câu Phần II mới.
      const unlabeledP3 = part === 2 && qNum === 1 && part3.length === 0
        && (part2.length + (cur ? 1 : 0)) >= 1 && (!cur || (cur.items && (cur.items.length === 4 || cur.items.length === 0)));
      // Phần II (đúng/sai) thiếu tiêu đề sau Phần I (đề KHTN THCS
      // sưu tầm): đang ở Phần I, câu hiện tại đã đủ 4 phương án mà
      // lại thấy "Câu 1", và các đoạn ngay sau mang nhãn ý a) b) c)
      // chứ không phải nhãn phương án A–D — đó là Phần II bắt đầu
      // không có tiêu đề.
      let unlabeledP2 = false;
      if (part === 1 && qNum === 1 && part2.length === 0 && part1.length >= 1
          && cur && cur.options && Object.keys(cur.options).length === 4) {
        let itemHits = 0, optHits = 0;
        for (let k = pi + 1; k < Math.min(pi + 6, paras.length); k++) {
          const lt = (paras[k].text || '').trim();
          if (/^[a-d][.)]\s/.test(lt)) itemHits++;
          else if (/^[A-D][.)]\s/.test(lt)) optHits++;
        }
        unlabeledP2 = itemHits >= 2 && optHits === 0;
      }
      // Phần II thiếu tiêu đề nhưng đánh số LIÊN TỤC từ Phần I (đề
      // KHTN sưu tầm: Phần I câu 1–20, các câu đúng/sai là câu
      // 21–24): câu mới có các đoạn sau là ý a) b) c) và không có
      // nhãn phương án A–D nào thì đó là câu Phần II.
      let unlabeledP2b = false;
      if (part === 1 && part2.length === 0 && part1.length >= 1
          && cur && cur.options && Object.keys(cur.options).length === 4) {
        let itemHits = 0, optHits = 0;
        for (let k = pi + 1; k < Math.min(pi + 9, paras.length); k++) {
          const lt = (paras[k].text || '').trim();
          if (/^[a-d][.)]\s/.test(lt)) itemHits++;
          else if (/^[A-D][.)]\s/.test(lt)) optHits++;
        }
        unlabeledP2b = itemHits >= 2 && optHits === 0;
      }
      // Phần IV gặp lại số câu đầu tiên của phần: đó là đề khác
      // hoặc mục tự luận của phần đáp án trong file gộp nhiều đề —
      // thân đề tự luận đã hết, dừng đọc (một đề thật không bao giờ
      // đánh số tự luận lặp lại từ đầu).
      if (part === 4 && partNums[4].length && qNum === partNums[4][0]) { finishQuestion(); break; }
      finishQuestion();
      // Dòng tiếp nối của TIÊU ĐỀ phần bị tách làm hai đoạn ("PHẦN
      // II. ... Thí sinh trả lời từ" + "Câu 1 đến Câu 4. Trong mỗi ý
      // a), b), c), d)...") — đoạn sau bắt đầu bằng nhãn "Câu 1"
      // nhưng phần thân là "đến Câu 4..." (chữ của tiêu đề), không
      // phải câu hỏi thật: bỏ qua, đừng tạo câu ma (đề Hóa sưu tầm
      // 07/12/2026).
      if (/^đến\s+(?:câu|question)\s+\d+/i.test((qStart[2] || '').trim())) continue;
      if (unlabeledP3) part = 3;
      if (unlabeledP2) part = 2;
      if (unlabeledP2b) part = 2;
      const num = qNum;
      if (part === 1) cur = { num, question: qStart[2], options: {}, marks: {}, marksContent: {}, explanation: '' };
      else if (part === 2) cur = { num, question: qStart[2], items: [], explanation: '' };
      else if (part === 3) cur = { num, question: qStart[2], answer: undefined, explanation: '' };
      else cur = { num, question: qStart[2], explanation: '' }; // Phần IV tự luận: chỉ có nội dung câu hỏi, không có đáp án máy chấm
      // Dòng hướng dẫn dùng chung của nhóm câu (đã giữ lại khi đóng
      // câu trước) thuộc về thân câu mới này.
      if (pendingShared && cur.question) { cur.question = pendingShared + '\n' + cur.question; pendingShared = ''; }
      curItem = null; curOptKey = null; sink = 'question';
      attachImages(para); // hình nằm ngay trên dòng "Câu ..." thuộc về câu mới
      // Phương án dính ngay trên chính dòng câu hỏi (đề sưu tầm hay
      // gõ "Câu 1. <thân câu> A. ... B. ..." liền một đoạn, các
      // phương án còn lại ở đoạn sau): rơi xuống bộ tách phương án
      // chung dòng ở dưới với t là phần sau nhãn câu, mốc đánh dấu
      // lùi theo đúng vị trí phần đó trong dòng gốc.
      if (part === 1 && qStart[2]) {
        // Chỉ rơi xuống bộ tách khi dòng câu hỏi thật sự chứa nhãn
        // phương án: một "nhãn" A/C đơn độc đứng ngay sau con số là
        // ĐƠN VỊ đo (cường độ dòng điện "4 A.", điện lượng "3 C.")
        // chứ không phải phương án — nhận nhầm là thân câu bị cắt
        // thành "phương án A" còn các phương án thật bị nuốt mất
        // (đề Lý sưu tầm 07/12/2026, 3 file cùng lỗi này).
        const stemLabels = [...qStart[2].matchAll(/([A-D])[.:](?=\s|$|\d|[a-zà-ỹ])/g)];
        const unitTrap = stemLabels.length === 1 && (stemLabels[0][1] === 'A' || stemLabels[0][1] === 'C')
          && /\d[.,]?\d*\s*[a-zA-Zµ]*$/.test(qStart[2].slice(0, stemLabels[0].index).trim());
        if (stemLabels.length && !unitTrap) {
          smBase = lead + (t.length - qStart[2].length);
          t = qStart[2];
          stemLine = true;
        } else continue;
      } else continue;
    }
    if (!cur) continue; // dòng lạ trước câu đầu tiên của phần — bỏ qua
    // Hình trong đoạn này thuộc về câu đang đọc (thân câu, phương án/ý, dòng
    // tiếp nối — kể cả đoạn chỉ có hình mà không có chữ nào)
    attachImages(para);
    if (!t) continue;
    // Dòng hướng dẫn giải (cả 3 phần; đề tiếng Anh: "Explanation:" / "Solution:")
    if ((m = t.match(/^(?:lời giải|explanation|solution)(?:\s*[:.]\s*|\s*$)(.*)$/i))) {
      cur.explanation = m[1];
      sink = 'explanation';
      continue;
    }
    // Dòng hướng dẫn dùng chung cho NHÓM câu tiếp theo ("Đọc thông
    // tin và trả lời các câu hỏi 15, 16 bên dưới…", "Dựa vào bảng số
    // liệu…"): trước đây bị dính vào phương án/ý cuối của câu trước
    // (đề GDKT&PL sưu tầm, kiểm tra vai trò học sinh 07/12/2026).
    // Câu hiện tại đã đủ phương án/ý thì đóng câu và giữ dòng này để
    // gắn vào đầu câu hỏi tiếp theo.
    if (cur && ((part === 1 && cur.options && Object.keys(cur.options).length === 4) || (part === 2 && cur.items && cur.items.length === 4))
        && /^(đọc|dựa vào|sử dụng|cho)\s+(thông tin|đoạn|bảng|hình|dữ kiện|văn bản|nội dung)/i.test(t)) {
      finishQuestion();
      pendingShared = t;
      continue;
    }
    // Dòng kết thúc đề ("------ HẾT ------", có khi dính cả tên
    // trường của đề tiếp theo trong file gộp nhiều đề): đóng câu
    // đang đọc và bỏ qua dòng này, không dính vào ý cuối của câu.
    if (cur && (/^[-–—\s]*hết[-–—\s.]*$/i.test(t) || (/^[-–—]{3,}/.test(t) && /hết/i.test(t)))) { finishQuestion(); continue; }
    // Phần II: nhiều ý a) b) c) d) dính liền trong MỘT đoạn (đề
    // GDKT&PL sưu tầm: "a) ... .b) ... .c) ... .d) ...") — cắt đoạn
    // thành từng ý tại các nhãn ý, mỗi ý thành một đoạn tổng hợp
    // mang _segOff để vùng tô đỏ/gạch chân vẫn khớp run gốc, rồi xử
    // lý lại từ ý đầu tiên như các đoạn thường.
    if (part === 2 && cur && /^[a-d][.)]\s/.test(t)) {
      const itemLabelRe = /([a-d])[.)]\s/g;
      const cuts = [];
      let im;
      // Nhãn ý phải đứng ở biên từ (đầu dòng hoặc sau khoảng trắng/
      // dấu câu): chữ cái cuối của một từ tiếng Việt + dấu chấm kết
      // câu ("...thành cốc. Hiện tượng...") không phải nhãn ý — nhận
      // nhầm là ý bị cắt đôi tại đúng chữ đó (đề Lý sưu tầm
      // 07/12/2026: ý b bị cắt thành ý b + ý "c" ma).
      while ((im = itemLabelRe.exec(t))) {
        if (im.index > 0 && /[A-Za-zÀ-ỹ]/.test(t[im.index - 1])) continue;
        cuts.push({ key: im[1], at: im.index });
      }
      // Các nhãn phải LIỀN NHAU theo bảng chữ cái (a→b→c→d): nội
      // dung một ý có thể chứa ký tự kiểu "d)" ở giữa câu (dữ kiện
      // của ý a nhắc tới ý d) — nhãn nhảy cóc như a rồi d không
      // phải các ý dính liền, tách ra là vỡ câu (đề Hóa sưu tầm).
      const inOrder = cuts.every((c, i) => i === 0 || c.key.charCodeAt(0) === cuts[i - 1].key.charCodeAt(0) + 1);
      if (cuts.length >= 2 && inOrder) {
        const synths = cuts.map((c, i) => ({
          text: t.slice(c.at, i < cuts.length - 1 ? cuts[i + 1].at : t.length),
          runs: para.runs, imageIds: [], mathTypeFallbackRids: [], autoNum: null, autoFmt: null,
          _segOff: lead + c.at,
        }));
        paras.splice(pi, 1, ...synths);
        pi--;
        continue;
      }
    }
    // Phần I, form SMAS: các phương án có thể nằm chung một đoạn hoặc
    // chia vài đoạn liên tiếp, dạng "A. ... B. ..." rồi "C. ... D. ..."
    // (đáp án được tô đỏ/gạch chân ở chữ cái hoặc ở nội dung của phương
    // án đúng) — tách theo chuỗi nhãn liên tiếp bắt đầu từ phương án còn
    // thiếu đầu tiên, như cách ghi mỗi phương án một dòng. Nhãn phương
    // án có thể dính liền ngay sau công thức (không có dấu cách phía
    // trước, vd "...cosαB. ...") nên chỉ dựa vào chính nhãn: chữ cái
    // A–D + dấu '.'/':' + phía sau là khoảng trắng hoặc hết dòng. Nhãn
    // đầu chuỗi phải ở ngay đầu đoạn và mọi đoạn con đều có nội dung.
    if (part === 1 && Object.keys(cur.options).length < 4) {
      const KEYS = ['A', 'B', 'C', 'D'];
      // Phương án còn thiếu đầu tiên (không tính theo số lượng: bố
      // cục bảng 2 cột thu phương án lệch thứ tự, vd dòng 1 có A, C
      // thì dòng 2 phải bắt đầu từ B).
      const expect = KEYS.find((k) => !(k in cur.options));
      // Sau dấu "." của nhãn có thể dính liền nội dung bắt đầu bằng
      // chữ thường (công thức gõ sát nhãn: "B.xᵐ.ⁿ" — đề Toán THCS
      // sưu tầm) nên hậu tố cho phép cả chữ thường.
      const labelRe = /([A-D])[.:](?=\s|$|\d|[a-zà-ỹ])/g;
      let found = [];
      let lm;
      while ((lm = labelRe.exec(t))) found.push({ key: lm[1], letterStart: lm.index });
      // Đơn vị đo đứng sau con số không phải nhãn phương án:
      // "A. 4 A. B. 5 A." (4 ampe) hay "A.4A. B.5A." (không cách) —
      // chữ A. phía sau số là đơn vị. Nhận nhầm thì khi phương án
      // xếp 2/dòng, số "nhãn" vừa đúng số phương án còn thiếu nên
      // bộ gán lại theo vị trí ở dưới cắt vỡ cả dòng (bạn báo
      // 25/12/2026). Chỉ bỏ khi chữ cái đó trùng một nhãn khác
      // trong dòng hoặc là phương án đã thu rồi — nhãn thật đứng
      // sau nội dung kết thúc bằng số ("A. 4 B. 5") không trùng
      // nhãn nào nên vẫn được giữ.
      found = found.filter((f, i) => {
        if (!/\d\s*$/.test(t.slice(0, f.letterStart))) return true;
        const dup = found.some((g, j) => j !== i && g.key === f.key);
        return !(dup || f.key in cur.options || KEYS.indexOf(f.key) < KEYS.indexOf(expect));
      });
      // Nhãn A trần ở đầu dòng, thiếu dấu "." ("A <công thức> B. ..." —
      // đề Chuyên Phan Bội Châu 06/12/2026, Câu 1–2): chỉ nhận khi A
      // đứng ngay đầu dòng và nhãn đầu tiên tìm được là B.
      if (!stemLine && expect === 'A' && found.length && found[0].key === 'B') {
        if (/^A\s/.test(t)) found.unshift({ key: 'A', letterStart: 0 });
        // Nhãn A bị mất hẳn (đề Sinh sưu tầm: dòng bắt đầu thẳng bằng
        // nội dung phương án A, hết câu mới tới "B. ..."): nhận khi
        // phần trước nhãn B là một phương án hoàn chỉnh (kết thúc
        // bằng dấu kết câu).
        else {
          const before = t.slice(0, found[0].letterStart).trim();
          if (before.length >= 3 && /[.!?…]$/.test(before)) found.unshift({ key: 'A', letterStart: 0, noLabel: true });
        }
      }
      // Đầu chuỗi thường ở ngay đầu đoạn; hai ngoại lệ: (1) dòng câu
      // hỏi có thân câu đứng trước nhãn A (stemLine) — phần trước
      // nhãn là thân câu; (2) rác ngắn đầu dòng kiểu số trang "2"
      // dính trước nhãn A (đề Địa sưu tầm) — bỏ qua phần rác.
      let headOk = found.length && found[0].key === expect && found[0].letterStart === 0;
      let stemPrefix = '';
      if (!headOk && found.length && found[0].key === expect && found[0].letterStart > 0) {
        const pre = t.slice(0, found[0].letterStart).trim();
        if (stemLine && pre) { headOk = true; stemPrefix = pre; }
        else if (pre.length <= 4 && !/[A-Za-zÀ-ỹ]/.test(pre)) headOk = true;
      }
      // "Nhãn" đơn độc là đơn vị đo (dòng thân câu bắt đầu kiểu "4 A.
      // là cường độ...") thì không phải phương án — không tách (xem
      // chú thích ở chỗ dòng câu hỏi dính phương án).
      if (headOk && found.length === 1 && (found[0].key === 'A' || found[0].key === 'C')
          && /\d[.,]?\d*\s*[a-zA-Zµ]*$/.test(t.slice(0, found[0].letterStart).trim())) headOk = false;
      if (headOk) {
        const chain = [found[0]];
        for (let k = KEYS.indexOf(expect) + 1; k < 4; k++) {
          if (KEYS[k] in cur.options) continue; // đã thu ở đoạn trước (bảng 2 cột)
          const prev = chain[chain.length - 1];
          let prevTxt = prev.letterStart + 2;
          while (prevTxt < t.length && t[prevTxt] === ' ') prevTxt++;
          const cands = found.filter((f) => f.key === KEYS[k] && f.letterStart > prev.letterStart);
          if (!cands.length) break;
          let pick = cands[0];
          // Chốt chặn nhãn ma ở giữa dòng: nội dung phương án trước
          // chứa đúng nhãn của phương án sau (vd "A. Điểm B. thuộc
          // đường thẳng. B. …") — cắt ở nhãn đầu tiên thì đoạn trước
          // chỉ còn một mẩu chữ ngắn ("Điểm") mà phía sau vẫn còn
          // nhãn cùng chữ cái, nên đó là nhãn ma: lấy nhãn sau.
          for (let ci = 0; ci < cands.length - 1; ci++) {
            const segText = t.slice(prevTxt, cands[ci].letterStart).trim();
            // Chỉ coi là nhãn ma khi đoạn bị cắt là một mẩu CHỮ ngắn
            // ("Điểm", "câu", "trường hợp") — đoạn là công thức ngắn
            // (có số hoặc dấu toán như = + | − ⊥ ∠, chữ Hy Lạp...) thì
            // là nhãn thật, vd "|A⃗B|=|C⃗D|." dài đúng 12 ký tự mà vẫn
            // là đáp án C của Câu 2 đề Test chương 2. Đoạn kết thúc
            // bằng dấu chấm cũng là nhãn thật: phương án trước kết
            // câu bằng "." rồi nhãn sau dính liền ("A. AC⊥SD.B. ..." —
            // đề Sở Bà Rịa – Vũng Tàu 06/12/2026: chốt chặn cũ tưởng
            // "AC⊥SD." là mẩu chữ nên nhảy tới nhãn B ma ở cuối dòng
            // "…SB.", làm cả dòng dính thành một phương án).
            if (segText.length > 12 || /[0-9=+*\/^|;<>≤≥×÷√−-⊥∥∠°Δ→⇒∈⊂∪∩α-ωΑ-Ω₀-₉⁰-⁹\u0300-\u036F\u1D2C-\u1D6F]/.test(segText) || /[.!?…]$/.test(segText)) break;
            pick = cands[ci + 1];
          }
          // Chốt chặn thứ hai: nhãn của phương án SAU NỮA cũng có thể
          // là nhãn ma nằm ngay đầu nội dung phương án hiện tại (vd
          // "B. Điểm C. thuộc…" — "C." ở đây thuộc câu chữ, phương án
          // C thật nằm ở đoạn sau). Dấu hiệu: phần nội dung tính đến
          // nhãn đó chỉ là một mẩu chữ ngắn chưa kết thúc câu (không
          // có dấu chấm cuối) — khi đó dừng chuỗi, phần còn lại của
          // dòng thuộc về phương án hiện tại.
          const segPrev = t.slice(prevTxt, pick.letterStart).trim();
          // Chỉ dừng chuỗi khi nhãn của phương án NGAY SAU cũng không
          // có trong dòng này (nhãn thật của nó nằm ở đoạn sau). Nếu
          // có (vd "A. DNA  RNA  B. RNA  DNA  C. ..." — nội dung
          // phương án là mã gene ngắn trông như mẩu chữ) thì cứ tách
          // tiếp, kẻo cả dòng dính thành một phương án (nhiều đề Sinh
          // sưu tầm 06/12/2026).
          const nextKey = KEYS[k + 1];
          const restOk = !nextKey || found.some((f) => f.key === nextKey && f.letterStart > pick.letterStart);
          if (segPrev.length <= 12 && !/[0-9=+*\/^|;<>≤≥×÷√−-⊥∥∠°Δ→⇒∈⊂∪∩α-ωΑ-Ω₀-₉⁰-⁹\u0300-\u036F\u1D2C-\u1D6F]/.test(segPrev) && !/[.!?…]$/.test(segPrev) && !restOk) break;
          chain.push(pick);
        }
        // Bảng 2 cột bị dẹt theo hàng ("A. ... C. ..." ở dòng này,
        // "B. ... D. ..." ở dòng sau): chuỗi chuẩn dừng ở nhãn cuối
        // của cột trái — thu thêm các nhãn còn thiếu xuất hiện sau
        // đó trong cùng dòng, theo thứ tự vị trí, với cùng điều kiện
        // chống nhãn ma (đoạn trước nhãn phải là một phương án đã
        // trọn: dài, kết câu, hoặc chứa ký hiệu công thức).
        {
          const haveKeys = new Set(chain.map((c) => c.key));
          for (const f of found) {
            if (f.letterStart <= chain[chain.length - 1].letterStart) continue;
            if (haveKeys.has(f.key) || f.key in cur.options) continue;
            const prev = chain[chain.length - 1];
            let pTxt = prev.letterStart + 2;
            while (pTxt < t.length && t[pTxt] === ' ') pTxt++;
            const segBefore = t.slice(pTxt, f.letterStart).trim();
            if (segBefore.length > 12 || /[.!?…]$/.test(segBefore) || /[0-9=+*\/^|;<>≤≥×÷√−-⊥∥∠°Δ→⇒∈⊂∪∩α-ωΑ-Ω₀-₉⁰-⁹\u0300-\u036F\u1D2C-\u1D6F]/.test(segBefore)) { chain.push(f); haveKeys.add(f.key); }
          }
        }
        // Nhãn bị gõ lộn xộn (đề sưu tầm gõ nhầm kiểu "A. ... D. ...
        // C. ... D. ..." — thừa một chữ D, thiếu B): chuỗi nhãn chuẩn
        // không tách đủ mà số nhãn trong dòng vừa đúng số phương án
        // còn thiếu thì gán lại nhãn theo VỊ TRÍ xuất hiện.
        const need = 4 - KEYS.indexOf(expect);
        if (chain.length < need && found.length === need) {
          const posChain = found.map((f, i) => ({ key: KEYS[KEYS.indexOf(expect) + i], letterStart: f.letterStart }));
          chain.length = 0;
          chain.push(...posChain);
        }
        const segs = chain.map((L, i) => {
          const segEnd = i < chain.length - 1 ? chain[i + 1].letterStart : t.length;
          let txtStart = L.noLabel ? L.letterStart : L.letterStart + 2;
          while (txtStart < segEnd && t[txtStart] === ' ') txtStart++;
          return { key: L.key, letterStart: L.letterStart, txtStart, segEnd, text: t.slice(txtStart, segEnd).trim() };
        });
        // Nhãn ma ở cuối dòng: công thức kết thúc bằng chữ cái + dấu
        // chấm (vd "...B⃗C.") sinh thêm một "nhãn" rỗng ở cuối chuỗi —
        // bỏ nhãn rỗng cuối và nới đoạn trước nó tới hết dòng, kẻo cả
        // dòng bị phủ quyết rồi hai phương án dính vào nhau (gặp thật
        // ở đề Test chương 2 ngày 06/12/2026, Câu 4: "A. ...D⃗C.B. ...").
        while (segs.length > 1 && !segs[segs.length - 1].text) segs.pop();
        if (segs.length) {
          const lastSeg = segs[segs.length - 1];
          lastSeg.segEnd = t.length;
          lastSeg.text = t.slice(lastSeg.txtStart, t.length).trim();
        }
        if (segs.length && segs.every((s) => s.text)) {
          for (const s of segs) {
            cur.options[s.key] = s.text;
            cur.marks[s.key] = spanMarked(para, smBase + s.letterStart, smBase + s.segEnd);
            cur.marksContent[s.key] = spanMarked(para, smBase + s.txtStart, smBase + s.segEnd);
          }
          if (stemPrefix) cur.question = stemPrefix;
          curOptKey = segs[segs.length - 1].key; sink = 'option';
          continue;
        }
      }
    }
    // Dòng câu hỏi rơi xuống (stemLine) mà bộ tách chung dòng không
    // tách được: thân câu đã nằm trong cur.question từ lúc tạo câu —
    // không rơi xuống các dòng tiếp nối kẻo thân câu bị lặp.
    if (stemLine) continue;
    // Phần I: dòng phương án A–D (nhãn ghi "A." hay "A:" đều được). Vùng
    // tính đánh dấu gồm CẢ chữ cái nhãn (anh Sinh chốt nới 05/12/2026: tô
    // đỏ/gạch chân mỗi chữ cái, mỗi nội dung hay cả hai đều tính như nhau).
    if (part === 1 && (m = t.match(/^([A-D])[.):]\s*/))) {
      let key = m[1];
      // Dòng mang nhãn phương án nhưng nội dung là TIÊU ĐỀ MỤC ("B. TỰ
      // LUẬN (3 ĐIỂM)" ở đề Công nghệ sưu tầm — tác giả đánh số mục tự
      // luận trùng chữ cái phương án): nhãn đã thu rồi thì đây là tiêu
      // đề mục chứ không phải phương án — chuyển phần theo từ khóa
      // như các tiêu đề mục khác (vai trò học sinh 07/12/2026).
      if (key in cur.options && /^(tự luận|trắc nghiệm|trả lời ngắn)\b/i.test(t.slice(m[0].length))) {
        finishQuestion();
        const tail = t.toLowerCase();
        const target = /tự luận/.test(tail) ? 4 : /trả lời ngắn/.test(tail) ? 3 : 1;
        if (partNums[target].length) break;
        part = target;
        continue;
      }
      // Nhãn gõ trùng (đề sưu tầm gõ hai phương án cùng chữ "C.",
      // thiếu "D."): dòng mang nhãn đã thu rồi mà vẫn còn phương án
      // thiếu thì dòng này chính là phương án thiếu tiếp theo.
      if (key in cur.options && Object.keys(cur.options).length < 4) key = ['A', 'B', 'C', 'D'].find((k) => !(k in cur.options));
      cur.options[key] = t.slice(m[0].length);
      cur.marks[key] = spanMarked(para, lead, line.length);
      cur.marksContent[key] = spanMarked(para, lead + m[0].length, line.length);
      curOptKey = key; sink = 'option';
      continue;
    }
    // Phương án/ý đánh số TỰ ĐỘNG bằng chữ cái trong Word (numFmt
    // upperLetter cho phương án A–D, lowerLetter cho ý a–d — đoạn
    // không hề chứa nhãn chữ, Word tự chèn khi hiển thị; đề Hóa sưu
    // tầm 07/12/2026 dùng kiểu này): số thứ tự của đoạn (para.autoNum,
    // đếm theo từng danh sách trong file) cho biết đó là phương án/ý
    // thứ mấy. Nhãn đã thu rồi hoặc số ngoài 1–4 thì bỏ qua như dòng
    // thường (danh sách không khởi động lại giữa các câu thì số cứ
    // tăng — khi đó các đoạn sau tự rơi về dòng tiếp nối).
    if (part === 1 && cur && para.autoFmt === 'upperLetter' && para.autoNum >= 1 && para.autoNum <= 4) {
      const key = 'ABCD'[para.autoNum - 1];
      if (!(key in cur.options)) {
        cur.options[key] = t;
        cur.marks[key] = spanMarked(para, lead, line.length);
        cur.marksContent[key] = spanMarked(para, lead, line.length);
        curOptKey = key; sink = 'option';
        continue;
      }
    }
    if (part === 2 && cur && para.autoFmt === 'lowerLetter' && para.autoNum >= 1 && para.autoNum <= 4) {
      const label = 'abcd'[para.autoNum - 1];
      if (!cur.items.some((it) => it.label === label)) {
        const marked = spanMarked(para, lead, line.length);
        curItem = { label, text: t, answer: marked ? 'Đ' : 'S', _marked: marked };
        cur.items.push(curItem);
        sink = 'item';
        continue;
      }
    }
    // Phần II dạng bảng (đề chính thức BGD): hàng tiêu đề bảng "Mệnh
    // đề | Đúng | Sai" bị tách thành các đoạn riêng trước ý a — bỏ qua
    // khi câu chưa có ý nào.
    if (part === 2 && cur && !curItem && cur.items.length === 0 && /^(mệnh đề|đúng|sai)$/i.test(t)) continue;
    // Nhãn ý "(a)" đứng một mình trong một ô bảng, nội dung ý nằm ở
    // các đoạn tiếp theo (đi qua đường dòng tiếp nối như ý thường).
    if (part === 2 && cur && (m = t.match(/^\(([a-d])\)\s*$/))) {
      curItem = { label: m[1].toLowerCase(), text: '', answer: 'S', _marked: false };
      cur.items.push(curItem);
      sink = 'item';
      continue;
    }
    // Phần II: dòng ý a–d. Hai cách ghi đáp án đều được nhận:
    //  - Cách mới: ý chỉ ghi nội dung phát biểu; ý ĐÚNG thì chính nội dung ý
    //    được tô đỏ/gạch chân, ý SAI thì để nguyên không đánh dấu gì.
    //  - Cách cũ: cuối ý có cặp "Đúng / Sai" (vd "— Đúng / Sai") và chữ đúng
    //    với đáp án được tô đỏ/gạch chân.
    // Nhận biết: cuối dòng ý có cặp Đúng/Sai thì theo cách cũ, ngược lại theo
    // cách mới.
    if (part === 2 && (m = t.match(/^([a-d])[.):]\s*/))) {
      const label = m[1].toLowerCase();
      const rest = t.slice(m[0].length);
      const zone = rest.match(/(đúng|sai|true|false)\s*\/\s*(đúng|sai|true|false)\s*$/i);
      if (zone) {
        // Cách cũ: đáp án là chữ Đúng/Sai được đánh dấu ở cuối ý
        const itemText = rest.slice(0, zone.index).replace(/[\s—–-]+$/, '').trim();
        const zoneStart = lead + m[0].length + zone.index;
        const w1 = zone[1];
        const w2 = zone[2];
        const w1Start = zoneStart;
        const w2Start = zoneStart + zone[0].lastIndexOf(w2);
        const w1Marked = spanMarked(para, w1Start, w1Start + w1.length);
        const w2Marked = spanMarked(para, w2Start, w2Start + w2.length);
        if (w1Marked && w2Marked) fail(`Phần II Câu ${cur.num} ý ${label}: cả Đúng và Sai đều được tô đỏ/gạch chân — chỉ đánh dấu một đáp án`);
        if (!w1Marked && !w2Marked) fail(`Phần II Câu ${cur.num} ý ${label}: chưa thấy đáp án được tô đỏ/gạch chân (hãy tô đỏ hoặc gạch chân chữ Đúng hoặc Sai đúng với đáp án)`);
        const correctWord = w1Marked ? w1 : w2;
        curItem = { label, text: itemText, answer: /đúng|true/i.test(correctWord) ? 'Đ' : 'S' };
      } else {
        // Cách mới: ý có đoạn được tô đỏ/gạch chân ⇔ ý đó ĐÚNG; không có
        // đánh dấu nào ⇔ ý đó SAI. Vùng tính đánh dấu gồm cả chữ cái nhãn
        // a) b)… (nới cùng đợt Phần I, 05/12/2026). Cờ _marked (xoá khi
        // chốt câu) còn dùng để cộng dồn đánh dấu ở các dòng nối tiếp.
        const marked = spanMarked(para, lead, line.length);
        curItem = { label, text: rest.trim(), answer: marked ? 'Đ' : 'S', _marked: marked };
      }
      cur.items.push(curItem);
      sink = 'item';
      continue;
    }
    // Phần III: dòng đáp án — giá trị bắt buộc phải có và phải là một số
    // (chấp nhận thập phân dấu phẩy hoặc dấu chấm, có thể có dấu +/-).
    if (part === 3 && (m = t.match(/^(?:đáp án|answer|tl)\s*:\s*(.*)$/i))) {
      const raw = m[1].trim();
      if (!raw) fail(`Phần III Câu ${cur.num}: dòng "Đáp án:" chưa ghi giá trị đáp án`);
      let numRaw = raw;
      if (!/^[+-]?\d+([.,]\d+)?$/.test(numRaw.replace(/\s/g, ''))) {
        // Giáo viên hay ghi kèm đơn vị sau đáp án ("0,35 m.", "5 kg"):
        // phần số ở đầu là đáp án thật, cắt đơn vị ở cuối rồi đọc lại
        // (gặp thật ở file Test chương 2 ngày 06/12/2026: "0,35 m.").
        const stripped = raw.replace(/^([+-]?\d+(?:[.,]\d+)?)\s*[a-zA-ZÀ-ỹđĐ°%][^0-9]*$/, '$1').trim();
        if (stripped !== raw && /^[+-]?\d+([.,]\d+)?$/.test(stripped.replace(/\s/g, ''))) numRaw = stripped;
      }
      if (!/^[+-]?\d+([.,]\d+)?$/.test(numRaw.replace(/\s/g, '')))
        fail(`Phần III Câu ${cur.num}: đáp án "${raw}" không phải là số hợp lệ — hãy ghi một số (ví dụ: 6 hoặc 6,8)`);
      cur.answer = parseNum(numRaw);
      sink = null;
      continue;
    }
    // Dòng tiếp nối của phần đang đọc dở
    if (sink === 'explanation') cur.explanation = cur.explanation ? cur.explanation + '\n' + t : t;
    else if (part === 2 && curItem) {
      curItem.text += '\n' + t;
      // Cách ghi mới ở Phần II: dòng nối tiếp của ý có đánh dấu thì ý là ĐÚNG
      if (curItem._marked === false && spanMarked(para, 0, line.length)) {
        curItem._marked = true;
        curItem.answer = 'Đ';
      }
    }
    else if (part === 1 && curOptKey) cur.options[curOptKey] += '\n' + t;
    else cur.question += '\n' + t;
  }
  finishQuestion();

  // ----- Kiểm tra cấu trúc sau khi đọc xong -----
  // Chặn mất câu lặng lẽ: mỗi phần phải đọc được ít nhất một câu và số câu
  // trong phần phải liên tục từ 1. Hai nguyên nhân hay gặp nhất: (1) giáo
  // viên dùng nút đánh số tự động (Numbering) của Word — số câu nằm trong
  // thuộc tính đánh số chứ không nằm trong chữ nên web không thấy "Câu N."
  // nào; (2) gõ sai dấu sau số câu ("Câu 1:" thay vì "Câu 1.") khiến câu
  // đó không được nhận diện, bị gộp vào câu trước rồi biến mất — kiểm tra
  // tính liên tục sẽ bắt được cả hai.
  const PART_ROMAN = { 1: 'I', 2: 'II', 3: 'III' };
  for (const p of [1, 2, 3]) {
    const nums = partNums[p];
    const rn = PART_ROMAN[p];
    if (!nums.length) {
      // Nhiều môn theo chương trình 2018 không có đủ ba phần (Lịch
      // sử/Địa lí/GDKT&PL thi tốt nghiệp chỉ có Phần I + II; đề THCS
      // thường chỉ có trắc nghiệm + tự luận): luồng tải nới lỏng chấp
      // nhận đề thiếu hẳn một phần và cảnh báo rõ, thay vì chặn cả
      // file. Phần I thì luôn bắt buộc.
      if (p !== 1 && allowMissingAnswers) {
        warnings.push(`File không có Phần ${rn} — đề được tải lên với các phần hiện có trong file.`);
        continue;
      }
      fail(`Phần ${rn}: không đọc được câu hỏi nào. Thầy/cô kiểm tra: tiêu đề phần ('PHẦN ${rn}' hoặc 'Phần ${p}') còn trong file không, và các câu phải được đánh số dạng 'Câu 1.'/'Câu 1:' (gõ tay hoặc bằng nút đánh số tự động của Word đều được).`);
    }
    // Số câu phải tăng đều từng bước (không nhảy cóc, không lặp) —
    // nhưng KHÔNG bắt buộc bắt đầu từ 1: một số đề đánh số liên tục
    // qua các phần (Phần I câu 1–18, Phần II câu 19–22, Phần III câu
    // 23–28) vẫn đọc đúng theo thứ tự câu trong phần. Riêng Phần I,
    // khoảng nhảy được chấp nhận nếu mọi số ở giữa là câu đã chuyển
    // sang Phần III/IV (câu trả lời ngắn/tự luận trộn trong phần
    // trắc nghiệm).
    for (let i = 1; i < nums.length; i++) {
      if (nums[i] !== nums[i - 1] + 1) {
        let gapExplained = p === 1 && nums[i] > nums[i - 1] + 1;
        if (gapExplained) for (let g = nums[i - 1] + 1; g < nums[i]; g++) if (!movedOutNums.has(g)) { gapExplained = false; break; }
        if (!gapExplained)
          fail(`Phần ${rn}: đang chờ Câu ${nums[i - 1] + 1} nhưng lại thấy Câu ${nums[i]} — có thể Câu ${nums[i - 1] + 1} bị thiếu hoặc bị gõ sai định dạng (ví dụ thiếu dấu '.' hoặc ':' sau số câu). Thầy/cô kiểm tra lại đánh số câu trong Phần ${rn}.`);
      }
    }
  }
  // Phần IV (tự luận) không bắt buộc phải có; nếu có thì số câu trong
  // phần cũng phải tăng đều từng bước như các phần trắc nghiệm
  if (partNums[4].length) {
    for (let i = 1; i < partNums[4].length; i++) {
      if (partNums[4][i] !== partNums[4][i - 1] + 1)
        fail(`Phần IV: đang chờ Câu ${partNums[4][i - 1] + 1} nhưng lại thấy Câu ${partNums[4][i]} — kiểm tra lại đánh số câu trong Phần IV.`);
    }
  }

  // Thông tin giáo viên nhập ở form tải đề (đã kiểm tra hợp lệ ở handler)
  // ghi đè các dòng thông tin tương ứng đọc từ file: nhờ vậy file Word thiếu
  // các dòng "Tiêu đề:/Môn:/Thời gian (phút):" vẫn tải lên được khi form đã
  // cung cấp đủ, và thông tin hiển thị của đề luôn là thông tin ở form.
  if (formMeta) {
    // Chỉ ghi đè khi form thực sự có giá trị — tránh xoá mất thông tin đã
    // đọc được từ file khi form để trống trường đó.
    if (formMeta.title) meta.title = formMeta.title;
    if (formMeta.subject) meta.subject = formMeta.subject;
    if (formMeta.durationMinutes) meta.durationMinutes = formMeta.durationMinutes;
    if (formMeta.id) meta.id = formMeta.id;
    if (formMeta.grade) meta.grade = formMeta.grade;
  }
  // ID lấy từ form hay từ file đều tự chuyển về dạng hợp lệ của link thi
  // (chữ thường không dấu, số, dấu -) — giáo viên gõ sao cũng được.
  if (meta.id) meta.id = slugifyId(meta.id);
  if (totalImageBytes > MAX_IMAGES_TOTAL)
    fail(`Tổng dung lượng hình trong file đề quá lớn (${(totalImageBytes / 1048576).toFixed(1)} MB — tối đa 15 MB cho cả đề)`);
  if (!meta.id) fail('thiếu ID đề — hãy nhập ID đề ở form tải đề, hoặc ghi dòng "ID đề: ..." trong phần thông tin của file Word');
  if (!meta.title) fail('thiếu dòng "Tiêu đề: ..." trong phần thông tin đề thi');
  let grade = meta.grade || '';
  if (grade && !/^lớp/i.test(grade)) grade = 'Lớp ' + grade;
  const examObj = {
    id: meta.id, title: meta.title,
    subject: meta.subject || '', grade, code: meta.code || '',
    durationMinutes: meta.durationMinutes || 0,
    part1, part2, part3,
    ...(part4.length ? { part4 } : {}),
  };
  // Dữ liệu hình trích được (nếu có): handler tách trường này ra và lưu vào
  // kho hình sau khi đề được tạo thành công — nó KHÔNG nằm trong đề lưu trữ.
  if (pendingImages.length) examObj._pendingImages = pendingImages;
  if (warnings.length) examObj._warnings = warnings;
  // Công thức gõ phẳng trong file (Fe2+, H2SO4) -> chữ chỉ số đúng
  // (Fe²⁺, H₂SO₄) cho cả web lẫn bản in trộn đề.
  fixExamFormulas(examObj);
  // Chuẩn hoá Unicode về dạng dựng sẵn (NFC): nhiều file sưu tầm gõ
  // tiếng Việt dạng tách dấu (NFD — chữ cái + dấu tổ hợp rời) làm dấu
  // thanh hiển thị lơ lửng/tách rời trên trang thi (kiểm tra vai trò
  // học sinh 07/12/2026 ở đề Toán và Lý sưu tầm).
  const nfcWalk = (o) => {
    if (typeof o === 'string') return o.normalize('NFC');
    if (Array.isArray(o)) return o.map(nfcWalk);
    if (o && typeof o === 'object') { for (const k of Object.keys(o)) o[k] = nfcWalk(o[k]); return o; }
    return o;
  };
  for (const pk of ['part1', 'part2', 'part3', 'part4']) if (Array.isArray(examObj[pk])) examObj[pk] = nfcWalk(examObj[pk]);
  return examObj;
}


// ---------- Sao lưu / khôi phục toàn bộ dữ liệu (chỉ quản trị chính) ----------
// File sao lưu giữ NGUYÊN giá trị thô của mọi key "web-thi-thu:*" trên Redis
// (string giữ nguyên chuỗi, hash giữ nguyên từng field) để khôi phục đúng
// từng byte, không qua lớp load/save nào có thể làm rơi dữ liệu lạ. File chứa
// dữ liệu học sinh và hash mật khẩu giáo viên: chỉ lưu nơi riêng tư.
const BACKUP_KEY_PREFIX = 'web-thi-thu:';
async function scanAllBackupKeys() {
  const keys = [];
  let cursor = '0';
  do {
    const res = await redisCmd('SCAN', cursor, 'MATCH', BACKUP_KEY_PREFIX + '*', 'COUNT', '200');
    if (!Array.isArray(res) || res.length < 2 || !Array.isArray(res[1])) throw new Error('SCAN Redis trả dữ liệu không đúng định dạng');
    cursor = String(res[0]);
    for (const k of res[1]) if (typeof k === 'string' && k.startsWith(BACKUP_KEY_PREFIX) && !keys.includes(k)) keys.push(k);
  } while (cursor !== '0');
  return keys.sort();
}
// Upstash REST giới hạn mỗi request/response ở 10 MB (10485760 byte): một
// GET/HGETALL nguyên key lớn (thực tế đã gặp giá trị ~34,6 MB) bị trả lỗi
// "ERR max request size exceeded". Vì vậy sao lưu/khôi phục đọc-ghi theo
// khúc nhỏ, không lệnh nào chạm giới hạn:
// - Đọc string: STRLEN rồi GETRANGE từng khúc 2 MB byte, nhận dạng base64
//   (redisCmdB64) ghép thành Buffer rồi mới giải UTF-8 một lần — khúc cắt
//   giữa ký tự tiếng Việt đa byte không hỏng.
// - Đọc hash: HSCAN COUNT 20 lấy tên field (NOVALUES), từng field đo
//   HSTRLEN; field nhỏ HGET, field lớn đọc theo khúc bằng script Lua
//   string.sub trên HGET (Redis không có lệnh HGETRANGE), cũng base64.
// - Ghi string: SET rỗng rồi SETRANGE từng khúc <= 1 MB byte, cắt tại ranh
//   giới ký tự (không cắt giữa cặp surrogate) và offset tính theo byte.
// - Ghi hash: HSET theo lô gom <= ~2 MB; field đơn lẻ lớn hơn thì ghi khúc
//   vào key string tạm rồi Lua chuyển nguyên giá trị sang field, xoá key tạm.
const BACKUP_READ_CHUNK = 2 * 1024 * 1024;
const BACKUP_WRITE_CHUNK = 1 * 1024 * 1024;
const BACKUP_HASH_BATCH_BYTES = 2 * 1024 * 1024;
const BACKUP_HGET_MAX_BYTES = 2 * 1024 * 1024;

async function readRedisStringChunked(key) {
  const len = Number(await redisCmd('STRLEN', key)) || 0;
  if (len <= 0) return '';
  const parts = [];
  for (let start = 0; start < len; start += BACKUP_READ_CHUNK) {
    const end = Math.min(len - 1, start + BACKUP_READ_CHUNK - 1);
    const b64 = await redisCmdB64('GETRANGE', key, String(start), String(end));
    if (typeof b64 !== 'string') throw new Error(`GETRANGE key ${key} trả dữ liệu không đúng định dạng`);
    parts.push(Buffer.from(b64, 'base64'));
  }
  return Buffer.concat(parts).toString('utf8');
}
async function readRedisHashFieldChunked(key, field, len) {
  if (len <= BACKUP_HGET_MAX_BYTES) {
    const v = await redisCmd('HGET', key, field);
    return v === null || v === undefined ? '' : String(v);
  }
  const parts = [];
  for (let start = 0; start < len; start += BACKUP_READ_CHUNK) {
    const end = Math.min(len, start + BACKUP_READ_CHUNK); // Lua string.sub 1-based, gồm cả hai đầu
    const b64 = await redisCmdB64('EVAL',
      "return string.sub(redis.call('HGET', KEYS[1], ARGV[1]) or '', tonumber(ARGV[2]), tonumber(ARGV[3]))",
      '1', key, field, String(start + 1), String(end));
    if (typeof b64 !== 'string') throw new Error(`Đọc field ${field} của key ${key} trả dữ liệu không đúng định dạng`);
    parts.push(Buffer.from(b64, 'base64'));
  }
  return Buffer.concat(parts).toString('utf8');
}
async function readRedisHashChunked(key) {
  const fields = {};
  let cursor = '0';
  let noValues = true;
  do {
    let res;
    if (noValues) {
      try {
        res = await redisCmd('HSCAN', key, cursor, 'COUNT', '20', 'NOVALUES');
      } catch (e) {
        // Redis cũ chưa hỗ trợ NOVALUES: lùi về HSCAN thường (COUNT nhỏ) và
        // dùng luôn value trả kèm. Chỉ lùi khi chưa đọc được field nào để
        // không trộn hai cách quét.
        if (cursor !== '0' || Object.keys(fields).length) throw e;
        noValues = false;
      }
    }
    if (!noValues) res = await redisCmd('HSCAN', key, cursor, 'COUNT', '20');
    if (!Array.isArray(res) || res.length < 2 || !Array.isArray(res[1]))
      throw new Error(`HSCAN key ${key} trả dữ liệu không đúng định dạng`);
    cursor = String(res[0]);
    if (noValues) {
      for (const f of res[1]) {
        const field = String(f);
        if (field in fields) continue;
        const len = Number(await redisCmd('HSTRLEN', key, field)) || 0;
        fields[field] = await readRedisHashFieldChunked(key, field, len);
      }
    } else {
      for (let i = 0; i + 1 < res[1].length; i += 2) fields[String(res[1][i])] = String(res[1][i + 1]);
    }
  } while (cursor !== '0');
  return fields;
}
// Cắt chuỗi thành khúc mỗi khúc <= maxBytes byte UTF-8, không cắt giữa cặp
// surrogate; ghép các khúc theo thứ tự cho lại đúng chuỗi gốc, và độ dài
// byte cộng dồn dùng làm offset SETRANGE.
function splitUtf8Chunks(value, maxBytes) {
  const chunks = [];
  let rest = value;
  while (rest.length) {
    let take = Math.min(rest.length, maxBytes);
    let chunk = rest.slice(0, take);
    let bytes = Buffer.byteLength(chunk, 'utf8');
    while (bytes > maxBytes && take > 1) {
      take = Math.max(1, Math.floor(take * maxBytes / bytes));
      chunk = rest.slice(0, take);
      bytes = Buffer.byteLength(chunk, 'utf8');
    }
    // Không để khúc kết thúc bằng nửa đầu của cặp surrogate (ký tự ngoài BMP).
    const lastCode = chunk.charCodeAt(chunk.length - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff && take < rest.length) {
      chunk = chunk.slice(0, -1);
      take -= 1;
      bytes = Buffer.byteLength(chunk, 'utf8');
    }
    chunks.push({ chunk, bytes });
    rest = rest.slice(take);
  }
  return chunks;
}
async function writeRedisStringChunked(key, value) {
  await redisCmd('DEL', key);
  if (!value) { await redisCmd('SET', key, ''); return; }
  await redisCmd('SET', key, '');
  let offset = 0;
  for (const { chunk, bytes } of splitUtf8Chunks(value, BACKUP_WRITE_CHUNK)) {
    await redisCmd('SETRANGE', key, String(offset), chunk);
    offset += bytes;
  }
}
async function buildFullBackup() {
  if (!USE_REDIS) throw new Error('Bản chạy này không dùng Redis nên không sao lưu theo key được');
  const keys = {};
  for (const key of await scanAllBackupKeys()) {
    const type = await redisCmd('TYPE', key);
    if (type === 'string') {
      keys[key] = { type: 'string', value: await readRedisStringChunked(key) };
    } else if (type === 'hash') {
      keys[key] = { type: 'hash', fields: await readRedisHashChunked(key) };
    } else if (type !== 'none') {
      throw new Error(`Key ${key} có kiểu ${type} chưa hỗ trợ sao lưu`);
    }
  }
  return {
    app: 'web-thi-thu-cu-mgar', kind: 'full-redis-backup', version: 1,
    createdAt: new Date().toISOString(), keyCount: Object.keys(keys).length, keys,
  };
}
function validateFullBackup(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('File sao lưu không phải đối tượng JSON');
  if (payload.app !== 'web-thi-thu-cu-mgar' || payload.kind !== 'full-redis-backup' || payload.version !== 1)
    throw new Error('File không đúng định dạng sao lưu web thi thử (app/kind/version)');
  if (!payload.keys || typeof payload.keys !== 'object' || Array.isArray(payload.keys)) throw new Error('File sao lưu thiếu mục keys');
  const entries = Object.entries(payload.keys);
  if (!entries.length) throw new Error('File sao lưu không có key nào');
  for (const [key, rec] of entries) {
    if (!key.startsWith(BACKUP_KEY_PREFIX) || key.length <= BACKUP_KEY_PREFIX.length) throw new Error(`Key không hợp lệ: ${key}`);
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) throw new Error(`Bản ghi key ${key} không hợp lệ`);
    if (rec.type === 'string') {
      if (typeof rec.value !== 'string') throw new Error(`Key ${key} kiểu string nhưng value không phải chuỗi`);
    } else if (rec.type === 'hash') {
      if (!rec.fields || typeof rec.fields !== 'object' || Array.isArray(rec.fields)) throw new Error(`Key ${key} kiểu hash nhưng thiếu fields`);
      for (const [f, v] of Object.entries(rec.fields)) if (typeof v !== 'string') throw new Error(`Field ${f} của key ${key} không phải chuỗi`);
    } else throw new Error(`Key ${key} có kiểu không hỗ trợ: ${rec.type}`);
  }
  return entries;
}
async function restoreFullBackup(payload) {
  if (!USE_REDIS) throw new Error('Bản chạy này không dùng Redis nên không khôi phục theo key được');
  const entries = validateFullBackup(payload); // kiểm tra TOÀN BỘ trước khi ghi bất cứ key nào
  const entryKeys = new Set(entries.map(([k]) => k));
  let fields = 0;
  for (const [key, rec] of entries) {
    if (rec.type === 'string') { await writeRedisStringChunked(key, rec.value); fields += 1; continue; }
    await redisCmd('DEL', key);
    const pairs = Object.entries(rec.fields);
    // Gom HSET theo lô sao cho tổng byte field+value của một lệnh dưới xa
    // giới hạn 10 MB của Upstash (kể cả khi JSON thoát ký tự làm phình body).
    let batch = [];
    let batchBytes = 0;
    const flushBatch = async () => {
      if (batch.length) await redisCmd('HSET', key, ...batch);
      batch = []; batchBytes = 0;
    };
    for (const [f, v] of pairs) {
      const pairBytes = Buffer.byteLength(f, 'utf8') + Buffer.byteLength(v, 'utf8') + 16;
      if (pairBytes > BACKUP_HASH_BATCH_BYTES) {
        // Field đơn lẻ quá lớn cho một lệnh HSET: ghi theo khúc vào key
        // string tạm rồi Lua chuyển nguyên giá trị sang field (phía Redis,
        // không qua REST) và xoá key tạm.
        await flushBatch();
        let tmpKey = key + ':__backup_restore_tmp__';
        while (entryKeys.has(tmpKey)) tmpKey += '_';
        try {
          await writeRedisStringChunked(tmpKey, v);
          await redisCmd('EVAL',
            "redis.call('HSET', KEYS[1], ARGV[1], redis.call('GET', KEYS[2]) or ''); redis.call('DEL', KEYS[2]); return 1",
            '2', key, tmpKey, f);
        } finally {
          await redisCmd('DEL', tmpKey).catch(() => {});
        }
        continue;
      }
      if (batchBytes + pairBytes > BACKUP_HASH_BATCH_BYTES || batch.length >= 200) await flushBatch();
      batch.push(f, v);
      batchBytes += pairBytes;
    }
    await flushBatch();
    fields += pairs.length;
  }
  return { restoredKeys: entries.length, restoredValues: fields };
}

// ---------- HTTP helpers ----------
function send(res, code, body, type = 'application/json; charset=utf-8') {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': buf.length });
  res.end(buf);
}
function readBody(req, maxBytes = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > maxBytes) reject(new Error('Body quá lớn')); else chunks.push(c); });
    req.on('end', () => {
      const txt = Buffer.concat(chunks).toString('utf8');
      if (!txt) return resolve({});
      try { resolve(JSON.parse(txt)); } catch { reject(new Error('JSON không hợp lệ')); }
    });
    req.on('error', reject);
  });
}
function getCookie(req, name) {
  const raw = req.headers.cookie || '';
  const m = raw.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : null;
}
// Phiên đăng nhập: cookie chứa payload {uid, username, role} được KÝ bằng
// HMAC-SHA256 với khoá bí mật suy ra từ ADMIN_PASSWORD. Nhờ ký xác thực nên
// server nhận diện được người dùng mà không cần lưu phiên trong RAM (phù hợp
// cả môi trường serverless, nơi mỗi instance có RAM riêng).
const SESSION_SECRET = crypto.createHash('sha256').update('web-thi-thu-session:' + ADMIN_PASSWORD).digest();
function issueSession(user) {
  const payload = Buffer.from(JSON.stringify({ uid: user.id, username: user.username, role: user.role }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return payload + '.' + sig;
}
// Giải mã cookie -> {uid, username, role} hoặc null nếu cookie không hợp lệ
function sessionUser(req) {
  const t = getCookie(req, 'admin_token');
  if (!t) return null;
  const dot = t.lastIndexOf('.');
  if (dot < 1) return null;
  const payload = t.slice(0, dot);
  const sig = Buffer.from(t.slice(dot + 1));
  const expected = Buffer.from(crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url'));
  if (sig.length !== expected.length || !crypto.timingSafeEqual(sig, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data || !data.uid || !data.role) return null;
    return data;
  } catch { return null; }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8' };
function serveFile(res, file) {
  if (!fs.existsSync(file)) return send(res, 404, 'Không tìm thấy trang', 'text/plain; charset=utf-8');
  const ext = path.extname(file);
  const buf = fs.readFileSync(file);
  // Trang và mã trang (html/css/js): dặn trình duyệt không dùng bản đã lưu
  // trong máy mà luôn kiểm tra/lấy bản mới nhất từ máy chủ. Trước đây
  // thiếu chỉ thị này nên điện thoại của giáo viên còn chạy mã trang cũ
  // sau khi web đã cập nhật (vd trang xem trước không hiện nút Quay lại
  // và nút Sửa mới). Hình ảnh giữ nguyên cách phục vụ cũ.
  if (['.html', '.css', '.js'].includes(ext)) {
    res.writeHead(200, { 'Content-Type': MIME[ext], 'Content-Length': buf.length, 'Cache-Control': 'no-cache' });
    return res.end(buf);
  }
  send(res, 200, buf, MIME[ext] || 'application/octet-stream');
}
function csvCell(v) { return '"' + String(v ?? '').replace(/"/g, '""') + '"'; }

// ---------- Trang in đề giấy (/print/<examId>) ----------
// Trang HTML độc lập, thân thiện với in ấn, dựng từ JSON đề đã lưu: CHỈ có
// câu hỏi (Phần I kèm 4 phương án, Phần II kèm ô Đúng/Sai để học sinh tick
// tay trên giấy, Phần III kèm dòng trống ghi đáp án) — TUYỆT ĐỐI không có
// đáp án đúng, không có hướng dẫn giải, không có dữ liệu của bất kỳ học
// sinh nào, bất kể chế độ mở đáp án của đề. Học sinh mở trang này từ nút
// "Tải đề về để in / làm lại" ở màn hình kết quả và màn hình xem lại bài
// để in ra giấy làm lại.
// Dấu kết hợp trên đầu chữ (mũi tên véc-tơ ⃗, mũ ̂, ngã ̃, vòng ͡ do bộ
// chuyển MathType sinh ra) không có trong nhiều phông điện thoại nên
// hiện thành ô vuông — bọc chữ cái vào span.vo để CSS vẽ dấu bằng ký tự
// thường (→ ^ ~ ⌒) lơ lửng phía trên (bạn báo ở trang xem trước đề
// Test chương 2 ngày 06/12/2026: "2u⃗" hiện thành "2u" + ô vuông).
const vecHtml = (s) => s
  .replace(/([A-Za-z0-9À-ỹΑ-Ωα-ω])⃗/g, '<span class="vo vo-arr">$1</span>')
  .replace(/([A-Za-z0-9À-ỹΑ-Ωα-ω])̂/g, '<span class="vo vo-hat">$1</span>')
  .replace(/([A-Za-z0-9À-ỹΑ-Ωα-ω])̃/g, '<span class="vo vo-til">$1</span>')
  .replace(/([A-Za-z0-9À-ỹΑ-Ωα-ω])͡/g, '<span class="vo vo-arc">$1</span>');
const esc = (s) => vecHtml(String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])));
// Chữ có xuống dòng (vd bảng số liệu chép ngay trong thân câu): escape
// trước rồi mới đổi ký tự xuống dòng thành <br> để giữ bố cục khi in.
const escBr = (s) => esc(s).replace(/\r\n|\r|\n/g, '<br>');
function printImgHtml(q) {
  if (!q) return '';
  const list = (Array.isArray(q.images) && q.images.length) ? q.images : (q.image ? [q.image] : []);
  return list.map((src) => `<img class="qimg" src="${esc(src)}" alt="Hình minh họa">`).join('');
}
// Phương án Phần I trong đề lưu trữ là object {A, B, C, D}; chấp nhận cả
// dạng mảng để trang in không vỡ nếu gặp đề ở dạng khác.
function printOptionRows(q) {
  const letters = ['A', 'B', 'C', 'D'];
  if (Array.isArray(q.options)) return q.options.map((t, i) => ({ key: letters[i], text: t }));
  return letters.filter((k) => q.options && q.options[k] !== undefined).map((k) => ({ key: k, text: q.options[k] }));
}
function renderPrintExam(exam) {
  const h = exam.header || {};
  const orgLine = h.so || h.org || '';
  const schoolLine = h.school || h.title || '';
  const meta = [
    exam.subject ? `Môn: ${esc(exam.subject)}` : '',
    exam.grade ? esc(exam.grade) : '',
    exam.code ? `Mã đề: ${esc(exam.code)}` : '',
    exam.durationMinutes ? `Thời gian làm bài: ${esc(exam.durationMinutes)} phút` : '',
  ].filter(Boolean).join(' &nbsp;•&nbsp; ');
  const part1 = (exam.part1 || []).map((q, i) => `
    <div class="q"><p class="qtext"><b>Câu ${i + 1}.</b> ${escBr(q.question)}</p>${printImgHtml(q)}
    ${printOptionRows(q).map((op) => `<p class="opt"><b>${esc(op.key)}.</b> ${escBr(op.text)}</p>`).join('')}
    </div>`).join('');
  const part2 = (exam.part2 || []).map((q, i) => `
    <div class="q"><p class="qtext"><b>Câu ${i + 1}.</b> ${escBr(q.question)}</p>${printImgHtml(q)}
    ${(q.items || []).map((it, j) => `<p class="item"><b>${esc(it.label || 'abcd'[j] || String(j + 1))})</b> ${escBr(it.text)} <span class="tf">Đúng ☐ &nbsp; Sai ☐</span></p>`).join('')}
    </div>`).join('');
  const part3 = (exam.part3 || []).map((q, i) => `
    <div class="q"><p class="qtext"><b>Câu ${i + 1}.</b> ${escBr(q.question)}</p>${printImgHtml(q)}
    <p class="blank">Đáp án: ………………………………</p>
    </div>`).join('');
  // Phần IV tự luận (nếu đề có): câu hỏi kèm các dòng kẻ trống để học sinh
  // viết bài làm trên giấy
  const part4 = (exam.part4 || []).map((q, i) => `
    <div class="q"><p class="qtext"><b>Câu ${i + 1}.</b> ${escBr(q.question)}</p>${printImgHtml(q)}
    <p class="write-lines"></p>
    </div>`).join('');
  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(exam.title)} — Bản in</title>
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<style>
  body { font-family: "Times New Roman", Times, serif; font-size: 14pt; line-height: 1.45; color: #000; margin: 24px auto; max-width: 820px; padding: 0 16px; }
  .vo { position: relative; display: inline-block; line-height: 1; padding-top: 0.5em; margin-top: -0.5em; }
  .vo::after { position: absolute; left: 50%; transform: translateX(-50%); top: 0.02em; font-size: 0.68em; line-height: 1; }
  .vo-arr::after { content: '→'; font-weight: 700; }
  .vo-hat::after { content: '^'; }
  .vo-til::after { content: '~'; }
  .vo-arc::after { content: '⌒'; }
  .toolbar { text-align: center; margin-bottom: 20px; }
  .toolbar button { font-family: inherit; font-size: 13pt; padding: 8px 22px; border: 1.5px solid #16a34a; background: #fff; color: #15803d; border-radius: 8px; cursor: pointer; }
  .school-head { text-align: center; }
  .school-head .org { text-transform: uppercase; }
  .school-head .school { font-weight: bold; text-transform: uppercase; }
  h1.title { text-align: center; font-size: 16pt; margin: 14px 0 4px; text-transform: uppercase; }
  .meta { text-align: center; margin: 2px 0; }
  .note { text-align: center; font-style: italic; margin: 2px 0 10px; }
  .student-line { margin: 10px 0 4px; }
  h2.part { font-size: 14pt; margin: 18px 0 8px; text-transform: uppercase; }
  .part-note { font-style: italic; margin: 0 0 8px; }
  .q { margin: 0 0 12px; break-inside: avoid; page-break-inside: avoid; }
  .qtext { margin: 0 0 4px; }
  .opt { margin: 2px 0 2px 24px; }
  .item { margin: 2px 0 2px 24px; }
  .tf { white-space: nowrap; font-weight: bold; }
  .blank { margin: 4px 0 0 24px; }
  .write-lines { margin: 6px 0 0 24px; height: 120px; background-image: repeating-linear-gradient(to bottom, transparent 0, transparent 27px, #bbb 27px, #bbb 28px); }
  img.qimg { display: block; max-width: 100%; height: auto; margin: 6px auto; }
  @page { margin: 18mm 16mm; }
  @media print {
    body { margin: 0; max-width: none; padding: 0; }
    .toolbar { display: none; }
  }
</style>
</head>
<body>
<div class="toolbar"><button type="button" onclick="window.print()">🖨 In đề / Lưu PDF</button></div>
<div class="school-head">
${orgLine ? `<div class="org">${esc(orgLine)}</div>` : ''}
${schoolLine ? `<div class="school">${esc(schoolLine)}</div>` : ''}
${h.schoolYear ? `<div>${esc(h.schoolYear)}</div>` : ''}
</div>
<h1 class="title">${esc(exam.title)}</h1>
${meta ? `<p class="meta">${meta}</p>` : ''}
${h.note ? `<p class="note">${escBr(h.note)}</p>` : ''}
<p class="student-line">Họ và tên: ………………………………………… &nbsp;&nbsp; Lớp: ……………</p>
<h2 class="part">Phần I</h2>
<p class="part-note">Học sinh chọn một phương án đúng nhất cho mỗi câu hỏi.</p>
${part1}
<h2 class="part">Phần II</h2>
<p class="part-note">Với mỗi ý a), b), c), d), học sinh chọn Đúng hoặc Sai.</p>
${part2}
<h2 class="part">Phần III</h2>
<p class="part-note">Học sinh ghi đáp án của mỗi câu vào dòng trống dưới câu hỏi.</p>
${part3}
${part4 ? `<h2 class="part">Phần IV — Tự luận</h2>
<p class="part-note">Học sinh trình bày bài làm vào phần dòng kẻ dưới mỗi câu hỏi.</p>
${part4}` : ''}
</body>
</html>`;
}
// ---------- Trang in ma trận & bản đặc tả (/print-matrix/<id>) ----------
// Chỉ chủ ma trận (đã đăng nhập) mở được. Bảng ma trận: hàng = nội dung,
// cột = 3 phần x 4 mức độ; điểm từng ô = số câu x điểm/câu của phần đó
// (Phần I và III mặc định 0,25đ/câu, Phần II 1đ/câu — lấy theo cấu trúc
// GV khai). Kèm hàng tổng câu, tổng điểm và tỉ lệ % theo điểm từng mức
// độ. Bản đặc tả liệt kê theo từng nội dung x mức độ có câu hỏi.
// Từ 06/12/2026: chỉ còn 3 mức độ Biết (Nhận biết) / Hiểu (Thông
// hiểu) / Vận dụng theo Công văn 7991/BGDĐT-GDTrH (ma trận đề kiểm
// tra định kì) và định dạng đề thi tốt nghiệp THPT — Bộ không còn
// mức Vận dụng cao. Ma trận cũ còn lưu VDC thì số câu được dồn vào
// Vận dụng khi đọc/lưu/xuất (hàm mxCell và các chỗ gấp VDC bên dưới).
const MX_LEVELS = [['NB', 'Nhận biết'], ['TH', 'Thông hiểu'], ['VD', 'Vận dụng']];
// Yêu cầu cần đạt MẪU theo 3 mức độ, viết chung cho mọi môn: giáo viên
// để trống ô đặc tả thì bản in/Word tự dùng câu mẫu này, đỡ phải nhập.
const MX_SPEC_DEFAULTS = {
  NB: 'Nhận biết được các kiến thức cơ bản về nội dung đã học: nêu, nhận ra, liệt kê được khái niệm, sự kiện, công thức, quy tắc liên quan.',
  TH: 'Hiểu và giải thích được nội dung kiến thức đã học; phân biệt, so sánh, phân loại được các đối tượng, hiện tượng liên quan.',
  VD: 'Vận dụng kiến thức đã học để giải quyết các bài tập, vấn đề quen thuộc trong phạm vi nội dung đã học.',
};
const MX_PARTS = [['p1', 'Phần I'], ['p2', 'Phần II'], ['p3', 'Phần III'], ['p4', 'Phần IV (tự luận)']];
// Câu chữ đặc tả của một mức: trống thì lấy câu chữ VDC cũ cho mức
// Vận dụng (ma trận soạn trước 06/12/2026), vẫn trống thì câu mẫu.
function mxSpecText(r, lv) {
  const sp = r.spec || {};
  return String(sp[lv] || '').trim()
    || (lv === 'VD' ? String(sp.VDC || '').trim() : '')
    || MX_SPEC_DEFAULTS[lv];
}
function mxPerQ(s, part) {
  const n = Number(s[part]) || 0;
  const pts = Number(s[part + 'Points']) || 0;
  return n > 0 ? pts / n : 0;
}
function mxFmt(x) {
  const v = Math.round((Number(x) || 0) * 100) / 100;
  return String(v).replace('.', ',');
}
function mxPartsFor(m) {
  const s = m.structure || {};
  const rows = Array.isArray(m.rows) ? m.rows : [];
  const has = m.hasP4 === true || (m.hasP4 == null && ((Number(s.p4) || 0) > 0 || rows.some((r) => MX_LEVELS.some(([lv]) => Number((((r.counts || {}).p4) || {})[lv]) > 0) || Number((((r.counts || {}).p4) || {}).VDC) > 0)));
  return has ? MX_PARTS : MX_PARTS.slice(0, 3);
}
// ===== Ma trận & đặc tả theo mẫu chuẩn (file mẫu Vật lí 12 cuối HK1
// anh Sinh gửi 06/12/2026): phần giới thiệu, bảng tổng quát, bảng chi
// tiết ghi MÃ lệnh hỏi và bản đặc tả 3 cột mã theo mức độ. Phần II đếm
// theo Ý (4 ý/câu) như file mẫu — ma trận cũ nhập theo CÂU (tổng Phần
// II đúng bằng số câu cấu trúc, chưa có cờ p2Mode) được tự nhân 4 khi
// in/xuất. Mã lệnh tự sinh theo thứ tự dòng, trong dòng theo mức
// NB→TH→VD: Phần I/III/IV là C1, C2…; Phần II là C1a…C4d theo từng ý.
// Ô thông tin nào giáo viên để trống thì bản in/Word ghi "…".
const MX_FORM_NAMES = { p1: 'Trắc nghiệm nhiều phương án lựa chọn', p2: 'Trắc nghiệm đúng/sai', p3: 'Trắc nghiệm trả lời ngắn', p4: 'Tự luận' };
const MX_ROMAN = { p1: 'I', p2: 'II', p3: 'III', p4: 'IV' };
function mxCountsOf(r) {
  const out = {};
  for (const [part] of MX_PARTS) {
    out[part] = {};
    for (const [lv] of MX_LEVELS) {
      const cc = ((r.counts || {})[part]) || {};
      out[part][lv] = (Number(cc[lv]) || 0) + (lv === 'VD' ? (Number(cc.VDC) || 0) : 0);
    }
  }
  return out;
}
function mxCompute(m) {
  const s = m.structure || {};
  const PARTS = mxPartsFor(m);
  const rawRows = Array.isArray(m.rows) ? m.rows : [];
  const rows = rawRows.map((r) => ({ unit: String(r.unit || ''), topic: String(r.topic || ''), spec: r.spec || {}, counts: mxCountsOf(r) }));
  const n2 = Number(s.p2) || 0;
  const sumP2 = rows.reduce((a, r) => a + MX_LEVELS.reduce((x, [lv]) => x + r.counts.p2[lv], 0), 0);
  if (m.p2Mode !== 'y' && n2 > 0 && sumP2 === n2 && sumP2 !== n2 * 4) {
    for (const r of rows) for (const [lv] of MX_LEVELS) r.counts.p2[lv] *= 4;
  }
  const counters = { p1: 0, p2: 0, p3: 0, p4: 0 };
  const codes = rows.map((r) => {
    const per = {};
    for (const [part] of PARTS) {
      per[part] = {};
      for (const [lv] of MX_LEVELS) {
        const list = [];
        for (let k = 0; k < r.counts[part][lv]; k++) {
          counters[part]++;
          if (part === 'p2') { const idx = counters.p2 - 1; list.push(`II.C${Math.floor(idx / 4) + 1}${'abcd'[idx % 4]}`); }
          else list.push(`${MX_ROMAN[part]}.C${counters[part]}`);
        }
        per[part][lv] = list;
      }
    }
    return per;
  });
  const partLevel = {}, partLenh = {}, levelLenh = { NB: 0, TH: 0, VD: 0 };
  let totalLenh = 0, totalPoints = 0;
  for (const [part] of PARTS) {
    partLevel[part] = {};
    partLenh[part] = 0;
    for (const [lv] of MX_LEVELS) {
      partLevel[part][lv] = rows.reduce((a, r) => a + r.counts[part][lv], 0);
      partLenh[part] += partLevel[part][lv];
      levelLenh[lv] += partLevel[part][lv];
    }
    totalLenh += partLenh[part];
    totalPoints += Number(s[part + 'Points']) || 0;
  }
  const rowLenh = rows.map((r) => PARTS.reduce((a, [part]) => a + MX_LEVELS.reduce((x, [lv]) => x + r.counts[part][lv], 0), 0));
  const pct = {};
  for (const [lv] of MX_LEVELS) pct[lv] = totalLenh > 0 ? levelLenh[lv] / totalLenh * 100 : 0;
  return { s, PARTS, rows, codes, partLevel, partLenh, levelLenh, totalLenh, totalPoints, rowLenh, pct };
}
function mxDots(v) { const t = String(v || '').trim(); return t || '…'; }
function mxIntroLines(m, cx) {
  const s = cx.s;
  const noDot = (v) => String(v || '').trim().replace(/\.+$/, '');
  const lines = [];
  const timingVal = noDot(m.timing) || noDot(m.examType);
  lines.push('+ Thời điểm kiểm tra: ' + (timingVal ? timingVal + '.' : '…'));
  lines.push('+ Thời gian làm bài: ' + (m.durationMin ? `${m.durationMin} phút.` : '…'));
  const hasP4 = cx.PARTS.some(([p]) => p === 'p4');
  lines.push('+ Hình thức kiểm tra: ' + (String(m.form || '').trim() || (hasP4 ? 'Trắc nghiệm và tự luận' : '100% trắc nghiệm')) + '.');
  lines.push('+ Mức độ đánh giá: ' + MX_LEVELS.map(([lv, name]) => `${name} ${mxFmt(cx.pct[lv])}%`).join(', ') + '.');
  lines.push(`+ Cấu trúc đề gồm ${cx.PARTS.length} phần:`);
  for (const [part] of cx.PARTS) {
    const n = Number(s[part]) || 0, pts = Number(s[part + 'Points']) || 0;
    if (part === 'p2') lines.push(`– Phần II. ${MX_FORM_NAMES.p2}: ${n} câu × 4 ý = ${n * 4} ý, tối đa ${mxFmt1(pts)} điểm.`);
    else if (n > 0) lines.push(`– Phần ${MX_ROMAN[part]}. ${MX_FORM_NAMES[part]}: ${n} câu, ${mxFmt1(pts)} điểm, ${mxFmt(pts / n)} điểm/câu.`);
    else lines.push(`– Phần ${MX_ROMAN[part]}. ${MX_FORM_NAMES[part]}: 0 câu.`);
    if (part === 'p2' && n > 0) lines.push('+ Đúng 1 ý trong 1 câu được 0,10 điểm; đúng 2 ý được 0,25 điểm; đúng 3 ý được 0,50 điểm; đúng cả 4 ý được 1,00 điểm.');
  }
  lines.push('+ Phạm vi kiến thức: ' + (noDot(m.scope) ? noDot(m.scope) + '.' : '…'));
  return lines;
}
function mxPartHeadSub(cx, part) {
  const n = Number(cx.s[part]) || 0;
  return part === 'p2' ? `(${n} câu × 4 ý)` : `(${n} câu)`;
}
function mxTopicDistLine(cx) {
  const order = [], sums = {};
  cx.rows.forEach((r, i) => {
    const t = r.topic.trim();
    if (!t) return;
    if (!(t in sums)) { order.push(t); sums[t] = 0; }
    sums[t] += cx.rowLenh[i];
  });
  if (!order.length || !cx.totalLenh) return '';
  return 'Phân bố theo mạch nội dung: ' + order.map((t) => `${t} ${sums[t]}/${cx.totalLenh} lệnh hỏi`).join('; ') + '.';
}
function mxNotationLine(cx) {
  const bits = [];
  for (const [part] of cx.PARTS) {
    const n = Number(cx.s[part]) || 0;
    if (!n) continue;
    bits.push(part === 'p2' ? `II.C1a–II.C${n}d: Phần II` : `${MX_ROMAN[part]}.C1–${MX_ROMAN[part]}.C${n}: Phần ${MX_ROMAN[part]}`);
  }
  return bits.length ? 'Quy ước ký hiệu: ' + bits.join('; ') + '.' : '';
}
function mxSpecParas(r, lv) {
  // Đoạn đặc tả của một mức: tiêu đề mức in đậm + các dòng yêu cầu.
  const name = (MX_LEVELS.find(([k]) => k === lv) || [])[1] || lv;
  const text = mxSpecText(r, lv);
  const paras = [{ t: name + ':', bold: 1 }];
  for (const line of String(text).split('\n').map((x) => x.trim()).filter(Boolean)) paras.push({ t: line });
  return paras;
}
function mxRowHasLevel(cx, i, lv) {
  return cx.PARTS.some(([part]) => (cx.codes[i][part] || {})[lv] && cx.codes[i][part][lv].length > 0);
}
function mxJoinCodes(list) {
  return list.map((c, k) => (k === 0 ? c : c.replace(/^(I|II|III|IV)\./, ''))).join(',');
}
function mxLevelCodes(cx, i, lv) {
  return cx.PARTS.map(([part]) => mxJoinCodes((cx.codes[i][part] || {})[lv] || [])).filter(Boolean).join(';\n');
}
function mxFmt1(x) { return (Math.round((Number(x) || 0) * 10) / 10).toFixed(1).replace('.', ','); }
// ===== Hai bảng theo ĐÚNG Phụ lục Công văn 7991/BGDĐT-GDTrH =====
// (bạn chốt 06/12/2026: bảng ma trận và bảng đặc tả xuất y hệt mẫu
// của Bộ; phần chữ quanh bảng giữ như file mẫu Vật lí 12). Ma trận:
// TT | Chủ đề/Chương | Nội dung/đơn vị kiến thức | các cột mức độ
// Biết/Hiểu/Vận dụng NHÓM THEO DẠNG câu hỏi (Nhiều lựa chọn /
// "Đúng – Sai" / Trả lời ngắn / Tự luận) | Tổng số câu | Tổng số
// điểm | Tỉ lệ % điểm; cuối bảng có hàng Tổng số câu / Tổng số điểm
// / Tỉ lệ %. Ô ghi mã lệnh theo chú thích 4 của CV (câu hỏi số bao
// nhiêu): C1,C2 cho Phần I/III/IV, C1a,C1b cho từng ý Phần II.
// Đặc tả: thêm cột Yêu cầu cần đạt (mỗi mức một đoạn "- Biết: …",
// "- Hiểu: …", "- VD: …") và các cột số câu hỏi nhóm như ma trận.
const MX_SHORT = { NB: 'Biết', TH: 'Hiểu', VD: 'Vận dụng' };
const MX_FORM_LABEL = { p1: 'Nhiều lựa chọn', p2: '“Đúng – Sai”', p3: 'Trả lời ngắn', p4: 'Tự luận' };
function mxShortCodes(cx, i, part, lv) {
  return (cx.codes[i][part][lv] || []).map((c) => c.replace(/^(I|II|III|IV)\./, '')).join(',');
}
function mxPerCmdPoints(cx, part) {
  const n = Number(cx.s[part]) || 0, pts = Number(cx.s[part + 'Points']) || 0;
  if (!n) return 0;
  return part === 'p2' ? pts / (4 * n) : pts / n;
}
function mxTopicSpans(cx) {
  // Chủ đề giống nhau ở các dòng liên tiếp thì gộp ô như mẫu của Bộ:
  // trả về mảng, mỗi dòng là độ dài gộp (0 = bị gộp vào dòng trên).
  const spans = new Array(cx.rows.length).fill(1);
  let i = 0;
  while (i < cx.rows.length) {
    const t = cx.rows[i].topic.trim();
    let len = 1;
    if (t) while (i + len < cx.rows.length && cx.rows[i + len].topic.trim() === t) len++;
    spans[i] = len;
    for (let k = 1; k < len; k++) spans[i + k] = 0;
    i += len;
  }
  return spans;
}
function mxSpecParasCV(r, lv) {
  const short = lv === 'VD' ? 'VD' : MX_SHORT[lv];
  const lines = String(mxSpecText(r, lv)).split('\n').map((x) => x.trim()).filter(Boolean);
  return lines.map((line, k) => ({ t: (k === 0 ? `- ${short}: ` : '') + line }));
}
function renderPrintMatrix(m) {
  const cx = mxCompute(m);
  const et = String(m.examType || '').trim().toUpperCase() || '…';
  const subj = String(m.subject || '').trim().toUpperCase() || '…';
  const gn = (String(m.grade || '').match(/1[012]/) || [])[0] || '';
  const intro = mxIntroLines(m, cx).map((l) => `<p class="intro">${esc(l)}</p>`).join('');
  const spans = mxTopicSpans(cx);
  const nLv = cx.PARTS.length * 3;
  // --- Bảng ma trận theo CV 7991 ---
  const lvHead = (groupTitle) => `
<tr><th class="c" rowspan="4">TT</th><th class="c" rowspan="4">Chủ đề/Chương</th><th class="c" rowspan="4">Nội dung/đơn vị kiến thức</th><th class="c" colspan="${nLv}">${groupTitle}</th><th class="c" rowspan="4">Tổng số câu</th><th class="c" rowspan="4">Tổng số điểm</th><th class="c" rowspan="4">Tỉ lệ % điểm</th></tr>
<tr>${cx.PARTS.map(([part]) => `<th class="c" colspan="3">${part === 'p4' ? 'Tự luận' : 'TNKQ'}</th>`).join('')}</tr>
<tr>${cx.PARTS.map(([part]) => `<th class="c" colspan="3">${part === 'p4' ? '' : MX_FORM_LABEL[part]}</th>`).join('')}</tr>
<tr>${cx.PARTS.map(() => MX_LEVELS.map(([lv]) => `<th class="c">${MX_SHORT[lv]}</th>`).join('')).join('')}</tr>`;
  const rowPoints = (i) => cx.PARTS.reduce((a, [part]) => a + MX_LEVELS.reduce((x, [lv]) => x + cx.rows[i].counts[part][lv] * mxPerCmdPoints(cx, part), 0), 0);
  const mxBody = cx.rows.map((r, i) => {
    const topicCell = spans[i] > 0 ? `<td rowspan="${spans[i]}">${esc(r.topic.trim() || '…')}</td>` : '';
    const tds = cx.PARTS.map(([part]) => MX_LEVELS.map(([lv]) => `<td class="c">${mxShortCodes(cx, i, part, lv)}</td>`).join('')).join('');
    const rp = rowPoints(i);
    return `<tr><td class="c">${i + 1}</td>${topicCell}<td>${esc(r.unit.trim() || '…')}</td>${tds}<td class="c">${cx.rowLenh[i] || ''}</td><td class="c">${mxFmt(rp)}</td><td class="c">${cx.totalPoints > 0 ? mxFmt(rp / cx.totalPoints * 100) : 0}</td></tr>`;
  }).join('');
  const footCell = (fn) => cx.PARTS.map(([part]) => MX_LEVELS.map(([lv]) => `<td class="c"><b>${fn(part, lv)}</b></td>`).join('')).join('');
  const totP = cx.totalPoints;
  const mxFoot = `<tr><td class="c" colspan="3"><b>Tổng số câu</b></td>${footCell((part, lv) => cx.partLevel[part][lv] || '')}<td class="c"><b>${cx.totalLenh}</b></td><td></td><td></td></tr>`
    + `<tr><td class="c" colspan="3"><b>Tổng số điểm</b></td>${footCell((part, lv) => mxFmt(cx.partLevel[part][lv] * mxPerCmdPoints(cx, part)))}<td></td><td class="c"><b>${mxFmt(totP)}</b></td><td></td></tr>`
    + `<tr><td class="c" colspan="3"><b>Tỉ lệ %</b></td>${footCell((part, lv) => totP > 0 ? Math.round(cx.partLevel[part][lv] * mxPerCmdPoints(cx, part) / totP * 100) : 0)}<td></td><td></td><td class="c"><b>100</b></td></tr>`;
  // --- Bảng đặc tả theo CV 7991 ---
  const specBody = cx.rows.map((r, i) => {
    const topicCell = spans[i] > 0 ? `<td rowspan="${spans[i]}">${esc(r.topic.trim() || '…')}</td>` : '';
    const paras = [];
    for (const [lv] of MX_LEVELS) if (mxRowHasLevel(cx, i, lv)) paras.push(...mxSpecParasCV(r, lv));
    const reqHtml = paras.length ? paras.map((pa) => esc(pa.t)).join('<br>') : '…';
    const tds = cx.PARTS.map(([part]) => MX_LEVELS.map(([lv]) => `<td class="c">${mxShortCodes(cx, i, part, lv)}</td>`).join('')).join('');
    return `<tr><td class="c">${i + 1}</td>${topicCell}<td>${esc(r.unit.trim() || '…')}</td><td>${reqHtml}</td>${tds}</tr>`;
  }).join('');
  const specHead = `
<tr><th class="c" rowspan="4">TT</th><th class="c" rowspan="4">Chủ đề/Chương</th><th class="c" rowspan="4">Nội dung/đơn vị kiến thức</th><th class="c" rowspan="4">Yêu cầu cần đạt</th><th class="c" colspan="${nLv}">Số câu hỏi ở các mức độ đánh giá</th></tr>
<tr>${cx.PARTS.map(([part]) => `<th class="c" colspan="3">${part === 'p4' ? 'Tự luận' : 'TNKQ'}</th>`).join('')}</tr>
<tr>${cx.PARTS.map(([part]) => `<th class="c" colspan="3">${part === 'p4' ? '' : MX_FORM_LABEL[part]}</th>`).join('')}</tr>
<tr>${cx.PARTS.map(() => MX_LEVELS.map(([lv]) => `<th class="c">${MX_SHORT[lv]}</th>`).join('')).join('')}</tr>`;
  const specFoot = `<tr><td class="c" colspan="4"><b>Tổng số câu</b></td>${footCell((part, lv) => cx.partLevel[part][lv] || '')}</tr>`
    + `<tr><td class="c" colspan="4"><b>Tổng số điểm</b></td>${footCell((part, lv) => mxFmt(cx.partLevel[part][lv] * mxPerCmdPoints(cx, part)))}</tr>`
    + `<tr><td class="c" colspan="4"><b>Tỉ lệ %</b></td>${footCell((part, lv) => totP > 0 ? Math.round(cx.partLevel[part][lv] * mxPerCmdPoints(cx, part) / totP * 100) : 0)}</tr>`;
  const dist = mxTopicDistLine(cx);
  const notation = mxNotationLine(cx);
  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ma trận & đặc tả — ${esc(m.title || '')}</title>
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<style>
  body { font-family: "Times New Roman", Times, serif; font-size: 13pt; color: #000; margin: 18px; }
  .org { font-weight: bold; text-transform: uppercase; margin: 0 0 6px; }
  h1 { font-size: 15pt; text-align: center; margin: 4px 0 12px; text-transform: uppercase; }
  h2 { font-size: 13.5pt; margin: 18px 0 6px; text-transform: uppercase; }
  p.intro { margin: 2px 0; }
  p.note { margin: 6px 0; }
  table { border-collapse: collapse; width: 100%; margin: 8px 0; table-layout: fixed; }
  th, td { border: 1px solid #000; padding: 4px 6px; vertical-align: middle; font-size: 11pt; overflow-wrap: break-word; }
  td.c, th.c { text-align: center; }
  .toolbar { text-align: right; margin-bottom: 8px; }
  /* Bảng ma trận/đặc tả rất rộng (khổ A4 NGANG): trên màn hình điện
     thoại dọc, ép bảng vào bề ngang màn hình làm mọi cột hẹp tới mức
     chữ xếp dọc từng ký tự (bạn báo 06/12/2026 "Bản in ma trận lỗi —
     xoay ngang đi"). Cho khung bảng cuộn ngang với bề rộng tối thiểu
     như khổ ngang để đọc được; khi in/PDF vẫn nằm ngang A4 đầy đủ. */
  .twrap { overflow-x: auto; -webkit-overflow-scrolling: touch; }
  .hint { font-family: Arial, sans-serif; font-size: 10.5pt; background: #fff7ed; border: 1px solid #fdba74; border-radius: 8px; padding: 8px 10px; margin: 0 0 10px; }
  @media screen { .twrap table { min-width: 1180px; margin: 0; } }
  @page { size: A4 landscape; margin: 12mm 10mm; }
  @media print { body { margin: 0; } .toolbar { display: none; } .hint { display: none; } .twrap { overflow: visible; } }
</style>
</head>
<body>
<div class="toolbar"><button type="button" onclick="window.print()">🖨 In / Lưu PDF</button></div>
<p class="hint">📱 Bảng theo khổ A4 ngang: trên điện thoại, bạn vuốt ngang trong khung bảng để xem hết các cột; khi bấm In / Lưu PDF, bảng tự nằm ngang đúng khổ giấy.</p>
<p class="org">${esc(mxDots(m.org))}</p>
<h1>Ma trận và bản đặc tả kiểm tra ${esc(et)} – Môn ${esc(subj)}${gn ? ' ' + gn : ''}</h1>
<h2>I. Ma trận</h2>
${intro}
<div class="twrap"><table><colgroup><col style="width:3%"><col style="width:10%"><col style="width:13%">${cx.PARTS.map(() => '<col style="width:' + (57.5 / (3 * cx.PARTS.length)) + '%"><col style="width:' + (57.5 / (3 * cx.PARTS.length)) + '%"><col style="width:' + (57.5 / (3 * cx.PARTS.length)) + '%">').join('')}<col style="width:5.5%"><col style="width:5.5%"><col style="width:5.5%"></colgroup>
${lvHead('Mức độ đánh giá')}
${mxBody}
${mxFoot}
</table></div>
<p class="note">Lưu ý: ${esc(mxDots(m.note))}</p>
${dist ? `<p class="note">${esc(dist)}</p>` : ''}
${notation ? `<p class="note">${esc(notation)}</p>` : ''}
<h2>II. Bản đặc tả đề kiểm tra ${esc(et)} – ${esc(subj)}${gn ? ' ' + gn : ''}</h2>
<div class="twrap"><table><colgroup><col style="width:2.5%"><col style="width:7%"><col style="width:9%"><col style="width:34%">${cx.PARTS.map(() => '<col style="width:' + (47.5 / (3 * cx.PARTS.length)) + '%"><col style="width:' + (47.5 / (3 * cx.PARTS.length)) + '%"><col style="width:' + (47.5 / (3 * cx.PARTS.length)) + '%">').join('')}</colgroup>
${specHead}
${specBody}
${specFoot}
</table></div>
<p class="note">Tổng mức độ toàn đề: ${MX_LEVELS.map(([lv, name]) => `${cx.levelLenh[lv]} lệnh ${name}`).join(' – ')} = ${MX_LEVELS.map(([lv]) => mxFmt(cx.pct[lv]) + '%').join(' – ')}.</p>
</body>
</html>`;
}

const CRC_TABLE = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function zipBuffers(entries) {
  const chunks = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, 'utf8');
    const comp = zlib.deflateRawSync(data);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    chunks.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, end]);
}
const xesc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function wP(text, o = {}) {
  const sz = o.sz || 22;
  const rPr = `<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>${o.bold ? '<w:b/>' : ''}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>`;
  const jc = o.align ? `<w:jc w:val="${o.align}"/>` : '';
  const runs = String(text ?? '').split('\n').map((line, i) => `${i ? '<w:r><w:br/></w:r>' : ''}<w:r>${rPr}<w:t xml:space="preserve">${xesc(line)}</w:t></w:r>`).join('');
  return `<w:p><w:pPr>${jc}${rPr}</w:pPr>${runs}</w:p>`;
}
function wCell(text, o = {}) {
  const span = o.span ? `<w:gridSpan w:val="${o.span}"/>` : '';
  const vm = o.vMerge === 'restart' ? '<w:vMerge w:val="restart"/>' : o.vMerge === 'cont' ? '<w:vMerge/>' : '';
  const shd = o.shade ? `<w:shd w:val="clear" w:fill="${o.shade}"/>` : '';
  return `<w:tc><w:tcPr><w:tcW w:w="${o.w || 0}" w:type="dxa"/>${span}${vm}${shd}<w:vAlign w:val="center"/></w:tcPr>${wP(text, o)}</w:tc>`;
}
function wTable(colWidths, rowsXml, o = {}) {
  const grid = colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join('');
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((b) => o.borders === 'none'
    ? `<w:${b} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`
    : `<w:${b} w:val="single" w:sz="6" w:space="0" w:color="000000"/>`).join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rowsXml}</w:tbl>`;
}
function wCellParas(paras, o = {}) {
  const span = o.span ? `<w:gridSpan w:val="${o.span}"/>` : '';
  const vm = o.vMerge === 'restart' ? '<w:vMerge w:val="restart"/>' : o.vMerge === 'cont' ? '<w:vMerge/>' : '';
  const shd = o.shade ? `<w:shd w:val="clear" w:fill="${o.shade}"/>` : '';
  const body = paras.map((pa) => wP(pa.t, { sz: o.sz, bold: pa.bold ? 1 : 0, align: pa.align || o.align })).join('');
  return `<w:tc><w:tcPr><w:tcW w:w="${o.w || 0}" w:type="dxa"/>${span}${vm}${shd}<w:vAlign w:val="center"/></w:tcPr>${body}</w:tc>`;
}
function buildMatrixDocx(m) {
  const cx = mxCompute(m);
  const C = { align: 'center' };
  const SZ = { sz: 20 };
  const et = String(m.examType || '').trim().toUpperCase() || '…';
  const subj = String(m.subject || '').trim().toUpperCase() || '…';
  const gn = (String(m.grade || '').match(/1[012]/) || [])[0] || '';
  const spans = mxTopicSpans(cx);
  const nP = cx.PARTS.length;
  const totP = cx.totalPoints;
  const rowPoints = (i) => cx.PARTS.reduce((a, [part]) => a + MX_LEVELS.reduce((x, [lv]) => x + cx.rows[i].counts[part][lv] * mxPerCmdPoints(cx, part), 0), 0);
  // ===== Bảng ma trận theo Phụ lục CV 7991 =====
  const lvW = Math.floor((15698 - 420 - 1450 - 1850 - 2360) / (3 * nP));
  const wM = [420, 1450, 1850, ...cx.PARTS.flatMap(() => [lvW, lvW, lvW]), 780, 780, 800];
  const headRows = (groupTitle, withTotals) => {
    const tail = withTotals
      ? wCell('Tổng số câu', { ...C, ...SZ, bold: 1, vMerge: 'restart', w: 780 }) + wCell('Tổng số điểm', { ...C, ...SZ, bold: 1, vMerge: 'restart', w: 780 }) + wCell('Tỉ lệ % điểm', { ...C, ...SZ, bold: 1, vMerge: 'restart', w: 800 })
      : '';
    const cont = (n) => Array.from({ length: n }, () => wCell('', { vMerge: 'cont', w: 780 })).join('');
    const r1 = '<w:tr>' + wCell('TT', { ...C, ...SZ, bold: 1, vMerge: 'restart', w: 420 })
      + wCell('Chủ đề/Chương', { ...C, ...SZ, bold: 1, vMerge: 'restart', w: 1450 })
      + wCell('Nội dung/đơn vị kiến thức', { ...C, ...SZ, bold: 1, vMerge: 'restart', w: 1850 })
      + wCell(groupTitle, { ...C, ...SZ, bold: 1, span: 3 * nP, w: lvW * 3 * nP }) + tail + '</w:tr>';
    const r2 = '<w:tr>' + wCell('', { vMerge: 'cont', w: 420 }) + wCell('', { vMerge: 'cont', w: 1450 }) + wCell('', { vMerge: 'cont', w: 1850 })
      + cx.PARTS.map(([part]) => wCell(part === 'p4' ? 'Tự luận' : 'TNKQ', { ...C, ...SZ, bold: 1, span: 3, w: lvW * 3 })).join('') + (withTotals ? cont(3) : '') + '</w:tr>';
    const r3 = '<w:tr>' + wCell('', { vMerge: 'cont', w: 420 }) + wCell('', { vMerge: 'cont', w: 1450 }) + wCell('', { vMerge: 'cont', w: 1850 })
      + cx.PARTS.map(([part]) => wCell(part === 'p4' ? '' : MX_FORM_LABEL[part], { ...C, ...SZ, bold: 1, span: 3, w: lvW * 3 })).join('') + (withTotals ? cont(3) : '') + '</w:tr>';
    const r4 = '<w:tr>' + wCell('', { vMerge: 'cont', w: 420 }) + wCell('', { vMerge: 'cont', w: 1450 }) + wCell('', { vMerge: 'cont', w: 1850 })
      + cx.PARTS.map(() => MX_LEVELS.map(([lv]) => wCell(MX_SHORT[lv], { ...C, ...SZ, bold: 1, w: lvW })).join('')).join('') + (withTotals ? cont(3) : '') + '</w:tr>';
    return r1 + r2 + r3 + r4;
  };
  const topicCellX = (r, i, w) => {
    if (spans[i] === 0) return wCell('', { vMerge: 'cont', w, ...SZ });
    if (spans[i] > 1) return wCell(r.topic.trim() || '…', { vMerge: 'restart', w, ...SZ });
    return wCell(r.topic.trim() || '…', { w, ...SZ });
  };
  const mxRowsX = cx.rows.map((r, i) => '<w:tr>' + wCell(i + 1, { ...C, ...SZ, w: 420 })
    + topicCellX(r, i, 1450)
    + wCell(r.unit.trim() || '…', { ...SZ, w: 1850 })
    + cx.PARTS.map(([part]) => MX_LEVELS.map(([lv]) => wCell(mxShortCodes(cx, i, part, lv), { ...C, ...SZ, w: lvW })).join('')).join('')
    + wCell(cx.rowLenh[i] || '', { ...C, ...SZ, w: 780 })
    + wCell(mxFmt(rowPoints(i)), { ...C, ...SZ, w: 780 })
    + wCell(totP > 0 ? mxFmt(rowPoints(i) / totP * 100) : 0, { ...C, ...SZ, w: 800 }) + '</w:tr>').join('');
  const footCellsX = (fn, w) => cx.PARTS.map(([part]) => MX_LEVELS.map(([lv]) => wCell(fn(part, lv), { ...C, ...SZ, bold: 1, w })).join('')).join('');
  const labelCellX = (label, spanCols, wFirst) => wCell(label, { ...C, ...SZ, bold: 1, span: spanCols, w: wFirst });
  const mxFootX = '<w:tr>' + labelCellX('Tổng số câu', 3, 420 + 1450 + 1850) + footCellsX((part, lv) => cx.partLevel[part][lv] || '', lvW)
    + wCell(cx.totalLenh || '', { ...C, ...SZ, bold: 1, w: 780 }) + wCell('', { ...SZ, w: 780 }) + wCell('', { ...SZ, w: 800 }) + '</w:tr>'
    + '<w:tr>' + labelCellX('Tổng số điểm', 3, 420 + 1450 + 1850) + footCellsX((part, lv) => mxFmt(cx.partLevel[part][lv] * mxPerCmdPoints(cx, part)), lvW)
    + wCell('', { ...SZ, w: 780 }) + wCell(mxFmt(totP), { ...C, ...SZ, bold: 1, w: 780 }) + wCell('', { ...SZ, w: 800 }) + '</w:tr>'
    + '<w:tr>' + labelCellX('Tỉ lệ %', 3, 420 + 1450 + 1850) + footCellsX((part, lv) => totP > 0 ? Math.round(cx.partLevel[part][lv] * mxPerCmdPoints(cx, part) / totP * 100) : 0, lvW)
    + wCell('', { ...SZ, w: 780 }) + wCell('', { ...SZ, w: 780 }) + wCell(100, { ...C, ...SZ, bold: 1, w: 800 }) + '</w:tr>';
  // ===== Bảng đặc tả theo Phụ lục CV 7991 =====
  const lvW2 = Math.floor((15698 - 340 - 1000 - 1200 - 5400) / (3 * nP));
  const wS = [340, 1000, 1200, 5400, ...cx.PARTS.flatMap(() => [lvW2, lvW2, lvW2])];
  const specHeadX = (() => {
    const r1 = '<w:tr>' + wCell('TT', { ...C, ...SZ, bold: 1, vMerge: 'restart', w: 340 })
      + wCell('Chủ đề/Chương', { ...C, ...SZ, bold: 1, vMerge: 'restart', w: 1000 })
      + wCell('Nội dung/đơn vị kiến thức', { ...C, ...SZ, bold: 1, vMerge: 'restart', w: 1200 })
      + wCell('Yêu cầu cần đạt', { ...C, ...SZ, bold: 1, vMerge: 'restart', w: 5400 })
      + wCell('Số câu hỏi ở các mức độ đánh giá', { ...C, ...SZ, bold: 1, span: 3 * nP, w: lvW2 * 3 * nP }) + '</w:tr>';
    const cont4 = wCell('', { vMerge: 'cont', w: 340 }) + wCell('', { vMerge: 'cont', w: 1000 }) + wCell('', { vMerge: 'cont', w: 1200 }) + wCell('', { vMerge: 'cont', w: 5400 });
    const r2 = '<w:tr>' + cont4 + cx.PARTS.map(([part]) => wCell(part === 'p4' ? 'Tự luận' : 'TNKQ', { ...C, ...SZ, bold: 1, span: 3, w: lvW2 * 3 })).join('') + '</w:tr>';
    const r3 = '<w:tr>' + cont4 + cx.PARTS.map(([part]) => wCell(part === 'p4' ? '' : MX_FORM_LABEL[part], { ...C, ...SZ, bold: 1, span: 3, w: lvW2 * 3 })).join('') + '</w:tr>';
    const r4 = '<w:tr>' + cont4 + cx.PARTS.map(() => MX_LEVELS.map(([lv]) => wCell(MX_SHORT[lv], { ...C, ...SZ, bold: 1, w: lvW2 })).join('')).join('') + '</w:tr>';
    return r1 + r2 + r3 + r4;
  })();
  const specRowsX = cx.rows.map((r, i) => {
    const paras = [];
    for (const [lv] of MX_LEVELS) if (mxRowHasLevel(cx, i, lv)) paras.push(...mxSpecParasCV(r, lv));
    return '<w:tr>' + wCell(i + 1, { ...C, ...SZ, w: 340 })
      + topicCellX(r, i, 1000)
      + wCell(r.unit.trim() || '…', { ...SZ, w: 1200 })
      + wCellParas(paras.length ? paras : [{ t: '…' }], { ...SZ, w: 5400 })
      + cx.PARTS.map(([part]) => MX_LEVELS.map(([lv]) => wCell(mxShortCodes(cx, i, part, lv), { ...C, ...SZ, w: lvW2 })).join('')).join('') + '</w:tr>';
  }).join('');
  const specFootX = '<w:tr>' + labelCellX('Tổng số câu', 4, 340 + 1000 + 1200 + 5400) + footCellsX((part, lv) => cx.partLevel[part][lv] || '', lvW2) + '</w:tr>'
    + '<w:tr>' + labelCellX('Tổng số điểm', 4, 340 + 1000 + 1200 + 5400) + footCellsX((part, lv) => mxFmt(cx.partLevel[part][lv] * mxPerCmdPoints(cx, part)), lvW2) + '</w:tr>'
    + '<w:tr>' + labelCellX('Tỉ lệ %', 4, 340 + 1000 + 1200 + 5400) + footCellsX((part, lv) => totP > 0 ? Math.round(cx.partLevel[part][lv] * mxPerCmdPoints(cx, part) / totP * 100) : 0, lvW2) + '</w:tr>';
  const dist = mxTopicDistLine(cx);
  const notation = mxNotationLine(cx);
  const footLine = 'Tổng mức độ toàn đề: ' + MX_LEVELS.map(([lv, name]) => `${cx.levelLenh[lv]} lệnh ${name}`).join(' – ')
    + ' = ' + MX_LEVELS.map(([lv]) => mxFmt(cx.pct[lv]) + '%').join(' – ') + '.';
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>`
    + wP(mxDots(m.org).toUpperCase(), { bold: 1 })
    + wP(`MA TRẬN VÀ BẢN ĐẶC TẢ KIỂM TRA ${et} – MÔN ${subj}${gn ? ' ' + gn : ''}`, { bold: 1, sz: 30, align: 'center' })
    + wP('I. MA TRẬN', { bold: 1, sz: 26 })
    + mxIntroLines(m, cx).map((l) => wP(l, {})).join('')
    + wTable(wM, headRows('Mức độ đánh giá', true) + mxRowsX + mxFootX)
    + wP('Lưu ý: ' + mxDots(m.note), {})
    + (dist ? wP(dist, {}) : '')
    + (notation ? wP(notation, {}) : '')
    + wP(`II. BẢN ĐẶC TẢ ĐỀ KIỂM TRA ${et} – ${subj}${gn ? ' ' + gn : ''}`, { bold: 1, sz: 26 })
    + wTable(wS, specHeadX + specRowsX + specFootX)
    + wP(footLine, {})
    + `<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="370" w:right="570" w:bottom="370" w:left="570" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>`
    + '</w:body></w:document>';
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman" w:eastAsia="Times New Roman"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="60" w:line="276" w:lineRule="auto"/></w:pPr></w:style></w:styles>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  return zipBuffers([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels },
    { name: 'word/document.xml', data: doc },
    { name: 'word/styles.xml', data: styles },
    { name: 'word/_rels/document.xml.rels', data: docRels },
  ]);
}


// ===== Trộn đề (tab Trộn đề): từ 1 đề gốc sinh nhiều mã đề để IN GIẤY =====
// GV Đắk Lắk được yêu cầu trộn đề bằng SMAS Test nhưng phần mềm đó phức
// tạp; tab này làm cùng việc nhẹ hơn nhiều: chọn đề đã tải lên, chọn số
// mã, tải về một file zip gồm mỗi mã một file Word sạch (không đáp án,
// đúng thứ tự đã trộn) + 1 file bảng đáp án tổng hợp Câu × Mã để chấm.
// Trộn có hạt giống theo (id đề + mã) nên tải lại cùng thông số ra đúng
// bộ cũ. Phần I: đảo thứ tự câu + đảo phương án. Phần II: đảo câu + đảo
// ý a–d. Phần III: đảo thứ tự câu. Phần IV tự luận: giữ nguyên.
function shHash(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function shRnd(seed) { let a = seed >>> 0; return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function shPerm(n, rnd) { const a = Array.from({ length: n }, (_, i) => i); for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
const SH_LETTERS = ['A', 'B', 'C', 'D'];
function shImagesOf(q) { const list = []; if (q.image) list.push(q.image); if (Array.isArray(q.images)) list.push(...q.images); return list.filter((s) => typeof s === 'string' && s); }
function makeVariant(exam, code) {
  const rnd = shRnd(shHash(exam.id + '|' + code));
  const p1src = Array.isArray(exam.part1) ? exam.part1 : [];
  const part1 = shPerm(p1src.length, rnd).map((qi) => {
    const q = p1src[qi];
    const texts = SH_LETTERS.map((L) => (q.options || {})[L] ?? '');
    const perm = shPerm(4, rnd);
    const correctOld = Math.max(0, SH_LETTERS.indexOf(q.answer));
    return { question: q.question, options: perm.map((oi) => texts[oi]), answer: SH_LETTERS[perm.indexOf(correctOld)], images: shImagesOf(q) };
  });
  const p2src = Array.isArray(exam.part2) ? exam.part2 : [];
  const part2 = shPerm(p2src.length, rnd).map((qi) => {
    const q = p2src[qi];
    const items = Array.isArray(q.items) ? q.items : [];
    const perm = shPerm(items.length, rnd);
    return { question: q.question, items: perm.map((ii) => ({ text: items[ii].text, answer: items[ii].answer })), images: shImagesOf(q) };
  });
  const p3src = Array.isArray(exam.part3) ? exam.part3 : [];
  const part3 = shPerm(p3src.length, rnd).map((qi) => { const q = p3src[qi]; return { question: q.question, answer: q.answer, images: shImagesOf(q) }; });
  const part4 = (Array.isArray(exam.part4) ? exam.part4 : []).map((q) => ({ question: q.question, images: shImagesOf(q) }));
  return { code, part1, part2, part3, part4 };
}
// Bố cục phương án Phần I trong file đề trộn (anh Sinh yêu cầu 04/12/2026):
// 4 phương án vừa một dòng thì xếp cả 4 lên một dòng; không vừa thì 2
// phương án một dòng; 2 phương án một dòng vẫn tràn thì mỗi phương án một
// dòng như cũ. Ước lượng bề rộng theo số ký tự (Times New Roman 13pt, A4
// lề 1,5cm → một dòng dùng được ≈ 180mm, mỗi ký tự ≈ 2,15mm). Xếp bằng
// bảng không viền để các cột đứng thẳng hàng.
function shOptWidthMm(text) { return String(text ?? '').length * 2.15; }
function shOptionRows(options) {
  const texts = options.map((t, oi) => `${SH_LETTERS[oi]}. ${t}`);
  const widths = texts.map((t) => shOptWidthMm(t));
  const LINE = 178, GAP = 6;
  const total = widths.reduce((a, b) => a + b, 0) + GAP * (texts.length - 1);
  const cell = (t, w) => wCell(t, { sz: 26, w });
  if (texts.length === 4 && total <= LINE && widths.every((x) => x <= LINE / 4)) {
    const w = Math.floor(10206 / 4);
    return wTable([w, w, w, w], '<w:tr>' + texts.map((t) => cell(t, w)).join('') + '</w:tr>', { borders: 'none' });
  }
  if (texts.length === 4 && widths.every((x) => x <= LINE / 2 - GAP) && widths[0] + widths[1] + GAP <= LINE && widths[2] + widths[3] + GAP <= LINE) {
    const w = Math.floor(10206 / 2);
    return wTable([w, w], '<w:tr>' + cell(texts[0], w) + cell(texts[1], w) + '</w:tr><w:tr>' + cell(texts[2], w) + cell(texts[3], w) + '</w:tr>', { borders: 'none' });
  }
  return texts.map((t) => wP(t, { sz: 26 })).join('');
}
function imgDims(buf, contentType) {
  try {
    if (contentType.includes('png') && buf.length > 24) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (contentType.includes('gif') && buf.length > 10) return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    if (contentType.includes('jp')) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xFF) { i++; continue; }
        const marker = buf[i + 1];
        if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
  } catch { /* không đọc được kích thước thì dùng khung mặc định */ }
  return null;
}
async function resolveExamImage(exam, ref, imgStore) {
  const up = String(ref).match(/^\/img-upload\/[a-z0-9-]+\/([a-z0-9-]+\.(?:png|jpe?g|gif|webp))$/i);
  if (up) {
    const rec = imgStore && imgStore[exam.id] && imgStore[exam.id][up[1]];
    if (rec && rec.dataBase64) return { buf: Buffer.from(rec.dataBase64, 'base64'), contentType: rec.contentType || 'image/png' };
    return null;
  }
  if (String(ref).startsWith('/img/')) {
    const imgRoot = path.resolve(PUBLIC_DIR, 'img');
    const full = path.resolve(imgRoot, '.' + decodeURIComponent(String(ref).slice(4)));
    if (full.startsWith(imgRoot + path.sep) && fs.existsSync(full)) {
      const ext = path.extname(full).toLowerCase();
      const ct = ext === '.png' ? 'image/png' : ext === '.gif' ? 'image/gif' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      return { buf: fs.readFileSync(full), contentType: ct };
    }
  }
  return null;
}
const DOCX_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`;
async function buildExamDocx(exam, variant, imgStore) {
  const media = [], rels = [];
  let rid = 2;
  async function imgPara(ref) {
    const got = await resolveExamImage(exam, ref, imgStore);
    if (!got) return '';
    const ext = got.contentType.includes('png') ? 'png' : got.contentType.includes('gif') ? 'gif' : got.contentType.includes('webp') ? 'webp' : 'jpg';
    const name = `image${media.length + 1}.${ext}`;
    media.push({ name, data: got.buf });
    const id = 'rId' + (rid++);
    rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${name}"/>`);
    const dims = imgDims(got.buf, got.contentType);
    let cx = 1980000, cy = 1485000;
    if (dims && dims.w > 0 && dims.h > 0) { const sc = Math.min(1, cx / (dims.w * 9525)); cx = Math.round(dims.w * 9525 * sc); cy = Math.round(dims.h * 9525 * sc); }
    const n = media.length;
    return `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="${name}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${n}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  }
  const head = exam.header || {};
  const soLine = head.so ? String(head.so).toUpperCase() : 'SỞ GD&ĐT ..............................';
  const schoolLine = head.school ? String(head.school).toUpperCase() : 'TRƯỜNG ..............................';
  let body = '';
  body += wTable([4700, 5166], '<w:tr>' + wCell(soLine + '\n' + schoolLine, { w: 4700, sz: 26 }) + wCell('MÃ ĐỀ: ' + variant.code, { bold: 1, sz: 30, align: 'center', w: 5166 }) + '</w:tr>', { borders: 'none' });
  body += wP(String(exam.title || 'ĐỀ KIỂM TRA').replace(/\s*[–—-]\s*Mã đề\s*\d+\s*$/i, ''), { bold: 1, sz: 32, align: 'center' });
  body += wP([exam.subject ? 'Môn: ' + exam.subject : '', exam.grade || '', exam.durationMinutes ? 'Thời gian làm bài: ' + exam.durationMinutes + ' phút' : ''].filter(Boolean).join('   •   '), { align: 'center', sz: 26 });
  if (variant.part1.length) {
    body += wP('PHẦN I. TRẮC NGHIỆM NHIỀU LỰA CHỌN', { bold: 1, sz: 28 });
    for (let i = 0; i < variant.part1.length; i++) {
      const q = variant.part1[i];
      body += wP(`Câu ${i + 1}. ${q.question}`, { sz: 26 });
      for (const im of q.images) body += await imgPara(im);
      body += shOptionRows(q.options);
    }
  }
  if (variant.part2.length) {
    body += wP('PHẦN II. TRẮC NGHIỆM ĐÚNG – SAI', { bold: 1, sz: 28 });
    for (let i = 0; i < variant.part2.length; i++) {
      const q = variant.part2[i];
      body += wP(`Câu ${i + 1}. ${q.question}`, { sz: 26 });
      for (const im of q.images) body += await imgPara(im);
      q.items.forEach((it, ii) => { body += wP(`${'abcd'[ii]}) ${it.text}`, { sz: 26 }); });
    }
  }
  if (variant.part3.length) {
    body += wP('PHẦN III. TRẢ LỜI NGẮN', { bold: 1, sz: 28 });
    for (let i = 0; i < variant.part3.length; i++) {
      const q = variant.part3[i];
      body += wP(`Câu ${i + 1}. ${q.question}`, { sz: 26 });
      for (const im of q.images) body += await imgPara(im);
    }
  }
  if (variant.part4.length) {
    body += wP('PHẦN IV. TỰ LUẬN', { bold: 1, sz: 28 });
    for (let i = 0; i < variant.part4.length; i++) {
      const q = variant.part4[i];
      body += wP(`Câu ${i + 1}. ${q.question}`, { sz: 26 });
      for (const im of q.images) body += await imgPara(im);
    }
  }
  body += wP('— HẾT —', { align: 'center', sz: 26 });
  const sectPr = `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="850" w:right="850" w:bottom="850" w:left="850" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}${sectPr}</w:body></w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/><Default Extension="webp" ContentType="image/webp"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`;
  const pkgRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${rels.join('')}</Relationships>`;
  return zipBuffers([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: pkgRels },
    { name: 'word/document.xml', data: doc },
    { name: 'word/styles.xml', data: DOCX_STYLES },
    { name: 'word/_rels/document.xml.rels', data: docRels },
    ...media.map((mm) => ({ name: 'word/media/' + mm.name, data: mm.data })),
  ]);
}
function buildKeyDocx(exam, variants) {
  const codes = variants.map((v) => v.code);
  const firstW = 900;
  const colW = Math.max(700, Math.floor((15480 - firstW) / Math.max(1, codes.length)));
  const widths = [firstW, ...codes.map(() => colW)];
  const C = { align: 'center' };
  let rows = '<w:tr>' + wCell('Câu', { bold: 1, ...C, w: firstW }) + codes.map((c) => wCell('Mã ' + c, { bold: 1, ...C, w: colW })).join('') + '</w:tr>';
  const section = (label) => '<w:tr>' + wCell(label, { bold: 1, shade: 'EDEDED', span: codes.length + 1, w: firstW }) + '</w:tr>';
  const maxP1 = Math.max(0, ...variants.map((v) => v.part1.length));
  if (maxP1) {
    rows += section('PHẦN I');
    for (let i = 0; i < maxP1; i++) rows += '<w:tr>' + wCell(String(i + 1), { ...C, w: firstW }) + variants.map((v) => wCell(v.part1[i] ? v.part1[i].answer : '', { ...C, w: colW })).join('') + '</w:tr>';
  }
  const maxP2 = Math.max(0, ...variants.map((v) => v.part2.length));
  if (maxP2) {
    rows += section('PHẦN II');
    for (let i = 0; i < maxP2; i++) rows += '<w:tr>' + wCell(String(i + 1), { ...C, w: firstW }) + variants.map((v) => wCell(v.part2[i] ? v.part2[i].items.map((it) => it.answer).join(' ') : '', { ...C, w: colW })).join('') + '</w:tr>';
  }
  const maxP3 = Math.max(0, ...variants.map((v) => v.part3.length));
  if (maxP3) {
    rows += section('PHẦN III');
    for (let i = 0; i < maxP3; i++) rows += '<w:tr>' + wCell(String(i + 1), { ...C, w: firstW }) + variants.map((v) => wCell(v.part3[i] ? String(v.part3[i].answer) : '', { ...C, w: colW })).join('') + '</w:tr>';
  }
  let body = '';
  body += wP('BẢNG ĐÁP ÁN', { bold: 1, sz: 32, align: 'center' });
  body += wP(String(exam.title || '').replace(/\s*[–—-]\s*Mã đề\s*\d+\s*$/i, ''), { bold: 1, sz: 26, align: 'center' });
  body += wP([exam.subject ? 'Môn: ' + exam.subject : '', exam.grade || ''].filter(Boolean).join('   •   '), { align: 'center', sz: 26 });
  body += wTable(widths, rows);
  if (variants.some((v) => v.part4.length)) body += wP('Phần IV (tự luận): giáo viên tự chấm theo đáp án và thang điểm của đề gốc.', { sz: 26 });
  const sectPr = `<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="680" w:right="680" w:bottom="680" w:left="680" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}${sectPr}</w:body></w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`;
  const pkgRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  return zipBuffers([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: pkgRels },
    { name: 'word/document.xml', data: doc },
    { name: 'word/styles.xml', data: DOCX_STYLES },
    { name: 'word/_rels/document.xml.rels', data: docRels },
  ]);
}

// Phiếu soi đáp án theo mẫu SMAS/McMix (giáo viên nộp cho chuyên môn;
// mẫu do anh Sinh gửi 04/12/2026): trang A4 dọc; đầu trang hai ô không
// viền — trái là Sở/Trường/(Không kể thời gian phát đề) lấy từ header của
// đề gốc, phải là "ĐÁP ÁN / MÔN <MÔN không dấu> <lớp> – Khối lớp <lớp> /
// Thời gian làm bài : N phút"; tiếp theo hai dòng đậm "Phần đáp án câu
// trắc nghiệm:" và "Tổng câu trắc nghiệm: N." (N = tổng câu Phần I+II+III);
// bảng đáp án mọi ô đều đậm và canh giữa: cột đầu để trống, mỗi cột một mã
// đề, đánh số lại từ 1 trong từng phần — Phần I ghi chữ cái đáp án, Phần
// II ghi "A-Đ, B-Đ, C-S, D-S." theo thứ tự ý ĐÃ TRỘN của từng mã, Phần
// III ghi số với dấu phẩy thập phân (32,4).
function smasStripAccents(s) {
  return String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
}
function buildSmasKeyDocx(exam, variants) {
  const codes = variants.map((v) => v.code);
  const head = exam.header || {};
  const soLine = head.so ? String(head.so).toUpperCase() : 'SỞ GD&ĐT ..............................';
  const schoolLine = head.school ? String(head.school).toUpperCase() : 'TRƯỜNG ..............................';
  const noteLine = head.note ? String(head.note) : '(Không kể thời gian phát đề)';
  const gradeNum = (String(exam.grade || '').match(/\d+/) || [''])[0];
  const subjLine = ('MÔN ' + smasStripAccents(exam.subject || '').toUpperCase() + (gradeNum ? ' ' + gradeNum : '')).trim();
  const C = { align: 'center' };
  const cellParas = (paras, w) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>${paras}</w:tc>`;
  let body = '';
  body += wTable([5330, 4590],
    '<w:tr>'
    + cellParas(wP(soLine, { bold: 1, sz: 26, ...C }) + wP(schoolLine, { bold: 1, sz: 26, ...C }) + wP(noteLine, { sz: 26, ...C }), 5330)
    + cellParas(wP('ĐÁP ÁN', { bold: 1, sz: 26, ...C }) + wP(subjLine + (gradeNum ? ' – Khối lớp ' + gradeNum : ''), { bold: 1, sz: 26, ...C }) + (exam.durationMinutes ? wP('Thời gian làm bài : ' + exam.durationMinutes + ' phút', { bold: 1, sz: 26, ...C }) : ''), 4590)
    + '</w:tr>', { borders: 'none' });
  const v0 = variants[0] || { part1: [], part2: [], part3: [] };
  const total = v0.part1.length + v0.part2.length + v0.part3.length;
  body += wP('Phần đáp án câu trắc nghiệm: ', { bold: 1, sz: 26 });
  body += wP('Tổng câu trắc nghiệm: ' + total + '.', { bold: 1, sz: 26 });
  const firstW = 1100;
  const colW = Math.max(900, Math.floor((9900 - firstW) / Math.max(1, codes.length)));
  const widths = [firstW, ...codes.map(() => colW)];
  const BC = { bold: 1, ...C };
  let rows = '<w:tr>' + wCell('', { ...BC, w: firstW }) + codes.map((c) => wCell(String(c), { ...BC, w: colW })).join('') + '</w:tr>';
  const maxP1 = Math.max(0, ...variants.map((v) => v.part1.length));
  for (let i = 0; i < maxP1; i++) rows += '<w:tr>' + wCell(String(i + 1), { ...BC, w: firstW }) + variants.map((v) => wCell(v.part1[i] ? v.part1[i].answer : '', { ...BC, w: colW })).join('') + '</w:tr>';
  const maxP2 = Math.max(0, ...variants.map((v) => v.part2.length));
  for (let i = 0; i < maxP2; i++) rows += '<w:tr>' + wCell(String(i + 1), { ...BC, w: firstW }) + variants.map((v) => wCell(v.part2[i] ? v.part2[i].items.map((it, j) => SH_LETTERS[j] + '-' + it.answer).join(', ') + '.' : '', { ...BC, w: colW })).join('') + '</w:tr>';
  const maxP3 = Math.max(0, ...variants.map((v) => v.part3.length));
  for (let i = 0; i < maxP3; i++) rows += '<w:tr>' + wCell(String(i + 1), { ...BC, w: firstW }) + variants.map((v) => wCell(v.part3[i] ? String(v.part3[i].answer).replace('.', ',') : '', { ...BC, w: colW })).join('') + '</w:tr>';
  body += wTable(widths, rows);
  const sectPr = `<w:sectPr><w:pgSz w:w="11907" w:h="16840" w:orient="portrait"/><w:pgMar w:top="737" w:right="851" w:bottom="737" w:left="1134" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}${sectPr}</w:body></w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`;
  const pkgRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  return zipBuffers([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: pkgRels },
    { name: 'word/document.xml', data: doc },
    { name: 'word/styles.xml', data: DOCX_STYLES },
    { name: 'word/_rels/document.xml.rels', data: docRels },
  ]);
}

// ===== File đáp án TNMaker (.xlsx) theo đúng file mẫu của anh Sinh =====
// Anh gửi file mẫu TNMaker-2025 và dặn lấy mẫu của anh làm chuẩn (05/12/2026):
// nhân bản NGUYÊN khung file mẫu tnmaker-template.xlsx (mọi phần trong gói
// zip giữ nguyên, kể cả styles và workbook), chỉ thay sharedStrings và hai
// sheet bằng ma trận đáp án mới. Ma trận: hàng 1 là "Câu\Mã Đề" + các mã đề;
// sau đó Phần I (đánh số lại từ 1, đáp án A/B/C/D), Phần II (đánh số lại từ
// 1, đáp án là chuỗi Đ/S liền nhau theo thứ tự ý đã trộn), Phần III (đánh số
// lại từ 1, đáp án nguyên văn). MỌI giá trị đều là CHỮ (shared strings) như
// file mẫu — không để dạng số, không dấu nháy đơn. Sheet1 và Sheet2 ghi
// giống hệt nhau như file mẫu.
let tnmTemplateCache = null;
function tnmTemplateEntries() {
  if (tnmTemplateCache) return tnmTemplateCache;
  const buf = fs.readFileSync(path.join(ROOT, 'tnmaker-template.xlsx'));
  tnmTemplateCache = [...docxEntries(buf, false).entries()].map(([name, data]) => ({ name, data }));
  return tnmTemplateCache;
}
function tnmColName(idx) { // 0 -> A, 1 -> B, ... (cột Câu + tối đa 24 mã đề)
  let s = ''; let n = idx;
  do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0);
  return s;
}
function buildTnmakerXlsx(exam, variants) {
  const rows = [];
  rows.push(['Câu\\Mã Đề', ...variants.map((v) => String(v.code))]);
  (exam.part1 || []).forEach((q, i) => rows.push([String(i + 1), ...variants.map((v) => v.part1[i].answer)]));
  (exam.part2 || []).forEach((q, i) => rows.push([String(i + 1), ...variants.map((v) => v.part2[i].items.map((it) => it.answer).join(''))]));
  (exam.part3 || []).forEach((q, i) => rows.push([String(i + 1), ...variants.map((v) => String(v.part3[i].answer))]));
  const sIdx = new Map(); const sList = [];
  const sId = (s) => { if (!sIdx.has(s)) { sIdx.set(s, sList.length); sList.push(s); } return sIdx.get(s); };
  rows.forEach((r) => r.forEach(sId));
  const totalCells = rows.reduce((a, r) => a + r.length, 0);
  const sst = `<?xml version="1.0" encoding="UTF-8"?>\n<sst count="${totalCells * 2}" uniqueCount="${sList.length}" xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    sList.map((s) => `<si><t>${xesc(s)}</t></si>`).join('') + '</sst>';
  const sheetXml = (tabSelected) => `<?xml version="1.0" encoding="UTF-8"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1"/><sheetViews><sheetView workbookViewId="0"${tabSelected ? ' tabSelected="true"' : ''}/></sheetViews><sheetFormatPr defaultRowHeight="15.0"/><sheetData>` +
    rows.map((r, ri) => `<row r="${ri + 1}">` + r.map((v, ci) => `<c r="${tnmColName(ci)}${ri + 1}" t="s"><v>${sId(v)}</v></c>`).join('') + '</row>').join('') +
    '</sheetData></worksheet>';
  const out = tnmTemplateEntries().map((e) => ({ name: e.name, data: e.data }));
  const put = (name, text) => { const t = out.find((e) => e.name === name); const b = Buffer.from(text, 'utf8'); if (t) t.data = b; else out.push({ name, data: b }); };
  put('xl/sharedStrings.xml', sst);
  put('xl/worksheets/sheet1.xml', sheetXml(true));
  put('xl/worksheets/sheet2.xml', sheetXml(false));
  return zipBuffers(out);
}

// Trang thông báo đơn giản cho trang in (đề không tồn tại / đề đang đóng)
function renderPrintNotice(title, msg) {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<style>
  body { font-family: "Times New Roman", Times, serif; font-size: 14pt; color: #000; margin: 48px auto; max-width: 640px; padding: 0 16px; text-align: center; }
</style>
</head>
<body>
<h1>${esc(title)}</h1>
<p>${esc(msg)}</p>
</body>
</html>`;
}

// ---------- Handler (dùng chung cho server thường và serverless) ----------
const handler = async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    await ensureReady();
    // ===== Trang =====
    if (req.method === 'GET' && p === '/') return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
    if (req.method === 'GET' && p === '/admin') return serveFile(res, path.join(PUBLIC_DIR, 'admin.html'));
    if (req.method === 'GET' && p === '/register') return serveFile(res, path.join(PUBLIC_DIR, 'register.html'));
    if (req.method === 'GET' && p === '/de-cua-em') return serveFile(res, path.join(PUBLIC_DIR, 'student.html'));
    // Tab tiếng Anh cho bé (27/12/2026): thẻ hình cắt từ tờ báo bài,
    // bấm loa đọc chuẩn bằng giọng máy, kèm luyện nghe chọn hình.
    if (req.method === 'GET' && p === '/tieng-anh') return serveFile(res, path.join(PUBLIC_DIR, 'tieng-anh.html'));
    const thiMatch = p.match(/^\/thi\/([a-z0-9-]+)$/i);
    if (req.method === 'GET' && thiMatch) return serveFile(res, path.join(PUBLIC_DIR, 'exam.html'));
    // Trang XEM TRƯỚC riêng cho giáo viên (tách khỏi trang làm bài của học
    // sinh từ 04/12/2026): chỉ xem, hiện sẵn đáp án đúng toàn đề, không có
    // ô nào tích chọn được. Dữ liệu đáp án lấy qua endpoint /content (chỉ
    // chủ đề/quản trị) ngay trên trang này.
    const xemTruocMatch = p.match(/^\/xem-truoc\/([a-z0-9-]+)$/i);
    if (req.method === 'GET' && xemTruocMatch) return serveFile(res, path.join(PUBLIC_DIR, 'preview.html'));
    // Trang in đề giấy cho học sinh tải về in / làm lại (chỉ câu hỏi, không
    // đáp án — xem renderPrintExam). Đề không tồn tại -> 404; đề đang tắt
    // (active === false) -> HTTP 200 kèm trang thông báo "Đề đang đóng" để
    // học sinh theo đường dẫn vẫn đọc được lý do, không thấy nội dung đề.
    // Trang in ma trận & đặc tả: chỉ chủ ma trận đã đăng nhập mở được.
    const printMxMatch = p.match(/^\/print-matrix\/([a-z0-9-]+)$/i);
    if (req.method === 'GET' && printMxMatch) {
      const session = sessionUser(req);
      if (!session) return send(res, 401, renderPrintNotice('Cần đăng nhập', 'Hãy đăng nhập trang quản lý rồi mở lại trang in này.'), 'text/html; charset=utf-8');
      const users = await loadUsers();
      let meMx = null;
      if (session.uid === 'admin') meMx = SUPER_ADMIN;
      else { const f = users.find((u) => u.id === session.uid); if (f && f.active !== false) meMx = f; }
      if (!meMx) return send(res, 401, renderPrintNotice('Cần đăng nhập', 'Phiên đăng nhập đã hết hoặc tài khoản bị khoá.'), 'text/html; charset=utf-8');
      const m = (await loadMatrices()).find((x) => x.id === printMxMatch[1]);
      if (!m || m.ownerId !== meMx.id) return send(res, 404, renderPrintNotice('Không tìm thấy ma trận', 'Ma trận này không tồn tại hoặc không thuộc tài khoản của bạn.'), 'text/html; charset=utf-8');
      return send(res, 200, renderPrintMatrix(m), 'text/html; charset=utf-8');
    }
    const printMatch = p.match(/^\/print\/([a-z0-9-]+)$/i);
    if (req.method === 'GET' && printMatch) {
      const exam = (await loadExamsActivated()).find((e) => e.id === printMatch[1]);
      if (!exam) return send(res, 404, renderPrintNotice('Không tìm thấy đề', 'Đề này không tồn tại hoặc đã bị xoá.'), 'text/html; charset=utf-8');
      if (exam.active === false) return send(res, 200, renderPrintNotice('Đề đang đóng', exam.openAt ? `Đề này sẽ mở lúc ${new Date(exam.openAt).toLocaleString('vi-VN')}. Em quay lại sau giờ đó nhé.` : 'Đề này hiện đang đóng nên chưa tải về được. Em quay lại sau khi giáo viên mở đề nhé.'), 'text/html; charset=utf-8');
      return send(res, 200, renderPrintExam(exam), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && ['/style.css', '/home.js', '/exam.js', '/preview.js', '/admin.js', '/register.js', '/favicon.ico', '/favicon.svg', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/site.webmanifest', '/admin.webmanifest', '/robots.txt', '/sitemap.xml'].includes(p))
      return serveFile(res, path.join(PUBLIC_DIR, p.slice(1)));
    // Hình minh họa của câu hỏi (public/img/...): chỉ phục vụ file nằm trong
    // thư mục img, chặn mọi đường dẫn leo ra ngoài (../)
    if (req.method === 'GET' && p.startsWith('/img/')) {
      const imgRoot = path.resolve(PUBLIC_DIR, 'img');
      const full = path.resolve(imgRoot, '.' + decodeURIComponent(p.slice(4)));
      if (!full.startsWith(imgRoot + path.sep)) return send(res, 404, 'Không tìm thấy trang', 'text/plain; charset=utf-8');
      return serveFile(res, full);
    }
    // Hình trích từ file Word khi tải đề: lưu trong kho dữ liệu (không phải
    // file tĩnh) và phục vụ tại /img-upload/<examId>/<tên file>. Cả examId
    // lẫn tên file đều bị giới hạn theo mẫu sinh tự động (chữ thường, số,
    // dấu - và đúng đuôi hình) nên không thể leo thư mục; việc tra cứu là
    // tra theo khóa trong kho, không qua đường dẫn file.
    const upImgMatch = p.match(/^\/img-upload\/([a-z0-9][a-z0-9-]{1,60})\/([a-z0-9][a-z0-9-]*\.(?:png|jpe?g|gif|webp))$/);
    if (req.method === 'GET' && upImgMatch) {
      // Chỉ đọc bucket của đúng đề này (loadExamImagesFor) — trước đây
      // mỗi ảnh tải toàn bộ kho hình từ Redis, là nguyên nhân ngốn băng
      // thông làm treo kho ngày 07/12/2026.
      const bucket = await loadExamImagesFor(upImgMatch[1]);
      const rec = bucket && bucket[upImgMatch[2]];
      if (!rec) return send(res, 404, 'Không tìm thấy hình', 'text/plain; charset=utf-8');
      const imgBuf = Buffer.from(rec.dataBase64 || '', 'base64');
      res.writeHead(200, {
        'Content-Type': rec.contentType || 'application/octet-stream',
        'Content-Length': imgBuf.length,
        'Cache-Control': 'public, max-age=86400',
      });
      return res.end(imgBuf);
    }
    // File Word mẫu để giáo viên tải về soạn đề
    if (req.method === 'GET' && p === '/mau-de-thi.docx') {
      const f = path.join(ROOT, 'mau-de-thi.docx');
      if (!fs.existsSync(f)) return send(res, 404, 'Chưa có file Word mẫu', 'text/plain; charset=utf-8');
      const buf = fs.readFileSync(f);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Disposition': 'attachment; filename="mau-de-thi.docx"',
        'Content-Length': buf.length,
      });
      return res.end(buf);
    }

    // ===== API học sinh =====
    // Từ 30/11/2026 theo yêu cầu của quản trị: học sinh CHỈ vào đề bằng link
    // riêng /thi/<id> do giáo viên gửi — trang chủ không hiển thị danh sách
    // đề nữa và endpoint này không trả dữ liệu đề nào (giữ route, trả mảng
    // rỗng, để bản sao trang chủ cũ còn lưu trên máy người dùng không lỗi).
    // ===== Tab tiếng Anh cho bé: đọc/lưu unit tự thêm =====
    if (req.method === 'GET' && p === '/api/tieng-anh') {
      return send(res, 200, { units: await loadTiengAnh() });
    }
    if (req.method === 'POST' && p === '/api/tieng-anh/extract') {
      const body = await readBody(req, 12 * 1024 * 1024);
      if (!body || body.password !== ADMIN_PASSWORD) return send(res, 401, { error: 'Sai mật khẩu quản trị' });
      const img = String(body.image || '');
      if (!img || img.length > 10 * 1024 * 1024) return send(res, 400, { error: 'Ảnh không hợp lệ hoặc quá lớn' });
      try { return send(res, 200, await tiengAnhExtract(img, body.mime)); }
      catch (e) { return send(res, 502, { error: e.message }); }
    }
    if (req.method === 'POST' && p === '/api/tieng-anh/save') {
      const body = await readBody(req, 12 * 1024 * 1024);
      if (!body || body.password !== ADMIN_PASSWORD) return send(res, 401, { error: 'Sai mật khẩu quản trị' });
      const cards = (Array.isArray(body.cards) ? body.cards : []).slice(0, 40)
        .filter((c) => c && c.word && typeof c.img === 'string' && c.img.startsWith('data:image/') && c.img.length < 400000)
        .map((c) => ({ word: String(c.word).slice(0, 60), phonetic: String(c.phonetic || '').slice(0, 60), vi: String(c.vi || '').slice(0, 120), img: c.img }));
      if (!cards.length) return send(res, 400, { error: 'Chưa có thẻ nào để lưu' });
      const units = await loadTiengAnh();
      const unit = { id: 'u-' + Date.now().toString(36), title: String(body.title || 'Bài mới').slice(0, 80), createdAt: new Date().toISOString(), cards };
      units.push(unit);
      await saveTiengAnh(units);
      return send(res, 200, { ok: true, unit: { id: unit.id, title: unit.title, count: cards.length } });
    }
    if (req.method === 'POST' && p === '/api/tieng-anh/delete') {
      const body = await readBody(req);
      if (!body || body.password !== ADMIN_PASSWORD) return send(res, 401, { error: 'Sai mật khẩu quản trị' });
      const units = (await loadTiengAnh()).filter((u) => u.id !== body.unitId);
      await saveTiengAnh(units);
      return send(res, 200, { ok: true, units: units.length });
    }
    if (req.method === 'GET' && p === '/api/exams') {
      return send(res, 200, []);
    }
    const getExamMatch = p.match(/^\/api\/exams\/([a-z0-9-]+)$/i);
    if (req.method === 'GET' && getExamMatch) {
      let exam = (await loadExamsActivated()).find((e) => e.id === getExamMatch[1]);
      if (!exam) exam = (await loadExamsActivatedFresh()).find((e) => e.id === getExamMatch[1]);
      if (!exam) return send(res, 404, { error: 'Không tìm thấy đề' });
      // Xem trước của giáo viên: chủ đề hoặc quản trị (đang đăng nhập trang
      // quản lý) mở /thi/<id>?preview=1 thì xem được cả khi đề đang tắt.
      // Bản đề trả về gắn cờ preview để trang thi chạy ở chế độ xem trước:
      // nộp thử KHÔNG gọi nộp bài thật, không phát sinh bài nộp nào.
      let preview = false;
      if (exam.active === false || url.searchParams.get('preview') === '1') {
        const s = sessionUser(req);
        if (s && ownerOf(exam) === s.uid) preview = true;
      }
      // Đề chưa mở (có lịch mở): trả thêm tên đề + cờ bắt buộc mã học
      // sinh (18/12/2026, giáo viên chốt) để trang thi hiện đúng tên đề,
      // giờ mở và ô mã cho học sinh nhập thử mã trước giờ mở. Chỉ metadata
      // tối thiểu này được lộ — không câu hỏi, không đáp án; nút bắt đầu
      // vẫn khóa phía trang và /api/submit vẫn chặn đề chưa mở như cũ.
      if (exam.active === false && !preview) return send(res, 403, {
        error: 'Đề đang tắt, chưa mở cho học sinh',
        ...(exam.openAt ? {
          openAt: exam.openAt,
          title: exam.title || '',
          subject: exam.subject || '',
          durationMinutes: exam.durationMinutes || null,
          requireCode: !!exam.requireCode,
        } : {}),
      });
      const pub = publicExam(exam, await teacherInfoFor(exam));
      if (preview) pub.preview = true;
      return send(res, 200, pub);
    }
    if (req.method === 'POST' && p === '/api/presence') {
      // Nhịp tim "đang thi" từ trang thi. Chỉ ghi nhận khi đề tồn tại và
      // đang mở; còn lại trả ok lặng lẽ để trang thi không phải xử lí lỗi.
      const body = await readBody(req, 4096);
      const examId = String(body.examId || '');
      const sid = String(body.sid || '');
      if (/^[a-z0-9-]{1,80}$/.test(examId) && /^[a-z0-9]{8,40}$/.test(sid)) {
        const exam = (await loadExamsActivated()).find((e) => e.id === examId);
        if (exam && (exam.active !== false || inCloseGrace(exam))) {
          // Điểm danh trực tiếp (15/12/2026): nhịp kèm họ tên + lớp.
          // Đề bật mã học sinh thì họ tên/lớp lấy từ mã do chính giáo
          // viên sở hữu đề cấp (chống giả danh), bỏ qua tên tự gõ.
          let info = {
            name: String(body.name || '').trim(),
            className: String(body.className || '').trim(),
            code: '',
          };
          if (exam.requireCode) {
            const code = String(body.studentCode || '').trim();
            const rec = /^[A-Za-z0-9]{6,12}$/.test(code) ? (await loadStudentCodes())[code] : null;
            if (rec && rec.ownerId === ownerOf(exam)) {
              const sid2 = String(body.sessionId || '').trim();
              if (/^[A-Za-z0-9-]{8,64}$/.test(sid2) && rec.sessionId && rec.sessionId !== sid2)
                return send(res, 200, { ok: false, kicked: true });
              info = { name: rec.name, className: rec.className, code };
            } else info = { name: '', className: '', code: '' };
          }
          await presenceBeat(examId, sid, info).catch(() => {});
        }
      }
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/submit') {
      // Giới hạn body nâng lên 16 MB vì bài tự luận Phần IV có thể kèm ảnh
      // chụp bài làm dạng base64 (trang thi đã nén ảnh trước khi gửi)
      const body = await readBody(req, 16 * 1024 * 1024);
      let exam = (await loadExamsActivated()).find((e) => e.id === body.examId);
      if (!exam) exam = (await loadExamsActivatedFresh()).find((e) => e.id === body.examId);
      if (!exam) return send(res, 404, { error: 'Không tìm thấy đề' });
      // Đề đã tắt (theo lịch hay tắt tay) mà học sinh vào làm trước giờ
      // tắt thì vẫn nộp được trong khoảng ân hạn; quá ân hạn thì chặn.
      if (exam.active === false && !inCloseGrace(exam)) return send(res, 403, { error: 'Đề đang tắt' });
      // Đề bật mã học sinh: họ tên + lớp lấy từ mã (chống nhập hộ), bỏ qua
      // họ tên học sinh tự gõ gửi kèm.
      if (exam.requireCode) {
        const code = String(body.studentCode || '').trim();
        const rec = /^[A-Za-z0-9]{6,12}$/.test(code) ? (await loadStudentCodes())[code] : null;
        // Mã phải do CHÍNH giáo viên sở hữu đề cấp mới dùng được cho đề
        // đó — mã của giáo viên khác không dùng chéo được.
        if (!rec || rec.ownerId !== ownerOf(exam)) return send(res, 400, { error: 'Mã học sinh không đúng — em kiểm tra lại mã giáo viên đã cấp' });
        const sid3 = String(body.sessionId || '').trim();
        if (/^[A-Za-z0-9-]{8,64}$/.test(sid3) && rec.sessionId && rec.sessionId !== sid3)
          return send(res, 403, { error: 'Mã của em đang đăng nhập ở một máy khác nên bài trên máy này không nộp được nữa. Em hãy báo giáo viên nếu em không đăng nhập ở máy nào khác.', kicked: true });
        body.name = rec.name;
        body.className = rec.className;
      }
      const name = String(body.name || '').trim();
      let className = String(body.className || '').trim();
      if (!name || !className) return send(res, 400, { error: 'Thiếu họ tên hoặc lớp' });
      // Đề có phân lớp sẵn: lớp gửi lên phải thuộc danh sách giáo viên
      // đã phân cho đề, và lưu theo đúng tên chuẩn trong danh sách —
      // thống kê theo lớp không bị tách nhóm vì khác cách ghi.
      if (!exam.requireCode) {
        const assigned = classListOf(exam);
        if (assigned.length) {
          const hit = assigned.find((c) => c.toLowerCase() === className.toLowerCase());
          if (!hit) return send(res, 400, { error: 'Lớp em chọn không nằm trong danh sách lớp của đề này — em chọn lại lớp trong danh sách nhé' });
          className = hit;
        }
      }
      const answers = body.answers || {};
      const graded = gradeExam(exam, answers);
      // Phần IV tự luận: chỉ nhận bài làm đã làm sạch — mỗi câu gồm đoạn chữ
      // (tối đa 20.000 ký tự) và tối đa 4 ảnh data URL jpeg/png/webp, mỗi
      // ảnh tối đa ~900 KB ký tự base64. Dữ liệu lạ bị loại bỏ.
      const hasPart4 = Array.isArray(exam.part4) && exam.part4.length > 0;
      const storedAnswers = { ...answers };
      if (hasPart4) {
        const raw4 = Array.isArray(answers.part4) ? answers.part4 : [];
        storedAnswers.part4 = exam.part4.map((q, i) => {
          const e = raw4[i] || {};
          const text = typeof e.text === 'string' ? e.text.slice(0, 20000) : '';
          const images = [];
          if (Array.isArray(e.images)) {
            for (const im of e.images.slice(0, 4)) {
              if (typeof im === 'string' && im.length <= 900000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(im)) images.push(im);
            }
          }
          return { text, images };
        });
      } else {
        delete storedAnswers.part4;
      }
      // Số lần học sinh rời khỏi tab thi (trang thi tự đếm và gửi kèm; kẹp về số
      // nguyên >= 0, thiếu/không hợp lệ thì coi như 0)
      const violRaw = parseInt(body.violations, 10);
      const violations = Number.isFinite(violRaw) && violRaw > 0 ? violRaw : 0;
      // Thời gian làm bài do trang thi gửi kèm (giây, tự tính từ deadline);
      // kẹp trong [0, thời lượng đề], thiếu/không hợp lệ (trang thi bản cũ)
      // thì để null — trang quản lý hiện dấu — cho các bài như vậy.
      const durRaw = parseInt(body.durationSec, 10);
      const durationSec = Number.isFinite(durRaw) && durRaw >= 0 ? Math.min(durRaw, exam.durationMinutes * 60) : null;
      // Số lần trang thi nhắc "để yên bài làm 5 phút" trong lượt thi này
      // (bạn chốt 13/12/2026: lưu về kết quả để gắn cờ cảnh báo cạnh tên
      // học sinh). Kẹp [0, 100]; bài nộp từ trang thi bản cũ không có
      // trường này thì coi như 0.
      const idleRaw = parseInt(body.idleWarns, 10);
      const idleWarns = Number.isFinite(idleRaw) && idleRaw > 0 ? Math.min(idleRaw, 100) : 0;
      // Giờ để yên bài từng lần (bạn chốt 19/12/2026): trang thi gửi kèm
      // mốc bắt đầu để yên và mốc bị nhắc, chỉ giữ mốc giờ hợp lệ.
      const idleWarnTimes = (Array.isArray(body.idleWarnTimes) ? body.idleWarnTimes : [])
        .slice(0, 100)
        .map((t) => ({
          from: t && !Number.isNaN(Date.parse(t.from)) ? new Date(t.from).toISOString() : null,
          at: t && !Number.isNaN(Date.parse(t.at)) ? new Date(t.at).toISOString() : null,
        }))
        .filter((t) => t.from && t.at);
      const sub = {
        id: crypto.randomUUID(), examId: exam.id, examTitle: exam.title, code: exam.code,
        name, className, answers: storedAnswers, violations, durationSec, idleWarns, idleWarnTimes,
        scorePart1: graded.scorePart1, scorePart2: graded.scorePart2, scorePart3: graded.scorePart3,
        total: graded.total, submittedAt: new Date().toISOString(),
        // Đề có Phần IV: điểm tự luận khởi đầu là null (chưa chấm); giáo viên
        // chấm sau ở trang quản lý, điểm tổng cuối = total + essayScore.
        // Nếu đề bật chấm tự động: kèm gradeToken (mã bí mật ngẫu nhiên) để
        // trang thi gọi endpoint chấm AI ngay sau khi nộp — chỉ học sinh
        // vừa nộp mới có mã này, người ngoài không gọi chấm hộ được.
        ...(hasPart4 ? { essayScore: null } : {}),
        ...(hasPart4 && essayAutoEnabled(exam) && GEMINI_API_KEY ? { gradeToken: crypto.randomUUID() } : {}),
      };
      // Lưu đúng MỘT bài nộp (HSET một field trên Redis) — không đọc–ghi cả
      // tập hợp nên nhiều học sinh nộp cùng một tích tắc cũng không mất bài.
      await addSub(sub);
      // Nộp xong thì rời khỏi danh sách "đang thi" ngay (không chờ hết hạn nhịp).
      presenceLeave(exam.id, String(body.sid || '')).catch(() => {});
      // Chỉ kèm đáp án + chi tiết đúng/sai khi giáo viên đã mở xem đáp án cho
      // đề này (chế độ "immediate", hoặc "scheduled" đã tới giờ mở) VÀ điểm
      // của chính bài nộp này đạt ngưỡng tối thiểu giáo viên cài (nếu có).
      // Cổng điểm áp cho cả màn hình kết quả ngay sau khi nộp — trước đây
      // nó chỉ áp ở luồng xem lại bài, nên học sinh dưới ngưỡng vẫn chụp
      // được đáp án chi tiết ngay lúc nộp (bạn phát hiện khi test phía học
      // sinh 08/12/2026). Điểm so ngưỡng là tổng cuối của bài nộp này;
      // tự luận chưa chấm thì tính phần đã có, cùng cách finalTotalOf xử
      // lý bài chưa có điểm tự luận ở luồng xem lại.
      const settings = answerSettings(exam);
      const releasedByTime = answersReleased(exam);
      const scoreOk = !settings.answersMinScore || finalTotalOf(sub) >= settings.answersMinScore;
      const released = releasedByTime && scoreOk;
      const result = {
        scorePart1: graded.scorePart1, scorePart2: graded.scorePart2, scorePart3: graded.scorePart3,
        total: graded.total, violations, submissionId: sub.id, submittedAt: sub.submittedAt,
        answersMode: settings.showAnswers, answersReleaseAt: settings.answersReleaseAt, released,
        answersMinScore: settings.answersMinScore,
        scoreBlocked: settings.showAnswers !== 'off' && releasedByTime && !scoreOk,
        finalTotal: finalTotalOf(sub),
        ...(hasPart4 ? { hasPart4: true, essayPending: true } : {}),
        ...(sub.gradeToken ? { essayAutoGrade: true, gradeToken: sub.gradeToken } : {}),
      };
      if (released) { result.detail = graded.detail; result.correctAnswers = answerKey(exam); }
      return send(res, 200, result);
    }
    // Học sinh xem lại bài đã nộp (đáp án + hướng dẫn giải) khi giáo viên đã mở
    if (req.method === 'POST' && p === '/api/review') {
      const body = await readBody(req);
      const exam = (await loadExams()).find((e) => e.id === body.examId);
      if (!exam) return send(res, 404, { error: 'Không tìm thấy đề' });
      const name = String(body.name || '').trim();
      const className = String(body.className || '').trim();
      if (!name || !className) return send(res, 400, { error: 'Thiếu họ tên hoặc lớp' });
      // Bài nộp MỚI NHẤT khớp họ tên + lớp (không phân biệt hoa/thường, bỏ
      // khoảng trắng thừa ở hai đầu)
      const norm = (s) => String(s || '').trim().toLowerCase();
      let found = null;
      let latestOverall = null;
      for (const s of await loadSubs()) {
        if (s.examId === exam.id && norm(s.name) === norm(name) && norm(s.className) === norm(className)) {
          if (!found || s.submittedAt > found.submittedAt) found = s;
          // Nhận xét cả bài lấy ở lần làm gần nhất CÓ nhận xét, không chỉ
          // lần làm cuối: giáo viên nhận xét lần 1 mà em đã làm lần 2 thì
          // em vẫn đọc được (rà soát khuya 19/12/2026).
          if (s.teacherComments && s.teacherComments.overall
            && (!latestOverall || (s.teacherCommentAt || s.submittedAt) > (latestOverall.teacherCommentAt || latestOverall.submittedAt))) latestOverall = s;
        }
      }
      if (!found) return send(res, 404, { error: 'Chưa tìm thấy bài nộp nào khớp họ tên và lớp này. Em kiểm tra lại đúng họ tên và lớp đã dùng khi nộp bài.' });
      const settings = answerSettings(exam);
      // Cổng điểm tối thiểu (05/12/2026): đáp án chỉ mở khi CẢ hai điều
      // kiện đạt — chế độ/thời điểm cho phép VÀ điểm tổng cuối của bài nộp
      // mới nhất đạt ngưỡng giáo viên cài (nếu có). scoreBlocked để trang
      // thi báo rõ cho học sinh biết mình thiếu bao nhiêu điểm.
      const myFinal = finalTotalOf(found);
      const releasedByTime = answersReleased(exam);
      const scoreOk = !settings.answersMinScore || myFinal >= settings.answersMinScore;
      const released = releasedByTime && scoreOk;
      const common = {
        examId: exam.id, examTitle: exam.title,
        name: found.name, className: found.className,
        scorePart1: found.scorePart1, scorePart2: found.scorePart2, scorePart3: found.scorePart3,
        total: found.total, violations: found.violations ?? 0, submittedAt: found.submittedAt,
        answersMode: settings.showAnswers, answersReleaseAt: settings.answersReleaseAt,
        answersMinScore: settings.answersMinScore,
        scoreBlocked: settings.showAnswers !== 'off' && releasedByTime && !scoreOk,
        // Điểm tự luận là ĐIỂM SỐ nên hiện kể cả khi đáp án chưa mở: học sinh
        // xem lại bài là thấy điểm Phần IV ngay khi giáo viên chấm xong
        hasPart4: Array.isArray(exam.part4) && exam.part4.length > 0,
        essayScore: typeof found.essayScore === 'number' ? found.essayScore : null,
        finalTotal: finalTotalOf(found),
        // Bài chấm tự động bằng AI: học sinh xem lại thấy luôn nhận xét chi
        // tiết từng câu của AI (điểm số + nhận xét, không có dữ liệu nhạy cảm)
        aiGrade: found.aiGrade ? { questions: found.aiGrade.questions, totalScore: found.aiGrade.totalScore, comment: found.aiGrade.comment } : null,
        // Nhận xét cả bài của giáo viên (bạn chốt 19/12/2026): hiện cho học
        // sinh kể cả khi đáp án chưa mở, vì đây là lời nhắn của giáo viên.
        overallComment: latestOverall ? latestOverall.teacherComments.overall : null,
      };
      if (!released) return send(res, 200, { ...common, released: false });
      return send(res, 200, { ...common, released: true, review: buildReview(exam, found) });
    }

    // Một mã học sinh chỉ đăng nhập một máy (bạn chốt 20/12/2026, chống
    // thi hộ): máy chủ giữ phiên hiện tại của mã; máy mới nhập mã (claim)
    // thì phiên cũ bị thoát, máy cũ gọi tiếp không kèm claim sẽ bị báo
    // đang đăng nhập ở máy khác. Client cũ không gửi phiên thì cho qua.
    const studentSessionCheck = async (map, code, rec, body) => {
      const sid = String((body && body.sessionId) || '').trim();
      if (!/^[A-Za-z0-9-]{8,64}$/.test(sid)) return { ok: true };
      if (!rec.sessionId || rec.sessionId === sid) {
        if (rec.sessionId !== sid) { rec.sessionId = sid; rec.sessionAt = new Date().toISOString(); await saveStudentCodes(map); }
        return { ok: true };
      }
      if (body && body.claim) {
        rec.sessionId = sid; rec.sessionAt = new Date().toISOString();
        await saveStudentCodes(map);
        return { ok: true };
      }
      return { ok: false };
    };
    const KICKED_MSG = 'Mã của em đang đăng nhập ở một máy khác nên máy này đã bị thoát. Nếu em đang dùng máy này, hãy nhập lại mã để đăng nhập lại.';
    // Tra mã học sinh -> họ tên + lớp (trang thi gọi khi học sinh bắt đầu
    // làm bài ở đề có bật mã, để tự điền thông tin cho học sinh).
    if (req.method === 'POST' && p === '/api/student-code/lookup') {
      const body = await readBody(req);
      const code = String((body && body.code) || '').trim();
      const map = await loadStudentCodes();
      const rec = /^[A-Za-z0-9]{6,12}$/.test(code) ? map[code] : null;
      if (!rec) return send(res, 404, { error: 'Mã học sinh không đúng — em kiểm tra lại mã giáo viên đã cấp' });
      if (!(await studentSessionCheck(map, code, rec, body)).ok)
        return send(res, 409, { error: KICKED_MSG, kicked: true });
      // Số nhận xét của giáo viên cho đề đang mở (bạn chốt 20/12/2026):
      // hiện chấm đỏ kèm số trên nút Xem lại bài đã nộp.
      let commentCount = 0;
      const examId = String((body && body.examId) || '');
      if (examId) {
        // Đếm đúng số nhận xét học sinh MỞ RA ĐỌC ĐƯỢC (rà soát 20/12/2026):
        // nhận xét cả bài gần nhất (1) + nhận xét từng câu của lần làm
        // mới nhất. Đếm mọi lần làm thì em làm lại xong chấm đỏ vẫn hiện
        // số cũ mà mở xem lại không thấy đủ.
        const subs = await loadSubs();
        const norm = (s) => String(s || '').trim().toLowerCase();
        let latest = null; let hasOverall = false;
        for (const s of subs) {
          if (s.examId !== examId || norm(s.name) !== norm(rec.name) || norm(s.className) !== norm(rec.className)) continue;
          if (!latest || s.submittedAt > latest.submittedAt) latest = s;
          if (s.teacherComments && String(s.teacherComments.overall || '').trim()) hasOverall = true;
        }
        if (hasOverall) commentCount += 1;
        if (latest && latest.teacherComments)
          commentCount += Object.entries(latest.teacherComments)
            .filter(([k, x]) => k !== 'overall' && String(x || '').trim()).length;
      }
      return send(res, 200, { name: rec.name, className: rec.className, commentCount });
    }
    // Trang "Đề của em" (bạn chốt 15/12/2026): học sinh nhập mã, xem toàn
    // bộ đề giáo viên đã giao cho lớp của mình (đề bật mã hoặc đề phân
    // đúng lớp), chọn đề nào làm cũng được, không cần link từng đề.
    if (req.method === 'POST' && p === '/api/student-code/exams') {
      const body = await readBody(req);
      const code = String((body && body.code) || '').trim();
      const map = await loadStudentCodes();
      const rec = /^[A-Za-z0-9]{6,12}$/.test(code) ? map[code] : null;
      if (!rec) return send(res, 404, { error: 'Mã học sinh không đúng — em kiểm tra lại mã giáo viên đã cấp' });
      if (!(await studentSessionCheck(map, code, rec, body)).ok)
        return send(res, 409, { error: KICKED_MSG, kicked: true });
      const [exams, subs] = await Promise.all([loadExams(), loadSubs()]);
      const norm = (s) => String(s || '').trim().toLowerCase();
      // Đề đã phân lớp thì chỉ hiện cho đúng lớp đó (bạn chốt 16/12/2026:
      // tải thêm đề lớp 10 không được hiện trong trang của lớp 12 dù đề
      // có bật mã). Đề chưa phân lớp mà bật mã thì hiện cho mọi học sinh
      // có mã của giáo viên đó.
      const mine = exams.filter((e) => {
        if (ownerOf(e) !== rec.ownerId) return false;
        const cls = classListOf(e);
        if (cls.length) return cls.some((c) => norm(c) === norm(rec.className));
        return !!e.requireCode;
      });
      const list = mine.map((e) => {
        const mySubs = subs.filter((s) => s.examId === e.id
          && norm(s.name) === norm(rec.name) && norm(s.className) === norm(rec.className));
        const last = mySubs[mySubs.length - 1] || null;
        return {
          id: e.id, title: e.title, subject: e.subject || '', durationMin: e.durationMinutes || e.durationMin || null,
          active: !!e.active, openAt: e.openAt || null, closeAt: e.closeAt || null,
          createdAt: e.createdAt || null,
          requireCode: !!e.requireCode,
          submitted: last ? { total: last.total, attempts: mySubs.length, at: last.submittedAt, hasComment: mySubs.some((s) => s.teacherComments && Object.keys(s.teacherComments).length), commentAt: last.teacherCommentAt || null } : null,
        };
      });
      return send(res, 200, { name: rec.name, className: rec.className, exams: list });
    }
    // Đăng xuất mã học sinh (bạn chốt 20/12/2026): nhả phiên của máy này
    // để máy khác nhập mã vào không bị coi là đăng nhập trùng.
    if (req.method === 'POST' && p === '/api/student-code/logout') {
      const body = await readBody(req);
      const code = String((body && body.code) || '').trim();
      const sid = String((body && body.sessionId) || '').trim();
      const map = await loadStudentCodes();
      const rec = /^[A-Za-z0-9]{6,12}$/.test(code) ? map[code] : null;
      if (rec && rec.sessionId && rec.sessionId === sid) {
        delete rec.sessionId; delete rec.sessionAt;
        await saveStudentCodes(map);
      }
      return send(res, 200, { ok: true });
    }
    // Học sinh tự đổi mã (bạn chốt 16/12/2026, tự nguyện, không bắt buộc):
    // mã coi như mật khẩu, gửi danh sách vào nhóm sẽ lộ mã nên em nào
    // thích thì đổi thành mã riêng; mã mới lưu về đúng chỗ cấp mã của
    // giáo viên, quên thì giáo viên đọc lại trong danh sách mã.
    if (req.method === 'POST' && p === '/api/student-code/change') {
      const body = await readBody(req);
      const code = String((body && body.code) || '').trim();
      const newCode = String((body && body.newCode) || '').trim();
      const map = await loadStudentCodes();
      const rec = /^[A-Za-z0-9]{6,12}$/.test(code) ? map[code] : null;
      if (!rec) return send(res, 404, { error: 'Mã học sinh hiện tại không đúng' });
      if (!(await studentSessionCheck(map, code, rec, body)).ok)
        return send(res, 409, { error: KICKED_MSG, kicked: true });
      if (!/^[A-Za-z0-9]{6,12}$/.test(newCode))
        return send(res, 400, { error: 'Mã mới gồm 6 đến 12 ký tự chữ hoặc số, không dấu, không khoảng trắng' });
      if (newCode === code) return send(res, 400, { error: 'Mã mới trùng mã hiện tại của em' });
      if (map[newCode]) return send(res, 409, { error: 'Mã này đã có bạn khác dùng, em chọn mã khác nhé' });
      delete map[code];
      map[newCode] = { ...rec, changedAt: new Date().toISOString() };
      await saveStudentCodes(map);
      return send(res, 200, { ok: true, code: newCode, name: rec.name, className: rec.className });
    }
    // AI chấm tự luận TỰ ĐỘNG ngay khi học sinh nộp: trang thi gọi endpoint
    // này ngay sau khi nộp thành công, kèm gradeToken đã cấp trong kết quả
    // nộp bài. Chấm xong thì LƯU điểm luôn (essayScore + aiGrade chi tiết),
    // trang thi hiện điểm và nhận xét cho học sinh ngay trong lần chờ này.
    // Giáo viên vẫn sửa được điểm sau ở trang quản lý như thường.
    const stuGradeMatch = p.match(/^\/api\/submissions\/([0-9a-f-]+)\/ai-grade$/i);
    if (stuGradeMatch && req.method === 'POST') {
      const body = await readBody(req);
      const subsAll = await loadSubs();
      const sub = subsAll.find((s) => s.id === stuGradeMatch[1]);
      if (!sub || !sub.gradeToken || !body || body.gradeToken !== sub.gradeToken)
        return send(res, 403, { error: 'Mã chấm bài không hợp lệ' });
      const exam = (await loadExams()).find((e) => e.id === sub.examId);
      if (!exam || !Array.isArray(exam.part4) || !exam.part4.length)
        return send(res, 400, { error: 'Đề này không có Phần IV tự luận' });
      if (typeof sub.essayScore === 'number' && sub.aiGrade)
        return send(res, 200, { ok: true, essayScore: sub.essayScore, aiGrade: sub.aiGrade, finalTotal: finalTotalOf(sub) });
      if (!GEMINI_API_KEY) return send(res, 400, { error: 'Chưa cấu hình khoá Gemini nên chưa chấm bằng AI được' });
      const built = buildEssayGradeParts(exam, sub);
      try {
        // Đường học sinh đang chờ: ngân sách thời gian chặt hơn đường quản
        // trị (mỗi model thử 1 lần, tối đa 45 giây) để không treo trang.
        const { grade, model } = await callGeminiGrade(built.parts, built.count, built.maxEach, { timeoutMs: 45000, attempts: 1 });
        sub.essayScore = grade.totalScore;
        sub.essayGradedBy = `AI (Gemini ${model})`;
        sub.essayGradedAt = new Date().toISOString();
        sub.aiGrade = { questions: grade.questions, totalScore: grade.totalScore, comment: grade.comment, model, at: sub.essayGradedAt };
        await addSub(sub);
        return send(res, 200, { ok: true, essayScore: sub.essayScore, aiGrade: sub.aiGrade, finalTotal: finalTotalOf(sub) });
      } catch (e) {
        return send(res, e.aiStatus || 502, { error: e.message });
      }
    }

    // ===== Đăng ký tài khoản giáo viên bằng email (tự phục vụ) =====
    // Bước 1: gửi form -> máy chủ gửi mã 6 số về email. Bước 2: nhập mã ->
    // tạo tài khoản. Mặc định kích hoạt NGAY (chủ web chốt 03/12/2026);
    // khi quản trị bật "Duyệt tài khoản đăng ký mới" (settings.
    // requireApproval) thì tài khoản chờ quản trị bấm Kích hoạt.
    if (req.method === 'GET' && p === '/api/register/status')
      return send(res, 200, { configured: MAIL_CONFIGURED, requireApproval: (await loadSettings()).requireApproval === true });
    if (req.method === 'POST' && p === '/api/register/request') {
      const body = await readBody(req);
      if (!MAIL_CONFIGURED) return send(res, 400, { error: 'Tính năng đăng ký bằng email chưa được bật — thầy/cô liên hệ quản trị để được cấp tài khoản.' });
      const username = String((body && body.username) || '').trim().toLowerCase();
      const displayName = String((body && body.displayName) || '').trim();
      const email = String((body && body.email) || '').trim().toLowerCase();
      const school = String((body && body.school) || '').trim().slice(0, 120);
      const subject = String((body && body.subject) || '').trim().slice(0, 60);
      const password = String((body && body.password) || '');
      if (!/^[a-z0-9._-]{3,30}$/.test(username)) return send(res, 400, { error: 'Tên đăng nhập phải có 3–30 ký tự, chỉ gồm chữ thường, số, dấu . _ -' });
      if (username === 'admin') return send(res, 400, { error: 'Tên đăng nhập này không dùng được' });
      if (displayName.length < 2) return send(res, 400, { error: 'Hãy nhập họ tên đầy đủ' });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return send(res, 400, { error: 'Địa chỉ email chưa đúng định dạng' });
      if (password.length < 6) return send(res, 400, { error: 'Mật khẩu phải có ít nhất 6 ký tự' });
      const users = await loadUsers();
      if (users.some((u) => String(u.username).toLowerCase() === username)) return send(res, 400, { error: 'Tên đăng nhập đã có người dùng — hãy chọn tên khác' });
      if (users.some((u) => u.email && String(u.email).toLowerCase() === email)) return send(res, 400, { error: 'Email này đã đăng ký tài khoản rồi' });
      const codes = await loadRegcodes();
      const prev = codes.find((c) => c.email === email);
      if (prev && Date.now() - prev.sentAt < 60000) return send(res, 429, { error: 'Mã vừa được gửi — thầy/cô đợi 1 phút rồi hãy xin mã mới' });
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      const entry = {
        email, codeHash: crypto.createHash('sha256').update(email + ':' + code).digest('hex'),
        data: { username, displayName, school, subject, email, passwordHash: hashPassword(password) },
        expiresAt: Date.now() + 10 * 60000, attempts: 0, sentAt: Date.now(),
      };
      const kept = codes.filter((c) => c.email !== email && c.expiresAt > Date.now());
      kept.push(entry);
      await saveRegcodes(kept);
      const needApprovalMail = (await loadSettings()).requireApproval === true;
      try {
        await sendMail(email, 'Mã xác thực đăng ký tài khoản giáo viên — Thi thử THPT',
          `Xin chào ${displayName},\n\nMã xác thực đăng ký tài khoản giáo viên của thầy/cô là: ${code}\nMã có hiệu lực 10 phút. Nếu thầy/cô không thực hiện đăng ký này, hãy bỏ qua email này.\n\n${needApprovalMail ? 'Sau khi xác thực, tài khoản sẽ ở trạng thái chờ quản trị duyệt trước khi đăng nhập được.' : 'Sau khi xác thực, thầy/cô đăng nhập và sử dụng ngay.'}`);
      } catch (e) {
        return send(res, 502, { error: 'Gửi email thất bại — thầy/cô thử lại sau ít phút.' });
      }
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/register/verify') {
      const body = await readBody(req);
      const email = String((body && body.email) || '').trim().toLowerCase();
      const code = String((body && body.code) || '').trim();
      const codes = await loadRegcodes();
      const entry = codes.find((c) => c.email === email);
      if (!entry) return send(res, 400, { error: 'Chưa có mã xác thực cho email này — hãy bấm gửi mã trước' });
      if (entry.expiresAt <= Date.now()) {
        await saveRegcodes(codes.filter((c) => c !== entry));
        return send(res, 400, { error: 'Mã đã hết hạn (10 phút) — hãy xin mã mới' });
      }
      if (entry.attempts >= 5) return send(res, 400, { error: 'Đã nhập sai quá 5 lần — hãy xin mã mới' });
      const hash = crypto.createHash('sha256').update(email + ':' + code).digest('hex');
      if (hash !== entry.codeHash) {
        entry.attempts += 1;
        await saveRegcodes(codes);
        return send(res, 400, { error: 'Mã xác thực chưa đúng' });
      }
      const users = await loadUsers();
      if (users.some((u) => String(u.username).toLowerCase() === entry.data.username))
        return send(res, 400, { error: 'Tên đăng nhập vừa bị người khác đăng ký — hãy đăng ký lại với tên khác' });
      const needApproval = (await loadSettings()).requireApproval === true;
      const user = {
        id: crypto.randomUUID(), username: entry.data.username, displayName: entry.data.displayName,
        role: 'teacher', passwordHash: entry.data.passwordHash,
        school: entry.data.school, subject: entry.data.subject, email: entry.data.email,
        active: !needApproval, pendingApproval: needApproval, selfRegistered: true, createdAt: new Date().toISOString(),
      };
      users.push(user);
      await saveUsers(users);
      await saveRegcodes(codes.filter((c) => c !== entry));
      return send(res, 201, { ok: true, pending: needApproval });
    }

    // ===== API admin: đăng nhập =====
    // Hai cách đăng nhập:
    //  - Quản trị chính: tên đăng nhập để trống hoặc "admin" + mật khẩu quản
    //    lý (ADMIN_PASSWORD) — tương thích cách đăng nhập cũ chỉ có mật khẩu.
    //  - Giáo viên: tên đăng nhập + mật khẩu do quản trị cấp, tài khoản phải
    //    đang được kích hoạt.
    if (req.method === 'POST' && p === '/api/admin/login') {
      const body = await readBody(req);
      const username = String(body.username || '').trim().toLowerCase();
      const password = String(body.password || '');
      let user = null;
      if (!username || username === 'admin') {
        if (password !== ADMIN_PASSWORD) return send(res, 401, { error: 'Sai mật khẩu' });
        user = SUPER_ADMIN;
      } else {
        const found = (await loadUsers()).find((u) => String(u.username).toLowerCase() === username);
        if (!found || found.active === false || !verifyPassword(password, found.passwordHash))
          return send(res, 401, { error: 'Sai tên đăng nhập hoặc mật khẩu (hoặc tài khoản đã bị khoá)' });
        user = found;
      }
      const token = issueSession(user);
      // Phiên đăng nhập giữ 30 ngày trên cùng trình duyệt (bạn chốt
      // 14/12/2026, giống web nề nếp): trước đây cookie không có hạn
      // nên trình duyệt đóng hẳn là xoá, vào lại phải đăng nhập lại
      // thất thường. Qua HTTPS thì thêm cờ Secure.
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': `admin_token=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${30 * 24 * 3600}${secure}` });
      return res.end(JSON.stringify({ ok: true, user: { username: user.username, displayName: user.displayName, role: user.role } }));
    }
    if (req.method === 'POST' && p === '/api/admin/logout') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': 'admin_token=; HttpOnly; Path=/; Max-Age=0' });
      return res.end(JSON.stringify({ ok: true }));
    }

    // ===== API admin: cần đăng nhập =====
    if (p.startsWith('/api/admin/')) {
      const session = sessionUser(req);
      if (!session) return send(res, 401, { error: 'Chưa đăng nhập' });
      // Đối chiếu lại với kho tài khoản: giáo viên bị khoá hoặc bị xoá thì
      // phiên đăng nhập cũ cũng mất hiệu lực ngay.
      const users = await loadUsers();
      let me = null;
      if (session.uid === 'admin') me = SUPER_ADMIN;
      else {
        const found = users.find((u) => u.id === session.uid);
        if (found && found.active !== false) me = found;
      }
      if (!me) return send(res, 401, { error: 'Tài khoản đã bị khoá hoặc không còn tồn tại' });
      const isAdminRole = me.role === 'admin';
      // Giáo viên chỉ quản lý được đề của mình; quản trị quản lý mọi đề.
      // Từ 03/12/2026 theo yêu cầu riêng tư: đề của ai người đó quản, quản
      // trị cũng KHÔNG xem/quản đề và bài nộp của giáo viên khác (quản trị
      // chỉ quản tài khoản và xem thống kê số lượng ở tab tài khoản).
      const canManage = (exam) => ownerOf(exam) === me.id;
      const subs = await loadSubs();

      if (req.method === 'GET' && p === '/api/admin/me')
        return send(res, 200, { id: me.id, username: me.username, displayName: me.displayName, role: me.role, school: me.id === SUPER_ADMIN.id ? "Trường THPT Cư M'gar, Đắk Lắk" : (me.school || '') });


      // Sao lưu / khôi phục toàn bộ dữ liệu: CHỈ quản trị chính (giáo viên
      // không được tải dữ liệu của người khác). GET trả file JSON tải xuống;
      // POST nhận {backup: <nội dung file>} hoặc {fileBase64: "..."}.
      if (p === '/api/admin/backup' || p === '/api/admin/restore') {
        if (!isAdminRole) return send(res, 403, { error: 'Chỉ tài khoản quản trị mới sao lưu/khôi phục được toàn bộ dữ liệu' });
        try {
          if (req.method === 'GET' && p === '/api/admin/backup') {
            const payload = await buildFullBackup();
            const txt = JSON.stringify(payload);
            const d = new Date(); const pad = (n) => String(n).padStart(2, '0');
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Disposition': `attachment; filename="SAO_LUU_WEB_THI_THU_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.json"`,
              'Content-Length': Buffer.byteLength(txt), 'Cache-Control': 'private, no-store',
            });
            return res.end(txt);
          }
          if (req.method === 'POST' && p === '/api/admin/restore') {
            const body = await readBody(req, 100 * 1024 * 1024);
            let payload = body && body.backup ? body.backup : body;
            if (body && typeof body.fileBase64 === 'string') {
              try { payload = JSON.parse(Buffer.from(body.fileBase64, 'base64').toString('utf8')); }
              catch { return send(res, 400, { error: 'File sao lưu không đọc được (không phải JSON hợp lệ)' }); }
            }
            const r = await restoreFullBackup(payload);
            return send(res, 200, { ok: true, ...r });
          }
          return send(res, 405, { error: 'Phương thức không hỗ trợ' });
        } catch (e) { return send(res, 400, { error: e.message }); }
      }

      // Thông báo quản trị gửi cho chính giáo viên đang đăng nhập.
      if (req.method === 'GET' && p === '/api/admin/notices') {
        const notices = await loadNotices();
        return send(res, 200, { notices: notices.filter((n) => n.toUserId === me.id) });
      }
      const noticeDismissMatch = p.match(/^\/api\/admin\/notices\/([0-9a-f-]+)\/dismiss$/i);
      if (noticeDismissMatch && req.method === 'POST') {
        const notices = await loadNotices();
        const kept = notices.filter((n) => !(n.id === noticeDismissMatch[1] && n.toUserId === me.id));
        if (kept.length !== notices.length) await saveNotices(kept);
        return send(res, 200, { ok: true });
      }

      // Đổi mật khẩu của chính mình (anh Sinh yêu cầu 05/12/2026: giáo
      // viên đăng ký xong phải tự đổi được mật khẩu, khỏi nhờ quản trị đặt
      // lại). Phải nhập đúng mật khẩu hiện tại; mật khẩu mới tối thiểu 6
      // ký tự như khi đăng ký. Quản trị chính đăng nhập bằng mật khẩu quản
      // trị của máy chủ (biến môi trường) nên không đổi tại đây.
      if (req.method === 'POST' && p === '/api/admin/change-password') {
        if (me.id === SUPER_ADMIN.id) return send(res, 400, { error: 'Tài khoản quản trị đổi mật khẩu ở phần cài đặt của máy chủ, không đổi tại đây.' });
        const body = await readBody(req);
        const currentPassword = String(body.currentPassword || '');
        const newPassword = String(body.newPassword || '');
        if (!verifyPassword(currentPassword, me.passwordHash)) return send(res, 400, { error: 'Mật khẩu hiện tại chưa đúng.' });
        if (newPassword.length < 6) return send(res, 400, { error: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
        if (newPassword === currentPassword) return send(res, 400, { error: 'Mật khẩu mới trùng với mật khẩu hiện tại.' });
        const freshUsers = await loadUsers();
        const user = freshUsers.find((u) => u.id === me.id);
        if (!user) return send(res, 404, { error: 'Không tìm thấy tài khoản' });
        user.passwordHash = hashPassword(newPassword);
        await saveUsers(freshUsers);
        return send(res, 200, { ok: true });
      }

      // ===== Ma trận & bản đặc tả (mỗi giáo viên quản lý của mình) =====
      if (p === '/api/admin/matrices' || p.startsWith('/api/admin/matrices/')) {
        const matrices = await loadMatrices();
        const own = matrices.filter((m) => m.ownerId === me.id);
        if (req.method === 'GET' && p === '/api/admin/matrices')
          return send(res, 200, own.map((m) => ({ id: m.id, title: m.title, subject: m.subject, grade: m.grade, updatedAt: m.updatedAt, rows: (m.rows || []).length })));
        const mxGet = p.match(/^\/api\/admin\/matrices\/([a-z0-9-]+)$/i);
        if (req.method === 'GET' && mxGet) {
          const m = own.find((x) => x.id === mxGet[1]);
          if (!m) return send(res, 404, { error: 'Không tìm thấy ma trận' });
          return send(res, 200, m);
        }
        const mxWord = p.match(/^\/api\/admin\/matrices\/([a-z0-9-]+)\/word$/i);
        if (req.method === 'GET' && mxWord) {
          const m = own.find((x) => x.id === mxWord[1]);
          if (!m) return send(res, 404, { error: 'Không tìm thấy ma trận' });
          res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Content-Disposition': `attachment; filename="ma-tran-${m.id}.docx"` });
          res.end(buildMatrixDocx(m));
          return;
        }
        if (req.method === 'DELETE' && mxGet) {
          if (!own.some((x) => x.id === mxGet[1])) return send(res, 404, { error: 'Không tìm thấy ma trận' });
          await saveMatrices(matrices.filter((x) => x.id !== mxGet[1]));
          return send(res, 200, { ok: true });
        }
        if (req.method === 'POST' && p === '/api/admin/matrices') {
          const body = await readBody(req);
          const num = (v, d, max) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= max ? n : d; };
          const cnt = (v) => Math.min(99, Math.max(0, Math.round(Number(v) || 0)));
          const structure = {
            p1: cnt((body.structure || {}).p1 ?? 18), p2: cnt((body.structure || {}).p2 ?? 4), p3: cnt((body.structure || {}).p3 ?? 6), p4: cnt((body.structure || {}).p4 ?? 0),
            p1Points: num((body.structure || {}).p1Points, 4.5, 10), p2Points: num((body.structure || {}).p2Points, 4, 10), p3Points: num((body.structure || {}).p3Points, 1.5, 10), p4Points: num((body.structure || {}).p4Points, 0, 10),
          };
          const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 40).map((r) => {
            const counts = {}, spec = {};
            for (const part of ['p1', 'p2', 'p3', 'p4']) {
              counts[part] = {};
              for (const lv of ['NB', 'TH', 'VD']) counts[part][lv] = cnt(((r.counts || {})[part] || {})[lv]);
              counts[part].VD = Math.min(99, counts[part].VD + cnt(((r.counts || {})[part] || {}).VDC));
            }
            for (const lv of ['NB', 'TH', 'VD']) spec[lv] = String(((r.spec || {})[lv]) || '').slice(0, 2000);
            if (!spec.VD && (r.spec || {}).VDC) spec.VD = String(r.spec.VDC).slice(0, 2000);
            return { unit: String(r.unit || '').slice(0, 500), topic: String(r.topic || '').slice(0, 300), counts, spec };
          });
          const hasP4 = body.hasP4 === true ? true : body.hasP4 === false ? false
            : (structure.p4 > 0 || rows.some((r) => ['NB', 'TH', 'VD'].some((lv) => r.counts.p4[lv] > 0)));
          if (!hasP4) {
            structure.p4 = 0; structure.p4Points = 0;
            for (const r of rows) for (const lv of ['NB', 'TH', 'VD']) r.counts.p4[lv] = 0;
          }
          const base = {
            org: String(body.org || '').trim().slice(0, 120),
            examType: String(body.examType || '').trim().slice(0, 120),
            timing: String(body.timing || '').trim().slice(0, 200),
            form: String(body.form || '').trim().slice(0, 200),
            scope: String(body.scope || '').trim().slice(0, 600),
            note: String(body.note || '').trim().slice(0, 600),
            title: String(body.title || '').trim().slice(0, 200) || 'Ma trận chưa đặt tên',
            subject: String(body.subject || '').trim().slice(0, 60),
            grade: String(body.grade || '').trim().slice(0, 60),
            durationMin: cnt(body.durationMin) || '',
            hasP4,
            structure, rows, ownerName: me.displayName || '',
            ...(body.p2Mode === 'y' ? { p2Mode: 'y' } : {}),
            updatedAt: new Date().toISOString(),
          };
          if (body.id && own.some((x) => x.id === body.id)) {
            const ix = matrices.findIndex((x) => x.id === body.id);
            matrices[ix] = { ...matrices[ix], ...base };
            await saveMatrices(matrices);
            return send(res, 200, matrices[ix]);
          }
          const created = { id: 'mtx-' + crypto.randomUUID().slice(0, 8), ownerId: me.id, createdAt: new Date().toISOString(), ...base };
          matrices.push(created);
          await saveMatrices(matrices);
          return send(res, 201, created);
        }
      }

      // ===== Ngân hàng câu hỏi Hóa (riêng từng giáo viên) =====
      if (p === '/api/admin/qbank' || p.startsWith('/api/admin/qbank/')) {
        const own = await loadQBank(me.id);
        if (req.method === 'DELETE' && p === '/api/admin/qbank') {
          // Xoá toàn bộ ngân hàng của chính giáo viên, hoặc một mục khi
          // có ?category= (24/12/2026). Hình của các câu bị xoá theo.
          const cat = url.searchParams.get('category') || '';
          const effCat = (r) => r.category || (r.grade === '10' ? 'lop10' : r.grade === '11' ? 'lop11' : r.grade === '12' ? 'lop12' : '');
          const doomed = own.filter((r) => !cat || effCat(r) === cat);
          if (doomed.length) {
            if (!USE_REDIS) {
              const all = readJSON(QBANK_FILE, {});
              const ids = new Set(doomed.map((r) => r.id));
              all[me.id] = (Array.isArray(all[me.id]) ? all[me.id] : []).filter((q) => !ids.has(q.id));
              writeJSON(QBANK_FILE, all);
            } else await redisHDel(REDIS_QBANK_PREFIX + me.id, doomed.map((r) => r.id));
            qbCache.delete(me.id);
            for (const r of doomed) await deleteExamImagesFor(r.id).catch(() => {});
          }
          return send(res, 200, { ok: true, deleted: doomed.length });
        }
        if (req.method === 'GET' && p === '/api/admin/qbank')
          return send(res, 200, own.map((r) => ({
            id: r.id, type: r.type, category: r.category || '', grade: r.grade || '', chapter: r.chapter || '', lesson: r.lesson || '', level: r.level || '',
            source: r.source || '', createdAt: r.createdAt,
            snippet: String((r.q || {}).question || '').slice(0, 160),
            hasImage: !!((r.q || {}).image || ((r.q || {}).images || []).length),
            answer: r.type === 'p2' ? (r.q.items || []).map((i) => i.answer).join('') : String((r.q || {}).answer ?? ''),
          })));
        if (req.method === 'POST' && p === '/api/admin/qbank/import-exam') {
          const body = await readBody(req);
          const exam = (await loadExams()).find((e) => e.id === body.examId);
          if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
          const bucket = await loadExamImagesFor(exam.id);
          const r = await qbImportFromExam(me.id, exam, bucket, qbLabels(body));
          return send(res, 200, { ok: true, ...r });
        }
        if (req.method === 'POST' && p === '/api/admin/qbank/import-docx') {
          const body = await readBody(req, 32 * 1024 * 1024);
          if (!body || typeof body.docxBase64 !== 'string') return send(res, 400, { error: 'Thiếu file Word' });
          const tempId = 'qbimp-' + crypto.randomUUID().slice(0, 8);
          let examData;
          try {
            examData = parseDocxExam(Buffer.from(body.docxBase64, 'base64'), { id: tempId, title: 'Nạp từ file Word', subject: 'Hóa học', durationMinutes: 45 }, { allowMissingAnswers: true });
          } catch (e) {
            return send(res, 400, { error: 'Không đọc được file Word: ' + e.message });
          }
          // Nguồn của câu nạp từ file là tên file, để sau này truy lại được
          if (body.filename) examData.title = String(body.filename).replace(/\.docx$/i, '').slice(0, 200);
          const bucket = {};
          for (const im of (examData._pendingImages || [])) bucket[im.fileName] = { contentType: im.contentType, dataBase64: im.data.toString('base64') };
          const warnings = examData._warnings || [];
          const r = await qbImportFromExam(me.id, examData, bucket, qbLabels(body));
          return send(res, 200, { ok: true, ...r, warnings });
        }
        if (req.method === 'POST' && p === '/api/admin/qbank/ai-tag') {
          if (!GEMINI_API_KEY) return send(res, 503, { error: 'Chưa cấu hình khóa AI trên máy chủ.' });
          const body = await readBody(req);
          const lessons = (Array.isArray(body.lessons) ? body.lessons : []).map((s) => String(s).slice(0, 200)).filter(Boolean).slice(0, 40);
          const lessonChapter = (body.lessonChapter && typeof body.lessonChapter === 'object') ? body.lessonChapter : {};
          const ids = new Set((Array.isArray(body.ids) ? body.ids : []).slice(0, 40).map(String));
          const recs = own.filter((r) => ids.has(r.id));
          if (!lessons.length || !recs.length) return send(res, 400, { error: 'Thiếu danh sách bài hoặc câu hỏi cần gắn nhãn' });
          try {
            const tags = await callGeminiTag(recs, lessons);
            let updated = 0;
            for (const [ix, t] of tags) {
              const r = recs[ix];
              if (!r) continue;
              let changed = false;
              if (t.lesson && lessons.includes(t.lesson) && r.lesson !== t.lesson) {
                r.lesson = t.lesson;
                if (lessonChapter[t.lesson]) r.chapter = String(lessonChapter[t.lesson]).slice(0, 200);
                changed = true;
              }
              if (QB_LEVELS.includes(t.level) && r.level !== t.level) { r.level = t.level; changed = true; }
              if (changed) { r.updatedAt = new Date().toISOString(); await qbPut(me.id, r); updated++; }
            }
            return send(res, 200, { ok: true, updated });
          } catch (e) {
            return send(res, e.aiStatus || 502, { error: e.message });
          }
        }
        // Đợt 2: ráp các câu đã chọn thành một đề. Hình của từng câu được chép
        // sang bucket của đề mới với tên file img-<số> để không đụng nhau.
        async function qbAssemble(ids, examId) {
          const byId = new Map(own.map((r) => [r.id, r]));
          const recs = [];
          for (const id of Array.isArray(ids) ? ids.slice(0, 200) : []) {
            const r = byId.get(String(id));
            if (r && !recs.includes(r)) recs.push(r);
          }
          if (!recs.length) return null;
          const bucket = {};
          let imgN = 0;
          const parts = { part1: [], part2: [], part3: [] };
          for (const rec of recs) {
            const q = JSON.parse(JSON.stringify(rec.q || {}));
            const list = [];
            if (q.image) list.push(q.image);
            if (Array.isArray(q.images)) list.push(...q.images);
            const refs = [];
            if (list.length) {
              const srcBucket = await loadExamImagesFor(rec.id).catch(() => ({}));
              for (const ref of list) {
                const m = String(ref).match(/^\/img-upload\/[a-z0-9-]+\/([a-z0-9-]+\.[a-z]+)$/i);
                if (m && srcBucket[m[1]]) {
                  const name = 'img-' + (++imgN) + '.' + m[1].split('.').pop().toLowerCase();
                  bucket[name] = srcBucket[m[1]];
                  refs.push('/img-upload/' + examId + '/' + name);
                } else if (String(ref).startsWith('/img/')) {
                  refs.push(String(ref)); // hình tĩnh đóng gói sẵn trong web, giữ nguyên đường dẫn
                }
              }
            }
            delete q.image; delete q.images;
            if (refs.length) q.images = refs;
            if (rec.type === 'p1') parts.part1.push(q);
            else if (rec.type === 'p2') parts.part2.push(q);
            else parts.part3.push(q);
          }
          return { parts, bucket };
        }
        if (req.method === 'POST' && p === '/api/admin/qbank/assemble') {
          const body = await readBody(req);
          const title = String((body && body.title) || '').trim().slice(0, 200);
          if (!title) return send(res, 400, { error: 'Hãy nhập tên đề' });
          const examId = slugifyId(String((body && body.id) || '') || title);
          if (!examId) return send(res, 400, { error: 'Tên đề chưa hợp lệ để tạo ID — hãy tự đặt ID đề khác' });
          const built = await qbAssemble(body && body.ids, examId);
          if (!built) return send(res, 400, { error: 'Chưa chọn câu nào (hoặc các câu đã chọn không còn trong ngân hàng)' });
          const exams = await loadExams();
          if (exams.some((e) => e.id === examId)) return send(res, 409, { error: 'Đã có đề với ID ' + examId + ' — hãy đổi tên đề hoặc đặt ID khác' });
          const dur = parseInt(body && body.durationMinutes, 10);
          const exam = { id: examId, title, subject: 'Hóa học', durationMinutes: dur > 0 && dur <= 600 ? dur : 50, ownerId: me.id, active: !AI_CONFIGURED, createdAt: new Date().toISOString(), ...built.parts };
          const errs = validateExam(exam);
          if (errs.length) return send(res, 400, { error: errs.join('; ') });
          const settings = normalizeAnswerSettings(exam);
          exam.showAnswers = settings.showAnswers;
          if (settings.answersAt) exam.answersAt = settings.answersAt; else delete exam.answersAt;
          // Đề ráp lệch cấu trúc chuẩn: tự lưu điểm gợi ý quy về thang
          // 10 (bạn chốt 15/12/2026), giáo viên sửa lại sau nếu muốn.
          if (offScaleExam(exam)) exam.partScores = suggestedPartScores(exam);
          exams.push(exam);
          await saveExams(exams);
          if (Object.keys(built.bucket).length) await saveExamImagesFor(examId, built.bucket).catch(() => {});
          return send(res, 200, { ok: true, exam: { id: exam.id, title: exam.title, active: exam.active, counts: { p1: exam.part1.length, p2: exam.part2.length, p3: exam.part3.length } }, link: '/thi/' + examId });
        }
        if (req.method === 'POST' && p === '/api/admin/qbank/export-word') {
          const body = await readBody(req);
          const title = String((body && body.title) || '').trim().slice(0, 200) || 'Đề từ ngân hàng câu hỏi';
          const tempId = 'qbx-' + crypto.randomUUID().slice(0, 8);
          const built = await qbAssemble(body && body.ids, tempId);
          if (!built) return send(res, 400, { error: 'Chưa chọn câu nào (hoặc các câu đã chọn không còn trong ngân hàng)' });
          const dur = parseInt(body && body.durationMinutes, 10);
          const exam = { id: tempId, title, subject: 'Hóa học', durationMinutes: dur > 0 && dur <= 600 ? dur : 50, ...built.parts };
          const code = Math.min(9999, Math.max(1, parseInt(body && body.code, 10) || 101));
          const toVariantQ = (q, part) => {
            const images = shImagesOf(q);
            if (part === 'p1') return { question: q.question, options: ['A', 'B', 'C', 'D'].map((L) => (q.options || {})[L] ?? ''), answer: q.answer, images };
            if (part === 'p2') return { question: q.question, items: q.items || [], images };
            return { question: q.question, answer: q.answer, images };
          };
          const variant = { code, part1: exam.part1.map((q) => toVariantQ(q, 'p1')), part2: exam.part2.map((q) => toVariantQ(q, 'p2')), part3: exam.part3.map((q) => toVariantQ(q, 'p3')), part4: [] };
          const files = [
            { name: 'de-' + code + '.docx', data: await buildExamDocx(exam, variant, { [tempId]: built.bucket }) },
            { name: 'bang-dap-an.docx', data: buildKeyDocx(exam, [variant]) },
          ];
          const zip = zipBuffers(files);
          await bumpUsage(me.id, 'shuffles');
          res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="de-tu-ngan-hang.zip"', 'Content-Length': zip.length });
          return res.end(zip);
        }
        if (req.method === 'POST' && p === '/api/admin/qbank') {
          const body = await readBody(req);
          const type = ['p1', 'p2', 'p3'].includes(body.type) ? body.type : null;
          if (!type) return send(res, 400, { error: 'Loại câu không hợp lệ' });
          const q = qbCleanQ(type, body.q);
          if (!q) return send(res, 400, { error: 'Câu hỏi thiếu nội dung hoặc chưa có đáp án' });
          const rec = {
            id: 'q-' + crypto.randomUUID().slice(0, 8), ownerId: me.id, subject: 'Hóa học',
            ...qbLabels(body), type, q, hash: qbHashOf(q.question),
            source: String(body.source || 'Nhập tay').slice(0, 200),
            createdAt: new Date().toISOString(),
          };
          if (own.some((r) => r.hash === rec.hash)) return send(res, 409, { error: 'Câu này đã có trong ngân hàng của bạn' });
          await qbPut(me.id, rec);
          return send(res, 201, rec);
        }
        const qbGet = p.match(/^\/api\/admin\/qbank\/([a-z0-9-]+)$/i);
        if (qbGet) {
          const rec = own.find((x) => x.id === qbGet[1]);
          if (!rec) return send(res, 404, { error: 'Không tìm thấy câu hỏi' });
          if (req.method === 'GET') return send(res, 200, rec);
          if (req.method === 'DELETE') {
            await qbRemove(me.id, rec.id);
            await deleteExamImagesFor(rec.id).catch(() => {});
            return send(res, 200, { ok: true });
          }
          if (req.method === 'PATCH') {
            const body = await readBody(req);
            if (body.q) {
              const q = qbCleanQ(rec.type, body.q);
              if (!q) return send(res, 400, { error: 'Câu hỏi thiếu nội dung hoặc chưa có đáp án' });
              rec.q = q;
              rec.hash = qbHashOf(q.question);
            }
            Object.assign(rec, qbLabels({ category: rec.category, grade: rec.grade, chapter: rec.chapter, lesson: rec.lesson, level: rec.level, ...body }));
            rec.updatedAt = new Date().toISOString();
            await qbPut(me.id, rec);
            return send(res, 200, rec);
          }
        }
        return send(res, 404, { error: 'Không tìm thấy' });
      }

      // ===== AI duyệt đề (Gemini) — chỉ hoạt động khi đã cấu hình khoá =====
      if (req.method === 'GET' && p === '/api/admin/ai-status')
        return send(res, 200, { configured: AI_CONFIGURED, provider: AI_PROVIDER, model: AI_CONFIGURED ? AI_ACTIVE_MODEL : null });

      // Duyệt MỘT phần của đề bằng AI (trang quản lý gọi 3 lượt cho 3 phần).
      // Quyền như các thao tác quản lý đề khác: chủ đề hoặc quản trị chính,
      // ngoài phạm vi thì trả 404 như không tồn tại.
      if (req.method === 'POST' && p === '/api/admin/ai-review') {
        const body = await readBody(req);
        if (!AI_CONFIGURED) return send(res, 503, { error: 'Chưa cấu hình khóa AI trên máy chủ.' });
        const part = Number(body.part);
        if (![1, 2, 3].includes(part)) return send(res, 400, { error: 'part phải là 1, 2 hoặc 3' });
        const exam = (await loadExams()).find((e) => e.id === body.examId);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        try {
          const r = await callAiReview(exam, part);
          return send(res, 200, { findings: r.findings, model: r.model });
        } catch (e) {
          return send(res, e.aiStatus || 502, { error: e.message });
        }
      }

      // Lưu báo cáo duyệt AI (trang quản lý gom đủ 3 phần rồi gửi một lần;
      // partial = true khi có phần duyệt thất bại giữa chừng).
      if (req.method === 'POST' && p === '/api/admin/ai-review-save') {
        const body = await readBody(req);
        const exams = await loadExams();
        const exam = exams.find((e) => e.id === body.examId);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        exam.aiReview = {
          at: new Date().toISOString(),
          model: typeof body.model === 'string' && body.model ? body.model.slice(0, 60) : AI_ACTIVE_MODEL,
          findings: sanitizeFindings(body.findings), partial: !!body.partial,
          partErrors: sanitizePartErrors(body.partErrors),
        };
        await saveExams(exams);
        return send(res, 200, { ok: true });
      }

      if (req.method === 'GET' && p === '/api/admin/taking') {
        // Số học sinh đang thi từng đề của chính giáo viên đang đăng nhập —
        // trang quản lý hỏi lại mỗi 20 giây để cập nhật thẻ đề trực tiếp.
        const counts = await presenceCounts().catch(() => ({}));
        const mine = {};
        for (const e of await loadExamsActivated()) if (canManage(e)) mine[e.id] = counts[e.id] || 0;
        return send(res, 200, mine);
      }

      if (req.method === 'GET' && p === '/api/admin/attendance') {
        // Điểm danh trực tiếp một đề (bạn chốt 15/12/2026): đang làm bài
        // (nhịp còn tươi, kèm giờ vào thi), đã nộp (mỗi học sinh một
        // dòng, bài mới nhất + số lần nộp), và — nếu đề bật mã học sinh
        // — chưa vào thi (đã cấp mã mà chưa thấy đang làm hay đã nộp).
        // Chỉ chủ đề xem được, như mọi dữ liệu đề/bài nộp khác.
        const examId = String(url.searchParams.get('examId') || '');
        const exam = (await loadExamsActivated()).find((e) => e.id === examId);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        const taking = await presenceList(exam.id).catch(() => []);
        const byStudent = new Map();
        for (const s of subs.filter((x) => x.examId === exam.id)) {
          const key = String(s.name || '').toLowerCase() + '|' + String(s.className || '').toLowerCase();
          const cur = byStudent.get(key);
          if (!cur) byStudent.set(key, { name: s.name, className: s.className, total: s.total, submittedAt: s.submittedAt, attempts: 1 });
          else {
            cur.attempts += 1;
            if (new Date(s.submittedAt) > new Date(cur.submittedAt)) { cur.total = s.total; cur.submittedAt = s.submittedAt; }
          }
        }
        const submitted = [...byStudent.values()];
        // Nộp sớm theo lớp (sửa 20/12/2026): tính ngay trong dữ liệu điểm
        // danh của đúng đề này, độc lập với danh sách chưa vào thi. Lớp
        // không còn học sinh chưa thi vẫn phải hiện hộp nộp sớm. Chỉ tính
        // học sinh mà MỌI lần làm đều không quá 2/3 thời gian; bài cũ
        // thiếu thời gian làm thì không xác minh được nên không tính.
        const earlyByClass = {};
        {
          const limitSec = (Number(exam.durationMinutes) || 0) * 60 * 2 / 3;
          const grouped = new Map();
          for (const s of subs.filter((x) => x.examId === exam.id)) {
            const key = String(s.name || '').trim().toLowerCase() + '|' + String(s.className || '').trim().toLowerCase();
            if (!grouped.has(key)) grouped.set(key, { name: s.name, className: s.className || '(chưa rõ lớp)', attempts: [] });
            grouped.get(key).attempts.push(s);
          }
          if (limitSec > 0) for (const st of grouped.values()) {
            if (st.attempts.length && st.attempts.every((x) => typeof x.durationSec === 'number' && x.durationSec <= limitSec)) {
              (earlyByClass[st.className] = earlyByClass[st.className] || []).push({ name: st.name, attempts: st.attempts.length });
            }
          }
          for (const cls of Object.keys(earlyByClass)) earlyByClass[cls].sort((a, b) => String(a.name).localeCompare(String(b.name), 'vi'));
        }
        let notYet = null;
        if (exam.requireCode) {
          const seen = new Set();
          for (const t of taking) if (t.code) seen.add(t.code);
          const submittedKeys = new Set(submitted.map((s) => String(s.name || '').toLowerCase() + '|' + String(s.className || '').toLowerCase()));
          const map = await loadStudentCodes();
          // Đề có phân lớp thì danh sách chưa vào thi chỉ gồm học sinh
          // thuộc các lớp của đề (bạn góp ý 15/12/2026: điểm danh theo
          // nhóm lớp, không lẫn mã của lớp khác giáo viên đã cấp).
          const assigned = classListOf(exam).map((c) => c.toLowerCase());
          notYet = Object.entries(map)
            .filter(([code, r]) => r.ownerId === me.id && !seen.has(code)
              && (!assigned.length || assigned.includes(String(r.className || '').toLowerCase()))
              && !submittedKeys.has(String(r.name || '').toLowerCase() + '|' + String(r.className || '').toLowerCase()))
            .map(([code, r]) => ({ name: r.name, className: r.className }));
        }
        const byClassName = (a, b) => (a.className + ' ' + a.name).localeCompare(b.className + ' ' + b.name, 'vi');
        taking.sort(byClassName); submitted.sort(byClassName); if (notYet) notYet.sort(byClassName);
        return send(res, 200, {
          exam: { id: exam.id, title: exam.title, requireCode: !!exam.requireCode, classes: classListOf(exam) },
          taking, submitted, notYet, earlyByClass,
        });
      }

      if (req.method === 'GET' && p === '/api/admin/exams') {
        const taking = await presenceCounts().catch(() => ({}));
        return send(res, 200, (await (url.searchParams.get('fresh') === '1' ? loadExamsActivatedFresh() : loadExamsActivated()))
          .filter((e) => canManage(e))
          .map((e) => ({ ...examSummary(e, subs), ownerId: ownerOf(e), aiReview: aiReviewSummary(e), takingNow: taking[e.id] || 0 })));
      }

      if (req.method === 'POST' && p === '/api/admin/exams') {
        // Giới hạn body nâng lên 32 MB cho riêng endpoint này vì file Word
        // chứa hình được gửi dạng base64 (tổng hình tối đa 15 MB)
        const body = await readBody(req, 32 * 1024 * 1024);
        // Hai cách gửi đề: (1) object JSON đề như trước; (2) file Word .docx
        // theo mẫu — trang admin gửi nội dung file dạng base64 trong trường
        // docxBase64, server tự phân tích thành object đề.
        let examData = body;
        let pendingImages = [];
        let uploadWarnings = [];
        if (body && typeof body.docxBase64 === 'string') {
          // Tên đề / môn / thời gian nhập ở form tải đề (nếu có gửi kèm):
          // kiểm tra hợp lệ trước, rồi truyền vào bộ đọc file Word để áp
          // cho đề trước khi validateExam chạy. Không có meta thì giữ
          // nguyên cách cũ (lấy thông tin từ chính file Word).
          const fm = validateFormMeta(body.meta);
          if (fm.error) return send(res, 400, { error: fm.error });
          try {
            // Luồng tải đề: câu chưa có đáp án vẫn cho tải kèm cảnh báo để
            // giáo viên bổ sung ở trang sửa đề (đề mới ở trạng thái tắt).
            examData = parseDocxExam(Buffer.from(body.docxBase64, 'base64'), fm.meta, { allowMissingAnswers: true });
          } catch (e) {
            return send(res, 400, { error: 'Không đọc được file Word: ' + e.message });
          }
          // Tách dữ liệu hình trích từ file Word ra khỏi object đề; hình chỉ
          // được lưu vào kho SAU khi đề tạo thành công (bên dưới)
          pendingImages = examData._pendingImages || [];
          delete examData._pendingImages;
          uploadWarnings = examData._warnings || [];
          delete examData._warnings;
        }
        // Đề gửi dạng JSON trực tiếp: id cũng tự chuyển về dạng hợp lệ.
        if (examData && typeof examData.id === 'string')
          examData.id = slugifyId(examData.id) || examData.id;
        const errs = validateExam(examData);
        if (errs.length) return send(res, 400, { error: errs.join('; ') });
        const exams = await loadExams();
        if (exams.some((e) => e.id === examData.id)) return send(res, 409, { error: `Đã có đề id "${examData.id}". Hãy xoá đề cũ hoặc đổi id.` });
        // Cài đặt mở đáp án trong file đề (không bắt buộc): chuẩn hoá về
        // "off"/null nếu không khai, giữ nguyên explanation từng câu nếu có
        const settings = normalizeAnswerSettings(examData);
        // Khi tính năng AI đã cấu hình: đề mới tải lên ở trạng thái TẮT để
        // giáo viên duyệt bằng AI và xem báo cáo trước khi mở cho học sinh
        // (trang quản lý nhận biết qua cờ aiHint trong phản hồi). Chưa cấu
        // hình AI thì giữ hành vi cũ: đề mở ngay sau khi tải lên.
        // Cảnh báo đáp án trả lời ngắn dài hơn 4 ký tự (bạn chốt
        // 20/12/2026): vẫn cho tải và học sinh điền được 5 ký tự, chỉ nhắc
        // giáo viên kiểm tra lại vì phiếu chuẩn thường 4 ô.
        (examData.part3 || []).forEach((q, i) => {
          const a = String((q && q.answer) ?? '').trim();
          if (a.length > 4) uploadWarnings.push(`Phần III câu ${i + 1}: đáp án "${a}" dài ${a.length} ký tự (hơn 4) — học sinh vẫn điền được, bạn kiểm tra lại đáp án nhé`);
        });
        const exam = { ...examData, active: !AI_CONFIGURED, ownerId: me.id, createdAt: new Date().toISOString(), showAnswers: settings.showAnswers, answersReleaseAt: settings.answersReleaseAt, answersMinScore: settings.answersMinScore, shuffle: examData.shuffle === true };
        // Đề mới lệch cấu trúc chuẩn mà chưa có phân bổ điểm: tự lưu
        // điểm gợi ý quy về thang 10 (bạn chốt 15/12/2026).
        if (offScaleExam(exam)) exam.partScores = suggestedPartScores(exam);
        exams.push(exam); await saveExams(exams);
        // Lưu hình trích từ file Word (nếu có) sau khi đề đã được tạo — tạo
        // đề thất bại ở các bước trên thì không có hình nào bị lưu mồ côi.
        // Nếu lưu hình lỗi thì gỡ lại đề vừa tạo để hai bên nhất quán.
        if (pendingImages.length) {
          try {
            const bucket = {};
            for (const im of pendingImages) bucket[im.fileName] = { contentType: im.contentType, dataBase64: im.data.toString('base64') };
            await saveExamImagesFor(exam.id, bucket);
          } catch (e) {
            const cur = await loadExams();
            const ix = cur.findIndex((x) => x.id === exam.id);
            if (ix >= 0) { cur.splice(ix, 1); await saveExams(cur); }
            throw e;
          }
        }
        return send(res, 201, { ok: true, exam: { ...examSummary(exam, subs), ownerId: exam.ownerId, aiReview: aiReviewSummary(exam) }, link: `/thi/${exam.id}`, ...(AI_CONFIGURED ? { aiHint: true } : {}), ...(uploadWarnings.length ? { warnings: uploadWarnings } : {}) });
      }
      // Giáo viên chỉnh cài đặt mở đáp án của một đề
      // Thống kê một đề cho tab Thống kê (anh Sinh chốt thêm cả 3 ý tối
      // 05/12/2026): phổ điểm, phân tích độ khó từng câu, xếp hạng theo lớp.
      // Mỗi học sinh chỉ tính BÀI TỐT NHẤT (điểm tổng cuối cao nhất, bằng
      // điểm thì lấy bài nộp sớm hơn). Chấm lại bài đó bằng gradeExam —
      // đáp án học sinh lưu theo thứ tự gốc nên đề có đảo vẫn chấm đúng;
      // điểm phổ điểm/xếp hạng là finalTotalOf (gồm tự luận đã chấm).
      // Chấm lại toàn bộ bài nộp của đề theo đáp án HIỆN TẠI (anh Sinh yêu
      // cầu tối 05/12/2026 sau vụ sửa đáp án Phần II của Đề 01: điểm đã lưu
      // chấm theo đáp án tại thời điểm nộp nên lệch với đáp án đã sửa —
      // Khoa đúng hết Phần II mà điểm lưu chỉ 3,5). Chỉ cập nhật
      // scorePart1/2/3 + total; điểm tự luận (essayScore) giữ nguyên.
      const regradeMatch = p.match(/^\/api\/admin\/exams\/([a-z0-9-]+)\/regrade$/i);
      if (regradeMatch && req.method === 'POST') {
        const exams = await loadExams(); const exam = exams.find((e) => e.id === regradeMatch[1]);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        const r = await regradeExamSubs(exam, subs);
        return send(res, 200, { ok: true, total: r.total, changed: r.changed });
      }
      const analyticsMatch = p.match(/^\/api\/admin\/exams\/([a-z0-9-]+)\/analytics$/i);
      if (analyticsMatch && req.method === 'GET') {
        const exams = await loadExams(); const exam = exams.find((e) => e.id === analyticsMatch[1]);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        const esubs = subs.filter((s) => s.examId === exam.id);
        // Khóa gộp học sinh: cùng quy tắc với phía trang quản lý
        // (normNameKey/normClassKey bên admin.js) — server chưa có hai
        // hàm đó nên dựng tại chỗ từ smasStripAccents.
        const nameKey = (v) => smasStripAccents(v).toLowerCase().replace(/\s+/g, ' ').trim();
        const classKey = (v) => String(v || '').toUpperCase().replace(/\s+/g, '');
        const bestByStudent = new Map();
        for (const s of esubs) {
          const key = nameKey(s.name) + '|' + classKey(s.className);
          const cur = bestByStudent.get(key);
          if (!cur || finalTotalOf(s) > finalTotalOf(cur)
            || (finalTotalOf(s) === finalTotalOf(cur) && String(s.submittedAt) < String(cur.submittedAt))) {
            bestByStudent.set(key, s);
          }
        }
        const best = [...bestByStudent.values()];
        const n = best.length;
        const pct = (c) => (n ? Math.round((c / n) * 1000) / 10 : 0);
        const graded = best.map((s) => ({ s, g: gradeExam(exam, s.answers || {}) }));
        const cnt = (fn) => graded.reduce((acc, x) => acc + (fn(x.g) ? 1 : 0), 0);
        const q1 = (exam.part1 || []).map((q, i) => pct(cnt((g) => g.detail.part1[i])));
        const q2 = (exam.part2 || []).map((q, i) => ({
          full: pct(cnt((g) => g.detail.part2[i].correctCount === q.items.length)),
          items: q.items.map((it, j) => pct(cnt((g) => g.detail.part2[i].items[j]))),
        }));
        const q3 = (exam.part3 || []).map((q, i) => pct(cnt((g) => g.detail.part3[i])));
        const students = graded.map(({ s }) => ({
          name: s.name, className: s.className, score: finalTotalOf(s),
          durationSec: typeof s.durationSec === 'number' ? s.durationSec : null,
          submittedAt: s.submittedAt,
        }));
        const bandOf = (v) => (v < 5 ? 0 : v < 6.5 ? 1 : v < 8 ? 2 : 3);
        const bandLabels = ['Dưới 5', 'Từ 5 đến dưới 6,5', 'Từ 6,5 đến dưới 8', 'Từ 8 trở lên'];
        const scores = students.map((x) => x.score);
        const byClass = new Map();
        for (const st of students) {
          const key = classKey(st.className) || '—';
          if (!byClass.has(key)) byClass.set(key, { className: st.className || '—', scores: [] });
          byClass.get(key).scores.push(st.score);
        }
        const perClass = [...byClass.values()].map((c) => ({
          className: c.className, count: c.scores.length,
          avg: round2(c.scores.reduce((a, b) => a + b, 0) / c.scores.length),
          max: Math.max(...c.scores),
          bands: [0, 1, 2, 3].map((b) => c.scores.filter((v) => bandOf(v) === b).length),
        })).sort((a, b) => a.className.localeCompare(b.className, 'vi'));
        return send(res, 200, {
          examId: exam.id, title: exam.title, count: n, attempts: esubs.length,
          avg: n ? round2(scores.reduce((a, b) => a + b, 0) / n) : null,
          max: n ? Math.max(...scores) : null, min: n ? Math.min(...scores) : null,
          bands: bandLabels.map((label, b) => ({ label, n: scores.filter((v) => bandOf(v) === b).length })),
          perClass, questions: { part1: q1, part2: q2, part3: q3 }, students,
          pendingEssay: (exam.part4 && exam.part4.length)
            ? best.filter((s) => s.essayScore === null || s.essayScore === undefined).length : 0,
        });
      }
      const settingsMatch = p.match(/^\/api\/admin\/exams\/([a-z0-9-]+)\/answer-settings$/i);
      if (settingsMatch && req.method === 'POST') {
        const body = await readBody(req);
        const exams = await loadExams(); const exam = exams.find((e) => e.id === settingsMatch[1]);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        const settings = normalizeAnswerSettings(body);
        if (settings.errs.length) return send(res, 400, { error: settings.errs.join('; ') });
        exam.showAnswers = settings.showAnswers;
        exam.answersReleaseAt = settings.answersReleaseAt;
        exam.answersMinScore = settings.answersMinScore;
        await saveExams(exams);
        return send(res, 200, { ok: true, exam: examSummary(exam, subs) });
      }
      // Giáo viên bật/tắt đảo đề (trộn thứ tự câu và đáp án) của một đề
      const shuffleMatch = p.match(/^\/api\/admin\/exams\/([a-z0-9-]+)\/shuffle-settings$/i);
      if (shuffleMatch && req.method === 'POST') {
        const body = await readBody(req);
        const exams = await loadExams(); const exam = exams.find((e) => e.id === shuffleMatch[1]);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        if (!body || typeof body.shuffle !== 'boolean')
          return send(res, 400, { error: 'shuffle phải là true hoặc false (bật/tắt đảo đề)' });
        exam.shuffle = body.shuffle;
        await saveExams(exams);
        return send(res, 200, { ok: true, exam: examSummary(exam, subs) });
      }
      // Giáo viên đặt lịch tự mở đề (đề đang tắt sẽ tự bật khi đến giờ —
      // xem activateDueExams). openAt = null để huỷ lịch. Đặt giờ đã qua
      // thì mở đề ngay. Đề đang mở thì không đặt lịch.
      const scheduleMatch = p.match(/^\/api\/admin\/exams\/([a-z0-9-]+)\/open-schedule$/i);
      if (scheduleMatch && req.method === 'POST') {
        const body = await readBody(req);
        const exams = await loadExams(); const exam = exams.find((e) => e.id === scheduleMatch[1]);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        if (!body || (body.openAt !== null && typeof body.openAt !== 'string'))
          return send(res, 400, { error: 'openAt phải là mốc thời gian ISO hoặc null (huỷ lịch)' });
        if (body.openAt === null || body.openAt.trim() === '') {
          exam.openAt = null;
          await saveExams(exams);
          return send(res, 200, { ok: true, exam: examSummary(exam, subs) });
        }
        const t = new Date(body.openAt).getTime();
        if (!Number.isFinite(t)) return send(res, 400, { error: 'Thời gian mở đề không hợp lệ' });
        if (exam.active !== false) return send(res, 400, { error: 'Đề đang mở — chỉ đặt lịch cho đề đang tắt' });
        if (Array.isArray(exam.part4) && exam.part4.length && !partScoresOf(exam))
          return send(res, 400, { error: 'Đề có Phần IV tự luận: thầy/cô nhập điểm cho 4 phần (tổng đúng 10) ở mục "Điểm từng phần" trong thẻ của đề này trước khi hẹn giờ mở đề' });
        if (offScaleExam(exam)) return send(res, 400, { error: offScaleError(exam) });
        if (t <= Date.now()) {
          exam.active = true;
          exam.openAt = null;
        } else {
          exam.openAt = new Date(t).toISOString();
        }
        await saveExams(exams);
        return send(res, 200, { ok: true, exam: examSummary(exam, subs) });
      }
      // Giáo viên đặt lịch tự tắt đề (đề đang mở sẽ tự tắt khi đến giờ —
      // xem activateDueExams; anh Sinh yêu cầu 05/12/2026, nút đặt ngay
      // sau nút hẹn giờ mở đề). closeAt = null để huỷ lịch. Đặt giờ đã
      // qua thì tắt đề ngay. Đề đang tắt thì không đặt lịch.
      const closeScheduleMatch = p.match(/^\/api\/admin\/exams\/([a-z0-9-]+)\/close-schedule$/i);
      if (closeScheduleMatch && req.method === 'POST') {
        const body = await readBody(req);
        const exams = await loadExams(); const exam = exams.find((e) => e.id === closeScheduleMatch[1]);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        if (!body || (body.closeAt !== null && typeof body.closeAt !== 'string'))
          return send(res, 400, { error: 'closeAt phải là mốc thời gian ISO hoặc null (huỷ lịch)' });
        if (body.closeAt === null || body.closeAt.trim() === '') {
          exam.closeAt = null;
          await saveExams(exams);
          return send(res, 200, { ok: true, exam: examSummary(exam, subs) });
        }
        const t = new Date(body.closeAt).getTime();
        if (!Number.isFinite(t)) return send(res, 400, { error: 'Thời gian tắt đề không hợp lệ' });
        if (exam.active !== true) return send(res, 400, { error: 'Đề đang tắt — chỉ đặt lịch tắt cho đề đang mở' });
        if (t <= Date.now()) {
          exam.active = false;
          exam.closeAt = null;
        } else {
          exam.closeAt = new Date(t).toISOString();
        }
        await saveExams(exams);
        return send(res, 200, { ok: true, exam: examSummary(exam, subs) });
      }
      // Bật/tắt chấm tự luận tự động bằng AI cho đề có Phần IV.
      const essaySettingsMatch = p.match(/^\/api\/admin\/exams\/([a-z0-9-]+)\/essay-settings$/i);
      if (essaySettingsMatch && req.method === 'POST') {
        const body = await readBody(req);
        const exams = await loadExams(); const exam = exams.find((e) => e.id === essaySettingsMatch[1]);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        if (!body || typeof body.essayAuto !== 'boolean')
          return send(res, 400, { error: 'essayAuto phải là true hoặc false' });
        exam.essayAuto = body.essayAuto;
        await saveExams(exams);
        return send(res, 200, { ok: true, exam: examSummary(exam, subs) });
      }


      // Trộn nhanh KHÔNG lưu đề: giáo viên chọn file Word ngay trong tab
      // Trộn đề, máy chủ đọc file trong bộ nhớ, trộn và trả file zip về;
      // đề và hình KHÔNG được lưu vào kho (hợp với giáo viên ngại lộ đề).
      if (p === '/api/admin/shuffle-quick' && req.method === 'POST') {
        const body = await readBody(req, 32 * 1024 * 1024);
        if (!body || typeof body.docxBase64 !== 'string' || !body.docxBase64)
          return send(res, 400, { error: 'Chưa chọn file Word (.docx)' });
        let examData;
        try {
          // File Word kiểu mới không còn phần thông tin đề: nhận thêm tiêu
          // đề/môn/thời gian giáo viên gõ ngay trong tab trộn nhanh.
          const fm = { id: 'tron-nhanh' };
          if (typeof body.title === 'string' && body.title.trim()) fm.title = body.title.trim().slice(0, 200);
          if (typeof body.subject === 'string' && body.subject.trim()) fm.subject = body.subject.trim().slice(0, 100);
          if (typeof body.grade === 'string' && body.grade.trim()) fm.grade = body.grade.trim().slice(0, 50);
          const dur = parseInt(body.durationMinutes, 10);
          if (dur > 0 && dur <= 600) fm.durationMinutes = dur;
          examData = parseDocxExam(Buffer.from(body.docxBase64, 'base64'), fm);
        } catch (e) {
          return send(res, 400, { error: 'Không đọc được file Word: ' + e.message });
        }
        const pendingImages = examData._pendingImages || [];
        delete examData._pendingImages;
        const errs = validateExam(examData);
        if (errs.length) return send(res, 400, { error: errs.join('; ') });
        // ID tạm chỉ để làm hạt giống trộn và tra hình trong bộ nhớ.
        examData.id = 'tron-nhanh-' + Math.random().toString(36).slice(2, 10);
        const bucket = {};
        for (const im of pendingImages) bucket[im.fileName] = { contentType: im.contentType, dataBase64: im.data.toString('base64') };
        const imgStore = { [examData.id]: bucket };
        const count = Math.min(24, Math.max(1, parseInt(body.count, 10) || 4));
        const start = Math.min(9999, Math.max(1, parseInt(body.startCode, 10) || 101));
        const variants = [];
        for (let i = 0; i < count; i++) variants.push(makeVariant(examData, start + i));
        const files = [];
        for (const v of variants) files.push({ name: `de-${v.code}.docx`, data: await buildExamDocx(examData, v, imgStore) });
        files.push({ name: 'bang-dap-an.docx', data: buildKeyDocx(examData, variants) });
        if (body.smas === true) files.push({ name: 'phieu-soi-dap-an.docx', data: buildSmasKeyDocx(examData, variants) });
        if (body.tnmaker === true) files.push({ name: 'dap-an-tnmaker.xlsx', data: buildTnmakerXlsx(examData, variants) });
        const zip = zipBuffers(files);
        await bumpUsage(me.id, 'shuffles');
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="tron-de-nhanh.zip"',
          'Content-Length': zip.length,
        });
        return res.end(zip);
      }

      // Trộn đề: sinh bộ mã đề để in giấy từ một đề gốc (tab Trộn đề).
      const shuffleExportMatch = p.match(/^\/api\/admin\/exams\/([a-z0-9-]+)\/shuffle-export$/i);
      if (shuffleExportMatch && req.method === 'POST') {
        const body = await readBody(req);
        const exams = await loadExams(); const exam = exams.find((e) => e.id === shuffleExportMatch[1]);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        const count = Math.min(24, Math.max(1, parseInt(body && body.count, 10) || 4));
        const start = Math.min(9999, Math.max(1, parseInt(body && body.startCode, 10) || 101));
        const variants = [];
        for (let i = 0; i < count; i++) variants.push(makeVariant(exam, start + i));
        const imgStore = await loadExamImages().catch(() => ({}));
        const files = [];
        for (const v of variants) files.push({ name: `de-${v.code}.docx`, data: await buildExamDocx(exam, v, imgStore) });
        files.push({ name: 'bang-dap-an.docx', data: buildKeyDocx(exam, variants) });
        if (body && body.smas === true) files.push({ name: 'phieu-soi-dap-an.docx', data: buildSmasKeyDocx(exam, variants) });
        if (body && body.tnmaker === true) files.push({ name: 'dap-an-tnmaker.xlsx', data: buildTnmakerXlsx(exam, variants) });
        const zip = zipBuffers(files);
        await bumpUsage(me.id, 'shuffles');
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="tron-de-${exam.id}.zip"`,
          'Content-Length': zip.length,
        });
        return res.end(zip);
      }
      // Bật/tắt yêu cầu mã học sinh cho một đề.
      const codeSettingsMatch = p.match(/^\/api\/admin\/exams\/([a-z0-9-]+)\/code-settings$/i);
      if (codeSettingsMatch && req.method === 'POST') {
        const body = await readBody(req);
        const exams = await loadExams(); const exam = exams.find((e) => e.id === codeSettingsMatch[1]);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        if (!body || typeof body.requireCode !== 'boolean')
          return send(res, 400, { error: 'requireCode phải là true hoặc false' });
        exam.requireCode = body.requireCode;
        await saveExams(exams);
        return send(res, 200, { ok: true, exam: examSummary(exam, subs) });
      }
      // ===== Mã học sinh chống nhập hộ =====
      // Giáo viên nạp danh sách lớp một lần (mỗi dòng: Họ tên | Lớp, hoặc
      // chỉ họ tên kèm lớp mặc định) -> mỗi học sinh nhận một mã 6 số.
      // Quản trị thấy mọi mã; giáo viên chỉ thấy và xoá được mã của mình.
      if (p === '/api/admin/student-codes' && req.method === 'GET') {
        const map = await loadStudentCodes();
        // Mã học sinh cũng theo quy tắc riêng tư theo chủ sở hữu như đề
        // và bài nộp (anh Sinh chốt 03/12/2026, nhắc lại 06/12/2026 khi
        // thấy 83 mã của giáo viên khác hiện ở trang quản trị): mỗi
        // giáo viên — kể cả quản trị — chỉ thấy mã của chính mình.
        const items = Object.entries(map)
          .filter(([, r]) => r.ownerId === me.id)
          .map(([code, r]) => ({ code, name: r.name, className: r.className, ownerId: r.ownerId }));
        items.sort((a, b) => (a.className + a.name).localeCompare(b.className + b.name, 'vi'));
        return send(res, 200, items);
      }
      if (p === '/api/admin/student-codes/import' && req.method === 'POST') {
        const body = await readBody(req);
        const defClass = String((body && body.className) || '').trim().slice(0, 30);
        const lines = String((body && body.text) || '').split(/\r?\n/).slice(0, 600);
        const map = await loadStudentCodes();
        const created = [];
        let skipped = 0;
        for (const line of lines) {
          const parts = line.split(/[|\t,;]/).map((s) => s.trim());
          const nm = (parts[0] || '').slice(0, 80);
          const cls = (parts[1] || defClass || '').slice(0, 30);
          if (!nm || !cls) { if (line.trim()) skipped++; continue; }
          let code = '';
          for (let tries = 0; tries < 20 && !code; tries++) {
            const cand = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
            if (!map[cand]) code = cand;
          }
          if (!code) { skipped++; continue; }
          map[code] = { name: nm, className: cls, ownerId: me.id };
          created.push({ code, name: nm, className: cls });
        }
        await saveStudentCodes(map);
        return send(res, 201, { ok: true, created, skipped });
      }
      const stuCodeMatch = p.match(/^\/api\/admin\/student-codes\/([A-Za-z0-9]{6,12})$/);
      if (stuCodeMatch && req.method === 'DELETE') {
        const map = await loadStudentCodes();
        const rec = map[stuCodeMatch[1]];
        if (!rec || rec.ownerId !== me.id) return send(res, 404, { error: 'Không tìm thấy mã' });
        delete map[stuCodeMatch[1]];
        await saveStudentCodes(map);
        return send(res, 200, { ok: true });
      }
      if (p === '/api/admin/student-codes' && req.method === 'DELETE') {
        const map = await loadStudentCodes();
        const onlyClass = url.searchParams.get('className');
        let n = 0;
        for (const [code, r] of Object.entries(map)) {
          if (r.ownerId === me.id && (!onlyClass || (r.className || '(không ghi lớp)') === onlyClass)) { delete map[code]; n++; }
        }
        await saveStudentCodes(map);
        return send(res, 200, { ok: true, deleted: n });
      }
      // Giáo viên sửa TRỰC TIẾP nội dung đề ngay trong chế độ xem trước
      // (kiểu Azota — anh Sinh chốt bản A ngày 30/11/2026): GET lấy toàn bộ
      // nội dung kèm đáp án để hiển thị form sửa; POST lưu bản đã sửa.
      // Phạm vi: chỉ sửa nội dung/đáp án/lời giải của các câu ĐÃ CÓ — số
      // câu, số phương án, số ý và hình minh họa giữ nguyên (hình lấy từ
      // bản đang lưu, không nhận từ dữ liệu gửi lên). Bài đã nộp chấm theo
      // đáp án tại thời điểm nộp và điểm đã lưu trong bài nộp, nên sửa đề
      // không đổi điểm cũ — chỉ áp cho các lượt thi từ lúc lưu.
      const contentMatch = p.match(/^\/api\/admin\/exams\/([a-z0-9-]+)\/content$/i);
      if (contentMatch && req.method === 'GET') {
        const exam = (await loadExams()).find((e) => e.id === contentMatch[1]);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        return send(res, 200, { part1: exam.part1, part2: exam.part2, part3: exam.part3, ...(Array.isArray(exam.part4) && exam.part4.length ? { part4: exam.part4 } : {}) });
      }
      if (contentMatch && req.method === 'POST') {
        const body = await readBody(req);
        const exams = await loadExams(); const exam = exams.find((e) => e.id === contentMatch[1]);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        const sigBefore = answersSignature(exam);
        const merged = mergeEditedContent(exam, body || {});
        if (merged.errs.length) return send(res, 400, { error: merged.errs.join('; ') });
        exam.part1 = merged.part1; exam.part2 = merged.part2; exam.part3 = merged.part3;
        if (merged.part4) exam.part4 = merged.part4;
        // Nội dung đã đổi thì báo cáo duyệt AI cũ không còn khớp với đề nữa
        delete exam.aiReview;
        await saveExams(exams);
        // TỰ ĐỘNG chấm lại (anh Sinh chốt tối 05/12/2026): lần lưu này có
        // đổi ĐÁP ÁN thì chấm lại ngay toàn bộ bài nộp của đề theo đáp án
        // mới — điểm tự chạy theo đáp án, không cần ai ấn nút chấm lại.
        // Chỉ sửa nội dung/lời giải (đáp án giữ nguyên) thì không chấm lại.
        let regraded = null;
        if (answersSignature(exam) !== sigBefore) {
          regraded = await regradeExamSubs(exam, await loadSubs());
        }
        return send(res, 200, { ok: true, ...(regraded ? { regraded } : {}) });
      }
      // Báo cáo duyệt AI đầy đủ của một đề (danh sách đề chỉ kèm bản tóm tắt
      // đếm số lỗi/lưu ý; trang quản lý gọi endpoint này khi mở báo cáo)
      const aiReportMatch = p.match(/^\/api\/admin\/exams\/([a-z0-9-]+)\/ai-review$/i);
      if (aiReportMatch && req.method === 'GET') {
        const exam = (await loadExams()).find((e) => e.id === aiReportMatch[1]);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        return send(res, 200, { aiReview: exam.aiReview || null });
      }
      // Xoá hàng loạt đề (anh Sinh yêu cầu 07/12/2026): tích chọn nhiều
      // đề trong danh sách rồi xoá một lần cho nhanh (dọn các đề test).
      // Chỉ xoá đề người gọi quản lý được (canManage); id lạ/không thuộc
      // quyền thì bỏ qua và báo lại trong skipped. Bài nộp của các đề bị
      // xoá vẫn giữ lại, giống hệt xoá lẻ.
      if (p === '/api/admin/exams/bulk-delete' && req.method === 'POST') {
        const body = await readBody(req);
        const ids = Array.isArray(body && body.ids) ? [...new Set(body.ids.filter((x) => typeof x === 'string'))].slice(0, 200) : [];
        if (!ids.length) return send(res, 400, { error: 'Chưa chọn đề nào' });
        const exams = await loadExams();
        const byId = new Map(exams.map((e) => [e.id, e]));
        const deleted = []; const skipped = [];
        for (const id of ids) {
          const e = byId.get(id);
          if (e && canManage(e)) deleted.push(id); else skipped.push(id);
        }
        if (deleted.length) {
          const delSet = new Set(deleted);
          await saveExams(exams.filter((e) => !delSet.has(e.id)));
          for (const id of deleted) await deleteExamImagesFor(id).catch(() => {});
        }
        return send(res, 200, { ok: true, deleted, skipped });
      }
      const examAdminMatch = p.match(/^\/api\/admin\/exams\/([a-z0-9-]+)$/i);
      if (examAdminMatch && req.method === 'PATCH') {
        const body = await readBody(req);
        const exams = await loadExams(); const exam = exams.find((e) => e.id === examAdminMatch[1]);
        if (!exam || !canManage(exam)) return send(res, 404, { error: 'Không tìm thấy đề' });
        // Phân bổ điểm 4 phần (bạn chốt 07/12/2026 cho đề có Phần IV;
        // mở rộng cho MỌI đề cùng ngày để đề thuần trắc nghiệm lệch
        // thang — vd 30 câu chỉ Phần I — cũng quy về đúng 10 được):
        // giáo viên nhập điểm từng phần, tổng phải đúng 10; khi chấm,
        // web tự chia đều trong từng phần theo đúng quy định.
        let psTouched = false;
        if (body.partScores !== undefined) {
          psTouched = true;
          if (body.partScores === null) delete exam.partScores;
          else {
            const pso = body.partScores || {};
            const v = ['p1', 'p2', 'p3', 'p4'].map((k) => (typeof pso[k] === 'number' ? pso[k] : parseFloat(String(pso[k]).replace(',', '.'))));
            if (v.some((x) => !Number.isFinite(x) || x < 0 || x > 10))
              return send(res, 400, { error: 'Điểm từng phần phải là số từ 0 đến 10' });
            if (Math.abs(v[0] + v[1] + v[2] + v[3] - 10) > 0.001)
              return send(res, 400, { error: 'Tổng điểm 4 phần phải đúng 10 — thầy/cô kiểm tra lại' });
            exam.partScores = { p1: round2(v[0]), p2: round2(v[1]), p3: round2(v[2]), p4: round2(v[3]) };
          }
        }
        // Sửa môn của đề (17/12/2026, sau vụ Đề 03 nạp nhầm nhãn Vật lí
        // mà không có đường sửa): giáo viên sửa ngay trên thẻ đề.
        if (typeof body.subject === 'string' && body.subject.trim())
          exam.subject = body.subject.trim().slice(0, 60);
        // Phân lớp cho đề (07/12/2026): danh sách lớp giáo viên phân
        // cho đề này; học sinh sẽ chọn lớp trong danh sách. Mảng rỗng
        // = xoá phân lớp, học sinh tự gõ lớp như trước.
        if (body.classes !== undefined) {
          if (!Array.isArray(body.classes)) return send(res, 400, { error: 'Danh sách lớp không hợp lệ' });
          const cleaned = [];
          for (const c of body.classes) {
            const t = String(c || '').trim().slice(0, 30);
            if (t && !cleaned.includes(t)) cleaned.push(t);
            if (cleaned.length >= 50) break;
          }
          if (cleaned.length) exam.classes = cleaned; else delete exam.classes;
        }
        // Bật/tắt tay thì lịch mở/tắt đề (nếu có) hết hiệu lực — giáo
        // viên đã tự quyết định trạng thái, để lịch cũ sẽ gây khó hiểu.
        if (typeof body.active === 'boolean') {
          // Đề có Phần IV mà chưa phân bổ điểm (tổng 10) thì chưa mở
          // cho học sinh — tránh tổng điểm cuối vượt thang 10.
          if (body.active === true && Array.isArray(exam.part4) && exam.part4.length && !partScoresOf(exam))
            return send(res, 400, { error: 'Đề có Phần IV tự luận: thầy/cô nhập điểm cho 4 phần (tổng đúng 10) ở mục "Điểm từng phần" trong thẻ của đề này trước khi mở đề' });
          if (body.active === true && offScaleExam(exam))
            return send(res, 400, { error: offScaleError(exam) });
          exam.active = body.active; exam.openAt = null; exam.closeAt = null;
          // Tắt tay cũng ghi mốc tắt để học sinh đã vào làm trước đó vẫn
          // nộp được trong khoảng ân hạn (bạn chốt 13/12/2026).
          exam.closedAt = body.active ? null : new Date().toISOString();
        }
        await saveExams(exams);
        // Đổi phân bổ điểm (đặt mới hay xoá) thì chấm lại ngay toàn bộ
        // bài nộp của đề theo thang mới — cùng nguyên tắc tự chấm lại
        // khi đổi đáp án — để mọi bài nộp cùng một thang điểm.
        const regraded = psTouched ? await regradeExamSubs(exam, await loadSubs()) : null;
        return send(res, 200, { ok: true, exam: examSummary(exam, subs), ...(regraded ? { regraded } : {}) });
      }
      if (examAdminMatch && req.method === 'DELETE') {
        const exams = await loadExams(); const idx = exams.findIndex((e) => e.id === examAdminMatch[1]);
        if (idx < 0 || !canManage(exams[idx])) return send(res, 404, { error: 'Không tìm thấy đề' });
        exams.splice(idx, 1); await saveExams(exams);
        // Xoá luôn các hình đã tải lên của đề này (hình trích từ file Word);
        // lỗi xoá hình không được làm hỏng việc xoá đề đã xong ở trên.
        await deleteExamImagesFor(examAdminMatch[1]).catch(() => {});
        return send(res, 200, { ok: true });
      }

      // Bài nộp: mỗi tài khoản (kể cả quản trị) chỉ thấy bài nộp thuộc các
      // đề của mình; đề đã bị xoá thì không xem được bài nộp nữa.
      const examsForSubs = await loadExams();
      const examById = new Map(examsForSubs.map((e) => [e.id, e]));
      const subVisible = (s) => {
        const exam = examById.get(s.examId);
        return Boolean(exam) && ownerOf(exam) === me.id;
      };

      if (req.method === 'GET' && p === '/api/admin/submissions') {
        const examId = url.searchParams.get('examId');
        let list = [...subs].reverse().filter(subVisible);
        if (examId) list = list.filter((s) => s.examId === examId);
        // Danh sách KHÔNG kèm ảnh bài tự luận Phần IV (base64 rất nặng, cả
        // lớp nộp kèm ảnh sẽ phình dữ liệu tải về): mỗi câu chỉ giữ phần chữ
        // và SỐ ảnh; xem ảnh đầy đủ ở chi tiết từng bài nộp
        list = list.map((s) => {
          if (!s.answers || !Array.isArray(s.answers.part4)) return s;
          return { ...s, answers: { ...s.answers, part4: s.answers.part4.map((e) => ({ text: e && typeof e.text === 'string' ? e.text : '', imageCount: e && Array.isArray(e.images) ? e.images.length : 0 })) } };
        });
        return send(res, 200, list);
      }
      // Giáo viên chấm điểm tự luận (Phần IV) cho một bài nộp: điểm trắc
      // nghiệm đã có sẵn lúc nộp; điểm này cộng thêm vào tổng. Gửi
      // essayScore = null (hoặc chuỗi rỗng) để xoá điểm đã chấm.
      const essayMatch = p.match(/^\/api\/admin\/submissions\/([0-9a-f-]+)\/essay-score$/i);
      if (essayMatch && req.method === 'POST') {
        const sub = subs.find((s) => s.id === essayMatch[1]);
        if (!sub || !subVisible(sub)) return send(res, 404, { error: 'Không tìm thấy bài nộp' });
        const subExam = examById.get(sub.examId);
        if (!subExam || !Array.isArray(subExam.part4) || !subExam.part4.length)
          return send(res, 400, { error: 'Đề của bài nộp này không có Phần IV tự luận' });
        const body = await readBody(req);
        const raw = body ? body.essayScore : undefined;
        if (raw === null || raw === '' || raw === undefined) {
          sub.essayScore = null;
          delete sub.essayGradedAt;
          delete sub.essayGradedBy;
        } else {
          const v = typeof raw === 'number' ? raw : parseFloat(String(raw).replace(',', '.'));
          const essayCap = partScoresOf(subExam) ? partScoresOf(subExam).p4 : 10;
          if (!Number.isFinite(v) || v < 0 || v > essayCap) return send(res, 400, { error: `Điểm tự luận phải là số từ 0 đến ${essayCap} (điểm tối đa của Phần IV ở đề này)` });
          sub.essayScore = round2(v);
          sub.essayGradedAt = new Date().toISOString();
          sub.essayGradedBy = me.displayName || me.username || me.id;
        }
        await addSub(sub); // HSET đúng một bài nộp — không đụng các bài khác
        return send(res, 200, { ok: true, essayScore: typeof sub.essayScore === 'number' ? sub.essayScore : null, finalTotal: finalTotalOf(sub) });
      }
      // Nhận xét của giáo viên cho từng câu/ý của một bài nộp (bạn chốt
      // 15/12/2026): giáo viên ấn vào câu sai trong chi tiết bài nộp,
      // viết nhận xét; học sinh xem lại bài thấy ngay dưới câu đó.
      // Khoá câu: p1-<i> / p2-<i>-<j> / p3-<i> / p4-<i> theo thứ tự gốc.
      // Gửi text rỗng là xoá nhận xét của câu đó.
      const cmtMatch = p.match(/^\/api\/admin\/submissions\/([0-9a-f-]+)\/comment$/i);
      if (cmtMatch && req.method === 'POST') {
        const sub = subs.find((s) => s.id === cmtMatch[1]);
        if (!sub || !subVisible(sub)) return send(res, 404, { error: 'Không tìm thấy bài nộp' });
        const body = await readBody(req);
        const key = String((body && body.key) || '');
        if (!/^(p[1234]-\d{1,3}(-\d{1,2})?|overall)$/.test(key)) return send(res, 400, { error: 'Câu không hợp lệ' });
        const text = String((body && body.text) || '').trim().slice(0, 1000);
        if (!sub.teacherComments || typeof sub.teacherComments !== 'object') sub.teacherComments = {};
        if (text) sub.teacherComments[key] = text;
        else delete sub.teacherComments[key];
        sub.teacherCommentAt = new Date().toISOString();
        await addSub(sub);
        return send(res, 200, { ok: true, teacherComments: sub.teacherComments });
      }
      // AI chấm tự luận Phần IV: giáo viên bấm nút trong chi tiết bài nộp,
      // máy chủ gửi câu hỏi + hướng dẫn chấm + bài làm (chữ và ảnh) cho
      // Gemini và trả về điểm ĐỀ XUẤT kèm nhận xét. Endpoint này KHÔNG
      // lưu điểm — giáo viên xem, sửa nếu cần rồi lưu bằng endpoint
      // essay-score như chấm tay.
      const aiGradeMatch = p.match(/^\/api\/admin\/submissions\/([0-9a-f-]+)\/ai-grade$/i);
      if (aiGradeMatch && req.method === 'POST') {
        const sub = subs.find((s) => s.id === aiGradeMatch[1]);
        if (!sub || !subVisible(sub)) return send(res, 404, { error: 'Không tìm thấy bài nộp' });
        const subExam = examById.get(sub.examId);
        if (!subExam || !Array.isArray(subExam.part4) || !subExam.part4.length)
          return send(res, 400, { error: 'Đề của bài nộp này không có Phần IV tự luận' });
        if (!GEMINI_API_KEY) return send(res, 400, { error: 'Chưa cấu hình khoá Gemini nên chưa chấm bằng AI được' });
        const built = buildEssayGradeParts(subExam, sub);
        try {
          const { grade, model } = await callGeminiGrade(built.parts, built.count, built.maxEach);
          return send(res, 200, { ok: true, suggested: grade, model });
        } catch (e) {
          return send(res, e.aiStatus || 502, { error: e.message });
        }
      }
      if (p === '/api/admin/submissions/orphans' && (req.method === 'GET' || req.method === 'POST')) {
        // Bài nộp của đề đã xoá: quản trị xem số lượng theo mã đề và xoá
        // hẳn khi chốt (22/12/2026). Chỉ quản trị chính.
        if (me.role !== 'admin') return send(res, 403, { error: 'Chỉ quản trị' });
        const orphans = subs.filter((s) => !examById.has(s.examId));
        const byExam = {};
        for (const s of orphans) byExam[s.examId] = (byExam[s.examId] || 0) + 1;
        if (req.method === 'GET') return send(res, 200, { total: orphans.length, byExam });
        const body = await readBody(req).catch(() => ({}));
        const only = Array.isArray(body && body.examIds) && body.examIds.length ? new Set(body.examIds) : null;
        const doomed = orphans.filter((s) => !only || only.has(s.examId));
        if (doomed.length) await deleteSubsByIds(doomed.map((s) => s.id));
        return send(res, 200, { ok: true, deleted: doomed.length, byExam });
      }
      if (req.method === 'DELETE' && p === '/api/admin/submissions') {
        // Xoá hàng loạt bài nộp theo bộ lọc đề hiện tại (không có examId = mọi đề trong phạm vi quyền của người dùng).
        // Chỉ HDEL đúng các field thuộc diện xoá: bài nộp đến SAU thời điểm
        // đọc danh sách vẫn an toàn, không bị ghi đè như cách ghi lại cả mảng.
        const examId = url.searchParams.get('examId');
        const doomed = subs.filter((s) => subVisible(s) && (!examId || s.examId === examId));
        if (doomed.length) await deleteSubsByIds(doomed.map((s) => s.id));
        return send(res, 200, { ok: true, deleted: doomed.length });
      }
      const subMatch = p.match(/^\/api\/admin\/submissions\/([0-9a-f-]+)$/i);
      if (subMatch && req.method === 'GET') {
        const sub = subs.find((s) => s.id === subMatch[1]);
        if (!sub || !subVisible(sub)) return send(res, 404, { error: 'Không tìm thấy bài nộp' });
        const exam = examById.get(sub.examId);
        return send(res, 200, { submission: sub, correctAnswers: exam ? answerKey(exam) : null, exam: exam ? publicExam(exam) : null, detail: exam ? gradeExam(exam, sub.answers || {}).detail : null });
      }
      if (subMatch && req.method === 'DELETE') {
        const sub = subs.find((s) => s.id === subMatch[1]);
        if (!sub || !subVisible(sub)) return send(res, 404, { error: 'Không tìm thấy bài nộp' });
        await deleteSubsByIds([sub.id]);
        return send(res, 200, { ok: true });
      }

      if (req.method === 'GET' && p === '/api/admin/export.csv') {
        const examId = url.searchParams.get('examId');
        let list = [...subs].filter(subVisible);
        if (examId) list = list.filter((s) => s.examId === examId);
        // Lọc thêm theo lớp khi trang quản lý đang chọn một lớp ở tab
        // Kết quả thi HS (anh Sinh yêu cầu 06/12/2026).
        const classParam = url.searchParams.get('class');
        if (classParam) {
          const ck = (v) => String(v || '').toUpperCase().replace(/\s+/g, '');
          const wanted = classParam.split(',').map(ck).filter(Boolean);
          list = list.filter((s) => wanted.includes(ck(s.className)));
        }
        const rows = [['Thời gian nộp', 'Thời gian làm (phút)', 'Mã đề thi (examId)', 'Mã đề', 'Họ tên', 'Lớp', 'Phần I', 'Phần II', 'Phần III', 'Tổng điểm', 'Điểm tự luận', 'Tổng điểm cuối', 'Số lần rời tab thi', 'Số lần bị nhắc để yên bài']];
        for (const s of list) rows.push([s.submittedAt, typeof s.durationSec === 'number' ? Math.round(s.durationSec / 60) : '', s.examId, s.code || '', s.name, s.className, s.scorePart1, s.scorePart2, s.scorePart3, s.total, typeof s.essayScore === 'number' ? s.essayScore : '', finalTotalOf(s), s.violations ?? 0, s.idleWarns ?? 0]);
        const csv = '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="ket-qua${examId ? '-' + examId : ''}.csv"` });
        return res.end(Buffer.from(csv, 'utf8'));
      }

      // ===== Quản lý tài khoản giáo viên (chỉ quản trị) =====
      if (p === '/api/admin/users' || p.startsWith('/api/admin/users/') || p === '/api/admin/settings' || p === '/api/admin/usage-stats') {
        if (!isAdminRole) return send(res, 403, { error: 'Chỉ tài khoản quản trị mới quản lý được tài khoản giáo viên' });

        if (p === '/api/admin/settings') {
          if (req.method === 'GET')
            return send(res, 200, { requireApproval: (await loadSettings()).requireApproval === true });
          if (req.method === 'POST') {
            const body = await readBody(req);
            const s = await loadSettings();
            s.requireApproval = !!(body && body.requireApproval);
            await saveSettings(s);
            return send(res, 200, { ok: true, requireApproval: s.requireApproval });
          }
        }

        if (req.method === 'GET' && p === '/api/admin/users')
          return send(res, 200, users.map(publicUser));

        // Thống kê sử dụng cho quản trị: mỗi giáo viên đã đưa lên bao nhiêu
        // đề và học sinh đã nộp bao nhiêu lượt trên các đề đó. CHỈ số lượng,
        // tự tính lại mỗi lần xem; quản trị không xem nội dung đề/bài nộp.
        if (req.method === 'GET' && p === '/api/admin/usage-stats') {
          const allExams = await loadExams();
          const ownerByExam = new Map(allExams.map((e) => [e.id, ownerOf(e)]));
          const rows = new Map();
          const rowFor = (id, username, displayName) => {
            if (!rows.has(id)) rows.set(id, { id, username, displayName, exams: 0, submissions: 0 });
            return rows.get(id);
          };
          rowFor(SUPER_ADMIN.id, SUPER_ADMIN.username, SUPER_ADMIN.displayName);
          for (const u of users) rowFor(u.id, u.username, u.displayName);
          for (const e of allExams) { const r = rows.get(ownerOf(e)); if (r) r.exams += 1; }
          for (const s of subs) { const r = rows.get(ownerByExam.get(s.examId)); if (r) r.submissions += 1; }
          const allMatrices = await loadMatrices();
          for (const m of allMatrices) { const r = rows.get(m.ownerId); if (r) r.matrices = (r.matrices || 0) + 1; }
          const counters = await loadUsageCounters();
          for (const r of rows.values()) r.shuffles = (counters[r.id] && counters[r.id].shuffles) || 0;
          for (const r of rows.values()) if (r.matrices === undefined) r.matrices = 0;
          // Dung lượng từng giáo viên đang lưu (anh Sinh yêu cầu tối
          // 05/12/2026): cộng byte của đề + hình trong đề + bài nộp của
          // đề đó + ma trận, đúng như đang nằm trong kho dữ liệu, để
          // quản trị biết ai lưu nhiều mà gửi cảnh báo xoá bớt. Từ
          // 13/12/2026 tính thêm ngân hàng câu hỏi (nội dung câu + hình
          // của câu, hình nằm trong bucket mang id câu hỏi) theo yêu
          // cầu của bạn — trước đó phần này không nằm trong con số.
          const imgStore = await loadExamImages().catch(() => ({}));
          const bytesOf = (x) => Buffer.byteLength(JSON.stringify(x === undefined ? null : x));
          for (const e of allExams) { const r = rows.get(ownerOf(e)); if (r) r.storageBytes = (r.storageBytes || 0) + bytesOf(e) + bytesOf(imgStore[e.id] || {}); }
          for (const s of subs) { const r = rows.get(ownerByExam.get(s.examId)); if (r) r.storageBytes = (r.storageBytes || 0) + bytesOf(s); }
          for (const m of allMatrices) { const r = rows.get(m.ownerId); if (r) r.storageBytes = (r.storageBytes || 0) + bytesOf(m); }
          for (const r of rows.values()) {
            const bank = await loadQBank(r.id).catch(() => []);
            r.qbankQuestions = bank.length;
            for (const q of bank) r.storageBytes = (r.storageBytes || 0) + bytesOf(q) + bytesOf(imgStore[q.id] || {});
          }
          for (const r of rows.values()) if (r.storageBytes === undefined) r.storageBytes = 0;
          const totalStorageBytes = [...rows.values()].reduce((a, r) => a + (r.storageBytes || 0), 0);
          return send(res, 200, { rows: [...rows.values()], totalStorageBytes });
        }

        // Gửi cảnh báo cho một giáo viên (hiện ở đầu trang quản lý của
        // họ cho đến khi họ ấn Đã hiểu).
        const notifyMatch = p.match(/^\/api\/admin\/users\/([0-9a-f-]+)\/notify$/i);
        if (notifyMatch && req.method === 'POST') {
          const body = await readBody(req);
          const message = String((body && body.message) || '').trim().slice(0, 500);
          if (!message) return send(res, 400, { error: 'Nội dung cảnh báo không được để trống' });
          const user = users.find((u) => u.id === notifyMatch[1]);
          if (!user) return send(res, 404, { error: 'Không tìm thấy tài khoản' });
          const notices = await loadNotices();
          notices.push({ id: crypto.randomUUID(), toUserId: user.id, message, createdAt: new Date().toISOString() });
          await saveNotices(notices);
          return send(res, 201, { ok: true });
        }

        if (req.method === 'POST' && p === '/api/admin/users') {
          const body = await readBody(req);
          const username = String(body.username || '').trim().toLowerCase();
          const displayName = String(body.displayName || '').trim();
          const school = String(body.school || '').trim().slice(0, 120);
          const subject = String(body.subject || '').trim().slice(0, 60);
          const password = String(body.password || '');
          if (username === 'admin') return send(res, 400, { error: 'Tên đăng nhập "admin" dành cho quản trị chính, hãy chọn tên khác' });
          if (!/^[a-z0-9._]{3,30}$/.test(username)) return send(res, 400, { error: 'Tên đăng nhập phải dài 3–30 ký tự, chỉ gồm chữ thường, số, dấu . và _' });
          if (!displayName) return send(res, 400, { error: 'Họ tên hiển thị không được để trống' });
          if (password.length < 6) return send(res, 400, { error: 'Mật khẩu phải có ít nhất 6 ký tự' });
          if (users.some((u) => String(u.username).toLowerCase() === username))
            return send(res, 400, { error: `Tên đăng nhập "${username}" đã có người dùng, hãy chọn tên khác` });
          const user = {
            id: crypto.randomUUID(), username, displayName, role: 'teacher', school, subject,
            passwordHash: hashPassword(password), active: true, createdAt: new Date().toISOString(),
          };
          users.push(user); await saveUsers(users);
          return send(res, 201, { ok: true, user: publicUser(user) });
        }

        const userMatch = p.match(/^\/api\/admin\/users\/([0-9a-f-]+)$/i);
        if (userMatch && req.method === 'PATCH') {
          const body = await readBody(req);
          const user = users.find((u) => u.id === userMatch[1]);
          if (!user) return send(res, 404, { error: 'Không tìm thấy tài khoản' });
          if (typeof body.active === 'boolean') { user.active = body.active; if (body.active) user.pendingApproval = false; }
          if (body.displayName !== undefined) {
            const dn = String(body.displayName || '').trim();
            if (!dn) return send(res, 400, { error: 'Họ tên hiển thị không được để trống' });
            user.displayName = dn;
          }
          if (body.school !== undefined) user.school = String(body.school || '').trim().slice(0, 120);
          if (body.subject !== undefined) user.subject = String(body.subject || '').trim().slice(0, 60);
          if (body.password !== undefined) {
            const password = String(body.password || '');
            if (password.length < 6) return send(res, 400, { error: 'Mật khẩu phải có ít nhất 6 ký tự' });
            user.passwordHash = hashPassword(password);
          }
          await saveUsers(users);
          return send(res, 200, { ok: true, user: publicUser(user) });
        }
        if (userMatch && req.method === 'DELETE') {
          const idx = users.findIndex((u) => u.id === userMatch[1]);
          if (idx < 0) return send(res, 404, { error: 'Không tìm thấy tài khoản' });
          const removed = users[idx];
          users.splice(idx, 1); await saveUsers(users);
          // Đề của giáo viên bị xoá được chuyển về cho quản trị chính; bài nộp
          // vẫn gắn với đề như cũ nên không mất dữ liệu.
          const exams = await loadExams();
          let changed = false;
          for (const e of exams) if (e.ownerId === removed.id) { e.ownerId = 'admin'; changed = true; }
          if (changed) await saveExams(exams);
          return send(res, 200, { ok: true });
        }
        return send(res, 404, { error: 'API không tồn tại' });
      }

      return send(res, 404, { error: 'API không tồn tại' });
    }

    return send(res, 404, 'Không tìm thấy trang', 'text/plain; charset=utf-8');
  } catch (err) {
    return send(res, 500, { error: String(err && err.message || err) });
  }
};

// Xuất handler cho môi trường serverless (Vercel dùng qua api/index.js)
module.exports = handler;
module.exports.handler = handler;
// Xuất thêm vài hàm để kiểm thử tự động (không ảnh hưởng chạy thật)
module.exports.parseDocxExam = parseDocxExam;
module.exports.fixFlatFormulas = fixFlatFormulas;
module.exports.validateExam = validateExam;
module.exports.cfbReadStream = cfbReadStream;
module.exports.mtefToText = mtefToText;
module.exports.mergeEditedContent = mergeEditedContent;
module.exports.buildSmasKeyDocx = buildSmasKeyDocx;
module.exports.buildTnmakerXlsx = buildTnmakerXlsx;
module.exports.buildExamDocx = buildExamDocx;
module.exports.buildMatrixDocx = buildMatrixDocx;
module.exports.renderPrintMatrix = renderPrintMatrix;
module.exports.loadExamImages = loadExamImages;
module.exports.loadExamImagesFor = loadExamImagesFor;
module.exports.loadExams = loadExams;
module.exports.saveExams = saveExams;
module.exports.saveExamImagesFor = saveExamImagesFor;
module.exports.deleteExamImagesFor = deleteExamImagesFor;
module.exports.shOptionRows = shOptionRows;
module.exports.makeVariant = makeVariant;
module.exports.shrinkImage = shrinkImage;
module.exports.pngDecode = pngDecode;
module.exports.jpegDecode = jpegDecode;
module.exports.jpegEncode = jpegEncode;
module.exports.buildFullBackup = buildFullBackup;
module.exports.restoreFullBackup = restoreFullBackup;

// Chỉ tự lắng nghe khi chạy trực tiếp bằng `node server.js` / `npm start`
// (Render, VPS, máy nhà). Khi được require() bởi serverless thì không listen.
if (require.main === module) {
  const server = http.createServer(handler);
  server.listen(PORT, () => console.log(`Web thi thử đang chạy tại http://localhost:${PORT} — trang quản lý: /admin`));
}
