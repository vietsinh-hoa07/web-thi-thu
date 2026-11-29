// Trang thi /thi/<examId>: tải đề (không có đáp án), bấm giờ, nộp bài -> server chấm
const examId = location.pathname.split('/').pop();
let exam = null;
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

function onLeaveTab() {
  if (!attemptActive || submitted || awayNow || uiPromptOpen) return;
  awayNow = true;
  violations++;
  if (violations >= 2) {
    submitExam(false, 'leave');
  } else {
    document.getElementById('warnModal').style.display = 'flex';
  }
}
function onReturnTab() { awayNow = false; }

document.addEventListener('visibilitychange', () => {
  if (document.hidden) onLeaveTab(); else onReturnTab();
});
window.addEventListener('blur', onLeaveTab);
window.addEventListener('focus', onReturnTab);
document.getElementById('warnOkBtn').addEventListener('click', () => {
  document.getElementById('warnModal').style.display = 'none';
});

// Chặn nhẹ trong lúc làm bài: menu chuột phải, sao chép/cắt nội dung câu hỏi.
// Dán (paste) và copy/cut CHỈ bị chặn ngoài ô nhập liệu — trong các ô gõ đáp án
// (Phần III, họ tên, lớp) học sinh vẫn dán / sửa nội dung của mình bình thường.
document.addEventListener('contextmenu', (e) => { if (attemptActive) e.preventDefault(); });
['copy', 'cut', 'paste'].forEach((evt) => document.addEventListener(evt, (e) => {
  if (!attemptActive) return;
  const t = e.target;
  const inInput = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
  if (inInput) return; // trong ô nhập liệu thì để bình thường
  e.preventDefault();
}));

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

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
  return { part1, part2, part3 };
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

