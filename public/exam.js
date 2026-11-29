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

fetch('/api/exams/' + encodeURIComponent(examId))
  .then(async (r) => { if (!r.ok) throw new Error((await r.json()).error || 'Lỗi tải đề'); return r.json(); })
  .then((data) => {
    exam = data;
    document.getElementById('exam-title').textContent = exam.title;
    const h = exam.header || {};
    document.getElementById('exam-header').textContent = [h.so, h.school, h.schoolYear].filter(Boolean).join(' — ');
    document.getElementById('exam-meta').textContent =
      `${exam.subject || ''} • ${exam.grade || ''} • Mã đề: ${exam.code || ''} • Thời gian: ${exam.durationMinutes} phút` + (h.note ? ` • ${h.note}` : '');
    document.getElementById('timer').textContent = fmt(exam.durationMinutes * 60);
    renderQuestions();
  })
  .catch((e) => {
    document.getElementById('exam-title').textContent = 'Không mở được đề';
    document.getElementById('introErr').textContent = e.message;
    document.getElementById('startBtn').disabled = true;
  });

function fmt(sec) { return String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0'); }

function renderQuestions() {
  document.getElementById('part1').innerHTML = exam.part1.map((q, i) => `
    <div class="q"><div class="qtext">Câu ${i + 1}. ${esc(q.question)}</div>
    ${['A', 'B', 'C', 'D'].map((L) => `<label class="opt"><input type="radio" name="p1_${i}" value="${L}"> <b>${L}.</b> ${esc(q.options[L])}</label>`).join('')}
    </div>`).join('');
  document.getElementById('part2').innerHTML = exam.part2.map((q, i) => `
    <div class="q"><div class="qtext">Câu ${i + 1}. ${esc(q.question)}</div>
    ${q.items.map((it, j) => `
      <div class="item-row"><div class="txt"><b>${esc(it.label)})</b> ${esc(it.text)}</div>
      <div class="tf">
        <label><input type="radio" name="p2_${i}_${j}" value="Đ"> Đúng</label>
        <label><input type="radio" name="p2_${i}_${j}" value="S"> Sai</label>
      </div></div>`).join('')}
    </div>`).join('');
  document.getElementById('part3').innerHTML = exam.part3.map((q, i) => `
    <div class="q"><div class="qtext">Câu ${i + 1}. ${esc(q.question)}</div>
    <input type="text" inputmode="decimal" name="p3_${i}" placeholder="Nhập đáp án (số)"></div>`).join('');
}

document.getElementById('startBtn').addEventListener('click', () => {
  const name = document.getElementById('name').value.trim();
  const className = document.getElementById('className').value.trim();
  if (!name || !className) { document.getElementById('introErr').textContent = 'Em hãy nhập đầy đủ họ tên và lớp.'; return; }
  if (!exam) return;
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

function collectAnswers() {
  const f = document.getElementById('examForm');
  const part1 = exam.part1.map((_, i) => { const el = f.querySelector(`input[name="p1_${i}"]:checked`); return el ? el.value : null; });
  const part2 = exam.part2.map((q, i) => q.items.map((_, j) => { const el = f.querySelector(`input[name="p2_${i}_${j}"]:checked`); return el ? el.value : null; }));
  const part3 = exam.part3.map((_, i) => f.querySelector(`input[name="p3_${i}"]`).value.trim());
  return { part1, part2, part3 };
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
  // Hộp confirm của trình duyệt có thể làm cửa sổ mất focus — không tính là rời tab
  uiPromptOpen = true;
  const ok = confirm('Em có chắc muốn nộp bài không?');
  uiPromptOpen = false;
  if (ok) submitExam(false);
});

function showResult(data, my, auto, reason = '') {
  document.getElementById('examForm').style.display = 'none';
  document.getElementById('timer').style.display = 'none';
  const k = data.correctAnswers;
  const line = (ok, txt) => `<div>${ok ? '<span class="correct">Đúng</span>' : '<span class="wrong">Sai</span>'} — ${txt}</div>`;
  let review = '<h3>Xem lại bài làm</h3>';
  review += '<h4>Phần I</h4>' + exam.part1.map((q, i) => line(data.detail.part1[i], `Câu ${i + 1}: em chọn ${my.part1[i] || '(trống)'} — đáp án đúng: ${k.part1[i]}`)).join('');
  review += '<h4>Phần II</h4>' + exam.part2.map((q, i) => q.items.map((it, j) =>
    line(data.detail.part2[i].items[j], `Câu ${i + 1}${it.label}: em chọn ${my.part2[i][j] || '(trống)'} — đáp án đúng: ${k.part2[i][j]}`)).join('')).join('');
  review += '<h4>Phần III</h4>' + exam.part3.map((q, i) => line(data.detail.part3[i], `Câu ${i + 1}: em ghi ${my.part3[i] || '(trống)'} — đáp án đúng: ${k.part3[i]}`)).join('');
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
