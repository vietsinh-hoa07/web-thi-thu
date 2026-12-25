// Trang thi /thi/<examId>: tải đề (không có đáp án), bấm giờ, nộp bài -> server chấm
const examId = location.pathname.split('/').pop();
try { if (/^[a-z0-9-]{1,80}$/.test(examId)) localStorage.setItem('lastExamId', examId); } catch { /* bỏ qua */ }
// Chế độ xem trước của giáo viên: link /thi/<id>?preview=1 mở từ trang
// quản lý. Server chỉ gắn cờ preview vào dữ liệu đề khi người mở đã đăng
// nhập quản lý và có quyền với đề này (chủ đề hoặc quản trị). Ở chế độ này
// trang thi hiển thị y như học sinh thấy nhưng nộp thử KHÔNG gửi bài lên
// hệ thống và không tự lưu bản làm dở.
const wantPreview = new URLSearchParams(location.search).get('preview') === '1';
let previewMode = false;
let exam = null;
let examNotOpen = false; // đề có lịch mở nhưng chưa tới giờ: chỉ hiện tên đề/giờ mở/ô mã thử, nút bắt đầu khóa
let timerInt = null;
let submitted = false;

// ----- Chống gian lận: phát hiện rời khỏi tab thi -----
// Đếm số lần học sinh rời tab thi (chuyển tab, mở ứng dụng khác, thu nhỏ cửa sổ).
// Lần 1: hiện cảnh báo. Lần 2: tự nộp bài ngay. Số lần vi phạm được gửi kèm bài
// nộp để giáo viên xem trong trang quản lý.
let violations = 0;
let attemptActive = false; // true từ lúc bấm "Bắt đầu làm bài" đến khi đã nộp
let awayNow = false;       // đang trong một "lượt rời" chưa quay lại — để sự kiện
                           // blur và visibilitychange của CÙNG một lần rời không bị đếm 2 lần
let uiPromptOpen = false;  // đang mở hộp thoại của trình duyệt (confirm nộp bài) thì không tính vi phạm
let photoPickUntil = 0;    // đang mở máy ảnh/chọn ảnh cho Phần IV tự luận (mốc epoch ms):
                           // trong khoảng này rời tab KHÔNG tính vi phạm, vì mở máy ảnh
                           // chụp bài làm bắt buộc phải rời trang thi trong chốc lát
let awaySince = 0;         // mốc bắt đầu của lượt rời hiện tại (epoch ms)
let awayTimer = null;      // hẹn giờ: rời quá 3 giây chưa quay lại mới đếm vi phạm
let awayCounted = false;   // lượt rời hiện tại đã bị đếm vi phạm chưa

// Rời tab 3 giây trở xuống thì KHÔNG tính vi phạm (anh Sinh chốt
// 05/12/2026): quảng cáo/thông báo bật lên trên màn hình điện thoại làm
// trang thi mất nét trong chốc lát không phải lỗi của học sinh. Chỉ khi
// đã rời quá 3 giây mới đếm một lần vi phạm.
function countLeaveViolation() {
  if (awayCounted) return;
  awayCounted = true;
  violations++;
  saveAttempt(); // ghi ngay số lần rời tab mới vào bản lưu dở (khôi phục không bị mất)
  if (violations >= 2) {
    submitExam(false, 'leave');
  } else {
    document.getElementById('warnModal').style.display = 'flex';
  }
}
function onLeaveTab() {
  if (previewMode || !attemptActive || submitted || awayNow || uiPromptOpen) return;
  if (Date.now() < photoPickUntil) return;
  awayNow = true;
  awayCounted = false;
  awaySince = Date.now();
  clearTimeout(awayTimer);
  // Đặt hẹn 3,1 giây: quay lại trước mốc này thì lượt rời được bỏ qua;
  // quá mốc mà vẫn chưa quay lại thì đếm ngay (kể cả khi học sinh không
  // quay lại nữa). Bộ hẹn giờ ở tab ẩn có thể bị trình duyệt bóp chậm —
  // đường quay lại ở onReturnTab có kiểm tra bù theo thời lượng thật.
  awayTimer = setTimeout(countLeaveViolation, 3100);
}
function onReturnTab() {
  if (!awayNow) return;
  awayNow = false;
  clearTimeout(awayTimer);
  if (!awayCounted && Date.now() - awaySince > 3000) countLeaveViolation();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) onLeaveTab(); else onReturnTab();
});
window.addEventListener('blur', onLeaveTab);
window.addEventListener('focus', onReturnTab);
document.getElementById('warnOkBtn').addEventListener('click', () => {
  document.getElementById('warnModal').style.display = 'none';
});

// ----- Nhắc học sinh khi bỏ bài thi quá lâu -----
// Bạn chốt 13/12/2026: từ câu cuối cùng học sinh đánh đáp án, nếu 5 phút
// sau vẫn không đả động gì tới bài thi thì hiện cảnh báo nhắc làm tiếp —
// tránh kiểu làm xong sớm rồi ngồi chờ qua mốc 2/3 giờ mới nộp để né cờ
// nộp sớm. Cuộn trang đọc lại bài, chạm, gõ phím đều tính là đang thao
// tác nên em rà soát bài thật không bị nhắc oan. Chưa đánh đáp án nào thì
// không nhắc; còn 2 phút cuối cũng không nhắc để khỏi rối lúc sắp nộp.
// Ấn "Em hiểu, làm tiếp" xong, nếu lại bỏ bài 5 phút nữa thì nhắc lại.
const IDLE_WARN_MS = 5 * 60 * 1000;
let lastAnswerAt = 0; // mốc lần cuối học sinh thay đổi đáp án (epoch ms)
let lastTouchAt = 0;  // mốc lần cuối học sinh thao tác bất kỳ trên trang
let idleWarnCount = 0; // số lần đã bị nhắc để yên bài trong lượt thi này —
let idleWarnTimes = []; // giờ bắt đầu để yên + giờ bị nhắc từng lần (bạn chốt 19/12/2026)
                       // gửi kèm lúc nộp để gắn cờ ở kết quả (bạn chốt
                       // 13/12/2026), lưu trong bản làm dở nên tải lại
                       // trang không xoá được số lần đã bị nhắc
function idleWarnDue(now, lastAnswer, lastTouch, remainSec) {
  if (!lastAnswer) return false;
  if (remainSec <= 120) return false;
  return now - Math.max(lastAnswer, lastTouch) >= IDLE_WARN_MS;
}
['pointerdown', 'touchstart', 'keydown', 'wheel'].forEach((evt) =>
  document.addEventListener(evt, () => { lastTouchAt = Date.now(); }, { passive: true }));
window.addEventListener('scroll', () => { lastTouchAt = Date.now(); }, { passive: true });
function showIdleWarn() {
  idleWarnCount++;
  idleWarnTimes.push({
    from: new Date(Math.max(lastAnswerAt, lastTouchAt)).toISOString(),
    at: new Date().toISOString(),
  });
  saveAttempt(); // ghi ngay số lần bị nhắc vào bản lưu dở
  const a = collectDisplayAnswers();
  const missing = a.part1.some((v) => !v)
    || a.part2.some((items) => items.some((v) => !v))
    || a.part3.some((v) => !String(v || '').trim())
    || (a.part4 || []).some((e) => !String(e.text || '').trim() && !(e.images || []).length);
  document.getElementById('idleMsg').innerHTML = missing
    ? 'Em đã để yên bài làm <b>5 phút</b> rồi. Bài vẫn còn câu chưa làm, em nên tiếp tục làm — đừng để trống câu nào, còn thời gian là còn gỡ được điểm.'
    : 'Em đã để yên bài làm <b>5 phút</b> rồi. Nếu đã làm xong, em nên rà soát lại thật kỹ từng câu trước khi nộp — ngồi chờ hết giờ rất dễ mất điểm oan ở những câu sai sót nhỏ.';
  document.getElementById('idleModal').style.display = 'flex';
}
document.getElementById('idleOkBtn').addEventListener('click', () => {
  document.getElementById('idleModal').style.display = 'none';
  lastTouchAt = Date.now(); // tính lại 5 phút bỏ bài từ lúc ấn nút này
});

// Chặn nhẹ trong lúc làm bài: menu chuột phải, sao chép/cắt nội dung câu hỏi.
// Dán (paste) và copy/cut CHỈ bị chặn ngoài ô nhập liệu — trong các ô gõ đáp án
// (Phần III, họ tên, lớp) học sinh vẫn dán / sửa nội dung của mình bình thường.
document.addEventListener('contextmenu', (e) => { if (attemptActive && !previewMode) e.preventDefault(); });
['copy', 'cut', 'paste'].forEach((evt) => document.addEventListener(evt, (e) => {
  if (!attemptActive || previewMode) return;
  const t = e.target;
  const inInput = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
  if (inInput) return; // trong ô nhập liệu thì để bình thường
  e.preventDefault();
}));

// Dấu kết hợp trên đầu chữ (mũi tên véc-tơ ⃗, mũ, ngã, vòng) thiếu trong
// nhiều phông điện thoại, hiện thành ô vuông — bọc vào span.vo để CSS vẽ
// dấu bằng ký tự thường phía trên (xem .vo trong style.css).
const vecHtml = (s) => s
  .replace(/([A-Za-z0-9À-ỹΑ-Ωα-ω])⃗/g, '<span class="vo vo-arr">$1</span>')
  .replace(/([A-Za-z0-9À-ỹΑ-Ωα-ω])̂/g, '<span class="vo vo-hat">$1</span>')
  .replace(/([A-Za-z0-9À-ỹΑ-Ωα-ω])̃/g, '<span class="vo vo-til">$1</span>')
  .replace(/([A-Za-z0-9À-ỹΑ-Ωα-ω])͡/g, '<span class="vo vo-arc">$1</span>');
const esc = (s) => vecHtml(String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])));

// Nút tải bản in của đề (trang /print/<examId> chỉ có câu hỏi, không có đáp
// án) để học sinh in ra giấy làm lại. Hiện ở màn hình kết quả ngay sau khi
// nộp và ở màn hình xem lại bài đã nộp — bất kể giáo viên có mở xem đáp án
// cho đề hay không, vì bản in không chứa đáp án.
const printExamBtn = () => `<p><a class="btn secondary" href="/print/${encodeURIComponent(examId)}" target="_blank" rel="noopener">⬇ Tải đề về để in / làm lại</a></p>`;

// ==== LOGIC ĐẢO ĐỀ (hàm thuần — kiểm thử được bằng Node, không cần DOM) ====
// Khi đề bật "shuffle", mỗi lượt làm bài hiển thị thứ tự câu/ý/phương án đã
// trộn ngẫu nhiên. Các hàm dưới đây dựng bản hiển thị kèm thông tin ánh xạ
// (origIndex / origItemIndex / key gốc của phương án) để đáp án học sinh chọn
// được đổi về THỨ TỰ GỐC trước khi gửi lên server — server chấm như bình
// thường, không cần biết đề đã đảo. shuffle tắt -> ánh xạ đồng nhất, trang
// thi chạy y hệt như trước.
const SHUFFLE_LETTERS = ['A', 'B', 'C', 'D'];
const SHUFFLE_ITEM_LABELS = ['a', 'b', 'c', 'd'];

function identityIndices(n) { return Array.from({ length: n }, (_, i) => i); }

