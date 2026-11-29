'use strict';
/*
 * Nền tảng thi thử online — host riêng.
 * Chỉ dùng module có sẵn của Node.js (http, fs, path, crypto), không cần npm install.
 * - Trang chủ /            : danh sách đề đang mở
 * - Trang thi /thi/<examId>: học sinh làm bài, nộp -> chấm ở server, lưu bài nộp
 * - Quản lý  /admin        : đăng nhập mật khẩu, thêm đề (tải file JSON), bật/tắt, xoá đề,
 *                            xem bài nộp theo từng đề, xuất CSV
 * Dữ liệu (đề + bài nộp) lưu ở file JSON trong data/ khi chạy máy chủ thường,
 * hoặc ở Upstash Redis khi có biến môi trường UPSTASH_REDIS_REST_URL +
 * UPSTASH_REDIS_REST_TOKEN (bản Vercel — xem VERCEL.md).
 * Đáp án chỉ nằm ở server, KHÔNG bao giờ gửi xuống trang thi. Sau khi nộp bài,
 * học sinh chỉ xem được đáp án khi giáo viên MỞ xem đáp án cho đề đó
 * (trường showAnswers của đề: "off" = không cho xem, "immediate" = xem ngay
 * sau khi nộp, "scheduled" = xem từ thời điểm answersReleaseAt). Học sinh xem
 * lại bài đã nộp (đáp án + hướng dẫn giải nếu có) qua POST /api/review.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin101';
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
const SEED_FILE = path.join(ROOT, 'seed', 'exam-101.json');

// ---------- Lưu trữ dữ liệu: 2 backend ----------
// 1) Upstash Redis (qua REST API) — khi có ĐỦ cả hai biến môi trường
//    UPSTASH_REDIS_REST_URL và UPSTASH_REDIS_REST_TOKEN (hoặc cặp tương đương
//    KV_REST_API_URL và KV_REST_API_TOKEN do integration Upstash trên Vercel tạo). Dữ liệu nằm ngoài
//    function nên BỀN trên Vercel (không mất khi function nguội / đổi instance).
//    Toàn bộ mảng đề nằm ở key "web-thi-thu:exams", toàn bộ mảng bài nộp ở key
//    "web-thi-thu:submissions" (khối lượng dữ liệu của một trường học rất nhỏ).
// 2) File JSON trong DATA_DIR — khi không có hai biến trên (chạy local / Render /
//    VPS như trước giờ, hành vi không đổi).
const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').replace(/\/+$/, '');
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const USE_REDIS = Boolean(UPSTASH_URL && UPSTASH_TOKEN);
const REDIS_EXAMS_KEY = 'web-thi-thu:exams';
const REDIS_SUBS_KEY = 'web-thi-thu:submissions';

// Gọi một lệnh Redis qua REST API của Upstash (POST body là mảng JSON của lệnh,
// ví dụ ["GET","key"] hoặc ["SET","key","value"]). Chỉ dùng fetch có sẵn của
// Node >= 18 — vẫn không cần thêm thư viện nào.
async function redisCmd(...args) {
  const res = await fetch(UPSTASH_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, 'Content-Type': 'application/json' },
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

const loadExams = () => (USE_REDIS ? redisGetJSON(REDIS_EXAMS_KEY, []) : Promise.resolve(readJSON(EXAMS_FILE, [])));
const saveExams = (x) => (USE_REDIS ? redisSetJSON(REDIS_EXAMS_KEY, x) : Promise.resolve(writeJSON(EXAMS_FILE, x)));
const loadSubs = () => (USE_REDIS ? redisGetJSON(REDIS_SUBS_KEY, []) : Promise.resolve(readJSON(SUBS_FILE, [])));
const saveSubs = (x) => (USE_REDIS ? redisSetJSON(REDIS_SUBS_KEY, x) : Promise.resolve(writeJSON(SUBS_FILE, x)));

// ---------- Chuẩn hoá đáp án ----------
const isTrueVal = (v) => v === true || v === 'Đ' || v === 'D' || v === 'true' || v === 'dung' || v === 'Đúng';
function parseNum(v) {
  if (v === null || v === undefined) return NaN;
  return parseFloat(String(v).trim().replace(/\s/g, '').replace(',', '.'));
}
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// Điểm Phần II theo số ý đúng trong 1 câu: 0->0, 1->0.10, 2->0.25, 3->0.50, 4->1.00
const PART2_SCALE = [0, 0.10, 0.25, 0.50, 1.00];

function gradeExam(exam, answers) {
  const a1 = Array.isArray(answers.part1) ? answers.part1 : [];
  const a2 = Array.isArray(answers.part2) ? answers.part2 : [];
  const a3 = Array.isArray(answers.part3) ? answers.part3 : [];

  let s1 = 0;
  const detail1 = exam.part1.map((q, i) => {
    const ok = String(a1[i] || '').toUpperCase() === String(q.answer).toUpperCase();
    if (ok) s1 += 0.25;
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
    const pts = PART2_SCALE[correctCount] || 0;
    s2 += pts;
    return { correctCount, points: pts, items };
  });

  let s3 = 0;
  const detail3 = exam.part3.map((q, i) => {
    const ok = !Number.isNaN(parseNum(a3[i])) && Math.abs(parseNum(a3[i]) - parseNum(q.answer)) < 1e-9;
    if (ok) s3 += 0.25;
    return ok;
  });

  return {
    scorePart1: round2(s1), scorePart2: round2(s2), scorePart3: round2(s3),
    total: round2(s1 + s2 + s3),
    detail: { part1: detail1, part2: detail2, part3: detail3 },
  };
}

// Bản đề gửi xuống trang thi: bỏ toàn bộ đáp án
function publicExam(exam) {
  return {
    id: exam.id, title: exam.title, subject: exam.subject, grade: exam.grade,
    code: exam.code, durationMinutes: exam.durationMinutes, header: exam.header,
    part1: exam.part1.map((q) => ({ question: q.question, options: q.options })),
    part2: exam.part2.map((q) => ({ question: q.question, items: q.items.map((it) => ({ label: it.label, text: it.text })) })),
    part3: exam.part3.map((q) => ({ question: q.question })),
  };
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
  return { showAnswers: mode, answersReleaseAt: at };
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
  return { showAnswers: mode, answersReleaseAt: at, errs };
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
  const a1 = Array.isArray(a.part1) ? a.part1 : [];
  const a2 = Array.isArray(a.part2) ? a.part2 : [];
  const a3 = Array.isArray(a.part3) ? a.part3 : [];
  return {
    part1: exam.part1.map((q, i) => ({
      question: q.question, options: q.options,
      studentAnswer: a1[i] === null || a1[i] === undefined ? null : String(a1[i]).toUpperCase(),
      correctAnswer: q.answer,
      correct: graded.detail.part1[i],
      explanation: q.explanation ?? null,
    })),
    part2: exam.part2.map((q, i) => ({
      question: q.question,
      items: q.items.map((it, j) => ({
        label: it.label, text: it.text,
        studentAnswer: displayTF(Array.isArray(a2[i]) ? a2[i][j] : null),
        correctAnswer: isTrueVal(it.answer) ? 'Đ' : 'S',
        correct: graded.detail.part2[i].items[j],
      })),
      explanation: q.explanation ?? null,
    })),
    part3: exam.part3.map((q, i) => ({
      question: q.question,
      studentAnswer: a3[i] === undefined ? null : a3[i],
      correctAnswer: q.answer,
      correct: graded.detail.part3[i],
      explanation: q.explanation ?? null,
    })),
  };
}
function examSummary(exam, subs) {
  const settings = answerSettings(exam);
  return {
    id: exam.id, title: exam.title, subject: exam.subject, grade: exam.grade,
    code: exam.code, durationMinutes: exam.durationMinutes, header: exam.header,
    active: exam.active !== false,
    showAnswers: settings.showAnswers, answersReleaseAt: settings.answersReleaseAt,
    submissionCount: subs ? subs.filter((s) => s.examId === exam.id).length : undefined,
  };
}

// ---------- Kiểm tra đề tải lên ----------
function validateExam(e) {
  const errs = [];
  if (!e || typeof e !== 'object') return ['File không phải JSON hợp lệ'];
  if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(e.id || '')) errs.push('id phải là slug ngắn: chữ thường, số, dấu - (ví dụ hoa12-101)');
  if (!e.title) errs.push('Thiếu title');
  if (!Number(e.durationMinutes)) errs.push('Thiếu durationMinutes (số phút)');
  if (!Array.isArray(e.part1) || !e.part1.length) errs.push('part1 phải là mảng có câu hỏi');
  if (!Array.isArray(e.part2) || !e.part2.length) errs.push('part2 phải là mảng có câu hỏi');
  if (!Array.isArray(e.part3) || !e.part3.length) errs.push('part3 phải là mảng có câu hỏi');
  (e.part1 || []).forEach((q, i) => {
    if (!q.question || !q.options || !['A', 'B', 'C', 'D'].every((k) => q.options[k]) || !/^[ABCD]$/.test(q.answer || ''))
      errs.push(`part1 câu ${i + 1}: cần question, options đủ A–D và answer là A/B/C/D`);
  });
  (e.part2 || []).forEach((q, i) => {
    if (!q.question || !Array.isArray(q.items) || q.items.length !== 4) errs.push(`part2 câu ${i + 1}: cần question và đúng 4 ý`);
    else q.items.forEach((it, j) => { if (it.answer === undefined) errs.push(`part2 câu ${i + 1} ý ${j + 1}: thiếu answer (Đ/S)`); });
  });
  (e.part3 || []).forEach((q, i) => {
    if (!q.question || Number.isNaN(parseNum(q.answer))) errs.push(`part3 câu ${i + 1}: cần question và answer là số`);
  });
  // Cài đặt mở đáp án (không bắt buộc): nếu có thì phải hợp lệ
  if (e.showAnswers !== undefined && !['off', 'immediate', 'scheduled'].includes(e.showAnswers))
    errs.push('showAnswers phải là "off", "immediate" hoặc "scheduled"');
  if (e.showAnswers === 'scheduled' && (!e.answersReleaseAt || Number.isNaN(Date.parse(e.answersReleaseAt))))
    errs.push('showAnswers là "scheduled" thì cần answersReleaseAt (thời điểm mở đáp án, dạng ISO)');
  return errs;
}

// ---------- HTTP helpers ----------
function send(res, code, body, type = 'application/json; charset=utf-8') {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': buf.length });
  res.end(buf);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 5 * 1024 * 1024) reject(new Error('Body quá lớn')); else chunks.push(c); });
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
// Phiên đăng nhập admin: token ngẫu nhiên lưu trong RAM
const sessions = new Set();
const isAdmin = (req) => { const t = getCookie(req, 'admin_token'); return t && sessions.has(t); };

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon' };
function serveFile(res, file) {
  if (!fs.existsSync(file)) return send(res, 404, 'Không tìm thấy trang', 'text/plain; charset=utf-8');
  send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
}
function csvCell(v) { return '"' + String(v ?? '').replace(/"/g, '""') + '"'; }

// ---------- Handler (dùng chung cho server thường và serverless) ----------
const handler = async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    await ensureReady();
    // ===== Trang =====
    if (req.method === 'GET' && p === '/') return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
    if (req.method === 'GET' && p === '/admin') return serveFile(res, path.join(PUBLIC_DIR, 'admin.html'));
    const thiMatch = p.match(/^\/thi\/([a-z0-9-]+)$/i);
    if (req.method === 'GET' && thiMatch) return serveFile(res, path.join(PUBLIC_DIR, 'exam.html'));
    if (req.method === 'GET' && ['/style.css', '/home.js', '/exam.js', '/admin.js'].includes(p))
      return serveFile(res, path.join(PUBLIC_DIR, p.slice(1)));

    // ===== API học sinh =====
    if (req.method === 'GET' && p === '/api/exams') {
      const subs = await loadSubs();
      return send(res, 200, (await loadExams()).filter((e) => e.active !== false).map((e) => examSummary(e, subs)));
    }
    const getExamMatch = p.match(/^\/api\/exams\/([a-z0-9-]+)$/i);
    if (req.method === 'GET' && getExamMatch) {
      const exam = (await loadExams()).find((e) => e.id === getExamMatch[1]);
      if (!exam) return send(res, 404, { error: 'Không tìm thấy đề' });
      if (exam.active === false) return send(res, 403, { error: 'Đề đang tắt, chưa mở cho học sinh' });
      return send(res, 200, publicExam(exam));
    }
    if (req.method === 'POST' && p === '/api/submit') {
      const body = await readBody(req);
      const exam = (await loadExams()).find((e) => e.id === body.examId);
      if (!exam) return send(res, 404, { error: 'Không tìm thấy đề' });
      if (exam.active === false) return send(res, 403, { error: 'Đề đang tắt' });
      const name = String(body.name || '').trim();
      const className = String(body.className || '').trim();
      if (!name || !className) return send(res, 400, { error: 'Thiếu họ tên hoặc lớp' });
      const answers = body.answers || {};
      const graded = gradeExam(exam, answers);
      // Số lần học sinh rời khỏi tab thi (trang thi tự đếm và gửi kèm; kẹp về số
      // nguyên >= 0, thiếu/không hợp lệ thì coi như 0)
      const violRaw = parseInt(body.violations, 10);
      const violations = Number.isFinite(violRaw) && violRaw > 0 ? violRaw : 0;
      const sub = {
        id: crypto.randomUUID(), examId: exam.id, examTitle: exam.title, code: exam.code,
        name, className, answers, violations,
        scorePart1: graded.scorePart1, scorePart2: graded.scorePart2, scorePart3: graded.scorePart3,
        total: graded.total, submittedAt: new Date().toISOString(),
      };
      const subs = await loadSubs(); subs.push(sub); await saveSubs(subs);
      // Chỉ kèm đáp án + chi tiết đúng/sai khi giáo viên đã mở xem đáp án cho
      // đề này (chế độ "immediate", hoặc "scheduled" đã tới giờ mở). Chưa mở
      // thì kết quả chỉ có điểm số — tránh học sinh chụp đáp án gửi cho bạn
      // khác đang thi.
      const settings = answerSettings(exam);
      const released = answersReleased(exam);
      const result = {
        scorePart1: graded.scorePart1, scorePart2: graded.scorePart2, scorePart3: graded.scorePart3,
        total: graded.total, violations, submissionId: sub.id, submittedAt: sub.submittedAt,
        answersMode: settings.showAnswers, answersReleaseAt: settings.answersReleaseAt, released,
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
      for (const s of await loadSubs()) {
        if (s.examId === exam.id && norm(s.name) === norm(name) && norm(s.className) === norm(className)) {
          if (!found || s.submittedAt > found.submittedAt) found = s;
        }
      }
      if (!found) return send(res, 404, { error: 'Chưa tìm thấy bài nộp nào khớp họ tên và lớp này. Em kiểm tra lại đúng họ tên và lớp đã dùng khi nộp bài.' });
      const settings = answerSettings(exam);
      const released = answersReleased(exam);
      const common = {
        examId: exam.id, examTitle: exam.title,
        name: found.name, className: found.className,
        scorePart1: found.scorePart1, scorePart2: found.scorePart2, scorePart3: found.scorePart3,
        total: found.total, violations: found.violations ?? 0, submittedAt: found.submittedAt,
        answersMode: settings.showAnswers, answersReleaseAt: settings.answersReleaseAt,
      };
      if (!released) return send(res, 200, { ...common, released: false });
      return send(res, 200, { ...common, released: true, review: buildReview(exam, found) });
    }

    // ===== API admin: đăng nhập =====
    if (req.method === 'POST' && p === '/api/admin/login') {
      const body = await readBody(req);
      if (String(body.password || '') !== ADMIN_PASSWORD) return send(res, 401, { error: 'Sai mật khẩu' });
      const token = crypto.randomBytes(24).toString('hex');
      sessions.add(token);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': `admin_token=${token}; HttpOnly; Path=/; SameSite=Lax` });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (req.method === 'POST' && p === '/api/admin/logout') {
      const t = getCookie(req, 'admin_token'); if (t) sessions.delete(t);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': 'admin_token=; HttpOnly; Path=/; Max-Age=0' });
      return res.end(JSON.stringify({ ok: true }));
    }

    // ===== API admin: cần đăng nhập =====
    if (p.startsWith('/api/admin/')) {
      if (!isAdmin(req)) return send(res, 401, { error: 'Chưa đăng nhập' });
      const subs = await loadSubs();

      if (req.method === 'GET' && p === '/api/admin/exams')
        return send(res, 200, (await loadExams()).map((e) => examSummary(e, subs)));

      if (req.method === 'POST' && p === '/api/admin/exams') {
        const body = await readBody(req);
        const errs = validateExam(body);
        if (errs.length) return send(res, 400, { error: errs.join('; ') });
        const exams = await loadExams();
        if (exams.some((e) => e.id === body.id)) return send(res, 409, { error: `Đã có đề id "${body.id}". Hãy xoá đề cũ hoặc đổi id.` });
        // Cài đặt mở đáp án trong file đề (không bắt buộc): chuẩn hoá về
        // "off"/null nếu không khai, giữ nguyên explanation từng câu nếu có
        const settings = normalizeAnswerSettings(body);
        const exam = { ...body, active: true, showAnswers: settings.showAnswers, answersReleaseAt: settings.answersReleaseAt };
        exams.push(exam); await saveExams(exams);
        return send(res, 201, { ok: true, exam: examSummary(exam, subs), link: `/thi/${exam.id}` });
      }
      // Giáo viên chỉnh cài đặt mở đáp án của một đề
      const settingsMatch = p.match(/^\/api\/admin\/exams\/([a-z0-9-]+)\/answer-settings$/i);
      if (settingsMatch && req.method === 'POST') {
        const body = await readBody(req);
        const exams = await loadExams(); const exam = exams.find((e) => e.id === settingsMatch[1]);
        if (!exam) return send(res, 404, { error: 'Không tìm thấy đề' });
        const settings = normalizeAnswerSettings(body);
        if (settings.errs.length) return send(res, 400, { error: settings.errs.join('; ') });
        exam.showAnswers = settings.showAnswers;
        exam.answersReleaseAt = settings.answersReleaseAt;
        await saveExams(exams);
        return send(res, 200, { ok: true, exam: examSummary(exam, subs) });
      }
      const examAdminMatch = p.match(/^\/api\/admin\/exams\/([a-z0-9-]+)$/i);
      if (examAdminMatch && req.method === 'PATCH') {
        const body = await readBody(req);
        const exams = await loadExams(); const exam = exams.find((e) => e.id === examAdminMatch[1]);
        if (!exam) return send(res, 404, { error: 'Không tìm thấy đề' });
        if (typeof body.active === 'boolean') exam.active = body.active;
        await saveExams(exams);
        return send(res, 200, { ok: true, exam: examSummary(exam, subs) });
      }
      if (examAdminMatch && req.method === 'DELETE') {
        const exams = await loadExams(); const idx = exams.findIndex((e) => e.id === examAdminMatch[1]);
        if (idx < 0) return send(res, 404, { error: 'Không tìm thấy đề' });
        exams.splice(idx, 1); await saveExams(exams);
        return send(res, 200, { ok: true });
      }

      if (req.method === 'GET' && p === '/api/admin/submissions') {
        const examId = url.searchParams.get('examId');
        let list = [...subs].reverse();
        if (examId) list = list.filter((s) => s.examId === examId);
        return send(res, 200, list);
      }
      const subMatch = p.match(/^\/api\/admin\/submissions\/([0-9a-f-]+)$/i);
      if (subMatch && req.method === 'GET') {
        const sub = subs.find((s) => s.id === subMatch[1]);
        if (!sub) return send(res, 404, { error: 'Không tìm thấy bài nộp' });
        const exam = (await loadExams()).find((e) => e.id === sub.examId);
        return send(res, 200, { submission: sub, correctAnswers: exam ? answerKey(exam) : null, exam: exam ? publicExam(exam) : null });
      }
      if (subMatch && req.method === 'DELETE') {
        const idx = subs.findIndex((s) => s.id === subMatch[1]);
        if (idx < 0) return send(res, 404, { error: 'Không tìm thấy bài nộp' });
        subs.splice(idx, 1); await saveSubs(subs);
        return send(res, 200, { ok: true });
      }

      if (req.method === 'GET' && p === '/api/admin/export.csv') {
        const examId = url.searchParams.get('examId');
        let list = [...subs];
        if (examId) list = list.filter((s) => s.examId === examId);
        const rows = [['Thời gian nộp', 'Mã đề thi (examId)', 'Mã đề', 'Họ tên', 'Lớp', 'Phần I', 'Phần II', 'Phần III', 'Tổng điểm', 'Số lần rời tab thi']];
        for (const s of list) rows.push([s.submittedAt, s.examId, s.code || '', s.name, s.className, s.scorePart1, s.scorePart2, s.scorePart3, s.total, s.violations ?? 0]);
        const csv = '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="ket-qua${examId ? '-' + examId : ''}.csv"` });
        return res.end(Buffer.from(csv, 'utf8'));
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

// Chỉ tự lắng nghe khi chạy trực tiếp bằng `node server.js` / `npm start`
// (Render, VPS, máy nhà). Khi được require() bởi serverless thì không listen.
if (require.main === module) {
  const server = http.createServer(handler);
  server.listen(PORT, () => console.log(`Web thi thử đang chạy tại http://localhost:${PORT} — trang quản lý: /admin`));
}
