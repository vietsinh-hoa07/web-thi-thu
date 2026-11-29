// Trang chủ: tải danh sách đề đang mở từ server và hiển thị kèm link thi riêng
fetch('/api/exams')
  .then((r) => r.json())
  .then((exams) => {
    const el = document.getElementById('list');
    if (!exams.length) { el.innerHTML = '<p>Hiện chưa có đề nào đang mở.</p>'; return; }
    el.innerHTML = exams.map((e) => `
      <a class="card exam-card" href="/thi/${e.id}">
        <h3>${e.title}</h3>
        <div class="meta">${e.subject || ''} • ${e.grade || ''} • Mã đề: ${e.code || ''} • Thời gian: ${e.durationMinutes} phút</div>
        <div class="meta">Link thi: /thi/${e.id}</div>
      </a>`).join('');
  })
  .catch(() => { document.getElementById('list').innerHTML = '<p class="err">Không tải được danh sách đề. Hãy tải lại trang.</p>'; });