// Trộn Fisher–Yates trên [0..n-1]; rand cho phép truyền vào để kiểm thử
function shuffledIndices(n, rand) {
  const r = typeof rand === 'function' ? rand : Math.random;
  const a = identityIndices(n);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

// Dựng bản hiển thị của đề từ dữ liệu công khai (không chứa đáp án).
// Phần I: đảo thứ tự câu + thứ tự 4 phương án trong mỗi câu (mỗi phương án
// giữ key gốc A–D của nó). Phần II: đảo thứ tự câu + thứ tự 4 ý trong mỗi
// câu. Phần III: đảo thứ tự câu.
function buildDisplay(examData, shuffle, rand) {
  const pick = (n) => (shuffle ? shuffledIndices(n, rand) : identityIndices(n));
  return {
    part1: pick(examData.part1.length).map((o) => {
      const q = examData.part1[o];
      return {
        question: q.question, image: q.image || null, images: q.images || null, origIndex: o,
        options: pick(SHUFFLE_LETTERS.length).map((oi) => ({ key: SHUFFLE_LETTERS[oi], text: q.options[SHUFFLE_LETTERS[oi]] })),
      };
    }),
    part2: pick(examData.part2.length).map((o) => {
      const q = examData.part2[o];
      return {
        question: q.question, image: q.image || null, images: q.images || null, origIndex: o,
        items: pick(q.items.length).map((oi) => ({ text: q.items[oi].text, origItemIndex: oi })),
      };
    }),
    part3: pick(examData.part3.length).map((o) => ({ question: examData.part3[o].question, image: examData.part3[o].image || null, images: examData.part3[o].images || null, origIndex: o })),
    part4: pick((examData.part4 || []).length).map((o) => ({ question: examData.part4[o].question, image: examData.part4[o].image || null, images: examData.part4[o].images || null, origIndex: o })),
  };
}

// Đáp án học sinh chọn theo THỨ TỰ HIỂN THỊ -> mảng theo THỨ TỰ GỐC.
// displayAnswers.part1[d] là key gốc của phương án được chọn ở vị trí hiển
// thị d (radio lưu value là key gốc nên Phần I chỉ cần đổi vị trí câu);
// part2[d][e] là Đ/S của ý hiển thị e thuộc câu hiển thị d; part3[d] là
// chuỗi học sinh gõ ở vị trí hiển thị d.
function canonicalize(disp, displayAnswers) {
  const da1 = displayAnswers.part1 || [];
  const da2 = displayAnswers.part2 || [];
  const da3 = displayAnswers.part3 || [];
  const da4 = displayAnswers.part4 || [];
  const part1 = new Array(disp.part1.length).fill(null);
  disp.part1.forEach((dq, d) => { part1[dq.origIndex] = da1[d] !== undefined ? da1[d] : null; });
  const part2 = new Array(disp.part2.length).fill(null);
  disp.part2.forEach((dq, d) => {
    const arr = new Array(dq.items.length).fill(null);
    dq.items.forEach((it, e) => {
      const v = (da2[d] || [])[e];
      arr[it.origItemIndex] = v !== undefined ? v : null;
    });
    part2[dq.origIndex] = arr;
  });
  const part3 = new Array(disp.part3.length).fill('');
  disp.part3.forEach((dq, d) => { part3[dq.origIndex] = da3[d] !== undefined ? da3[d] : ''; });
  // Phần IV: mỗi câu là {text, images} — đổi vị trí câu về thứ tự gốc như Phần III
  const part4 = new Array(disp.part4.length).fill(null);
  disp.part4.forEach((dq, d) => {
    const e = da4[d] || {};
    part4[dq.origIndex] = { text: e.text || '', images: Array.isArray(e.images) ? e.images : [] };
  });
  return { part1, part2, part3, part4 };
}

// Chữ cái A–D THEO VỊ TRÍ HIỂN THỊ của một key gốc trong câu Phần I đang
// hiển thị (để phần xem lại sau khi nộp khớp với những gì học sinh đã thấy).
function displayLetter(dq, key) {
  const pos = dq.options.findIndex((op) => op.key === key);
  return pos >= 0 ? SHUFFLE_LETTERS[pos] : key;
}
// ==== HẾT LOGIC ĐẢO ĐỀ ====

// Bản hiển thị hiện tại của đề (dựng khi bấm "Bắt đầu làm bài")
let disp = null;

// ==== TỰ LƯU BÀI ĐANG LÀM DỞ (localStorage) ====
// Trong lúc làm bài, lượt thi được ghi vào localStorage của chính điện thoại/
// máy tính học sinh (key riêng theo từng đề): họ tên, lớp, MỐC HẾT GIỜ (deadline
// dạng epoch ms), đáp án theo THỨ TỰ GỐC, số lần rời tab và ÁNH XẠ THỨ TỰ HIỂN
// THỊ (nếu đề có đảo). Nhờ vậy lỡ rớt mạng, tắt nhầm trang hay trình duyệt sập
// thì mở lại trang, bấm "Bắt đầu làm bài" là khôi phục đúng lượt cũ: cùng thứ
// tự câu đã đảo, đáp án đã chọn còn nguyên, đồng hồ chạy tiếp theo deadline đã
// lưu (không được cộng thêm giờ). Nộp bài thành công thì bản ghi bị xoá; nộp
// thất bại (rớt mạng...) thì bản ghi còn nguyên để nộp lại.
const ATTEMPT_KEY = 'thi-thu-attempt:' + examId;
let attemptDeadline = 0;    // mốc hết giờ của lượt thi hiện tại (epoch ms)
let attemptRestored = false; // lượt thi hiện tại có phải được khôi phục không

// Rút gọn bản hiển thị hiện tại thành ánh xạ thứ tự thuần (đủ để dựng lại
// ĐÚNG bản hiển thị đó từ dữ liệu đề công khai ở lần mở trang sau).
function serializeDisplay() {
  return {
    part1: disp.part1.map((dq) => ({ o: dq.origIndex, opts: dq.options.map((op) => op.key) })),
    part2: disp.part2.map((dq) => ({ o: dq.origIndex, items: dq.items.map((it) => it.origItemIndex) })),
    part3: disp.part3.map((dq) => dq.origIndex),
    part4: disp.part4.map((dq) => dq.origIndex),
  };
}

// Kiểm tra ánh xạ đã lưu còn khớp cấu trúc đề hiện tại không (đề bị giáo viên
// thay bằng bản khác số câu thì bản ghi cũ không dùng được nữa).
function isValidMapping(m, examData) {
  if (!m || !Array.isArray(m.part1) || !Array.isArray(m.part2) || !Array.isArray(m.part3)) return false;
  if (m.part1.length !== examData.part1.length || m.part2.length !== examData.part2.length || m.part3.length !== examData.part3.length) return false;
  for (const rec of m.part1) {
    const q = examData.part1[rec.o];
    if (!q || !Array.isArray(rec.opts) || rec.opts.length !== SHUFFLE_LETTERS.length) return false;
    if (!rec.opts.every((k) => Object.prototype.hasOwnProperty.call(q.options, k))) return false;
  }
  for (const rec of m.part2) {
    const q = examData.part2[rec.o];
    if (!q || !Array.isArray(rec.items) || rec.items.length !== q.items.length) return false;
    if (!rec.items.every((oi) => Number.isInteger(oi) && oi >= 0 && oi < q.items.length)) return false;
  }
  for (const o of m.part3) {
    if (!Number.isInteger(o) || o < 0 || o >= examData.part3.length) return false;
  }
  // Phần IV: bản ghi cũ (trước khi có Phần IV) không có trường này — coi
  // như thứ tự gốc; có thì phải khớp số câu và chỉ số phải hợp lệ
  const p4len = (examData.part4 || []).length;
  const m4 = Array.isArray(m.part4) ? m.part4 : identityIndices(p4len);
  if (m4.length !== p4len) return false;
  for (const o of m4) {
    if (!Number.isInteger(o) || o < 0 || o >= p4len) return false;
  }
  return true;
}

// Dựng lại bản hiển thị từ ánh xạ đã lưu (thay cho buildDisplay ngẫu nhiên) —
// bản dựng lại giống hệt bản lúc học sinh đang làm dở.
function buildDisplayFromMapping(examData, m) {
  return {
    part1: m.part1.map((rec) => {
      const q = examData.part1[rec.o];
      return {
        question: q.question, image: q.image || null, images: q.images || null, origIndex: rec.o,
        options: rec.opts.map((key) => ({ key, text: q.options[key] })),
      };
    }),
    part2: m.part2.map((rec) => {
      const q = examData.part2[rec.o];
      return {
        question: q.question, image: q.image || null, images: q.images || null, origIndex: rec.o,
        items: rec.items.map((oi) => ({ text: q.items[oi].text, origItemIndex: oi })),
      };
    }),
    part3: m.part3.map((o) => ({ question: examData.part3[o].question, image: examData.part3[o].image || null, images: examData.part3[o].images || null, origIndex: o })),
    part4: (Array.isArray(m.part4) ? m.part4 : identityIndices((examData.part4 || []).length)).map((o) => ({ question: examData.part4[o].question, image: examData.part4[o].image || null, images: examData.part4[o].images || null, origIndex: o })),
  };
}

// Đáp án theo THỨ TỰ GỐC -> đáp án theo THỨ TỰ HIỂN THỊ (nghịch đảo của
// canonicalize), để điền lại vào form khi khôi phục.
function decanonicalize(dispMap, canon) {
  const c1 = (canon && canon.part1) || [];
  const c2 = (canon && canon.part2) || [];
  const c3 = (canon && canon.part3) || [];
  const c4 = (canon && canon.part4) || [];
  return {
    part1: dispMap.part1.map((dq) => (c1[dq.origIndex] !== undefined ? c1[dq.origIndex] : null)),
    part2: dispMap.part2.map((dq) => dq.items.map((it) => {
      const arr = c2[dq.origIndex] || [];
      return arr[it.origItemIndex] !== undefined ? arr[it.origItemIndex] : null;
    })),
    part3: dispMap.part3.map((dq) => (c3[dq.origIndex] !== undefined ? c3[dq.origIndex] : '')),
    part4: (dispMap.part4 || []).map((dq) => {
      const e = c4[dq.origIndex];
      return e ? { text: e.text || '', images: Array.isArray(e.images) ? e.images : [] } : { text: '', images: [] };
    }),
  };
}

// Điền đáp án (theo thứ tự hiển thị) vào các ô của form sau khi đã render.
function applyDisplayAnswers(da) {
  const f = document.getElementById('examForm');
  disp.part1.forEach((_, d) => {
    const v = da.part1[d];
    if (v) { const el = f.querySelector(`input[name="p1_${d}"][value="${v}"]`); if (el) el.checked = true; }
  });
  disp.part2.forEach((q, d) => q.items.forEach((_, e) => {
    const v = (da.part2[d] || [])[e];
    if (v) { const el = f.querySelector(`input[name="p2_${d}_${e}"][value="${v}"]`); if (el) el.checked = true; }
  }));
  disp.part3.forEach((_, d) => { f.querySelector(`input[name="p3_${d}"]`).value = da.part3[d] || ''; });
  (disp.part4 || []).forEach((_, d) => {
    const e = (da.part4 || [])[d] || {};
    const ta = f.querySelector(`textarea[name="p4_${d}"]`);
    if (ta) ta.value = e.text || '';
    essayImages[d] = Array.isArray(e.images) ? [...e.images] : [];
    renderEssayThumbs(d);
  });
}

function saveAttempt() {
  if (previewMode || !attemptActive || submitted || !disp || !attemptDeadline) return;
  const rec = {
    v: 1,
    name: document.getElementById('name').value.trim(),
    className: currentClassName(),
    studentCode: (document.getElementById('studentCode') || {}).value || '',
    deadline: attemptDeadline,
    answers: collectAnswers(),
    violations,
    idleWarns: idleWarnCount,
    idleWarnTimes,
    display: serializeDisplay(),
  };
  try {
    localStorage.setItem(ATTEMPT_KEY, JSON.stringify(rec));
  } catch {
    // localStorage đầy (thường vì ảnh tự luận dạng base64 quá nặng): lưu lại
    // bản nhẹ không kèm ảnh — phần chữ và đáp án trắc nghiệm vẫn khôi phục
    // được, chỉ ảnh chụp là phải chụp lại
    try {
      const lite = { ...rec, answers: { ...rec.answers, part4: (rec.answers.part4 || []).map((e) => ({ text: e.text || '', images: [] })) } };
      localStorage.setItem(ATTEMPT_KEY, JSON.stringify(lite));
    } catch { /* localStorage bị tắt/đầy: bỏ qua, không làm gián đoạn bài thi */ }
  }
}

function clearAttempt() {
  try { localStorage.removeItem(ATTEMPT_KEY); } catch { /* bỏ qua */ }
}

// Đọc bản ghi lượt làm dở của đề này; bản ghi hỏng hoặc không còn khớp cấu
// trúc đề thì xoá đi và coi như không có.
function loadAttemptRecord() {
  let rec = null;
  try { rec = JSON.parse(localStorage.getItem(ATTEMPT_KEY) || 'null'); } catch { rec = null; }
  if (!rec || typeof rec.deadline !== 'number' || !rec.answers || !exam || !isValidMapping(rec.display, exam)) {
    if (rec) clearAttempt();
    return null;
  }
  return rec;
}

// Thông báo trong khung làm bài khi lượt thi được khôi phục từ bản lưu dở.
function showRestoreNotice() {
  let el = document.getElementById('restoreNotice');
  if (!el) {
    el = document.createElement('div');
    el.id = 'restoreNotice';
    el.className = 'card';
    el.style.cssText = 'background:#ecfdf5;border:1px solid #10b981;color:#065f46;font-weight:600';
    const form = document.getElementById('examForm');
    form.insertBefore(el, form.firstChild);
  }
  el.textContent = 'Đã khôi phục bài làm đang dở của em — đáp án đã chọn và thời gian còn lại được giữ nguyên, em kiểm tra lại rồi tiếp tục làm bài.';
  el.style.display = 'block';
}
// ==== HẾT PHẦN TỰ LƯU BÀI ĐANG LÀM DỞ ====

// Đề có phân lớp sẵn (exam.classes — giáo viên phân lớp trước): ô Lớp
// là DROPDOWN chọn lớp thay vì gõ tay, để học sinh khỏi ghi lớp tùm lum
// (12a4/12a04/a4/4...) làm hỏng thống kê của giáo viên. Hai hàm dưới
// đây là cửa duy nhất đọc/ghi giá trị lớp ở phía học sinh: dropdown
// đang hiện thì đọc/ghi ở dropdown, còn lại ở ô gõ như trước.
function classSelectActive() {
  const sel = document.getElementById('classNameSel');
  return !!(sel && sel.style.display !== 'none' && sel.options.length > 1);
}
function currentClassName() {
  if (classSelectActive()) return document.getElementById('classNameSel').value.trim();
  return document.getElementById('className').value.trim();
}
function setClassName(v) {
  const inp = document.getElementById('className');
  inp.value = v || '';
  if (classSelectActive()) {
    const sel = document.getElementById('classNameSel');
    sel.value = [...sel.options].some((o) => o.value === v) ? v : '';
  }
}

fetch('/api/exams/' + encodeURIComponent(examId) + (wantPreview ? '?preview=1' : ''))
  .then(async (r) => {
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      const err = new Error(d.error || 'Lỗi tải đề');
      err.openAt = d.openAt || null; // đề có đặt lịch mở: hiện giờ mở cho học sinh biết mà quay lại
      // Đề chưa mở: máy chủ gửi kèm tên đề + cờ bắt buộc mã học sinh để
      // trang hiện đúng tên đề và ô mã cho học sinh thử mã trước giờ mở.
      err.examTitle = d.title || '';
      err.examSubject = d.subject || '';
      err.examDuration = d.durationMinutes || null;
      err.requireCode = !!d.requireCode;
      throw err;
    }
    return r.json();
  })
  .then((data) => {
    exam = data;
    if (data.preview) {
      previewMode = true;
      const bar = document.createElement('div');
      bar.style.cssText = 'background:#fff3cd;color:#664d03;border:1px solid #ffecb5;padding:10px 14px;border-radius:8px;font-weight:600;text-align:center;margin:0 0 12px';
      bar.innerHTML = '<div>🔎 ĐANG XEM TRƯỚC — Giao diện như học sinh thấy. Đây không phải bài thi: đáp án thử và lần nộp thử ở chế độ này KHÔNG được lưu vào kết quả. Đáp án đúng được tô xanh lá kèm dấu ✓ để thầy/cô tự kiểm tra — học sinh không thấy phần này.</div>'
        + '<div style="margin-top:8px"><button type="button" id="pvBackTop" class="btn secondary small">⬅ Quay lại trang quản lý</button></div>';
      const wrap = document.querySelector('.wrap');
      if (wrap) wrap.insertBefore(bar, wrap.firstChild);
      const backTop = document.getElementById('pvBackTop');
      if (backTop) backTop.addEventListener('click', () => window.pvBack());
      document.getElementById('name').value = 'Giáo viên xem trước';
      // Ô Lớp điền sẵn theo lớp của chính đề (vd "Lớp 12") để giáo viên
      // bấm "Bắt đầu làm bài" ngay mà không phải gõ gì; đề không ghi lớp
      // cụ thể thì để dấu "—" như trước.
      document.getElementById('className').value = (data.grade && String(data.grade).trim()) ? data.grade : '—';
      const rs = document.getElementById('reviewSection');
      if (rs) rs.style.display = 'none';
    }
    // Đề bật mã học sinh: hiện ô nhập mã, khoá hai ô họ tên/lớp (hệ thống
    // tự điền từ mã khi bắt đầu) để học sinh không tự gõ hộ nhau được.
    if (exam.requireCode && !previewMode) {
      const cb = document.getElementById('codeBlock');
      if (cb) cb.style.display = 'block';
      // Mã đã nhớ từ trang Đề của em: điền sẵn và tra họ tên/lớp luôn.
      const savedCode = localStorage.getItem('studentCodePortal');
      const scInput = document.getElementById('studentCode');
      if (savedCode && /^[A-Za-z0-9]{6,12}$/.test(savedCode) && scInput && !scInput.value) {
        scInput.value = savedCode;
        scInput.dispatchEvent(new Event('input'));
      }
      document.getElementById('name').readOnly = true;
      document.getElementById('className').readOnly = true;
      { const nb = document.getElementById('nameClassBlock'); if (nb) nb.style.display = 'none'; }
      // Xem lại bài cũng bằng mã: hai ô họ tên/lớp đang khóa gõ (chống
      // gõ hộ lúc làm bài) nên học sinh không nhập tay được — đổi lời
      // hướng dẫn cho khớp, nút Xem lại sẽ tra mã lấy họ tên/lớp.
      const t1 = document.getElementById('tipStart');
      if (t1) t1.textContent = 'Nhập mã học sinh được cấp là bắt đầu làm bài (họ tên và lớp tự hiện theo mã)';
      const t2 = document.getElementById('tipReview');
      if (t2) t2.textContent = 'Xem lại bài đã nộp bằng mã học sinh để đối chiếu đáp án khi giáo viên cho phép';
      const rh = document.getElementById('reviewHint');
      if (rh) rh.innerHTML = 'Em đã nộp bài rồi và muốn kiểm tra lại câu sai? Nhập <b>mã học sinh</b> của em ở ô phía trên rồi bấm nút dưới đây. Đáp án và hướng dẫn giải chỉ hiện khi giáo viên đã mở xem đáp án cho đề này.';
    }
    // Đề có phân lớp sẵn (và không dùng mã học sinh): thay ô gõ Lớp
    // bằng dropdown chọn lớp trong danh sách giáo viên đã phân.
    if (Array.isArray(exam.classes) && exam.classes.length && !exam.requireCode) {
      const sel = document.getElementById('classNameSel');
      const inp = document.getElementById('className');
      if (sel && inp) {
        sel.innerHTML = '<option value="">— Chọn lớp của em —</option>' + exam.classes.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
        inp.style.display = 'none';
        sel.style.display = '';
        if (previewMode) sel.value = exam.classes[0];
        if (!previewMode) {
          const t1 = document.getElementById('tipStart');
          if (t1) t1.textContent = 'Chỉ cần nhập họ tên và chọn lớp là bắt đầu làm bài';
          const rh2 = document.getElementById('reviewHint');
          if (rh2) rh2.innerHTML = 'Em đã nộp bài rồi và muốn kiểm tra lại câu sai? Nhập đúng <b>họ tên</b> và <b>chọn đúng lớp</b> đã dùng khi nộp bài (ở hai ô trên) rồi bấm nút dưới đây. Đáp án và hướng dẫn giải chỉ hiện khi giáo viên đã mở xem đáp án cho đề này.';
        }
      }
    }
    document.getElementById('exam-title').textContent = exam.title;
    { const sn = document.getElementById('startExamName'); if (sn) sn.textContent = exam.title; }
    // Banner gọn theo yêu cầu: chỉ tên đề (đề số mấy + môn), tên giáo viên
    // chủ đề (chỉ họ tên, không kèm trường/môn), môn và thời gian. Không hiện
    // dòng Sở/Trường/Năm học và ghi chú nguồn gốc trên banner nữa.
    if (exam.teacherName) {
      const tl = document.getElementById('teacherLine');
      tl.textContent = 'Giáo viên: ';
      const strong = document.createElement('strong');
      strong.textContent = exam.teacherName;
      tl.appendChild(strong);
    }
    document.getElementById('exam-meta').textContent =
      [exam.subject || '', exam.code ? `Mã đề: ${exam.code}` : '', `Thời gian: ${exam.durationMinutes} phút`].filter(Boolean).join(' • ');
    document.getElementById('timer').textContent = fmt(exam.durationMinutes * 60);
    // Bản hiển thị (có đảo hay không) chỉ dựng khi học sinh bắt đầu làm bài,
    // để mỗi lượt thi nhận một thứ tự ngẫu nhiên riêng.
    disp = buildDisplay(exam, false);
    if (previewMode) {
      // Xem trước: vào THẲNG phần câu hỏi ngay khi mở — bỏ qua màn nhập họ
      // tên/lớp và nút "Bắt đầu làm bài" (họ tên/lớp đã điền sẵn ở trên),
      // giáo viên bấm "Xem trước" một lần là thấy toàn bộ đề để rà soát
      // (anh Sinh yêu cầu 30/11/2026). Nộp thử vẫn không lưu bài nộp và
      // tự lưu nháp vẫn tắt ở chế độ này như trước.
      startAttempt(null);
      // Nạp đáp án gốc của đề (endpoint chỉ dành cho phiên quản lý của
      // chủ đề/quản trị) để hiện đáp án đúng ngay trên đề cho giáo viên
      // tự mắt kiểm tra (anh Sinh yêu cầu 30/11/2026 vì AI duyệt còn hay
      // báo sai). Học sinh không bao giờ nhận được dữ liệu này: chế độ
      // xem trước tự nó đã cần phiên quản lý, và hàm hiện đáp án chỉ
      // chạy khi previewMode bật.
      ensureEditData().then((ok) => { if (ok) decorateAnswers(); });
    }
  })
  .catch((e) => {
    const startBtn = document.getElementById('startBtn');
    startBtn.disabled = true;
    if (!e.openAt) {
      document.getElementById('exam-title').textContent = 'Không mở được đề';
      document.getElementById('introErr').textContent = e.message;
      return;
    }
    // Đề chưa mở (có lịch mở): hiện tên đề + giờ mở theo giờ Việt Nam.
    // Đề bắt buộc mã học sinh thì hiện luôn ô mã để học sinh nhập thử
    // trước giờ mở (mã đúng họ tên/lớp tự hiện, mã sai báo ngay), nút
    // Bắt đầu vẫn khóa tới đúng giờ mở — chưa tạo bài làm nào.
    examNotOpen = true;
    exam = { requireCode: !!e.requireCode };
    document.getElementById('exam-title').textContent = e.examTitle || 'Đề chưa mở';
    { const sn = document.getElementById('startExamName'); if (sn) sn.textContent = e.examTitle || ''; }
    const openText = new Date(e.openAt).toLocaleString('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit',
      day: '2-digit', month: '2-digit', year: 'numeric',
    });
    document.getElementById('exam-meta').textContent =
      [e.examSubject || '', e.examDuration ? `Thời gian: ${e.examDuration} phút` : ''].filter(Boolean).join(' • ');
    document.getElementById('introErr').textContent =
      `Đề này sẽ mở lúc ${openText} (giờ Việt Nam). Em quay lại sau giờ đó để bắt đầu làm bài nhé.`;
    startBtn.textContent = 'Chưa đến giờ mở đề';
    const rs = document.getElementById('reviewSection');
    if (rs) rs.style.display = 'none';
    if (e.requireCode) {
      const cb = document.getElementById('codeBlock');
      if (cb) cb.style.display = 'block';
      document.getElementById('name').readOnly = true;
      document.getElementById('className').readOnly = true;
      { const nb = document.getElementById('nameClassBlock'); if (nb) nb.style.display = 'none'; }
      const t1 = document.getElementById('tipStart');
      if (t1) t1.textContent = 'Đề này bắt buộc mã học sinh: em nhập thử mã ở trên để kiểm tra họ tên và lớp trước giờ mở';
      const t2 = document.getElementById('tipReview');
      if (t2) t2.textContent = 'Xem lại bài đã nộp bằng mã học sinh để đối chiếu đáp án khi giáo viên cho phép';
      // Mã đã nhớ từ trang Đề của em: điền sẵn và tra luôn như đề đã mở.
      const savedCode = localStorage.getItem('studentCodePortal');
      const scInput = document.getElementById('studentCode');
      if (savedCode && /^[A-Za-z0-9]{6,12}$/.test(savedCode) && scInput && !scInput.value) {
        scInput.value = savedCode;
        scInput.dispatchEvent(new Event('input'));
      }
    }
  });