fetch('/api/exams/' + encodeURIComponent(examId))
  .then(async (r) => { if (!r.ok) throw new Error((await r.json()).error || 'Lỗi tải đề'); return r.json(); })
  .then((data) => {
    exam = data;
    document.getElementById('exam-title').textContent = exam.title;
    // Banner hiện tên giáo viên chủ đề (đề của ai hiện tên người đó); tên được
    // gán qua textContent để không chèn HTML thô từ dữ liệu.
    if (exam.teacherName) {
      const tl = document.getElementById('teacherLine');
      tl.textContent = 'Giáo viên: ';
      const strong = document.createElement('strong');
      strong.textContent = exam.teacherName;
      tl.appendChild(strong);
      if (exam.teacherInfo) tl.appendChild(document.createTextNode(' — ' + exam.teacherInfo));
    }
    const h = exam.header || {};
    document.getElementById('exam-header').textContent = [h.so, h.school, h.schoolYear].filter(Boolean).join(' — ');
    document.getElementById('exam-meta').textContent =
      `${exam.subject || ''} • ${exam.grade || ''} • Mã đề: ${exam.code || ''} • Thời gian: ${exam.durationMinutes} phút` + (h.note ? ` • ${h.note}` : '');
    document.getElementById('timer').textContent = fmt(exam.durationMinutes * 60);
    // Bản hiển thị (có đảo hay không) chỉ dựng khi học sinh bắt đầu làm bài,
    // để mỗi lượt thi nhận một thứ tự ngẫu nhiên riêng.
    disp = buildDisplay(exam, false);
  })
  .catch((e) => {
    document.getElementById('exam-title').textContent = 'Không mở được đề';
    document.getElementById('introErr').textContent = e.message;
    document.getElementById('startBtn').disabled = true;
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

function renderQuestions() {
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
    <input type="text" inputmode="decimal" name="p3_${d}" placeholder="Nhập đáp án (số)"></div>`).join('');
}

document.getElementById('startBtn').addEventListener('click', () => {
  const name = document.getElementById('name').value.trim();
  const className = document.getElementById('className').value.trim();
  if (!name || !className) { document.getElementById('introErr').textContent = 'Em hãy nhập đầy đủ họ tên và lớp.'; return; }
  if (!exam) return;
  // Dựng bản hiển thị cho lượt thi này: nếu đề bật đảo đề thì trộn ngẫu
  // nhiên ngay lúc bắt đầu, mỗi học sinh một thứ tự khác nhau.
  disp = buildDisplay(exam, exam.shuffle === true);
  renderQuestions();
  attemptActive = true;
  document.getElementById('intro').style.display = 'none';
  document.getElementById('examForm').style.display = 'block';
  const timer = document.getElementById('timer');
  timer.style.display = 'block';
  let remain = exam.durationMinutes * 60;
  timer.textContent = fmt(remain);
  timerInt = setInterval(() => {
    remain--;
    timer.textContent = fmt(Math.max(remain, 0));
    if (remain <= 300) timer.classList.add('low');
    if (remain <= 0) { clearInterval(timerInt); submitExam(true); }
  }, 1000);
});

// Đọc đáp án theo THỨ TỰ HIỂN THỊ (đúng vị trí học sinh đang nhìn thấy)
function collectDisplayAnswers() {
  const f = document.getElementById('examForm');
  const part1 = disp.part1.map((_, d) => { const el = f.querySelector(`input[name="p1_${d}"]:checked`); return el ? el.value : null; });
  const part2 = disp.part2.map((q, d) => q.items.map((_, e) => { const el = f.querySelector(`input[name="p2_${d}_${e}"]:checked`); return el ? el.value : null; }));
  const part3 = disp.part3.map((_, d) => f.querySelector(`input[name="p3_${d}"]`).value.trim());
  return { part1, part2, part3 };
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
  if (timerInt) clearInterval(timerInt);
  document.getElementById('warnModal').style.display = 'none';
  const payload = {
    examId,
    name: document.getElementById('name').value.trim(),
    className: document.getElementById('className').value.trim(),
    answers: collectAnswers(),
    violations,
  };
  try {
    const r = await fetch('/api/submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Nộp bài thất bại');
    showResult(data, payload.answers, auto, reason);
  } catch (e) {
    submitted = false;
    attemptActive = true;
    document.getElementById('submitErr').textContent = e.message + ' — hãy bấm Nộp bài lại.';
  }
}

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
  const text = missing.length
    ? `Em còn chưa làm:\n• ${missing.join('\n• ')}\n\nVẫn nộp bài chứ?`
    : 'Em có chắc muốn nộp bài không?';
  // Hộp confirm của trình duyệt có thể làm cửa sổ mất focus — không tính là rời tab
  uiPromptOpen = true;
  const ok = confirm(text);
  uiPromptOpen = false;
  if (ok) submitExam(false);
});

function fmtDateTime(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso || '') : d.toLocaleString('vi-VN');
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
    review += '<p class="muted">Muốn xem thêm hướng dẫn giải (nếu có), em tải lại trang này, nhập họ tên + lớp rồi bấm “Xem lại bài đã nộp”.</p>';
  } else if (data.answersMode === 'scheduled' && data.answersReleaseAt) {
    review = `<p class="muted">Đáp án và hướng dẫn giải sẽ mở lúc <b>${fmtDateTime(data.answersReleaseAt)}</b>. Khi đó em quay lại trang này, nhập đúng họ tên + lớp rồi bấm <b>“Xem lại bài đã nộp”</b> để kiểm tra câu sai.</p>`;
  } else {
    review = '<p class="muted">Giáo viên chưa mở xem đáp án cho đề này.</p>';
  }
  const el = document.getElementById('result');
  el.style.display = 'block';
  el.innerHTML = `
    <h2>${reason === 'leave' ? 'Bài đã được nộp do rời khỏi tab thi 2 lần' : auto ? 'Hết giờ — bài đã được tự nộp' : 'Đã nộp bài thành công'}</h2>
    ${reason === 'leave' ? '<p class="err">Em đã rời khỏi tab thi lần thứ 2 nên hệ thống tự nộp bài với những đáp án đã làm. Việc này đã được ghi lại cho giáo viên.</p>' : ''}
    <p class="score">Phần I: <b>${data.scorePart1}</b>/${exam.part1.length * 0.25} &nbsp;•&nbsp; Phần II: <b>${data.scorePart2}</b>/${exam.part2.length} &nbsp;•&nbsp; Phần III: <b>${data.scorePart3}</b>/${exam.part3.length * 0.25}</p>
    <p class="score">Tổng điểm: <b>${data.total}/${exam.part1.length * 0.25 + exam.part2.length + exam.part3.length * 0.25}</b></p>
    <p class="muted">Số lần rời khỏi tab thi: <b>${violations}</b>. Kết quả đã được lưu về cho giáo viên, em không cần gửi lại gì thêm.</p>
    ${review}`;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ----- Xem lại bài đã nộp (đáp án + hướng dẫn giải khi giáo viên đã mở) -----
document.getElementById('reviewBtn').addEventListener('click', async () => {
  const name = document.getElementById('name').value.trim();
  const className = document.getElementById('className').value.trim();
  const errEl = document.getElementById('reviewErr');
  errEl.textContent = '';
  if (!name || !className) { errEl.textContent = 'Em hãy nhập họ tên và lớp (đúng như lúc nộp bài) trước khi xem lại.'; return; }
  try {
    const r = await fetch('/api/review', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ examId, name, className }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Không xem lại được bài nộp');
    renderReview(data);
  } catch (e) { errEl.textContent = e.message; }
});

function renderReview(data) {
  const box = document.getElementById('reviewBox');
  const head = `
    <h2>Bài đã nộp của ${esc(data.name)} — Lớp ${esc(data.className)}</h2>
    <p class="muted">Nộp lúc: ${fmtDateTime(data.submittedAt)}</p>
    <p class="score">Phần I: <b>${data.scorePart1}</b> &nbsp;•&nbsp; Phần II: <b>${data.scorePart2}</b> &nbsp;•&nbsp; Phần III: <b>${data.scorePart3}</b> &nbsp;•&nbsp; Tổng điểm: <b>${data.total}</b></p>`;
  if (!data.released) {
    box.innerHTML = head + (data.answersMode === 'scheduled' && data.answersReleaseAt
      ? `<p>Đáp án và hướng dẫn giải sẽ mở lúc <b>${fmtDateTime(data.answersReleaseAt)}</b>. Em quay lại xem sau thời điểm đó nhé.</p>`
      : '<p>Giáo viên chưa mở xem đáp án cho đề này.</p>');
    box.style.display = 'block';
    box.scrollIntoView({ behavior: 'smooth' });
    return;
  }
  const rv = data.review;
  const line = (ok, txt) => `<div>${ok ? '<span class="correct">Đúng</span>' : '<span class="wrong">Sai</span>'} — ${txt}</div>`;
  const expl = (e) => (e ? `<div class="muted" style="white-space:pre-wrap;margin:4px 0 10px">💡 Hướng dẫn giải: ${esc(e)}</div>` : '');
  let h = head + '<h3>Xem lại bài làm</h3>';
  h += '<h4>Phần I</h4>' + rv.part1.map((q, i) => `
    <div class="q"><div class="qtext">Câu ${i + 1}. ${esc(q.question)}</div>${imgHtml(q)}
    ${line(q.correct, `Em chọn: ${esc(q.studentAnswer || '(trống)')} — Đáp án đúng: ${esc(q.correctAnswer)}`)}${expl(q.explanation)}</div>`).join('');
  h += '<h4>Phần II</h4>' + rv.part2.map((q, i) => `
    <div class="q"><div class="qtext">Câu ${i + 1}. ${esc(q.question)}</div>${imgHtml(q)}
    ${q.items.map((it) => line(it.correct, `Ý ${esc(it.label)}: ${esc(it.text)} — Em chọn: ${esc(it.studentAnswer || '(trống)')} — Đáp án đúng: ${esc(it.correctAnswer)}`)).join('')}
    ${expl(q.explanation)}</div>`).join('');
  h += '<h4>Phần III</h4>' + rv.part3.map((q, i) => `
    <div class="q"><div class="qtext">Câu ${i + 1}. ${esc(q.question)}</div>${imgHtml(q)}
    ${line(q.correct, `Em ghi: ${esc(q.studentAnswer ?? '(trống)')} — Đáp án đúng: ${esc(q.correctAnswer)}`)}${expl(q.explanation)}</div>`).join('');
  box.innerHTML = h;
  box.style.display = 'block';
  box.scrollIntoView({ behavior: 'smooth' });
}
