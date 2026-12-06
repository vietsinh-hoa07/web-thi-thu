'use strict';
// Trang XEM TRƯỚC riêng cho giáo viên (tách khỏi trang làm bài của học
// sinh từ 04/12/2026): chỉ xem, KHÔNG có ô nào tích chọn được, và hiện sẵn
// đáp án đúng của toàn bộ đề để giáo viên kiểm tra nhanh — Phần I tô nền
// phương án đúng kèm dấu ✓, Phần II nhãn "Đáp án: Đúng/Sai" từng ý, Phần
// III dòng "Đáp án đúng: X". Câu đang chờ bổ sung đáp án (cờ missingAnswer)
// hiện dòng cảnh báo cam thay cho đáp án.
// Dữ liệu: thông tin đề lấy từ /api/exams/<id>?preview=1; nội dung kèm đáp
// án lấy từ /api/admin/exams/<id>/content — endpoint chỉ trả cho phiên
// quản lý của CHỦ ĐỀ hoặc quản trị, học sinh không bao giờ nhận được.
const examId = decodeURIComponent(location.pathname.split('/').pop() || '');
// Dấu kết hợp trên đầu chữ (mũi tên véc-tơ ⃗, mũ, ngã, vòng) thiếu trong
// nhiều phông điện thoại, hiện thành ô vuông — bọc vào span.vo để CSS vẽ
// dấu bằng ký tự thường phía trên (xem .vo trong style.css).
const vecHtml = (s) => s
  .replace(/([A-Za-z0-9À-ỹΑ-Ωα-ω])⃗/g, '<span class="vo vo-arr">$1</span>')
  .replace(/([A-Za-z0-9À-ỹΑ-Ωα-ω])̂/g, '<span class="vo vo-hat">$1</span>')
  .replace(/([A-Za-z0-9À-ỹΑ-Ωα-ω])̃/g, '<span class="vo vo-til">$1</span>')
  .replace(/([A-Za-z0-9À-ỹΑ-Ωα-ω])͡/g, '<span class="vo vo-arc">$1</span>');
const esc = (s) => vecHtml(String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
const pvIsTrue = (v) => v === true || v === 'Đ' || v === 'true' || v === 'Đúng';

function imgHtml(q) {
  const arr = [];
  if (q.image) arr.push(q.image);
  if (Array.isArray(q.images)) arr.push(...q.images);
  return arr.map((s) => `<img src="${esc(s)}" alt="Hình minh họa" style="max-width:100%;height:auto;display:block;margin:8px 0;border-radius:8px">`).join('');
}
function explHtml(q) {
  return q.explanation ? `<div class="muted" style="margin-top:6px">Lời giải: ${esc(q.explanation)}</div>` : '';
}
function missHtml(text) {
  return `<div class="ans-line" style="color:#b45309;font-weight:600;background:#fffbeb;border-color:#fde68a">${esc(text)}</div>`;
}

function render(content) {
  document.getElementById('part1').innerHTML = (content.part1 || []).map((q, i) => {
    const opts = Object.keys(q.options || {}).map((k) => {
      const isAns = !q.missingAnswer && q.answer === k;
      return `<div class="opt${isAns ? ' correct-answer' : ''}" style="cursor:default"><b>${k}.</b> ${esc(q.options[k])}${isAns ? '<span class="ans-check"> ✓ Đáp án đúng</span>' : ''}</div>`;
    }).join('');
    const miss = q.missingAnswer ? missHtml('⚠️ Chưa có đáp án — câu này chưa đánh dấu đáp án đúng khi tải lên (đang tạm để A). Bấm “✏️ Sửa đề” ở đầu trang để chọn đáp án đúng.') : '';
    return `<div class="q"><div class="qtext">Câu ${i + 1}. ${esc(q.question)}</div>${imgHtml(q)}${opts}${miss}${explHtml(q)}</div>`;
  }).join('');
  document.getElementById('part2').innerHTML = (content.part2 || []).map((q, i) => {
    const items = (q.items || []).map((it, j) => {
      const isD = pvIsTrue(it.answer);
      return `<div class="item-row"><div class="txt"><b>${esc(it.label || String.fromCharCode(97 + j))})</b> ${esc(it.text)}<span class="ans-badge ${isD ? 'ok' : 'no'}">Đáp án: ${isD ? 'Đúng' : 'Sai'}</span></div></div>`;
    }).join('');
    return `<div class="q"><div class="qtext">Câu ${i + 1}. ${esc(q.question)}</div>${imgHtml(q)}${items}${explHtml(q)}</div>`;
  }).join('');
  document.getElementById('part3').innerHTML = (content.part3 || []).map((q, i) => {
    const line = q.missingAnswer
      ? missHtml('⚠️ Chưa có đáp án — câu này thiếu dòng “Đáp án:” khi tải lên. Bấm “✏️ Sửa đề” ở đầu trang để điền đáp án.')
      : `<div class="ans-line">Đáp án đúng: <b>${esc(String(q.answer).replace('.', ','))}</b></div>`;
    return `<div class="q"><div class="qtext">Câu ${i + 1}. ${esc(q.question)}</div>${imgHtml(q)}${line}${explHtml(q)}</div>`;
  }).join('');
  const p4 = content.part4 || [];
  if (p4.length) {
    document.getElementById('part4Card').style.display = '';
    document.getElementById('part4').innerHTML = p4.map((q, i) =>
      `<div class="q"><div class="qtext">Câu ${i + 1}. ${esc(q.question)}</div>${imgHtml(q)}${q.explanation ? `<div class="muted" style="margin-top:6px">Hướng dẫn chấm: ${esc(q.explanation)}</div>` : ''}</div>`).join('');
  }
  document.getElementById('pvBody').style.display = '';
}

function showErr(msg) {
  const e = document.getElementById('pvErr');
  e.textContent = msg;
  e.style.display = 'block';
  document.getElementById('exam-title').textContent = 'Không mở được xem trước';
}

(async () => {
  document.getElementById('editLink').href = '/thi/' + encodeURIComponent(examId) + '?preview=1';
  let content;
  try {
    const r = await fetch('/api/admin/exams/' + encodeURIComponent(examId) + '/content');
    if (!r.ok) throw new Error('noauth');
    content = await r.json();
  } catch {
    return showErr('Trang xem trước chỉ dành cho giáo viên chủ đề (hoặc quản trị). Thầy/cô hãy đăng nhập trang quản lý rồi mở lại trang này.');
  }
  // Thông tin hiển thị (tên đề, môn, thời gian, giáo viên): lấy từ API đề
  // ở chế độ xem trước; lỗi phần này không chặn việc xem đáp án bên dưới.
  try {
    const r = await fetch('/api/exams/' + encodeURIComponent(examId) + '?preview=1');
    if (r.ok) {
      const pub = await r.json();
      document.getElementById('exam-title').textContent = pub.title || 'Xem trước đề';
      if (pub.teacherName) document.getElementById('teacherLine').textContent = 'Giáo viên: ' + pub.teacherName;
      document.getElementById('exam-meta').textContent =
        [pub.subject || '', pub.code ? `Mã đề: ${pub.code}` : '', `Thời gian: ${pub.durationMinutes} phút`].filter(Boolean).join(' • ');
    }
  } catch { /* bỏ qua — vẫn hiện nội dung đề */ }
  if (document.getElementById('exam-title').textContent === 'Đang tải đề…')
    document.getElementById('exam-title').textContent = 'Xem trước đề';
  render(content);
})();