function fmt(sec) { return String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0'); }

// Vẽ câu hỏi theo bản hiển thị `disp`: số câu và chữ cái phương án/ý là vị
// trí HIỂN THỊ mà học sinh nhìn thấy. Radio Phần I lưu value là key gốc của
// phương án nên đáp án đọc lên chỉ cần đổi vị trí câu là về thứ tự gốc.
// Hình minh họa của câu (nếu đề có): hiện ngay dưới nội dung câu hỏi. Câu
// có trường images (nhiều hình, vd hình trích từ file Word) thì hiện tất
// cả; không thì dùng trường image (một hình) như trước.
const imgHtml = (q) => {
  if (!q) return '';
  const list = (Array.isArray(q.images) && q.images.length) ? q.images : (q.image ? [q.image] : []);
  return list.map((src) => `<img class="qimg" src="${esc(src)}" alt="Hình minh họa" loading="lazy">`).join('');
};

// ==== PHẦN IV TỰ LUẬN: ảnh chụp bài làm ====
// Ảnh học sinh chụp/chọn cho từng câu tự luận, giữ ở biến này theo VỊ TRÍ
// HIỂN THỊ (phần chữ nằm trong textarea của form). Ảnh được nén ngay trên
// máy học sinh (cạnh dài tối đa 1024px, JPEG chất lượng 0.72) trước khi
// lưu/nộp để bài nộp không quá nặng.
let essayImages = [];

function renderEssayThumbs(d) {
  const box = document.getElementById('p4thumbs_' + d);
  if (!box) return;
  box.innerHTML = (essayImages[d] || []).map((src, i) => `
    <span class="essay-thumb"><img src="${src}" alt="Ảnh bài làm"><button type="button" class="essay-del" data-p4="${d}" data-i="${i}" title="Xoá ảnh này">✕</button></span>`).join('');
}

async function compressPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const MAX = 1024;
    const scale = Math.min(1, MAX / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.72);
  } finally { URL.revokeObjectURL(url); }
}

