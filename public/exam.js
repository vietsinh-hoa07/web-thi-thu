// Trang thi /thi/<examId>: tải đề (không có đáp án), bấm giờ, nộp bài -> server chấm
const examId = location.pathname.split('/').pop();
let exam = null;
let timerInt = null;
let submitted = false;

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

async function submitExam(auto = false) {
  if (submitted) return;
  submitted = true;
  if (timerInt) clearInterval(timerInt);
  const payload = {
    examId,
    name: document.getElementById('name').value.trim(),
    className: document.getElementById('className').value.trim(),
    answers: collectAnswers(),
  };
  try {
    const r = await fetch('/api/submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Nộp bài thất bại');
    showResult(data, payload.answers, auto);
  } catch (e) {
    submitted = false;
    document.getElementById('submitErr').textContent = e.message + ' — hãy bấm Nộp bài lại.';
  }
}

document.getElementById('examForm').addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (confirm('Em có chắc muốn nộp bài không?')) submitExam(false);
});

function showResult(data, my, auto) {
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
    <h2>${auto ? 'Hết giờ — bài đã được tự nộp' : 'Đã nộp bài thành công'}</h2>
    <p class="score">Phần I: <b>${data.scorePart1}</b>/${exam.part1.length * 0.25} &nbsp;•&nbsp; Phần II: <b>${data.scorePart2}</b>/${exam.part2.length} &nbsp;•&nbsp; Phần III: <b>${data.scorePart3}</b>/${exam.part3.length * 0.25}</p>
    <p class="score">Tổng điểm: <b>${data.total}/${exam.part1.length * 0.25 + exam.part2.length + exam.part3.length * 0.25}</b></p>
    <p class="muted">Kết quả đã được lưu về cho giáo viên, em không cần gửi lại gì thêm.</p>
    ${review}`;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