// Bấm nút chụp/chọn ảnh hoặc nút xoá ảnh trong Phần IV (uỷ quyền sự kiện
// trên form vì các nút này được vẽ động theo từng câu)
document.getElementById('examForm').addEventListener('click', (e) => {
  const del = e.target.closest && e.target.closest('.essay-del');
  if (del) {
    const d = Number(del.dataset.p4); const i = Number(del.dataset.i);
    (essayImages[d] || []).splice(i, 1);
    renderEssayThumbs(d);
    saveAttempt();
    return;
  }
  // Mở máy ảnh/bộ chọn ảnh: cho 2 phút miễn trừ đếm rời tab (mở máy ảnh
  // bắt buộc rời trang trong chốc lát, không phải gian lận)
  if (e.target.closest && e.target.closest('.essay-add')) photoPickUntil = Date.now() + 120000;
});
document.getElementById('examForm').addEventListener('change', async (e) => {
  const inp = e.target;
  if (!inp.matches || !inp.matches('input[type="file"][data-p4]')) return;
  photoPickUntil = Date.now() + 60000;
  const d = Number(inp.dataset.p4);
  const files = Array.from(inp.files || []);
  inp.value = '';
  for (const f of files) {
    if ((essayImages[d] || []).length >= 4) break;
    if (!/^image\//.test(f.type || '')) continue;
    try { (essayImages[d] = essayImages[d] || []).push(await compressPhoto(f)); } catch { /* ảnh lỗi: bỏ qua */ }
  }
  renderEssayThumbs(d);
  photoPickUntil = Date.now() + 15000;
  saveAttempt();
});

function renderQuestions() {
  // Tiêu đề các phần theo CẤU TRÚC THẬT của đề: phần nào đề không có
  // thì ẩn hẳn thẻ của phần đó; số điểm tính theo số câu thật (trước
  // đây exam.html in cứng 4,5/4,0/1,5 của dạng chuẩn 18–4–6 nên đề
  // Sử/Địa chỉ có 2 phần vẫn hiện tiêu đề Phần III trống, đề 24 câu
  // Phần I vẫn ghi 4,5 điểm — kiểm tra vai trò học sinh 07/12/2026).
  const fmtPts = (v) => (Math.round(v * 100) / 100).toString().replace('.', ',');
  const setHead = (pid, label, n, per) => {
    const card = document.getElementById(pid).closest('.card');
    if (!n) { card.style.display = 'none'; return; }
    card.style.display = '';
    card.querySelector('h2').textContent = `${label} (${fmtPts(n * per)} điểm)`;
  };
  // Đề có Phần IV đã phân bổ điểm 4 phần (tổng 10): tiêu đề mỗi
  // phần hiện đúng số điểm của phần đó thay vì mặc định theo số câu.
  const ps = disp.partScores || null;
  setHead('part1', 'Phần I. Trắc nghiệm nhiều phương án lựa chọn', disp.part1.length, ps && disp.part1.length ? ps.p1 / disp.part1.length : 0.25);
  setHead('part2', 'Phần II. Trắc nghiệm đúng – sai', disp.part2.length, ps && disp.part2.length ? ps.p2 / disp.part2.length : 1);
  setHead('part3', 'Phần III. Trả lời ngắn', disp.part3.length, ps && disp.part3.length ? ps.p3 / disp.part3.length : 0.25);
  document.getElementById('part1').innerHTML = disp.part1.map((q, d) => `
    <div class="q"><div class="qtext">Câu ${d + 1}. ${esc(q.question)}</div>${imgHtml(q)}
    ${q.options.map((op, oi) => `<label class="opt"><input type="radio" name="p1_${d}" value="${op.key}"> <b>${SHUFFLE_LETTERS[oi]}.</b> ${esc(op.text)}</label>`).join('')}
    </div>`).join('');
  document.getElementById('part2').innerHTML = disp.part2.map((q, d) => `
    <div class="q"><div class="qtext">Câu ${d + 1}. ${esc(q.question)}</div>${imgHtml(q)}
    ${q.items.map((it, e) => `
      <div class="item-row"><div class="txt"><b>${SHUFFLE_ITEM_LABELS[e]})</b> ${esc(it.text)}</div>
      <div class="tf">
        <label><input type="radio" name="p2_${d}_${e}" value="Đ"> Đúng</label>
        <label><input type="radio" name="p2_${d}_${e}" value="S"> Sai</label>
      </div></div>`).join('')}
    </div>`).join('');
  document.getElementById('part3').innerHTML = disp.part3.map((q, d) => `
    <div class="q"><div class="qtext">Câu ${d + 1}. ${esc(q.question)}</div>${imgHtml(q)}
    <div style="display:flex;gap:8px;align-items:stretch"><button type="button" class="btn secondary" data-neg="${d}" title="Đáp án âm" style="padding:0 16px;font-size:1.25rem;margin:4px 0 12px">−</button><input type="text" inputmode="decimal" name="p3_${d}" placeholder="Nhập đáp án (số, âm thì bấm −)" style="flex:1;margin:4px 0 12px"></div></div>`).join('');
  // Phần IV tự luận (chỉ hiện khi đề có phần này): mỗi câu một ô gõ bài làm
  // + nút chụp/chọn ảnh bài làm viết tay
  const p4card = document.getElementById('part4Card');
  if (disp.part4 && disp.part4.length) {
    p4card.style.display = '';
    p4card.querySelector('h2').textContent = `Phần IV. Tự luận (${fmtPts(ps ? ps.p4 : 10)} điểm)`;
    document.getElementById('part4').innerHTML = disp.part4.map((q, d) => `
    <div class="q"><div class="qtext">Câu ${d + 1}. ${esc(q.question)}</div>${imgHtml(q)}
    <textarea name="p4_${d}" rows="5" placeholder="Gõ bài làm của em vào đây, hoặc làm ra giấy rồi chụp ảnh nộp ở nút bên dưới"></textarea>
    <div class="essay-box">
      <div class="essay-thumbs" id="p4thumbs_${d}"></div>
      <label class="btn secondary small essay-add">📷 Chụp / chọn ảnh bài làm<input type="file" accept="image/*" multiple hidden data-p4="${d}"></label>
      <span class="muted">Tối đa 4 ảnh mỗi câu. Lúc mở máy ảnh chụp bài làm, hệ thống không tính là rời tab thi.</span>
    </div></div>`).join('');
    disp.part4.forEach((_, d) => renderEssayThumbs(d));
  } else {
    p4card.style.display = 'none';
    document.getElementById('part4').innerHTML = '';
  }
}

// Một nhịp đồng hồ: thời gian còn lại luôn tính từ deadline đã lưu (không
// đếm lùi bằng biến tạm) nên khôi phục lượt cũ là chạy tiếp đúng phần thời
// gian còn lại, và tab bị trình duyệt "đóng băng" lâu cũng không làm sai
// giờ. Cứ mỗi 5 giây tự lưu lại bản ghi lượt thi một lần, phòng khi trang bị
// tắt đột ngột mà không kịp bắt sự kiện thay đổi đáp án.
let tickCount = 0;
function tickTimer() {
  const timer = document.getElementById('timer');
  const remain = Math.max(0, Math.round((attemptDeadline - Date.now()) / 1000));
  timer.innerHTML = '<div style="font-size:.95rem;font-weight:700;line-height:1.25">' + esc(exam.title || '') + '</div><div>' + fmt(remain) + '</div>';
  if (remain <= 300) timer.classList.add('low');
  tickCount++;
  if (tickCount % 5 === 0) saveAttempt();
  // Để yên bài làm 5 phút thì nhắc làm tiếp (xem khối idleWarnDue ở trên);
  // không nhắc khi đang hiện cảnh báo rời tab, đang mở hộp thoại xác nhận
  // nộp bài hoặc đang chụp ảnh bài làm tự luận.
  if (!previewMode && attemptActive && !submitted && !uiPromptOpen && Date.now() >= photoPickUntil
      && document.getElementById('warnModal').style.display !== 'flex'
      && document.getElementById('idleModal').style.display !== 'flex'
      && idleWarnDue(Date.now(), lastAnswerAt, lastTouchAt, remain)) showIdleWarn();
  if (remain <= 0) { clearInterval(timerInt); submitExam(true); }
}

// Nhịp tim "đang thi": báo cho máy chủ biết lượt thi này còn đang làm bài
// để thẻ đề phía giáo viên hiện số học sinh đang thi. Mã phiên ngẫu nhiên
// lưu trên chính máy học sinh (tải lại trang không bị đếm trùng), không kèm
// họ tên/lớp. Chế độ xem trước của giáo viên không gửi nhịp.
let presenceTimer = null;
function deviceSessionId() {
  // Phiên đăng nhập của máy này (20/12/2026): một mã học sinh chỉ một
  // máy, máy mới nhập mã thì máy cũ bị thoát.
  const k = 'studentDeviceSession';
  let sid = '';
  try { sid = localStorage.getItem(k) || ''; } catch { /* bỏ qua */ }
  if (!/^[A-Za-z0-9-]{8,64}$/.test(sid)) {
    sid = 's-' + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);
    try { localStorage.setItem(k, sid); } catch { /* bỏ qua */ }
  }
  return sid;
}
function presenceSid() {
  const k = 'presence:' + examId;
  let sid = '';
  try { sid = localStorage.getItem(k) || ''; } catch { /* bỏ qua */ }
  if (!/^[a-z0-9]{8,40}$/.test(sid)) {
    sid = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
    try { localStorage.setItem(k, sid); } catch { /* bỏ qua */ }
  }
  return sid;
}
function presenceBeat() {
  // Nhịp kèm họ tên + lớp (+ mã học sinh) để giáo viên điểm danh trực
  // tiếp theo tên (bạn chốt 15/12/2026). Đề bật mã thì máy chủ tự lấy
  // họ tên/lớp từ mã, tên gửi kèm này bị bỏ qua.
  fetch('/api/presence', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
    body: JSON.stringify({
      examId, sid: presenceSid(),
      name: document.getElementById('name').value.trim(),
      className: currentClassName(),
      studentCode: (document.getElementById('studentCode') || {}).value || '',
      sessionId: deviceSessionId(),
    }),
  }).then((r) => r.json()).then((d) => {
    if (d && d.kicked && !window.__kickedShown) {
      window.__kickedShown = true;
      stopPresence();
      alert('Mã của em vừa đăng nhập ở một máy khác nên máy này đã bị thoát. Bài làm trên máy này sẽ không nộp được nữa. Nếu em không đăng nhập ở máy nào khác, hãy báo giáo viên ngay.');
    }
  }).catch(() => {});
}
function startPresence() {
  if (previewMode || presenceTimer) return;
  presenceBeat();
  presenceTimer = setInterval(presenceBeat, 25000);
}
function stopPresence() {
  if (presenceTimer) clearInterval(presenceTimer);
  presenceTimer = null;
}

// Bắt đầu một lượt thi. saved = null: làm mới. saved là bản ghi localStorage:
// khôi phục đúng lượt đó (cùng thứ tự hiển thị đã đảo, đáp án đã chọn, số lần
// rời tab và deadline cũ — đồng hồ chạy tiếp, không làm lại từ đầu).
function startAttempt(saved) {
  if (saved) {
    disp = buildDisplayFromMapping(exam, saved.display);
    violations = saved.violations || 0;
    attemptDeadline = saved.deadline;
    attemptRestored = true;
  } else {
    // Dựng bản hiển thị cho lượt thi này: nếu đề bật đảo đề thì trộn ngẫu
    // nhiên ngay lúc bắt đầu, mỗi học sinh một thứ tự khác nhau. Ở chế độ
    // xem trước/sửa đề thì KHÔNG đảo — thứ tự hiển thị phải trùng thứ tự
    // gốc để đáp án tô đúng câu và sửa đúng câu (trước đây đề bật đảo vẫn
    // bị trộn ở trang này khiến đáp án hiện lệch câu).
    disp = buildDisplay(exam, !previewMode && exam.shuffle === true);
    violations = 0;
    attemptDeadline = Date.now() + exam.durationMinutes * 60 * 1000;
    attemptRestored = false;
  }
  awayNow = false;
  essayImages = (disp.part4 || []).map(() => []);
  renderQuestions();
  if (saved) applyDisplayAnswers(decanonicalize(disp, saved.answers));
  attemptActive = true;
  // Mốc tính "để yên bài làm": lượt khôi phục coi như vừa thao tác xong,
  // lượt mới chưa đánh đáp án nào thì chưa nhắc (lastAnswerAt = 0).
  lastTouchAt = Date.now();
  lastAnswerAt = saved ? Date.now() : 0;
  idleWarnCount = saved ? (saved.idleWarns || 0) : 0;
  idleWarnTimes = saved && Array.isArray(saved.idleWarnTimes) ? saved.idleWarnTimes : [];
  document.getElementById('intro').style.display = 'none';
  const tips = document.getElementById('hsTips'); if (tips) tips.style.display = 'none';
  document.getElementById('examForm').style.display = 'block';
  if (attemptRestored) showRestoreNotice();
  const timer = document.getElementById('timer');
  timer.style.display = 'block';
  if (previewMode) {
    // Xem trước để rà soát/sửa đề: đồng hồ chỉ hiện thời lượng của đề,
    // không đếm ngược và không tự nộp — giáo viên ở lại bao lâu cũng được.
    timer.innerHTML = '<div style="font-size:.95rem;font-weight:700;line-height:1.25">' + esc(exam.title || '') + '</div><div>' + fmt(exam.durationMinutes * 60) + '</div>';
    decoratePreview();
  } else {
    tickCount = 0;
    if (timerInt) clearInterval(timerInt);
    timerInt = setInterval(tickTimer, 1000);
    // Vẽ giờ ngay nhịp đầu (không chờ 1 giây). Nếu khôi phục một lượt đã quá
    // giờ, nhịp này tự nộp bài luôn và tickTimer cũng tự dừng interval ở trên.
    tickTimer();
  }
  saveAttempt();
  startPresence();
}

// Đề bật mã học sinh: học sinh gõ đủ 6 số của mã thì tra cứu ngay và
// hiện họ tên + lớp vào hai ô (đang khóa gõ) — đúng như dòng hướng
// dẫn "họ tên và lớp sẽ tự hiện" ghi trên trang. Trước đây phải bấm
// "Bắt đầu làm bài" hai ô mới hiện, học sinh tưởng mã chưa đúng dù
// hệ thống đã nhận (kiểm tra vai trò học sinh 07/12/2026).
{
  const scEl = document.getElementById('studentCode');
  if (scEl) scEl.addEventListener('input', async () => {
    if (!exam || !exam.requireCode || previewMode) return;
    const code = scEl.value.trim();
    const nameEl = document.getElementById('name');
    const classEl = document.getElementById('className');
    const codeMsg = document.getElementById('codeMsg');
    const setCodeMsg = (text, ok) => {
      if (!codeMsg) return;
      codeMsg.textContent = text;
      codeMsg.style.display = text ? 'block' : 'none';
      codeMsg.style.color = ok ? '#15803d' : '#b91c1c';
    };
    if (!/^[A-Za-z0-9]{6,12}$/.test(code)) {
      nameEl.value = ''; classEl.value = ''; setCodeMsg('', true);
      const badge = document.getElementById('reviewCommentBadge');
      const txt = document.getElementById('reviewCommentText');
      if (badge) badge.style.display = 'none';
      if (txt) txt.style.display = 'none';
      return;
    }
    try {
      const r = await fetch('/api/student-code/lookup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, sessionId: deviceSessionId(), claim: true, examId }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Mã học sinh không đúng');
      if (scEl.value.trim() !== code) return; // mã đã bị sửa trong lúc chờ tra
      localStorage.setItem('studentCodePortal', code);
      localStorage.setItem('studentCodeRemembered', code);
      { const lb = document.getElementById('stuLogoutBtn'); if (lb) lb.style.display = 'inline-block'; }
      nameEl.value = d.name;
      classEl.value = d.className;
      setCodeMsg(`✓ Mã đúng: ${d.name} — ${d.className}`, true);
      {
        const seenKey = 'seenComments_' + examId + '_' + code;
        const seen = Number(localStorage.getItem(seenKey)) || 0;
        const n = Math.max(0, (Number(d.commentCount) || 0) - seen);
        const badge = document.getElementById('reviewCommentBadge');
        const txt = document.getElementById('reviewCommentText');
        if (badge) { badge.textContent = n; badge.style.display = n > 0 ? 'inline-block' : 'none'; }
        if (txt) { txt.textContent = n > 0 ? `Em có ${n} nhận xét của giáo viên` : ''; txt.style.display = n > 0 ? 'block' : 'none'; }
      }
      if (!examNotOpen) document.getElementById('introErr').textContent = '';
    } catch (e) {
      nameEl.value = ''; classEl.value = '';
      // Đề chưa mở: báo mã sai ngay dưới ô mã, giữ nguyên dòng giờ mở.
      if (examNotOpen) setCodeMsg(e.message, false);
      else { setCodeMsg('', true); document.getElementById('introErr').textContent = e.message; }
    }
  });
}

{
  const lb = document.getElementById('stuLogoutBtn');
  if (lb) {
    if (localStorage.getItem('studentCodePortal')) lb.style.display = 'inline-block';
    lb.addEventListener('click', async () => {
      const cur = localStorage.getItem('studentCodePortal') || '';
      try {
        await fetch('/api/student-code/logout', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: cur, sessionId: deviceSessionId() }),
        });
      } catch { /* vẫn đăng xuất trên máy này */ }
      localStorage.removeItem('studentCodePortal');
      location.reload();
    });
  }
}

document.getElementById('startBtn').addEventListener('click', async () => {
  if (!exam || examNotOpen) return; // chưa tới giờ mở: không tạo bài làm
  // Ưu tiên khôi phục lượt làm dở đã lưu trên chính máy này (nếu còn): họ
  // tên/lớp lấy theo bản đã lưu, học sinh không phải nhập lại. Chế độ xem
  // trước luôn bắt đầu mới, không đọc bản lưu dở của học sinh trên máy này.
  const saved = previewMode ? null : loadAttemptRecord();
  if (saved) {
    document.getElementById('name').value = saved.name || '';
    setClassName(saved.className || '');
    const sc = document.getElementById('studentCode');
    if (sc && saved.studentCode) sc.value = saved.studentCode;
    if (saved.deadline > Date.now()) { startAttempt(saved); return; }
    // Đã quá giờ ngay từ lúc đang làm dở: dựng lại lượt thi rồi nộp luôn qua
    // đúng đường nộp bài thường (submitExam), thay vì bắt đầu một lượt mới.
    startAttempt(saved);
    submitExam(true);
    return;
  }
  const startBtnEl = document.getElementById('startBtn');
  if (startBtnEl.disabled) return;
  startBtnEl.disabled = true;
  const startBtnText = startBtnEl.textContent;
  startBtnEl.textContent = 'Đang vào…';
  const restoreStartBtn = () => { startBtnEl.disabled = false; startBtnEl.textContent = startBtnText; };
  // Đề yêu cầu mã học sinh: tra mã trước, họ tên + lớp lấy từ mã.
  if (exam.requireCode && !previewMode) {
    const code = document.getElementById('studentCode').value.trim();
    if (!/^[A-Za-z0-9]{6,12}$/.test(code)) { document.getElementById('introErr').textContent = 'Em hãy nhập mã học sinh của em.'; restoreStartBtn(); return; }
    try {
      const r = await fetch('/api/student-code/lookup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, sessionId: deviceSessionId(), claim: true, examId }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Mã học sinh không đúng');
      document.getElementById('name').value = d.name;
      document.getElementById('className').value = d.className;
    } catch (e) {
      document.getElementById('introErr').textContent = e.message;
      restoreStartBtn();
      return;
    }
  }
  const name = document.getElementById('name').value.trim();
  const className = currentClassName();
  if (!name || !className) { document.getElementById('introErr').textContent = 'Em hãy nhập đầy đủ họ tên và lớp.'; restoreStartBtn(); return; }
  startAttempt(null);
});

// Đọc đáp án theo THỨ TỰ HIỂN THỊ (đúng vị trí học sinh đang nhìn thấy)
function collectDisplayAnswers() {
  const f = document.getElementById('examForm');
  const part1 = disp.part1.map((_, d) => { const el = f.querySelector(`input[name="p1_${d}"]:checked`); return el ? el.value : null; });
  const part2 = disp.part2.map((q, d) => q.items.map((_, e) => { const el = f.querySelector(`input[name="p2_${d}_${e}"]:checked`); return el ? el.value : null; }));
  const part3 = disp.part3.map((_, d) => f.querySelector(`input[name="p3_${d}"]`).value.trim());
  const part4 = (disp.part4 || []).map((_, d) => {
    const ta = f.querySelector(`textarea[name="p4_${d}"]`);
    return { text: ta ? ta.value : '', images: essayImages[d] || [] };
  });
  return { part1, part2, part3, part4 };
}
// Đáp án gửi lên server chấm: đã ánh xạ về THỨ TỰ GỐC của đề (định dạng
// payload nộp bài không đổi dù đề có đảo hay không)
function collectAnswers() {
  return canonicalize(disp, collectDisplayAnswers());
}

async function submitExam(auto = false, reason = '') {
  if (submitted) return;
  submitted = true;
  attemptActive = false;
  stopPresence();
  if (timerInt) clearInterval(timerInt);
  document.getElementById('warnModal').style.display = 'none';
  document.getElementById('idleModal').style.display = 'none';
  if (previewMode) {
    // Xem trước: KHÔNG gửi bài lên hệ thống — chỉ hiện thông báo tại chỗ.
    document.getElementById('examForm').style.display = 'none';
    document.getElementById('timer').style.display = 'none';
    const box = document.getElementById('result');
    box.style.display = 'block';
    box.innerHTML = '<h3>🔎 Xem trước — bài làm thử không được lưu</h3>'
      + '<p>Đây là chế độ xem trước dành cho giáo viên. Bài làm thử vừa rồi <b>không được nộp lên hệ thống</b> và không xuất hiện trong kết quả thi của học sinh.</p>'
      + '<p><button class="btn secondary" type="button" onclick="location.reload()">Xem trước lại từ đầu</button></p>';
    return;
  }
  // Thời gian làm bài (giây): tổng thời lượng đề trừ phần còn lại trên đồng
  // hồ tại lúc nộp. Đồng hồ chạy theo deadline đã lưu nên lượt thi khôi phục
  // từ bản lưu dở cũng tính đúng từ lúc bắt đầu thật; nộp quá giờ thì tính
  // trọn thời lượng đề. Giáo viên xem chỉ số này cạnh giờ nộp để phát hiện
  // bài làm nhanh bất thường (anh Sinh yêu cầu 01/12/2026).
  const remainSec = Math.max(0, Math.round((attemptDeadline - Date.now()) / 1000));
  const durationSec = Math.min(exam.durationMinutes * 60, Math.max(0, exam.durationMinutes * 60 - remainSec));
  const payload = {
    examId,
    name: document.getElementById('name').value.trim(),
    className: currentClassName(),
    studentCode: (document.getElementById('studentCode') || {}).value || '',
    answers: collectAnswers(),
    violations,
    idleWarns: idleWarnCount,
    idleWarnTimes,
    durationSec,
    sid: presenceSid(),
    sessionId: deviceSessionId(),
  };
  const submitBtnEl = document.getElementById('submitBtn');
  const submitBtnText = submitBtnEl ? submitBtnEl.textContent : '';
  if (submitBtnEl) { submitBtnEl.disabled = true; submitBtnEl.textContent = 'Đang nộp…'; }
  try {
    const r = await fetch('/api/submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Nộp bài thất bại');
    clearAttempt(); // nộp thành công mới xoá bản lưu dở; nộp thất bại thì giữ lại để nộp lại
    showResult(data, payload.answers, auto, reason);
  } catch (e) {
    submitted = false;
    attemptActive = true;
    if (submitBtnEl) { submitBtnEl.disabled = false; submitBtnEl.textContent = submitBtnText; }
    startPresence(); // nộp chưa thành công: vẫn đang thi, gửi nhịp lại
    document.getElementById('submitErr').textContent = e.message + ' — hãy bấm Nộp bài lại.';
  }
}

// Tự lưu bản ghi lượt thi mỗi khi học sinh thay đổi đáp án (chọn phương án/
// ý đúng-sai phát sự kiện change; gõ đáp án Phần III phát sự kiện input).
// Đồng thời ghi mốc lần cuối đánh đáp án cho cảnh báo để yên bài làm.
document.getElementById('examForm').addEventListener('change', () => { lastAnswerAt = Date.now(); saveAttempt(); });
document.getElementById('examForm').addEventListener('input', () => { lastAnswerAt = Date.now(); saveAttempt(); });
// Nút − cạnh ô trả lời ngắn: bàn phím số trên điện thoại (inputmode
// decimal) thường không có phím dấu trừ nên đáp án âm không gõ được
// (bạn báo 25/12/2026). Bấm nút là thêm/bỏ dấu trừ ở đầu ô.
document.getElementById('examForm').addEventListener('click', (ev) => {
  const btn = ev.target.closest && ev.target.closest('button[data-neg]');
  if (!btn) return;
  const inp = document.querySelector(`input[name="p3_${btn.dataset.neg}"]`);
  if (!inp) return;
  const v = inp.value.trim().replace(/^−/, '-');
  inp.value = v.startsWith('-') ? v.slice(1) : '-' + v;
  inp.focus();
  inp.dispatchEvent(new Event('input', { bubbles: true }));
});

document.getElementById('examForm').addEventListener('submit', (ev) => {
  ev.preventDefault();
  // Liệt kê các câu/ý chưa làm để học sinh kịp kiểm tra lại trước khi nộp.
  // Số câu/ý ở đây là vị trí HIỂN THỊ trên màn hình của học sinh (khớp với
  // bản đề đã đảo nếu đề có bật đảo đề).
  const a = collectDisplayAnswers();
  const missing = [];
  const m1 = a.part1.map((v, d) => (v ? null : d + 1)).filter((v) => v !== null);
  if (m1.length) missing.push(`Phần I: câu ${m1.join(', ')}`);
  a.part2.forEach((items, d) => {
    const miss = items.map((v, e) => (v ? null : SHUFFLE_ITEM_LABELS[e])).filter((v) => v !== null);
    if (miss.length) missing.push(`Phần II: câu ${d + 1} (chưa chọn ý ${miss.join(', ')})`);
  });
  const m3 = a.part3.map((v, d) => (v ? null : d + 1)).filter((v) => v !== null);
  if (m3.length) missing.push(`Phần III: câu ${m3.join(', ')}`);
  const m4 = (a.part4 || []).map((e, d) => ((e.text && e.text.trim()) || (e.images && e.images.length) ? null : d + 1)).filter((v) => v !== null);
  if (m4.length) missing.push(`Phần IV: câu ${m4.join(', ')}`);
  if (missing.length && !previewMode) {
    // Chưa làm hết thì CHƯA nộp được (bạn chốt 12/12/2026): báo rõ câu nào
    // còn thiếu, đưa học sinh tới câu thiếu đầu tiên để làm tiếp. Hết giờ
    // hoặc bị tự nộp do rời tab thì hệ thống vẫn tự nộp như cũ — đường đó
    // gọi thẳng submitExam, không đi qua nút Nộp bài này.
    uiPromptOpen = true;
    alert(`Em chưa làm hết bài nên chưa nộp được.\n\nCòn thiếu:\n• ${missing.join('\n• ')}\n\nEm làm đủ các câu trên rồi bấm Nộp bài lại nhé.`);
    uiPromptOpen = false;
    scrollToFirstMissing(a);
    return;
  }
  // Nộp khi mới dùng không quá 2/3 thời gian thì cảnh báo kiểm tra lại
  // bài trước khi nộp (bạn chốt 12/12/2026) — vẫn cho nộp nếu em xác nhận.
  let text = 'Em có chắc muốn nộp bài không?';
  if (!previewMode && attemptDeadline && exam) {
    const totalSec = exam.durationMinutes * 60;
    const remain = Math.max(0, Math.round((attemptDeadline - Date.now()) / 1000));
    const used = totalSec - remain;
    if (used <= (totalSec * 2) / 3) {
      text = `⚠️ Em mới làm ${Math.floor(used / 60)} phút trong ${exam.durationMinutes} phút, còn ${Math.ceil(remain / 60)} phút nữa.\n\nNộp sớm dễ sai sót — em nên kiểm tra lại bài trước khi nộp.\n\nVẫn nộp bài chứ?`;
    }
  }
  // Hộp confirm của trình duyệt có thể làm cửa sổ mất focus — không tính là rời tab
  uiPromptOpen = true;
  const ok = confirm(text);
  uiPromptOpen = false;
  if (ok) submitExam(false);
});

// Cuộn tới câu chưa làm đầu tiên và tô nền vàng nhạt vài giây để học sinh
// nhìn thấy ngay chỗ cần làm tiếp.
function scrollToFirstMissing(a) {
  const f = document.getElementById('examForm');
  let el = null;
  const d1 = a.part1.findIndex((v) => !v);
  if (d1 >= 0) el = f.querySelector(`input[name="p1_${d1}"]`);
  if (!el) {
    outer: for (let d = 0; d < a.part2.length; d++) {
      for (let e = 0; e < a.part2[d].length; e++) {
        if (!a.part2[d][e]) { el = f.querySelector(`input[name="p2_${d}_${e}"]`); break outer; }
      }
    }
  }
  if (!el) {
    const d3 = a.part3.findIndex((v) => !v);
    if (d3 >= 0) el = f.querySelector(`input[name="p3_${d3}"]`);
  }
  if (!el) {
    const d4 = (a.part4 || []).findIndex((e) => !(e.text && e.text.trim()) && !(e.images && e.images.length));
    if (d4 >= 0) el = f.querySelector(`textarea[name="p4_${d4}"]`);
  }
  if (!el) return;
  const box = el.closest('.q') || el;
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const old = box.style.background;
  box.style.background = '#fef9c3';
  box.style.borderRadius = '8px';
  setTimeout(() => { box.style.background = old; }, 3000);
}

function fmtDateTime(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso || '') : d.toLocaleString('vi-VN');
}

// Nút LÀM LẠI ở màn hình kết quả và màn hình xem lại bài nộp (anh Sinh
// yêu cầu 06/12/2026): học sinh lỡ nộp bài vì bất cứ lý do gì (bấm nhầm,
// hết giờ, bị tự nộp do rời tab) bấm vào là quay lại màn hình bắt đầu
// để làm một lượt mới. Bài vừa nộp VẪN được lưu cho giáo viên — lượt
// mới là một bài nộp riêng, báo cáo của giáo viên lấy bài tốt nhất.
window.retakeExam = () => {
  if (!confirm('Em muốn làm lại đề này từ đầu?\n\nBài vừa nộp vẫn được lưu cho giáo viên. Lượt làm mới sẽ là một bài nộp riêng.')) return;
  clearAttempt();
  location.reload();
};
function retakeHtml() {
  return `<p style="margin-top:14px"><button type="button" class="btn" onclick="retakeExam()">🔁 Làm lại đề này</button></p>
    <p class="muted">Nếu em lỡ nộp bài (bấm nhầm, hết giờ, bị tự nộp…) thì bấm Làm lại để làm một lượt mới. Bài vừa nộp vẫn được lưu cho giáo viên.</p>`;
}

function showResult(data, my, auto, reason = '') {
  document.getElementById('examForm').style.display = 'none';
  document.getElementById('timer').style.display = 'none';
  let review = '';
  if (data.correctAnswers && data.detail) {
    // Giáo viên đã mở xem đáp án (cho xem ngay): hiện luôn phần đối chiếu
    const k = data.correctAnswers;
    const line = (ok, txt) => `<div>${ok ? '<span class="correct">Đúng</span>' : '<span class="wrong">Sai</span>'} — ${txt}</div>`;
    // Phần đối chiếu hiện theo đúng THỨ TỰ HIỂN THỊ của lượt thi này (số
    // câu và chữ cái khớp với lúc học sinh làm bài, kể cả khi đề đã đảo);
    // điểm đúng/sai và đáp án đúng lấy từ mảng gốc qua origIndex.
    review = '<h3>Xem lại bài làm</h3>';
    review += '<h4>Phần I</h4>' + disp.part1.map((dq, d) => {
      const o = dq.origIndex;
      return line(data.detail.part1[o], `Câu ${d + 1}: em chọn ${my.part1[o] ? displayLetter(dq, my.part1[o]) : '(trống)'} — đáp án đúng: ${displayLetter(dq, k.part1[o])}`) + imgHtml(dq);
    }).join('');
    review += '<h4>Phần II</h4>' + disp.part2.map((dq, d) => dq.items.map((it, e) => {
      const o = dq.origIndex; const oi = it.origItemIndex;
      return line(data.detail.part2[o].items[oi], `Câu ${d + 1}${SHUFFLE_ITEM_LABELS[e]}: em chọn ${my.part2[o][oi] || '(trống)'} — đáp án đúng: ${k.part2[o][oi]}`);
    }).join('') + imgHtml(dq)).join('');
    review += '<h4>Phần III</h4>' + disp.part3.map((dq, d) => {
      const o = dq.origIndex;
      return line(data.detail.part3[o], `Câu ${d + 1}: em ghi ${my.part3[o] || '(trống)'} — đáp án đúng: ${k.part3[o]}`) + imgHtml(dq);
    }).join('');
    review += '<p class="muted">Muốn xem thêm hướng dẫn giải (nếu có), em tải lại trang này, ' + reviewHowText() + ' rồi bấm “Xem lại bài đã nộp”.</p>';
  } else if (data.answersMode === 'scheduled' && data.answersReleaseAt) {
    review = `<p class="muted">Đáp án và hướng dẫn giải sẽ mở lúc <b>${fmtDateTime(data.answersReleaseAt)}</b>. Khi đó em quay lại trang này, ${exam && exam.requireCode ? 'nhập mã học sinh của em' : 'nhập đúng họ tên + lớp'} rồi bấm <b>“Xem lại bài đã nộp”</b> để kiểm tra câu sai.</p>`;
  } else if (data.scoreBlocked) {
    // Dưới ngưỡng điểm tối thiểu: không hiện chi tiết đáp án ngay cả ở
    // màn hình kết quả vừa nộp — cùng thông báo như luồng xem lại bài.
    review = `<p>Em đạt <b>${data.finalTotal}</b> điểm. Giáo viên cài chỉ cho xem đáp án khi đạt từ <b>${data.answersMinScore}</b> điểm trở lên. Em làm lại đề để đạt điểm cao hơn, để xem đáp án nhé.</p>`;
  } else {
    review = '<p class="muted">Giáo viên chưa mở xem đáp án cho đề này.</p>';
  }
  const ps = exam.partScores || null;
  const max1 = ps ? ps.p1 : exam.part1.length * 0.25;
  const max2 = ps ? ps.p2 : exam.part2.length;
  const max3 = ps ? ps.p3 : exam.part3.length * 0.25;
  const el = document.getElementById('result');
  el.style.display = 'block';
  el.innerHTML = `
    <h2>${reason === 'leave' ? 'Bài đã được nộp do rời khỏi tab thi 2 lần' : auto ? 'Hết giờ — bài đã được tự nộp' : 'Đã nộp bài thành công'}</h2>
    ${reason === 'leave' ? '<p class="err">Em đã rời khỏi tab thi lần thứ 2 nên hệ thống tự nộp bài với những đáp án đã làm. Việc này đã được ghi lại cho giáo viên.</p>' : ''}
    <p class="score">Phần I: <b>${data.scorePart1}</b>/${max1} &nbsp;•&nbsp; Phần II: <b>${data.scorePart2}</b>/${max2} &nbsp;•&nbsp; Phần III: <b>${data.scorePart3}</b>/${max3}</p>
    <p class="score">Tổng điểm${data.hasPart4 ? ' trắc nghiệm' : ''}: <b>${data.total}/${max1 + max2 + max3}</b></p>
    ${data.hasPart4 ? (data.essayAutoGrade
      ? '<p class="score" id="essayAiWait">🤖 AI đang chấm phần tự luận của em — thường mất khoảng 20–40 giây. <b>Em đừng tắt trang này nhé…</b></p><div id="essayAiResult"></div>'
      : '<p class="score">Phần IV (tự luận): <b>chờ giáo viên chấm</b> — điểm tự luận sẽ được cộng thêm vào tổng điểm. Khi giáo viên chấm xong, em quay lại trang này, ' + reviewHowText() + ' rồi bấm “Xem lại bài đã nộp” để xem điểm.</p>') : ''}
    <p class="muted">Số lần rời khỏi tab thi: <b>${violations}</b>. Kết quả đã được lưu về cho giáo viên, em không cần gửi lại gì thêm.</p>
    ${printExamBtn()}
    ${retakeHtml()}
    ${review}`;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (data.hasPart4 && data.essayAutoGrade && data.gradeToken && data.submissionId) requestAutoEssayGrade(data);
}

// Chấm tự luận tự động: gọi endpoint chấm AI ngay sau khi nộp (kèm mã
// gradeToken máy chủ vừa cấp) rồi hiện điểm + nhận xét chi tiết từng câu
// ngay tại trang kết quả. AI lỗi thì hạ xuống thông báo chờ giáo viên
// chấm như trước — bài nộp đã lưu an toàn, không mất gì.
async function requestAutoEssayGrade(data) {
  const waitEl = document.getElementById('essayAiWait');
  const box = document.getElementById('essayAiResult');
  try {
    const r = await fetch('/api/submissions/' + encodeURIComponent(data.submissionId) + '/ai-grade', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gradeToken: data.gradeToken }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'AI chưa chấm được');
    if (waitEl) waitEl.innerHTML = `Phần IV (tự luận): <b>${d.essayScore}</b> điểm (AI chấm) &nbsp;•&nbsp; Tổng điểm cuối: <b>${d.finalTotal}</b>`;
    if (box && d.aiGrade) {
      box.innerHTML = '<h4>Nhận xét của AI cho phần tự luận</h4>'
        + d.aiGrade.questions.map((q) => `<div style="margin:6px 0">Câu ${q.num}: <b>${q.score}/${q.maxScore}</b> — ${esc(q.comment)}</div>`).join('')
        + (d.aiGrade.comment ? `<p class="muted"><i>${esc(d.aiGrade.comment)}</i></p>` : '')
        + '<p class="muted">Giáo viên sẽ xem lại điểm này; nếu có điều chỉnh, em xem ở mục “Xem lại bài đã nộp”.</p>';
    }
  } catch (e) {
    if (waitEl) waitEl.innerHTML = 'Phần IV (tự luận): <b>chờ giáo viên chấm</b> — AI chưa chấm được lần này nên giáo viên sẽ chấm sau. Em quay lại trang này, ' + reviewHowText() + ' rồi bấm “Xem lại bài đã nộp” để xem điểm.';
  }
}

// Câu hướng dẫn cách xem lại bài: đề bật mã thì nói theo mã, không
// thì theo họ tên + lớp (tránh chỉ học sinh làm sai cách của đề mình).
function reviewHowText() {
  return (exam && exam.requireCode) ? 'nhập mã học sinh của em' : 'nhập họ tên + lớp';
}

// ----- Xem lại bài đã nộp (đáp án + hướng dẫn giải khi giáo viên đã mở) -----
document.getElementById('reviewBtn').addEventListener('click', async () => {
  const reviewBtnEl = document.getElementById('reviewBtn');
  if (reviewBtnEl.disabled) return;
  reviewBtnEl.disabled = true;
  reviewBtnEl.style.opacity = '0.6';
  const restoreReviewBtn = () => { reviewBtnEl.disabled = false; reviewBtnEl.style.opacity = ''; };
  try {
  let name = document.getElementById('name').value.trim();
  let className = currentClassName();
  const errEl = document.getElementById('reviewErr');
  errEl.textContent = '';
  // Đề bật mã học sinh: xem lại bằng MÃ (họ tên/lớp khóa gõ, học sinh
  // không tự nhập được) — tra mã lấy họ tên/lớp rồi mới gọi xem lại.
  if (exam && exam.requireCode) {
    const code = (document.getElementById('studentCode') || {}).value.trim();
    if (!/^[A-Za-z0-9]{6,12}$/.test(code)) { errEl.textContent = 'Em hãy nhập mã học sinh của em ở ô phía trên trước khi xem lại.'; return; }
    try {
      const lr = await fetch('/api/student-code/lookup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, sessionId: deviceSessionId(), claim: true, examId }) });
      const ld = await lr.json().catch(() => ({}));
      if (!lr.ok) throw new Error(ld.error || 'Mã học sinh không đúng');
      name = ld.name; className = ld.className;
    } catch (e) { errEl.textContent = e.message; return; }
  }
  if (!name || !className) { errEl.textContent = 'Em hãy nhập họ tên và lớp (đúng như lúc nộp bài) trước khi xem lại.'; return; }
  try {
    const r = await fetch('/api/review', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ examId, name, className }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Không xem lại được bài nộp');
    renderReview(data);
    {
      const badge = document.getElementById('reviewCommentBadge');
      const txt = document.getElementById('reviewCommentText');
      if (badge) badge.style.display = 'none';
      if (txt) txt.style.display = 'none';
      const codeEl = document.getElementById('studentCode');
      const curCode = codeEl ? codeEl.value.trim() : '';
      if (curCode) {
        const seenKey = 'seenComments_' + examId + '_' + curCode;
        const prevSeen = Number(localStorage.getItem(seenKey)) || 0;
        const badgeN = badge ? Number(badge.textContent) || 0 : 0;
        localStorage.setItem(seenKey, String(prevSeen + badgeN));
      }
    }
  } catch (e) { errEl.textContent = e.message; }
  } finally { restoreReviewBtn(); }
});

window.closeReviewModal = () => { document.getElementById('reviewModal').style.display = 'none'; };
document.getElementById('reviewModal').addEventListener('click', (ev) => { if (ev.target.id === 'reviewModal') closeReviewModal(); });

function renderReview(data) {
  const box = document.getElementById('reviewBox');
  const head = `
    <div style="display:flex;justify-content:flex-end"><button class="btn secondary small" type="button" onclick="closeReviewModal()">Đóng</button></div>
    <h2>Bài đã nộp của ${esc(data.name)} — Lớp ${esc(data.className)}</h2>
    <p class="muted">Nộp lúc: ${fmtDateTime(data.submittedAt)}</p>
    <p class="score">Phần I: <b>${data.scorePart1}</b> &nbsp;•&nbsp; Phần II: <b>${data.scorePart2}</b> &nbsp;•&nbsp; Phần III: <b>${data.scorePart3}</b> &nbsp;•&nbsp; Tổng điểm${data.hasPart4 ? ' trắc nghiệm' : ''}: <b>${data.total}</b></p>
    ${data.hasPart4 ? (typeof data.essayScore === 'number'
      ? `<p class="score">Phần IV (tự luận): <b>${data.essayScore}</b> &nbsp;•&nbsp; Tổng điểm cuối: <b>${data.finalTotal}</b></p>`
      : '<p class="score">Phần IV (tự luận): <b>chờ giáo viên chấm</b> — điểm tự luận sẽ hiện ở đây khi giáo viên chấm xong.</p>') : ''}
    ${data.aiGrade ? '<div style="margin:8px 0"><b>Nhận xét của AI cho phần tự luận:</b>' + data.aiGrade.questions.map((q) => `<div style="margin:6px 0">Câu ${q.num}: <b>${q.score}/${q.maxScore}</b> — ${esc(q.comment)}</div>`).join('') + (data.aiGrade.comment ? `<p class="muted"><i>${esc(data.aiGrade.comment)}</i></p>` : '') + '</div>' : ''}
    ${data.overallComment ? `<div style="border:2px solid #f59e0b;background:#fffbeb;border-radius:10px;padding:10px 14px;margin:10px 0;white-space:pre-wrap">💬 <b style="color:#dc2626">Nhận xét của giáo viên cho bài này:</b>\n<span style="color:#991b1b;font-weight:600">${esc(data.overallComment)}</span></div>` : ''}
    ${printExamBtn()}${retakeHtml()}`;
  if (!data.released) {
    box.innerHTML = head + (data.scoreBlocked
      ? `<p>Em đạt <b>${data.finalTotal}</b> điểm. Giáo viên cài chỉ cho xem đáp án khi đạt từ <b>${data.answersMinScore}</b> điểm trở lên. Em làm lại đề để đạt điểm cao hơn, để xem đáp án nhé.</p>`
      : data.answersMode === 'scheduled' && data.answersReleaseAt
        ? `<p>Đáp án và hướng dẫn giải sẽ mở lúc <b>${fmtDateTime(data.answersReleaseAt)}</b>. Em quay lại xem sau thời điểm đó nhé.</p>`
        : '<p>Giáo viên chưa mở xem đáp án cho đề này.</p>');
    document.getElementById('reviewModal').style.display = 'block';
    return;
  }
  const rv = data.review;
  const line = (ok, txt) => `<div>${ok ? '<span class="correct">Đúng</span>' : '<span class="wrong">Sai</span>'} — ${txt}</div>`;
  const expl = (e) => (e ? `<div class="muted" style="white-space:pre-wrap;margin:4px 0 10px">💡 Hướng dẫn giải: ${esc(e)}</div>` : '');
  // Nhận xét giáo viên viết riêng cho câu này của chính bài nộp của em
  const tcmt = (c) => (c ? `<div style="border:1px solid #f59e0b;background:#fffbeb;border-radius:8px;padding:8px 12px;margin:6px 0 10px;white-space:pre-wrap">💬 <b style="color:#dc2626">Nhận xét của giáo viên:</b> <span style="color:#991b1b;font-weight:600">${esc(c)}</span></div>` : '');
  let h = head + '<h3>Xem lại bài làm</h3>';
  h += '<h4>Phần I</h4>' + rv.part1.map((q, i) => `
    <div class="q"><div class="qtext">Câu ${i + 1}. ${esc(q.question)}</div>${imgHtml(q)}
    ${line(q.correct, `Em chọn: ${esc(q.studentAnswer || '(trống)')} — Đáp án đúng: ${esc(q.correctAnswer)}`)}${tcmt(q.teacherComment)}${expl(q.explanation)}</div>`).join('');
  h += '<h4>Phần II</h4>' + rv.part2.map((q, i) => `
    <div class="q"><div class="qtext">Câu ${i + 1}. ${esc(q.question)}</div>${imgHtml(q)}
    ${q.items.map((it) => line(it.correct, `Ý ${esc(it.label)}: ${esc(it.text)} — Em chọn: ${esc(it.studentAnswer || '(trống)')} — Đáp án đúng: ${esc(it.correctAnswer)}`) + tcmt(it.teacherComment)).join('')}
    ${expl(q.explanation)}</div>`).join('');
  h += '<h4>Phần III</h4>' + rv.part3.map((q, i) => `
    <div class="q"><div class="qtext">Câu ${i + 1}. ${esc(q.question)}</div>${imgHtml(q)}
    ${line(q.correct, `Em ghi: ${esc(q.studentAnswer ?? '(trống)')} — Đáp án đúng: ${esc(q.correctAnswer)}`)}${tcmt(q.teacherComment)}${expl(q.explanation)}</div>`).join('');
  if (Array.isArray(rv.part4) && rv.part4.length) {
    h += '<h4>Phần IV — Tự luận</h4>' + rv.part4.map((q, i) => `
    <div class="q"><div class="qtext">Câu ${i + 1}. ${esc(q.question)}</div>${imgHtml(q)}
    <div style="white-space:pre-wrap;margin:4px 0">${q.studentText ? esc(q.studentText) : '<span class="muted">(không gõ bài làm)</span>'}</div>
    ${(q.studentImages || []).map((src) => `<img class="essay-full" src="${src}" alt="Ảnh bài làm">`).join('')}
    ${tcmt(q.teacherComment)}${expl(q.explanation)}</div>`).join('')
      + (typeof rv.essayScore === 'number'
        ? `<p class="score">Điểm tự luận của em: <b>${rv.essayScore}</b></p>`
        : '<p class="muted">Giáo viên chưa chấm phần tự luận.</p>');
  }
  box.innerHTML = h;
  document.getElementById('reviewModal').style.display = 'block';
}

// ==== XEM TRƯỚC + SỬA TRỰC TIẾP (kiểu Azota — anh Sinh chốt bản A 30/11/2026) ====
// Ở chế độ xem trước, giáo viên sửa được ngay tại trang thi: nội dung câu
// hỏi, phương án/ý, đáp án đúng và lời giải của từng câu. "Áp dụng vào bản
// sửa" chỉ đổi dữ liệu ở máy; bấm "💾 Lưu thay đổi" mới ghi lên hệ thống
// (endpoint /api/admin/exams/<id>/content — server kiểm tra quyền chủ đề/
// quản trị, giữ nguyên hình và số câu). Nút "Nộp bài" được ẩn ở chế độ
// này, thay bằng thanh Lưu thay đổi / Quay lại trang quản lý.
let editData = null;   // toàn bộ nội dung đề kèm đáp án (chỉ có ở xem trước)
let editDirty = false; // đã áp dụng sửa ở máy nhưng chưa lưu lên hệ thống

const pvIsTrue = (v) => v === true || v === 'Đ' || v === 'true' || v === 'Đúng';

async function ensureEditData() {
  if (editData) return true;
  try {
    const r = await fetch('/api/admin/exams/' + encodeURIComponent(examId) + '/content');
    if (!r.ok) return false;
    editData = await r.json();
    return true;
  } catch { return false; }
}

// Dựng "bản công khai" (không đáp án) từ dữ liệu sửa để vẽ lại phần câu
// hỏi bằng đúng đường vẽ của học sinh. Xem trước không bao giờ đảo đề nên
// thứ tự hiển thị trùng thứ tự gốc.
function publicShapeFromEdit(ed) {
  const keep = (q) => ({ question: q.question, image: q.image || null, images: q.images || null });
  return {
    part1: ed.part1.map((q) => ({ ...keep(q), options: q.options })),
    part2: ed.part2.map((q) => ({ ...keep(q), items: q.items.map((it) => ({ text: it.text })) })),
    part3: ed.part3.map((q) => ({ ...keep(q) })),
    part4: (ed.part4 || []).map((q) => ({ ...keep(q) })),
  };
}

function refreshPreviewView() {
  if (!editData) return;
  disp = buildDisplay(publicShapeFromEdit(editData), false);
  renderQuestions();
  decoratePreview();
}

function setEditMsg(text, isErr) {
  const m = document.getElementById('editMsg');
  if (!m) return;
  m.textContent = text;
  m.className = isErr ? 'err' : 'muted';
}

// Hiện đáp án đúng ngay trên đề ở chế độ xem trước để giáo viên tự mắt
// kiểm tra (anh Sinh yêu cầu 30/11/2026): Phần I tô xanh lá phương án
// đúng kèm dấu ✓, Phần II gắn nhãn "Đáp án: Đúng/Sai" cạnh từng ý,
// Phần III hiện dòng đáp án số dưới câu. Nguồn đáp án là editData (chỉ
// lấy được bằng phiên quản lý của chủ đề/quản trị qua endpoint riêng);
// hàm này chỉ chạy khi previewMode bật nên học sinh không bao giờ thấy.
// Xem trước không đảo đề nên vị trí hiển thị trùng vị trí gốc. Hàm tự
// xoá dấu cũ trước khi gắn lại nên gọi nhiều lần không bị trùng.
function decorateAnswers() {
  if (!previewMode || !editData) return;
  document.querySelectorAll('.ans-badge, .ans-line, .ans-check').forEach((el) => el.remove());
  document.querySelectorAll('.opt.correct-answer').forEach((el) => el.classList.remove('correct-answer'));
  const p1 = document.querySelectorAll('#part1 .q');
  editData.part1.forEach((q, i) => {
    const box = p1[i];
    if (!box) return;
    if (q.missingAnswer) {
      const d = document.createElement('div');
      d.className = 'ans-line';
      d.style.cssText = 'color:#b45309;font-weight:600';
      d.textContent = '⚠️ Chưa có đáp án — câu này chưa đánh dấu đáp án đúng khi tải lên (đang tạm để A). Bấm “✏️ Sửa câu này” để chọn đáp án đúng.';
      box.appendChild(d);
      return;
    }
    box.querySelectorAll('label.opt').forEach((lab) => {
      const inp = lab.querySelector('input');
      if (inp && inp.value === q.answer) {
        lab.classList.add('correct-answer');
        const s = document.createElement('span');
        s.className = 'ans-check';
        s.textContent = ' ✓ Đáp án đúng';
        lab.appendChild(s);
      }
    });
  });
  const p2 = document.querySelectorAll('#part2 .q');
  editData.part2.forEach((q, i) => {
    const box = p2[i];
    if (!box) return;
    const rows = box.querySelectorAll('.item-row');
    q.items.forEach((it, j) => {
      const row = rows[j];
      if (!row) return;
      const txt = row.querySelector('.txt');
      if (!txt) return;
      const b = document.createElement('span');
      const isD = it.answer === 'Đ';
      b.className = 'ans-badge ' + (isD ? 'ok' : 'no');
      b.textContent = isD ? 'Đáp án: Đúng' : 'Đáp án: Sai';
      txt.appendChild(b);
    });
  });
  const p3 = document.querySelectorAll('#part3 .q');
  editData.part3.forEach((q, i) => {
    const box = p3[i];
    if (!box) return;
    const d = document.createElement('div');
    d.className = 'ans-line';
    if (q.missingAnswer) {
      d.style.cssText = 'color:#b45309;font-weight:600';
      d.textContent = '⚠️ Chưa có đáp án — câu này thiếu dòng “Đáp án:” khi tải lên. Bấm “✏️ Sửa câu này” để điền đáp án.';
    } else {
      d.innerHTML = 'Đáp án đúng: <b>' + esc(String(q.answer).replace('.', ',')) + '</b>';
    }
    box.appendChild(d);
  });
}

// Trang trí chế độ xem trước sau mỗi lần vẽ câu hỏi: ẩn nút Nộp bài, gắn
// thanh hành động (Lưu thay đổi / Quay lại) và nút Sửa cho từng câu.
function decoratePreview() {
  if (!previewMode) return;
  const submitBtn = document.getElementById('submitBtn');
  if (submitBtn) submitBtn.style.display = 'none';
  if (!document.getElementById('editBar')) {
    const bar = document.createElement('div');
    bar.id = 'editBar';
    bar.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:center;margin:14px 0';
    bar.innerHTML = '<button type="button" class="btn" id="pvSaveBtn">💾 Lưu thay đổi</button>'
      + '<button type="button" class="btn secondary" id="pvBackBtn">⬅ Quay lại trang quản lý</button>'
      + '<a class="btn secondary" href="/xem-truoc/' + encodeURIComponent(examId) + '">👁 Xem trước đáp án</a>'
      + '<span class="muted" id="editMsg"></span>';
    submitBtn.parentNode.insertBefore(bar, submitBtn.nextSibling);
    document.getElementById('pvSaveBtn').addEventListener('click', () => window.pvSave());
    document.getElementById('pvBackBtn').addEventListener('click', () => window.pvBack());
    // Enter trong ô nhập của form sửa không được nộp cả form thi
    document.getElementById('examForm').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.closest('.pv-editor')) e.preventDefault();
    });
  }
  [['part1', 1], ['part2', 2], ['part3', 3], ['part4', 4]].forEach(([cid, part]) => {
    const cont = document.getElementById(cid);
    if (!cont) return;
    Array.from(cont.children).forEach((block, idx) => {
      if (block.querySelector('.pv-edit-btn')) return;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn secondary small pv-edit-btn';
      b.style.marginTop = '8px';
      b.textContent = '✏️ Sửa câu này';
      b.addEventListener('click', () => window.pvEdit(part, idx));
      block.appendChild(b);
    });
  });
  // Khoá mọi ô chọn/gõ đáp án của BẢN LÀM BÀI trên trang sửa: giáo viên
  // chỉ đổi được đáp án sau khi bấm "✏️ Sửa câu này" — trình sửa của câu
  // đó dùng ô nhập riêng (nằm trong .pv-editor) nên không bị khoá. Trước
  // đây các nút chọn vẫn bấm được ngay ở trang này, dễ tích nhầm đáp án
  // mà không qua trình sửa.
  document.querySelectorAll('#examForm input, #examForm textarea, #examForm select').forEach((el) => {
    if (!el.closest('.pv-editor')) el.disabled = true;
  });
  // Đáp án đúng hiện kèm trên đề (nếu đã nạp được dữ liệu gốc): sau khi
  // giáo viên sửa đáp án trong trình sửa và áp dụng, phần vẽ lại cũng đi
  // qua hàm này nên dấu đáp án tự cập nhật theo đáp án mới.
  if (editData) decorateAnswers();
}

const pvImgNote = (q) => (q.image || (Array.isArray(q.images) && q.images.length))
  ? '<p class="muted">Câu này có hình minh họa — hình được giữ nguyên, không sửa tại đây.</p>' : '';

function pvEditorHtml(part, idx) {
  const q = editData['part' + part][idx];
  const head = `<label>Nội dung câu hỏi</label><textarea id="edq" rows="3" style="width:100%">${esc(q.question)}</textarea>`;
  const expl = `<label>Lời giải / hướng dẫn giải</label><textarea id="edexp" rows="2" style="width:100%">${esc(q.explanation || '')}</textarea>`;
  const tail = `${pvImgNote(q)}<p class="err" id="ederr"></p>`
    + `<button type="button" class="btn small" onclick="pvApply(${part}, ${idx})">✔ Áp dụng vào bản sửa</button> `
    + `<button type="button" class="btn secondary small" onclick="pvClose()">Đóng (huỷ sửa câu này)</button>`;
  if (part === 1) {
    const opts = Object.keys(q.options).map((k) => `
      <div style="display:flex;gap:8px;align-items:center;margin:4px 0">
        <input type="radio" name="edans" value="${k}" ${q.answer === k ? 'checked' : ''} title="Đáp án đúng">
        <b>${k}.</b>
        <input type="text" id="edopt_${k}" value="${esc(q.options[k])}" style="flex:1">
      </div>`).join('');
    return `<div class="pv-editor">${head}<p class="muted" style="margin:6px 0 2px">Các phương án — chọn nút tròn ở phương án đúng:</p>${opts}${expl}${tail}</div>`;
  }
  if (part === 2) {
    const items = q.items.map((it, j) => `
      <div style="display:flex;gap:8px;align-items:center;margin:4px 0">
        <b>${esc(it.label || String.fromCharCode(97 + j))})</b>
        <input type="text" id="edit_${j}" value="${esc(it.text)}" style="flex:1">
        <select id="eda_${j}">
          <option value="Đ" ${pvIsTrue(it.answer) ? 'selected' : ''}>Đúng</option>
          <option value="S" ${pvIsTrue(it.answer) ? '' : 'selected'}>Sai</option>
        </select>
      </div>`).join('');
    return `<div class="pv-editor">${head}<p class="muted" style="margin:6px 0 2px">Các ý — chọn Đúng/Sai đúng với đáp án:</p>${items}${expl}${tail}</div>`;
  }
  if (part === 4) {
    // Tự luận: chỉ sửa nội dung câu hỏi và hướng dẫn chấm (vai trò như lời
    // giải) — không có đáp án máy chấm
    return `<div class="pv-editor">${head}<label>Hướng dẫn chấm / đáp án tham khảo</label><textarea id="edexp" rows="2" style="width:100%">${esc(q.explanation || '')}</textarea>${pvImgNote(q)}<p class="err" id="ederr"></p>`
      + `<button type="button" class="btn small" onclick="pvApply(4, ${idx})">✔ Áp dụng vào bản sửa</button> `
      + `<button type="button" class="btn secondary small" onclick="pvClose()">Đóng (huỷ sửa câu này)</button></div>`;
  }
  return `<div class="pv-editor">${head}<label>Đáp án đúng (số)</label><input type="text" id="edans" value="${esc(q.answer)}" style="max-width:200px">${expl}${tail}</div>`;
}

window.pvEdit = async (part, idx) => {
  if (!(await ensureEditData())) { setEditMsg('Không tải được dữ liệu để sửa — anh/chị tải lại trang xem trước rồi thử lại.', true); return; }
  const cont = document.getElementById('part' + part);
  const block = cont && cont.children[idx];
  if (!block) return;
  block.innerHTML = pvEditorHtml(part, idx);
  block.scrollIntoView({ block: 'center', behavior: 'smooth' });
};

window.pvClose = () => { refreshPreviewView(); };

window.pvApply = (part, idx) => {
  const q = editData['part' + part][idx];
  const err = (m) => { document.getElementById('ederr').textContent = m; };
  const question = document.getElementById('edq').value.trim();
  if (!question) return err('Nội dung câu hỏi không được để trống.');
  const explanation = document.getElementById('edexp').value;
  if (part === 1) {
    const options = {};
    for (const k of Object.keys(q.options)) {
      const t = document.getElementById('edopt_' + k).value.trim();
      if (!t) return err('Phương án ' + k + ' đang bị trống.');
      options[k] = t;
    }
    const sel = document.querySelector('input[name="edans"]:checked');
    if (!sel) return err('Chưa chọn phương án đúng.');
    q.question = question; q.options = options; q.answer = sel.value;
    delete q.missingAnswer;
  } else if (part === 2) {
    const items = q.items.map((it, j) => {
      const t = document.getElementById('edit_' + j).value.trim();
      return { ...it, text: t, answer: document.getElementById('eda_' + j).value };
    });
    if (items.some((it) => !it.text)) return err('Có ý đang bị trống nội dung.');
    q.question = question; q.items = items;
  } else if (part === 4) {
    q.question = question;
  } else {
    const raw = document.getElementById('edans').value.trim().replace(',', '.');
    const n = parseFloat(raw);
    if (!Number.isFinite(n)) return err('Đáp án Phần III phải là một số.');
    q.question = question; q.answer = n;
    delete q.missingAnswer;
  }
  if (explanation.trim()) q.explanation = explanation; else delete q.explanation;
  editDirty = true;
  refreshPreviewView();
  setEditMsg('Đã áp dụng vào bản sửa ở câu vừa sửa — nhớ bấm "💾 Lưu thay đổi" để lưu lên hệ thống.');
};

window.pvSave = async () => {
  if (!editData) return;
  const btn = document.getElementById('pvSaveBtn');
  if (btn) btn.disabled = true;
  setEditMsg('Đang lưu…');
  try {
    const r = await fetch('/api/admin/exams/' + encodeURIComponent(examId) + '/content', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ part1: editData.part1, part2: editData.part2, part3: editData.part3, ...(editData.part4 ? { part4: editData.part4 } : {}) }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Lưu thất bại');
    editDirty = false;
    if (data.regraded) {
      setEditMsg(`Đã lưu thay đổi ✓ — lần lưu này có đổi đáp án nên hệ thống đã tự chấm lại ${data.regraded.total} bài nộp theo đáp án mới: ${data.regraded.changed} bài thay đổi điểm.`);
    } else {
      setEditMsg('Đã lưu thay đổi ✓ — đề trên hệ thống đã cập nhật, áp dụng cho các lượt thi từ bây giờ. Bài học sinh đã nộp trước đó giữ nguyên điểm.');
    }
  } catch (e) {
    setEditMsg('Lỗi: ' + e.message, true);
  } finally {
    if (btn) btn.disabled = false;
  }
};

window.pvBack = () => {
  if (editDirty && !confirm('Còn thay đổi chưa lưu lên hệ thống. Quay lại trang quản lý và bỏ các thay đổi này?')) return;
  window.close();
  setTimeout(() => { location.href = '/admin'; }, 350);
};
