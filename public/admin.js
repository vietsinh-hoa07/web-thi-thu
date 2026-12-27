// Trang quản lý: đăng nhập, thêm đề bằng file JSON hoặc Word (.docx theo mẫu),
// bật/tắt/xoá đề, xem bài nộp, xuất CSV
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const escA = (s) => esc(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
let examsCache = [];

async function api(url, opts = {}) {
  const r = await fetch(url, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Lỗi ' + r.status);
  return data;
}

$('loginBtn').addEventListener('click', async () => {
  try {
    await api('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: $('uname').value.trim(), password: $('pw').value }) });
    showPanel();
  } catch (e) { $('loginErr').textContent = e.message; }
});
$('logoutBtn').addEventListener('click', async () => {
  await fetch('/api/admin/logout', { method: 'POST' });
  location.reload();
});
// Đổi mật khẩu của chính mình: mở/đóng thẻ đổi mật khẩu ở thanh trên cùng
// và gửi về máy chủ (máy chủ kiểm tra mật khẩu hiện tại). Nút ẩn với tài
// khoản quản trị chính (xử lý trong showPanel).
$('pwBtn').addEventListener('click', () => {
  const c = $('pwCard');
  c.style.display = c.style.display === 'none' ? 'block' : 'none';
});
$('pwCancelBtn').addEventListener('click', () => { $('pwCard').style.display = 'none'; });
$('pwSaveBtn').addEventListener('click', async () => {
  const msg = $('pwMsg');
  const cur = $('pwCur').value;
  const nw = $('pwNew').value;
  if (nw.length < 6) { msg.className = 'err'; msg.textContent = 'Mật khẩu mới phải có ít nhất 6 ký tự.'; return; }
  if (nw !== $('pwNew2').value) { msg.className = 'err'; msg.textContent = 'Hai ô mật khẩu mới chưa khớp nhau.'; return; }
  try {
    await api('/api/admin/change-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currentPassword: cur, newPassword: nw }) });
    msg.className = 'ok';
    msg.textContent = '✓ Đã đổi mật khẩu. Lần đăng nhập sau hãy dùng mật khẩu mới.';
    $('pwCur').value = ''; $('pwNew').value = ''; $('pwNew2').value = '';
  } catch (e) { msg.className = 'err'; msg.textContent = e.message; }
});

let meCache = null;
// Trạng thái tính năng duyệt đề bằng AI (chỉ hiện giao diện khi máy chủ đã
// cấu hình khoá Gemini; chưa cấu hình thì trang quản lý giữ nguyên như cũ)
let aiStatus = { configured: false, model: null };

// Thông báo quản trị gửi cho mình (vd cảnh báo dung lượng): hiện băng
// vàng ở đầu trang quản lý, ấn "Đã hiểu" thì tắt hẳn thông báo đó.
async function loadMyNotices() {
  const box = $('noticeBox');
  if (!box) return;
  try {
    const d = await api('/api/admin/notices');
    const list = d.notices || [];
    box.innerHTML = list.map((n) => `
      <div class="card" style="border:2px solid #f59e0b;background:#fffbeb;margin-bottom:12px">
        <p style="margin:0 0 6px"><strong>📩 Thông báo từ quản trị</strong> <span class="muted">(${new Date(n.createdAt).toLocaleString('vi-VN')})</span></p>
        <p style="margin:0 0 8px">${esc(n.message)}</p>
        <button class="btn secondary small" onclick="dismissNotice('${n.id}')">Đã hiểu</button>
      </div>`).join('');
  } catch (e) { /* không tải được thông báo thì bỏ qua, không chặn việc chính */ }
}
window.dismissNotice = async (id) => {
  try { await api('/api/admin/notices/' + id + '/dismiss', { method: 'POST' }); } catch (e) { /* vẫn ẩn ở phía mình */ }
  loadMyNotices();
};
async function showPanel() {
  try {
    meCache = await api('/api/admin/me');
  } catch {
    // Chưa đăng nhập: tắt dòng "Đang kiểm tra đăng nhập…" (nếu còn) và
    // hiện form đăng nhập. Trước đây form đăng nhập hiện sẵn ngay từ đầu
    // nên người ĐÃ đăng nhập quay lại trang vẫn thấy nó chớp ~1 giây
    // trong lúc chờ kiểm tra phiên (anh Sinh phản ánh 05/12/2026).
    const boot0 = $('bootLoading');
    if (boot0) boot0.style.display = 'none';
    $('loginBox').style.display = 'block';
    return;
  }
  // Đã đăng nhập: hiện khung quản lý NGAY, phần dữ liệu còn lại nạp tiếp
  // bên dưới — không bắt người dùng nhìn form đăng nhập trong lúc chờ.
  const boot = $('bootLoading');
  if (boot) boot.style.display = 'none';
  $('loginBox').style.display = 'none';
  $('panel').style.display = 'block';
  loadMyNotices();
  // Ẩn nút Đổi mật khẩu của quản trị chính NGAY khi khung quản lý hiện
  // (trước đây ẩn sau khi nạp xong danh sách đề nên nút chớp hiện một
  // thoáng với tài khoản quản trị — phát hiện khi kiểm chứng 05/12/2026).
  if ($('pwBtn')) $('pwBtn').style.display = meCache.id === 'admin' ? 'none' : '';
  // Tab Tiếng Anh cho bé: hiện NGAY khi khung quản lý hiện (chỉ quản trị),
  // không chờ nạp danh sách đề xong mới hiện như trước.
  if ($('tabBtnEnglish')) $('tabBtnEnglish').style.display = meCache.role === 'admin' ? '' : 'none';
  try {
    examsCache = await api('/api/admin/exams');
    aiStatus = await api('/api/admin/ai-status').catch(() => ({ configured: false, model: null }));
  } catch { examsCache = []; }
  // Mục quản lý đang xem trước khi rời trang (vd sang xem trước một đề) —
  // đọc TRƯỚC mọi lần switchTab trong hàm này để không bị ghi đè.
  let savedTab = null;
  try { savedTab = sessionStorage.getItem('adminTab'); } catch { savedTab = null; }
  // Dòng thông tin tài khoản ở thanh trên cùng: chỉ còn họ tên — vai trò —
  // trường (anh Sinh yêu cầu 05/12/2026 bỏ chữ "Đăng nhập:" và "(admin)").
  $('meInfo').textContent = `${meCache.displayName} — ${meCache.role === 'admin' ? 'Quản trị' : 'Giáo viên'}${meCache.school ? ' — ' + meCache.school : ''}`;
  // Nút Đổi mật khẩu chỉ cho tài khoản giáo viên; quản trị chính đổi mật
  // khẩu ở cài đặt máy chủ nên ẩn nút cho đỡ rối.
  if ($('pwBtn')) $('pwBtn').style.display = meCache.id === 'admin' ? 'none' : '';
  // Hai mục tài khoản giáo viên (tạo + danh sách) chỉ hiện với quản trị chính;
  // mục tạo mã HS thì giáo viên nào cũng thấy trong cùng tab TK GV và HS.
  // Tên ô tab tài khoản đổi theo quyền: giáo viên thường chỉ dùng mục tạo
  // mã HS trong tab này nên ô hiện "Mã cho HS"; quản trị giữ "TK GV và HS".
  const accBtn = $('tabBtnAccounts');
  if (accBtn) {
    accBtn.querySelector('.tab-tx').textContent = meCache.role === 'admin' ? 'TK GV và HS' : 'Mã cho HS';
    accBtn.querySelector('.tab-ic').textContent = meCache.role === 'admin' ? '🪪' : '🔑';
  }
  if (meCache.role === 'admin') {
    $('usersCard').style.display = 'block';
    $('userListCard').style.display = 'block';
    $('usageBar').style.display = 'block';
    if ($('tabBtnEnglish')) $('tabBtnEnglish').style.display = '';
    loadUsers();
  } else {
    $('usersCard').style.display = 'none';
    $('userListCard').style.display = 'none';
    $('usageBar').style.display = 'none';
    // Form tạo mã cho HS hiện luôn khi mở thẻ — trước đây phía quản
    // trị còn một ô tích "Dùng mã học sinh…" chỉ để hiện form, thừa
    // một bước (anh Sinh chỉ ra 06/12/2026); ô tích đã bỏ hẳn.
    if (!savedTab) switchTab('upload');
  }
  renderExams();
  loadStudentCodes();
  renderFilter();
  renderCompare();
  cmpRefreshClasses().catch(() => {});
  renderReportExams();
  repRefreshClasses().catch(() => {});
  loadSubs();
  // Khôi phục đúng mục đang xem trước khi rời trang (mục Tài khoản giáo
  // viên chỉ dành cho quản trị).
  if (savedTab && savedTab !== 'english' && (savedTab !== 'users' || meCache.role === 'admin')) switchTab(savedTab);
}

// ----- Tab: chuyển qua lại giữa Tải đề lên / Cài đặt đề / Các đề đang mở / Kết quả thi HS / Tài khoản giáo viên -----
// Chỉ ẩn/hiện, không tải lại dữ liệu nên trạng thái đang mở (bài nộp, form...) được giữ nguyên.
window.switchTab = (name) => {
  const panels = { upload: $('tabUpload'), settings: $('tabSettings'), results: $('tabResults'), stats: $('tabStats'), matrix: $('tabMatrix'), accounts: $('tabAccounts'), shuffle: $('tabShuffle'), bank: $('tabBank'), english: $('tabEnglish') };
  const btns = { upload: $('tabBtnUpload'), settings: $('tabBtnSettings'), results: $('tabBtnResults'), stats: $('tabBtnStats'), matrix: $('tabBtnMatrix'), accounts: $('tabBtnAccounts'), shuffle: $('tabBtnShuffle'), bank: $('tabBtnBank'), english: $('tabBtnEnglish') };
  if (!panels[name]) name = 'upload';
  for (const k of Object.keys(panels)) {
    panels[k].style.display = k === name ? 'block' : 'none';
    btns[k].classList.toggle('active', k === name);
  }
  // Ghi nhớ mục đang xem để khi quay lại từ trang xem trước (cùng tab)
  // trang quản lý mở lại đúng mục đó, không nhảy về mục mặc định.
  try { sessionStorage.setItem('adminTab', name); } catch { /* bỏ qua nếu trình duyệt chặn */ }
  if (typeof qbCloseModal === 'function') qbCloseModal();
  if (name === 'matrix') loadMatrixList();
  if (name === 'accounts') loadStudentCodes();
  if (name === 'results') loadSubs();
  if (name === 'bank') loadQBank();
  if (name === 'english') { const f = $('englishFrame'); if (f && !f.src) f.src = '/tieng-anh'; }
  // Thanh nổi thống kê sử dụng: hiện thống nhất ở mọi tab (chỉ quản trị).
  if (meCache && meCache.role === 'admin') $('usageBar').style.display = 'block';
  };

// ----- Quản lý tài khoản giáo viên (chỉ quản trị) -----
async function loadApprovalSetting() {
  try {
    const s = await api('/api/admin/settings');
    $('requireApprovalToggle').checked = !!s.requireApproval;
  } catch (e) { /* bỏ qua nếu chưa tải được */ }
}
$('requireApprovalToggle').addEventListener('change', async (e) => {
  const msg = $('approvalMsg');
  try {
    const s = await api('/api/admin/settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requireApproval: e.target.checked }),
    });
    msg.className = 'ok';
    msg.textContent = s.requireApproval
      ? 'Đã BẬT duyệt: giáo viên đăng ký mới sẽ ở trạng thái Chờ duyệt ✔'
      : 'Đã TẮT duyệt: giáo viên đăng ký xong dùng ngay ✔';
  } catch (err) { msg.className = 'err'; msg.textContent = 'Đổi cài đặt thất bại: ' + err.message; }
});
async function loadUsers() {
  loadApprovalSetting();
  const list = await api('/api/admin/users');
  $('userList').innerHTML = list.length ? `
    <table><tr><th>Tên đăng nhập</th><th>Họ tên</th><th>Trạng thái</th><th>Ngày tạo</th><th></th></tr>
    ${list.map((u) => `<tr>
      <td>${esc(u.username)}${u.email ? `<br><span class="muted">${esc(u.email)}</span>` : ''}</td><td>${esc(u.displayName)}${(u.subject || u.school) ? `<br><span class="muted">${esc([u.subject ? 'Môn ' + u.subject : '', u.school || ''].filter(Boolean).join(' • '))}</span>` : ''}</td>
      <td>${u.pendingApproval && !u.active ? '<span class="err">⏳ Chờ duyệt</span>' : u.active ? '<span class="ok">Đang kích hoạt</span>' : '<span class="err">Đã khoá</span>'}</td>
      <td>${u.createdAt ? new Date(u.createdAt).toLocaleDateString('vi-VN') : ''}</td>
      <td class="flex"><button class="btn secondary small" onclick="editUser('${u.id}')">Sửa thông tin</button>
      <button class="btn secondary small" onclick="toggleUser('${u.id}', ${!u.active})">${u.active ? 'Khoá' : 'Kích hoạt'}</button>
      <button class="btn secondary small" onclick="resetUserPw('${u.id}', '${esc(u.username)}')">Đặt lại mật khẩu</button>
      <button class="btn danger small" onclick="deleteUser('${u.id}', '${esc(u.username)}')">Xoá</button></td></tr>`).join('')}
    </table>` : '<p>Chưa có tài khoản giáo viên nào.</p>';
}
$('createUserBtn').addEventListener('click', async () => {
  const msg = $('userMsg');
  try {
    await api('/api/admin/users', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: $('newUsername').value.trim(), displayName: $('newDisplayName').value.trim(), school: $('newSchool').value.trim(), subject: $('newSubject').value.trim(), password: $('newPassword').value }),
    });
    msg.className = 'ok';
    msg.textContent = 'Đã tạo tài khoản ✔';
    $('newUsername').value = ''; $('newDisplayName').value = ''; $('newSchool').value = ''; $('newSubject').value = ''; $('newPassword').value = '';
    loadUsers();
  } catch (e) { msg.className = 'err'; msg.textContent = 'Tạo tài khoản thất bại: ' + e.message; }
});
window.editUser = async (id) => {
  const list = await api('/api/admin/users');
  const u = list.find((x) => x.id === id);
  if (!u) return;
  const displayName = prompt('Họ tên hiển thị:', u.displayName);
  if (displayName === null) return;
  const subject = prompt('Môn dạy (để trống nếu không muốn hiện trên banner đề thi):', u.subject || '');
  if (subject === null) return;
  const school = prompt('Trường (để trống nếu không muốn hiện trên banner đề thi):', u.school || '');
  if (school === null) return;
  await api('/api/admin/users/' + id, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName: displayName.trim(), subject: subject.trim(), school: school.trim() }),
  });
  loadUsers();
};
window.toggleUser = async (id, active) => {
  await api('/api/admin/users/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ active }) });
  loadUsers();
};
window.resetUserPw = async (id, username) => {
  const pw = prompt(`Mật khẩu mới cho tài khoản "${username}" (ít nhất 6 ký tự):`);
  if (!pw) return;
  try {
    await api('/api/admin/users/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) });
    alert('Đã đặt lại mật khẩu ✔');
  } catch (e) { alert('Lỗi: ' + e.message); }
};
window.deleteUser = async (id, username) => {
  if (!confirm(`Xoá tài khoản "${username}"? Các đề của giáo viên này sẽ chuyển về cho quản trị chính, bài nộp vẫn được giữ.`)) return;
  await api('/api/admin/users/' + id, { method: 'DELETE' });
  loadUsers();
  showPanel();
};

// ----- Cài đặt mở đáp án cho học sinh -----
function ansModeLabel(e) {
  let s;
  if (e.showAnswers === 'immediate') s = 'Cho xem ngay sau khi nộp';
  else if (e.showAnswers === 'scheduled') s = 'Cho xem từ ' + (e.answersReleaseAt ? new Date(e.answersReleaseAt).toLocaleString('vi-VN') : '(chưa đặt giờ)');
  else return 'Không cho xem';
  if (e.answersMinScore) s += ` — chỉ khi đạt từ ${e.answersMinScore} điểm trở lên`;
  return s;
}
function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
// Báo "Đã lưu ✓" thoáng hiện rồi mờ dần cạnh một cài đặt vừa tự lưu,
// để giáo viên biết chắc đã lưu mà không vướng mắt lâu.
function flashSavedMsg(spanId) {
  const el = $(spanId);
  if (!el) return;
  el.textContent = 'Đã lưu ✓';
  el.className = 'ok';
  el.style.transition = 'none';
  el.style.opacity = '1';
  if (el._fadeTimer) clearTimeout(el._fadeTimer);
  el._fadeTimer = setTimeout(() => {
    el.style.transition = 'opacity .8s';
    el.style.opacity = '0';
  }, 2200);
}

window.ansModeChanged = (id) => {
  const mode = $('ansMode_' + id).value;
  $('ansAt_' + id).style.display = mode === 'scheduled' ? 'block' : 'none';
  const minWrap = $('ansMinWrap_' + id);
  if (minWrap) minWrap.style.display = mode === 'off' ? 'none' : 'flex';
  // Tự lưu ngay khi đổi chế độ (bỏ nút Lưu — anh Sinh yêu cầu 30/11/2026).
  // Riêng chế độ "từ thời điểm": nếu chưa có ngày giờ thì chờ giáo viên
  // chọn xong ở ô ngày giờ (ô đó cũng tự lưu khi đổi), chưa lưu vội.
  if (mode !== 'scheduled') { saveAnswerSettings(id); return; }
  if ($('ansAt_' + id).value) { saveAnswerSettings(id); return; }
  const msg = $('ansMsg_' + id);
  if (msg) { msg.textContent = 'Hãy chọn ngày giờ mở đáp án — chọn xong sẽ tự lưu.'; msg.className = 'muted'; msg.style.opacity = '1'; }
};
// ----- Cài đặt đảo đề (trộn thứ tự câu và đáp án) -----
window.saveShuffleSettings = async (id) => {
  const on = $('shuffleSel_' + id).value === 'on';
  const msg = $('shuffleMsg_' + id);
  try {
    const res = await api('/api/admin/exams/' + id + '/shuffle-settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shuffle: on }),
    });
    examsCache = examsCache.map((x) => (x.id === id ? { ...x, ...res.exam } : x));
    renderExams();
    flashSavedMsg('shuffleMsg_' + id);
  } catch (e) { msg.textContent = 'Lỗi: ' + e.message; msg.className = 'err'; msg.style.opacity = '1'; }
};

// ----- Đặt lịch tự mở đề -----
// Khi một thao tác lịch bị máy chủ từ chối vì trạng thái đề đã thay đổi
// ở nơi khác — điển hình: đề TỰ MỞ đúng giờ hẹn trong lúc trang quản lý
// còn hiện "Đang tắt" (anh Sinh gặp tối 05/12/2026 với đề ôn HSG 110:
// màn hình cũ còn hàng đặt lịch mở, bấm vào thì báo lỗi khó hiểu) — nạp
// lại danh sách đề cho khớp trạng thái thật rồi hiện lời báo lên hàng của
// đề đó (sau khi vẽ lại, ô báo có thể đã đổi sang ô của lịch tắt).
async function resyncExamsAndNote(id, note) {
  try { examsCache = await api('/api/admin/exams'); } catch { /* giữ bản cũ */ }
  renderExams();
  const el = $('closeMsg_' + id) || $('openMsg_' + id) || $('ansMsg_' + id);
  if (el && note) { el.textContent = note; el.className = 'err'; el.style.opacity = '1'; }
}

// Lịch mở đề: chọn xong ngày giờ là TỰ LƯU (bạn chốt 12/12/2026, không
// còn nút "Đặt lịch mở"); xoá trắng ô = huỷ lịch. Giờ mở ở quá khứ bị
// chặn như lịch tắt — gõ tay sinh giá trị trung gian quá khứ sẽ mở đề ngay.
window.saveOpenSchedule = async (id) => {
  const v = $('openAt_' + id).value;
  if (!v) {
    const cur = (examsCache || []).find((x) => x.id === id);
    if (cur && cur.openAt) return clearOpenSchedule(id);
    return;
  }
  if (new Date(v).getTime() <= Date.now()) {
    const msg = $('openMsg_' + id);
    msg.textContent = 'Giờ mở phải ở tương lai — chưa lưu.';
    msg.className = 'err'; msg.style.opacity = '1';
    const cur = (examsCache || []).find((x) => x.id === id);
    $('openAt_' + id).value = toLocalInput(cur && cur.openAt);
    return;
  }
  try {
    const res = await api('/api/admin/exams/' + id + '/open-schedule', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ openAt: new Date(v).toISOString() }),
    });
    examsCache = examsCache.map((x) => (x.id === id ? { ...x, ...res.exam } : x));
    renderExams();
    flashSavedMsg('openMsg_' + id);
  } catch (e) { await resyncExamsAndNote(id, 'Lỗi: ' + e.message + ' (Danh sách đã tự cập nhật lại trạng thái mới nhất.)'); }
};
window.clearOpenSchedule = async (id) => {
  const msg = $('openMsg_' + id);
  try {
    const res = await api('/api/admin/exams/' + id + '/open-schedule', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ openAt: null }),
    });
    examsCache = examsCache.map((x) => (x.id === id ? { ...x, ...res.exam } : x));
    renderExams();
    flashSavedMsg('openMsg_' + id);
  } catch (e) { await resyncExamsAndNote(id, 'Lỗi: ' + e.message + ' (Danh sách đã tự cập nhật lại trạng thái mới nhất.)'); }
};

// ----- Đặt lịch tự tắt đề: chọn xong ngày giờ là TỰ LƯU (bạn chốt
// 12/12/2026, không còn nút "Đặt lịch tắt"); xoá trắng ô = huỷ lịch. -----
window.saveCloseSchedule = async (id) => {
  const v = $('closeAt_' + id).value;
  if (!v) {
    const cur = (examsCache || []).find((x) => x.id === id);
    if (cur && cur.closeAt) return clearCloseSchedule(id);
    return;
  }
  if (new Date(v).getTime() <= Date.now()) {
    // Gõ tay ngày giờ có thể sinh giá trị trung gian ở quá khứ (vd năm
    // 0002 khi mới gõ chữ số đầu) — tự lưu giá trị đó sẽ tắt đề ngay.
    // Chặn lại: báo lỗi và trả ô về lịch hiện tại, không lưu.
    const msg = $('closeMsg_' + id);
    msg.textContent = 'Giờ tắt phải ở tương lai — chưa lưu.';
    msg.className = 'err'; msg.style.opacity = '1';
    const cur = (examsCache || []).find((x) => x.id === id);
    $('closeAt_' + id).value = toLocalInput(cur && cur.closeAt);
    return;
  }
  try {
    const res = await api('/api/admin/exams/' + id + '/close-schedule', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ closeAt: new Date(v).toISOString() }),
    });
    examsCache = examsCache.map((x) => (x.id === id ? { ...x, ...res.exam } : x));
    renderExams();
    flashSavedMsg('closeMsg_' + id);
  } catch (e) { await resyncExamsAndNote(id, 'Lỗi: ' + e.message + ' (Danh sách đã tự cập nhật lại trạng thái mới nhất.)'); }
};
window.clearCloseSchedule = async (id) => {
  const msg = $('closeMsg_' + id);
  try {
    const res = await api('/api/admin/exams/' + id + '/close-schedule', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ closeAt: null }),
    });
    examsCache = examsCache.map((x) => (x.id === id ? { ...x, ...res.exam } : x));
    renderExams();
    flashSavedMsg('closeMsg_' + id);
  } catch (e) { await resyncExamsAndNote(id, 'Lỗi: ' + e.message + ' (Danh sách đã tự cập nhật lại trạng thái mới nhất.)'); }
};

// ----- Bật/tắt AI chấm tự luận tự động -----
window.saveEssaySettings = async (id) => {
  const auto = $('essaySel_' + id).value === 'auto';
  const msg = $('essayMsg_' + id);
  try {
    const res = await api('/api/admin/exams/' + id + '/essay-settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ essayAuto: auto }),
    });
    examsCache = examsCache.map((x) => (x.id === id ? { ...x, ...res.exam } : x));
    renderExams();
    flashSavedMsg('essayMsg_' + id);
  } catch (e) { if (msg) { msg.textContent = 'Lỗi: ' + e.message; msg.className = 'err'; msg.style.opacity = '1'; } }
};

// ----- Bắt buộc mã học sinh cho từng đề -----
window.saveCodeSettings = async (id) => {
  const on = $('codeSel_' + id).value === 'on';
  const msg = $('codeMsg_' + id);
  try {
    const res = await api('/api/admin/exams/' + id + '/code-settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requireCode: on }),
    });
    examsCache = examsCache.map((x) => (x.id === id ? { ...x, ...res.exam } : x));
    renderExams();
    flashSavedMsg('codeMsg_' + id);
  } catch (e) { if (msg) { msg.textContent = 'Lỗi: ' + e.message; msg.className = 'err'; msg.style.opacity = '1'; } }
};

// ----- Sửa môn của đề ngay trên thẻ (17/12/2026) -----
window.saveSubject = async (id) => {
  const msg = $('subjectMsg_' + id);
  const subject = (($('subject_' + id) || {}).value || '').trim();
  if (!subject) { if (msg) { msg.textContent = '⚠️ Chưa nhập môn'; msg.className = 'err'; msg.style.opacity = '1'; } return; }
  try {
    const res = await api('/api/admin/exams/' + id, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subject }),
    });
    examsCache = examsCache.map((x) => (x.id === id ? { ...x, ...res.exam } : x));
    renderExams();
    flashSavedMsg('subjectMsg_' + id);
  } catch (e) { if (msg) { msg.textContent = 'Lỗi: ' + e.message; msg.className = 'err'; msg.style.opacity = '1'; } }
};

// ----- Phân lớp cho đề: giáo viên khai sẵn danh sách lớp -----
window.saveClasses = async (id, keepPanel) => {
  const msg = $('classesMsg_' + id);
  const raw = ($('classes_' + id) || {}).value || '';
  const classes = [...new Set(raw.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean))];
  try {
    const res = await api('/api/admin/exams/' + id, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ classes }),
    });
    examsCache = examsCache.map((x) => (x.id === id ? { ...x, ...res.exam } : x));
    if (!keepPanel) renderExams();
    flashSavedMsg('classesMsg_' + id);
  } catch (e) { if (msg) { msg.textContent = 'Lỗi: ' + e.message; msg.className = 'err'; msg.style.opacity = '1'; } }
};

// Chọn nhóm phân lớp bằng tích chọn (bạn chốt 20/12/2026): xổ xuống hiện
// các nhóm giáo viên đã tạo (từ mã học sinh và các đề đã phân lớp), tích
// nhóm nào thì nhóm đó vào ô phân lớp, khỏi gõ tay sợ sai tên nhóm.
let knownGroupsCache = null;
async function knownGroups() {
  if (knownGroupsCache) return knownGroupsCache;
  const set = new Set();
  (examsCache || []).forEach((e) => (e.classes || []).forEach((c) => set.add(c)));
  try {
    const codes = await api('/api/admin/student-codes');
    (Array.isArray(codes) ? codes : codes.codes || []).forEach((r) => { if (r.className) set.add(r.className); });
  } catch { /* chỉ dùng nhóm từ các đề */ }
  knownGroupsCache = [...set].sort((a, b) => a.localeCompare(b, 'vi'));
  return knownGroupsCache;
}
window.toggleGroupPanel = async (id) => {
  const panel = $('groupPanel_' + id);
  if (!panel) return;
  if (panel.style.display !== 'none') { panel.style.display = 'none'; return; }
  const groups = await knownGroups();
  const cur = new Set((($('classes_' + id) || {}).value || '').split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean));
  panel.innerHTML = groups.length
    ? groups.map((g) => `<label style="display:block;padding:6px 10px;cursor:pointer"><input type="checkbox" value="${esc(g)}" ${cur.has(g) ? 'checked' : ''} onchange="groupTick('${id}', this)"> ${esc(g)}</label>`).join('')
    : '<div style="padding:8px 10px" class="muted">Chưa có nhóm nào — cấp mã học sinh hoặc phân lớp một đề trước</div>';
  panel.style.display = 'block';
};
window.groupTick = (id, cb) => {
  const input = $('classes_' + id);
  if (!input) return;
  const cur = input.value.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);
  const next = cb.checked ? [...new Set([...cur, cb.value])] : cur.filter((x) => x !== cb.value);
  input.value = next.join(', ');
  saveClasses(id, true);
};

// ----- Phân bổ điểm 4 phần cho đề có Phần IV (tổng đúng 10) -----
window.savePartScores = async (id) => {
  const msg = $('psMsg_' + id);
  const vals = [1, 2, 3, 4].map((k) => parseFloat(String($('ps' + k + '_' + id).value).replace(',', '.')));
  if (vals.some((v) => !Number.isFinite(v) || v < 0 || v > 10)) { if (msg) { msg.textContent = '⚠️ Mỗi phần phải là số từ 0 đến 10'; msg.className = 'err'; msg.style.opacity = '1'; } return; }
  const sum = Math.round(vals.reduce((a, b) => a + b, 0) * 100) / 100;
  if (Math.abs(sum - 10) > 0.001) { if (msg) { msg.textContent = `⚠️ Tổng 4 phần đang là ${fmtPs(sum)} — phải đúng 10`; msg.className = 'err'; msg.style.opacity = '1'; } return; }
  try {
    const res = await api('/api/admin/exams/' + id, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ partScores: { p1: vals[0], p2: vals[1], p3: vals[2], p4: vals[3] } }),
    });
    examsCache = examsCache.map((x) => (x.id === id ? { ...x, ...res.exam } : x));
    renderExams();
    flashSavedMsg('psMsg_' + id);
  } catch (e) { if (msg) { msg.textContent = 'Lỗi: ' + e.message; msg.className = 'err'; msg.style.opacity = '1'; } }
};

// ----- Mã học sinh: nạp danh sách, xem và xoá mã -----
let stuCodesCache = [];
// Mã được GOM THEO NHÓM (lớp): chỉ nhóm đang mở mới hiện danh sách,
// các nhóm cũ thu gọn lại để khỏi rối và khỏi copy nhầm cả chùm
// (bạn dặn 06/12/2026: cấp mã cho nhóm mới thì ẩn mã nhóm cũ đi,
// khi cần lấy vẫn mở ra được; copy là copy riêng từng nhóm).
let stuOpenClass = '';
try { stuOpenClass = localStorage.getItem('stuOpenClass') || ''; } catch (e) {}
// Mã học sinh mặc định ẨN (bạn góp ý 15/12/2026: mở danh sách là thấy
// hết mã, chụp màn hình hay đưa máy cho người khác xem đều lộ). Ấn nút
// Hiện mã để xem toàn bộ, hoặc ấn vào từng mã đang ẩn để hiện riêng mã đó.
let stuShowCodes = false;
const stuRevealed = new Set();
window.toggleStuShowCodes = () => { stuShowCodes = !stuShowCodes; renderStudentCodes(); };
window.revealStuCode = (code) => {
  if (stuRevealed.has(code)) stuRevealed.delete(code); else stuRevealed.add(code);
  renderStudentCodes();
};
function stuGroups() {
  const groups = new Map();
  for (const s of stuCodesCache) {
    const k = s.className || '(không ghi lớp)';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0], 'vi'));
}
function renderStudentCodes() {
  const el = $('stuCodeList');
  if (!stuCodesCache.length) { el.textContent = 'Chưa cấp mã nào.'; return; }
  const groups = stuGroups();
  // Danh sách mã chi tiết mở trong cửa sổ nổi riêng (bạn chốt 20/12/2026),
  // trang chính chỉ còn nút từng nhóm cho gọn, không xổ dài trong trang.
  el.innerHTML = `<p style="margin:4px 0">Đã cấp <b>${stuCodesCache.length}</b> mã cho <b>${groups.length}</b> nhóm (ấn vào nhóm để xem danh sách mã):</p>` + groups.map(([k, items]) =>
    `<div style="margin-top:8px"><button class="btn secondary small" onclick="toggleStuGroup('${escA(k)}')">Nhóm ${esc(k)} (${items.length} mã)</button></div>`
  ).join('');
  if (stuOpenClass && document.getElementById('stuGroupModal')) renderStuGroupModal();
}
function renderStuGroupModal() {
  const k = stuOpenClass;
  const items = stuCodesCache.filter((x) => (x.className || '(không ghi lớp)') === k);
  let modal = document.getElementById('stuGroupModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'stuGroupModal';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:90;display:flex;align-items:flex-start;justify-content:center;padding:16px;overflow-y:auto';
    modal.addEventListener('click', (ev) => { if (ev.target === modal) closeStuGroup(); });
    document.body.appendChild(modal);
  }
  modal.innerHTML = `<div style="background:#fff;border-radius:14px;max-width:560px;width:100%;padding:16px;box-shadow:0 20px 50px rgba(0,0,0,.3)">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
      <b style="font-size:1.05rem">Nhóm ${esc(k)} (${items.length} mã)</b>
      <button class="btn secondary small" onclick="closeStuGroup()">Đóng</button>
    </div>
    <p style="margin:10px 0;display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn small" onclick="copyStuGroup('${escA(k)}')">📋 Copy mã nhóm này</button>
      <button class="btn secondary small" onclick="toggleStuShowCodes()">${stuShowCodes ? '🙈 Ẩn mã' : '👁 Hiện mã'}</button>
      <button class="btn danger small" onclick="clearStuGroup('${escA(k)}', this)">Xoá hết mã của nhóm</button>
    </p>
    <p class="muted" style="margin:4px 0">${stuShowCodes ? 'Đang hiện mã — ấn Ẩn mã để che lại.' : 'Mã đang ẩn — ấn vào từng mã để hiện riêng, hoặc ấn Hiện mã để xem hết.'}</p>
    ${items.map((x) => {
      const shown = stuShowCodes || stuRevealed.has(x.code);
      return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid #e2e8f0"><span>${esc(x.name)} — ${esc(x.className)} — mã <b style="cursor:pointer" title="Ấn để ${shown ? 'ẩn' : 'hiện'} mã này" onclick="revealStuCode('${x.code}')">${shown ? x.code : '••••••'}</b></span><button class="btn danger small" onclick="delStudentCode('${x.code}', this)">Xoá</button></div>`;
    }).join('')}
  </div>`;
}
window.closeStuGroup = () => {
  stuOpenClass = '';
  try { localStorage.setItem('stuOpenClass', ''); } catch (e) {}
  const modal = document.getElementById('stuGroupModal');
  if (modal) modal.remove();
};
window.toggleStuGroup = (k) => {
  stuOpenClass = k;
  try { localStorage.setItem('stuOpenClass', k); } catch (e) {}
  renderStuGroupModal();
};
window.copyStuGroup = (k) => {
  const items = stuCodesCache.filter((s) => (s.className || '(không ghi lớp)') === k);
  if (!items.length) { alert('Nhóm này chưa có mã nào.'); return; }
  const txt = items.map((s) => `${s.name} — ${s.className} — Mã: ${s.code}`).join('\n');
  navigator.clipboard.writeText(txt).then(() => alert(`Đã copy ${items.length} mã của nhóm ${k} ✔`)).catch(() => prompt('Copy danh sách này:', txt));
};
async function loadStudentCodes() {
  try {
    stuCodesCache = await api('/api/admin/student-codes');
    renderStudentCodes();
  } catch (e) { $('stuCodeList').textContent = 'Không tải được danh sách mã: ' + e.message; }
}
$('stuImportBtn').addEventListener('click', async () => {
  const msg = $('stuCodeMsg');
  const text = $('stuCodeText').value;
  if (!text.trim()) { msg.className = 'err'; msg.textContent = 'Hãy dán danh sách học sinh trước.'; return; }
  try {
    const res = await api('/api/admin/student-codes/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, className: $('stuCodeClass').value.trim() }),
    });
    msg.className = 'ok';
    msg.textContent = `Đã cấp mã cho ${res.created.length} học sinh${res.skipped ? `, bỏ qua ${res.skipped} dòng không hợp lệ` : ''}.`;
    $('stuCodeText').value = '';
    if (res.created.length) {
      stuOpenClass = res.created[0].className || '(không ghi lớp)';
      try { localStorage.setItem('stuOpenClass', stuOpenClass); } catch (e) {}
    }
    loadStudentCodes();
  } catch (e) { msg.className = 'err'; msg.textContent = 'Nạp danh sách thất bại: ' + e.message; }
});
window.clearStuGroup = async (k, btn) => {
  if (btn && btn.dataset.armed !== '1') {
    btn.dataset.armed = '1';
    btn.textContent = 'Chắc chắn xoá hết mã nhóm ' + k + '?';
    setTimeout(() => { if (btn.isConnected) { btn.dataset.armed = ''; btn.textContent = 'Xoá hết mã của nhóm'; } }, 5000);
    return;
  }
  await api('/api/admin/student-codes?className=' + encodeURIComponent(k), { method: 'DELETE' });
  closeStuGroup();
  loadStudentCodes();
};
window.delStudentCode = async (code, btn) => {
  // Xác nhận hai bước ngay trên nút thay hộp confirm của trình duyệt
  // (hộp confirm bị một số trình duyệt tự đóng, bấm xoá không ăn).
  if (btn && btn.dataset.armed !== '1') {
    btn.dataset.armed = '1';
    btn.textContent = 'Chắc chắn xoá mã ' + code + '?';
    setTimeout(() => { if (btn.isConnected) { btn.dataset.armed = ''; btn.textContent = 'Xoá'; } }, 5000);
    return;
  }
  await api('/api/admin/student-codes/' + code, { method: 'DELETE' });
  loadStudentCodes();
};

window.saveAnswerSettings = async (id) => {
  const mode = $('ansMode_' + id).value;
  const msg = $('ansMsg_' + id);
  let at = null;
  if (mode === 'scheduled') {
    const v = $('ansAt_' + id).value;
    if (!v) { msg.textContent = 'Hãy chọn thời điểm mở đáp án.'; msg.className = 'muted'; msg.style.opacity = '1'; return; }
    at = new Date(v).toISOString();
  }
  // Điểm tối thiểu để xem đáp án: để trống = không cài ngưỡng (đạt bao
  // nhiêu cũng xem được khi chế độ cho phép). Ô nhập là ô chữ thường và
  // dấu phẩy được hiểu là dấu thập phân kiểu Việt Nam ("8,5" -> 8.5):
  // trước đây ô type=number đọc "8,5" thành 85 (phẩy nghìn) nên học
  // sinh đạt 9.5 vẫn bị chặn vì ngưỡng lưu thành 85 — sửa 05/12/2026.
  const minEl = $('ansMin_' + id);
  const minRaw = minEl ? minEl.value.trim() : '';
  const minScore = minRaw === '' ? null : Number(minRaw.replace(/\s/g, '').replace(',', '.'));
  if (minScore !== null && (!Number.isFinite(minScore) || minScore <= 0)) {
    msg.textContent = 'Điểm tối thiểu phải là số lớn hơn 0 (gõ 8,5 hay 8.5 đều được), hoặc để trống nếu không cài.';
    msg.className = 'err'; msg.style.opacity = '1';
    return;
  }
  try {
    const res = await api('/api/admin/exams/' + id + '/answer-settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ showAnswers: mode, answersReleaseAt: at, answersMinScore: minScore }),
    });
    examsCache = examsCache.map((x) => (x.id === id ? { ...x, ...res.exam } : x));
    renderExams();
    flashSavedMsg('ansMsg_' + id);
  } catch (e) { msg.textContent = 'Lỗi: ' + e.message; msg.className = 'err'; msg.style.opacity = '1'; }
};

// ----- Duyệt đề bằng AI (Gemini): AI tự giải lại đề và báo nghi vấn -----
// Báo cáo đầy đủ được cache trong bộ nhớ phiên làm việc; khi mở báo cáo của
// một đề đã duyệt từ trước thì lấy bản đã lưu trên máy chủ.
const aiReportsCache = {};
const AI_PART_NAMES = { 1: 'Phần I', 2: 'Phần II', 3: 'Phần III' };

function aiSummaryLine(e) {
  const r = e.aiReview;
  if (!r) return '';
  const failed = r.failedParts || 0;
  let s;
  if (failed >= 3) s = 'Đã duyệt AI: ⛔ duyệt thất bại cả 3 phần — hãy bấm Duyệt lại';
  else if (r.errors + r.warnings === 0 && !failed && !r.partial) s = 'Đã duyệt AI: ✓ không phát hiện nghi vấn';
  else if (r.errors + r.warnings === 0 && !failed) s = 'Đã duyệt AI: ⚠️ duyệt dở — có phần chưa duyệt được, hãy bấm Duyệt lại';
  else {
    s = `Đã duyệt AI: ⛔ ${r.errors} lỗi nghi · ⚠️ ${r.warnings} lưu ý`;
    if (failed) s += ` (duyệt dở — ${failed} phần lỗi)`;
    else if (r.partial) s += ' (duyệt dở)';
  }
  return `<br><span class="muted">${s}</span>`;
}

function renderAiReportHtml(report, examId, where) {
  const findings = (report && report.findings) || [];
  const partErrors = (report && report.partErrors) || {};
  let html = '';
  if (report && report.at) html += `<p class="muted" style="margin:4px 0">Duyệt lúc ${new Date(report.at).toLocaleString('vi-VN')}${report.model ? ' • Model: ' + esc(report.model) : ''}</p>`;
  if (!findings.length && !Object.keys(partErrors).length)
    html += '<p style="margin:4px 0">✓ AI không phát hiện nghi vấn nào trong đề này.</p>';
  for (const part of [1, 2, 3]) {
    const items = findings.filter((f) => f.part === part);
    if (partErrors[part]) html += `<p style="margin:4px 0">⚠️ <b>${AI_PART_NAMES[part]}</b>: duyệt thất bại — ${esc(partErrors[part])}</p>`;
    if (!items.length) continue;
    html += `<p style="margin:6px 0 2px"><b>${AI_PART_NAMES[part]}</b></p>` + items.map((f) =>
      `<p style="margin:2px 0 2px 14px">${f.level === 'error' ? '⛔' : '⚠️'} Câu ${f.num} — ${esc(f.issue)}${f.detail ? ': ' + esc(f.detail) : ''}</p>`).join('');
  }
  html += '<p class="muted" style="margin:6px 0 2px">Báo cáo của AI chỉ là gợi ý tham khảo — thầy/cô là người quyết định cuối cùng.</p>';
  if (examId) html += `<p style="margin:4px 0 2px"><button class="btn secondary small" onclick="runAiReview('${examId}'${where ? `, '${where}'` : ''})">Duyệt lại</button></p>`;
  return html;
}

window.toggleAiReport = async (id) => {
  const box = $('aiReport_' + id);
  if (!box) return;
  if (box.style.display !== 'none') { box.style.display = 'none'; return; }
  if (!aiReportsCache[id]) {
    box.innerHTML = '<p class="muted">Đang tải báo cáo…</p>';
    box.style.display = 'block';
    try {
      const r = await api('/api/admin/exams/' + id + '/ai-review');
      aiReportsCache[id] = r.aiReview || { findings: [] };
    } catch (e) { box.innerHTML = '<p class="err">Không tải được báo cáo: ' + esc(e.message) + '</p>'; return; }
  }
  box.innerHTML = renderAiReportHtml(aiReportsCache[id], id);
  box.style.display = 'block';
};

window.runAiReview = async (id, where) => {
  // 'upload': nút và báo cáo nằm ngay trong tab Tải đề lên (hậu tố U_);
  // mặc định: ở tab Cài đặt đề (hậu tố _).
  const suf = where === 'upload' ? 'U_' : '_';
  const btn = $('aiBtn' + suf + id);
  const prog = $('aiProg' + suf + id);
  if (btn) btn.disabled = true;
  const all = [];
  const partErrors = {};
  let partial = false;
  let usedModel = null;
  for (const part of [1, 2, 3]) {
    if (prog) prog.textContent = `Đang duyệt ${AI_PART_NAMES[part]}…`;
    try {
      const r = await api('/api/admin/ai-review', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ examId: id, part }),
      });
      if (r.model) usedModel = r.model;
      all.push(...(r.findings || []));
    } catch (e) { partial = true; partErrors[part] = e.message; }
  }
  try {
    await api('/api/admin/ai-review-save', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ examId: id, findings: all, partial, partErrors, model: usedModel || undefined }),
    });
  } catch (e) {
    if (prog) prog.textContent = 'Không lưu được báo cáo: ' + e.message;
    if (btn) btn.disabled = false;
    return;
  }
  aiReportsCache[id] = { at: new Date().toISOString(), model: usedModel || aiStatus.model, findings: all, partial, partErrors };
  try { examsCache = await api('/api/admin/exams'); } catch { /* giữ cache cũ nếu tải lại lỗi */ }
  renderExams();
  // Tự mở báo cáo vừa duyệt để giáo viên xem ngay, tại đúng nơi vừa bấm nút
  const box = $('aiReport' + suf + id);
  if (box) { box.innerHTML = renderAiReportHtml(aiReportsCache[id], id, where); box.style.display = 'block'; }
  if (where === 'upload' && !$('aiViewU_' + id)) {
    // Duyệt xong từ tab Tải đề lên: bổ sung nút "📄 Xem báo cáo" vào khung
    // (nếu chưa có) để giáo viên đóng/mở lại báo cáo tại chỗ, giống bên
    // tab Cài đặt đề (anh Sinh yêu cầu 30/11/2026).
    const anchor = $('aiBtnU_' + id);
    if (anchor) {
      const b = document.createElement('button');
      b.className = 'btn secondary small';
      b.id = 'aiViewU_' + id;
      b.textContent = '📄 Xem báo cáo';
      b.onclick = () => window.toggleAiReportU(id);
      anchor.after(b);
    }
  }
  // Dọn trạng thái "đang duyệt": xoá dòng tiến trình, mở lại nút và khôi
  // phục nhãn nút. Ở tab Cài đặt đề thì renderExams() ở trên đã vẽ lại nút
  // mới nên các dòng này là vô hại; ở khung tab Tải đề lên (nút không được
  // vẽ lại) chúng là phần dọn dẹp duy nhất — thiếu chúng thì nút cứ mờ và
  // dòng "Đang duyệt Phần III…" cứ treo dù báo cáo đã hiện xong.
  if (prog) prog.textContent = '';
  if (btn) { btn.disabled = false; btn.textContent = '🤖 Duyệt bằng AI'; }
};

// Sau khi tải đề lên thành công (và AI đã cấu hình): hiện luôn nút duyệt
// cho chính đề vừa tải ngay trong tab Tải đề lên, khỏi phải chuyển tab.
// Khu vực AI ở cuối tab Tải đề lên: CHỈ hiện ngay sau khi tải đề lên
// thành công trong phiên này — một nút "🤖 Duyệt bằng AI" gọn cho đề vừa
// tải, không kèm khung chữ giải thích (sau khi duyệt xong có thêm nút
// "📄 Xem báo cáo" để đóng/mở báo cáo tại chỗ). Tải lại trang hay quay
// lại tab sau đó thì khu vực này trống: ai không duyệt ngay lúc tải thì
// sang tab Cài đặt đề duyệt sau (anh Sinh chốt lại chiều 30/11/2026, bỏ
// phương án khung "Đề tải gần nhất" hiện thường trực).
function renderUploadAiBox(e) {
  const box = $('uploadAi');
  if (!box || !e || !e.id) return;
  box.innerHTML = `
      <div class="flex" style="align-items:center">
        <button class="btn ai-btn small" id="aiBtnU_${e.id}" onclick="runAiReview('${e.id}', 'upload')">🤖 Duyệt bằng AI</button>
        ${e.aiReview ? `<button class="btn secondary small" id="aiViewU_${e.id}" onclick="toggleAiReportU('${e.id}')">📄 Xem báo cáo</button>` : ''}
        <span class="muted" id="aiProgU_${e.id}"></span>
      </div>
      <div id="aiReportU_${e.id}" style="display:none;margin-top:6px"></div>`;
  box.style.display = 'block';
}

function showUploadAi(res) {
  const box = $('uploadAi');
  if (!box) return;
  const e = res && res.exam;
  if (!res || !res.aiHint || !e || !e.id) { box.style.display = 'none'; box.innerHTML = ''; return; }
  renderUploadAiBox(e);
}

// Xem báo cáo AI đã lưu, mở ngay trong khung ở tab Tải đề lên (bản ở tab
// Cài đặt đề là toggleAiReport).
window.toggleAiReportU = async (id) => {
  const box = $('aiReportU_' + id);
  if (!box) return;
  if (box.style.display !== 'none') { box.style.display = 'none'; return; }
  if (!aiReportsCache[id]) {
    box.innerHTML = '<p class="muted">Đang tải báo cáo…</p>';
    box.style.display = 'block';
    try {
      const r = await api('/api/admin/exams/' + id + '/ai-review');
      aiReportsCache[id] = r.aiReview || { findings: [] };
    } catch (e) { box.innerHTML = '<p class="err">Không tải được báo cáo: ' + esc(e.message) + '</p>'; return; }
  }
  box.innerHTML = renderAiReportHtml(aiReportsCache[id], id, 'upload');
  box.style.display = 'block';
};

function aiBlock(e) {
  if (!aiStatus.configured) return '';
  // Nút "Duyệt bằng AI" và nút "Xem báo cáo" nằm ở hàng nút chính của đề
  // trong renderExams (Duyệt AI đầu tiên, Xem báo cáo ngay sau — theo yêu
  // cầu của anh Sinh 30/11/2026); khối này chỉ còn dòng tiến trình duyệt
  // và khung chứa báo cáo.
  return `
      <div class="flex" style="margin-top:6px;align-items:center">
        <span class="muted" id="aiProg_${e.id}"></span>
      </div>
      <div id="aiReport_${e.id}" style="display:none;border:1px solid #bbf7d0;background:#f0fdf4;border-radius:8px;padding:8px 12px;margin-top:6px"></div>`;
}

// Danh sách đề thu gọn (anh Sinh yêu cầu 05/12/2026): mặc định mỗi đề
// chỉ hiện tiêu đề, ấn vào tiêu đề mới mở phần cài đặt xuống, ấn lại thì
// gom lên — 30 đề khỏi phải tua dài. expandedExams nhớ đề nào đang mở
// để các lần vẽ lại danh sách (sau khi lưu cài đặt) không tự gom mất.
const expandedExams = new Set();
// Xoá hàng loạt (anh Sinh yêu cầu 07/12/2026): tích ô chọn ở đầu mỗi
// dòng đề, thanh công cụ trên cùng danh sách hiện số đề đã chọn và nút
// xoá một lần. selectedExams sống qua các lần vẽ lại danh sách; đề nào
// không còn trong examsCache thì tự rơi khỏi tập chọn (xem renderExams).
const selectedExams = new Set();
// Chế độ chọn để xoá hàng loạt: mặc định TẮT để danh sách đề gọn,
// không bị vướng ô tích trước mỗi đề (anh Sinh yêu cầu sửa tối
// 07/12/2026). Trên cùng danh sách chỉ có nút "Chọn"; bấm vào mới hiện
// ô tích trước các đề và nút đó đổi thành "Chọn tất cả" — bấm lần nữa
// là chọn hết, bấm tiếp khi đã chọn hết thì bỏ chọn hết. "Huỷ" thoát
// chế độ chọn, danh sách trở lại gọn như cũ.
let bulkMode = false;
window.bulkEnterMode = () => { bulkMode = true; renderExams(); };
window.bulkExitMode = () => { bulkMode = false; selectedExams.clear(); renderExams(); };
window.bulkToggleExam = (id, checked) => {
  if (checked) selectedExams.add(id); else selectedExams.delete(id);
  updateBulkBar();
};
function syncBulkChecks() {
  document.querySelectorAll('.bulk-check').forEach((c) => { c.checked = selectedExams.has(c.dataset.bulk); });
}
window.bulkToggleAll = () => {
  if (examsCache.length && selectedExams.size === examsCache.length) selectedExams.clear();
  else { selectedExams.clear(); for (const e of examsCache) selectedExams.add(e.id); }
  syncBulkChecks(); updateBulkBar();
};
window.bulkSelectOff = () => {
  selectedExams.clear();
  for (const e of examsCache) if (!e.active) selectedExams.add(e.id);
  syncBulkChecks(); updateBulkBar();
};
window.bulkClearSelection = () => { selectedExams.clear(); syncBulkChecks(); updateBulkBar(); };
function updateBulkBar() {
  if (!$('bulkBar')) return;
  const n = selectedExams.size;
  const count = $('bulkCount'); if (count) count.textContent = n ? `Đã chọn ${n} đề` : '';
  const del = $('bulkDelBtn');
  if (del) { del.disabled = !n; del.textContent = n ? `🗑 Xoá ${n} đề đã chọn` : '🗑 Xoá đã chọn'; }
  const clr = $('bulkClearBtn'); if (clr) clr.disabled = !n;
  const allBtn = $('bulkAllBtn');
  if (allBtn) allBtn.textContent = examsCache.length && n === examsCache.length ? 'Bỏ chọn tất cả' : 'Chọn tất cả';
}
window.bulkDeleteSelected = async () => {
  const ids = [...selectedExams];
  if (!ids.length) return;
  if (!confirm(`Xoá ${ids.length} đề đã chọn? Bài nộp của các đề này vẫn được giữ lại. Việc xoá không khôi phục được.`)) return;
  const r = await api('/api/admin/exams/bulk-delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
  selectedExams.clear();
  bulkMode = false;
  showPanel();
  if (r && r.skipped && r.skipped.length) alert(`Đã xoá ${r.deleted.length} đề. ${r.skipped.length} đề không xoá được (không thuộc quyền quản lý của bạn).`);
};
// Thu gọn/mở rộng hai thẻ dài trong tab Thống kê (Đối chiếu 2 đề, Báo
// cáo chuyên cần) — anh Sinh yêu cầu tối 05/12/2026 làm giống danh sách
// đề cho gọn: mặc định chỉ hiện tiêu đề, ấn vào tiêu đề mới xổ nội dung.
window.toggleCardBody = (bodyId, headEl) => {
  const body = $(bodyId);
  if (!body) return;
  const open = body.style.display !== 'none';
  body.style.display = open ? 'none' : '';
  const chev = headEl && headEl.querySelector('.exam-chev');
  if (chev) chev.textContent = open ? '▸' : '▾';
};

window.toggleExamCard = (id, el) => {
  const body = $('examBody_' + id);
  const open = !!body && body.style.display === 'none';
  if (body) body.style.display = open ? '' : 'none';
  if (open) expandedExams.add(id); else expandedExams.delete(id);
  const ch = el && el.querySelector('.exam-chev');
  if (ch) ch.textContent = open ? '▾' : '▸';
};

const fmtPs = (v) => (Math.round(v * 100) / 100).toString().replace('.', ',');
// Điểm gợi ý sẵn cho hàng "🎯 Điểm từng phần" (hiện cho MỌI đề từ
// 07/12/2026, không chỉ đề có Phần IV — để đề thuần trắc nghiệm lệch
// thang, vd 30 câu chỉ Phần I, cũng quy về đúng 10 được): đề có Phần
// IV giữ cách cũ (mặc định theo số câu, Phần IV nhận phần còn lại tới
// 10); đề không có Phần IV thì chia 10 điểm theo tỉ lệ điểm mặc định
// của các phần hiện có (30 câu Phần I -> Phần I = 10).
function psDefaults(e) {
  if (e.partScores) return e.partScores;
  const l1 = e.part1Count * 0.25, l2 = e.part2Count, l3 = e.part3Count * 0.25;
  if (e.part4Count) return { p1: l1, p2: l2, p3: l3, p4: Math.max(0, 10 - l1 - l2 - l3) };
  const L = l1 + l2 + l3;
  if (!L) return { p1: 0, p2: 0, p3: 0, p4: 0 };
  const r = (x) => Math.round(x * 100) / 100;
  const p1 = r(10 * l1 / L), p2 = r(10 * l2 / L);
  return { p1, p2, p3: r(10 - p1 - p2), p4: 0 };
}
function renderExams() {
  const link = (e) => `${location.origin}/thi/${e.id}`;
  for (const id of [...selectedExams]) if (!examsCache.some((e) => e.id === id)) selectedExams.delete(id);
  const bulkBar = bulkMode ? `
    <div id="bulkBar" style="position:sticky;top:0;background:#fff;z-index:5;padding:8px 2px;border-bottom:1px solid #e2e8f0;display:flex;flex-wrap:wrap;gap:8px;align-items:center">
      <button class="btn secondary small" id="bulkAllBtn" onclick="bulkToggleAll()">Chọn tất cả</button>
      <button class="btn secondary small" onclick="bulkSelectOff()">Chọn các đề đang tắt</button>
      <span class="muted" id="bulkCount"></span>
      <button class="btn danger small" id="bulkDelBtn" onclick="bulkDeleteSelected()">🗑 Xoá đã chọn</button>
      <button class="btn secondary small" id="bulkClearBtn" onclick="bulkClearSelection()">Bỏ chọn</button>
      <button class="btn secondary small" onclick="bulkExitMode()">Huỷ</button>
    </div>` : `
    <div id="bulkBar" style="padding:4px 2px 10px;display:flex;gap:8px;align-items:center">
      <button onclick="bulkEnterMode()" title="Chọn đề để xoá hàng loạt" style="background:none;border:none;padding:2px 4px;font-size:20px;line-height:1.2;margin:0;cursor:pointer">☑️</button>
      <span class="muted">Bấm Chọn nếu muốn xoá nhiều đề cùng lúc</span>
    </div>`;
  $('examList').innerHTML = examsCache.length ? bulkBar + examsNewestFirst().map((e) => `
    <div style="border-bottom:1px solid #e2e8f0;padding:10px 0">
      <div onclick="toggleExamCard('${e.id}', this)" style="cursor:pointer;display:flex;align-items:flex-start;gap:6px">${bulkMode ? `<input type="checkbox" class="bulk-check" data-bulk="${e.id}" ${selectedExams.has(e.id) ? 'checked' : ''} onclick="event.stopPropagation()" onchange="bulkToggleExam('${e.id}', this.checked)" style="width:20px;height:20px;flex:none;margin:2px 0 0" title="Tích để xoá hàng loạt">` : ''}<span style="flex:1"><b>${esc(e.title)}</b> ${e.active ? '<span class="ok">● Đang mở</span>' : '<span class="err">● Đang tắt</span>'}${!e.active && e.openAt ? ` <span class="muted">⏰ Sẽ mở lúc ${new Date(e.openAt).toLocaleString('vi-VN')}</span>` : ''}${e.active && e.closeAt ? ` <span class="muted">⏰ Sẽ tắt lúc ${new Date(e.closeAt).toLocaleString('vi-VN')}</span>` : ''}</span><span class="muted exam-chev">${expandedExams.has(e.id) ? '▾' : '▸'}</span></div>
      <div id="examBody_${e.id}" style="${expandedExams.has(e.id) ? '' : 'display:none'}">
      <span class="muted">${esc(e.subject || '')} • ${esc(e.grade || '')} • Mã: ${esc(e.code || '')} • ${e.durationMinutes} phút • ${e.submissionCount} bài nộp</span><br>
      <span class="muted">👥 Học sinh đang thi: <b data-taking="${e.id}">${e.takingNow || 0}</b></span>${aiStatus.configured ? aiSummaryLine(e) : ''}
      <div class="flex" style="margin-top:6px">
        ${aiStatus.configured ? `<button class="btn ai-btn small" id="aiBtn_${e.id}" onclick="runAiReview('${e.id}')">🤖 Duyệt bằng AI</button>` : ''}
        ${aiStatus.configured && e.aiReview ? `<button class="btn secondary small" onclick="toggleAiReport('${e.id}')">Xem báo cáo</button>` : ''}
        <button class="btn secondary small" onclick="copyLink('${e.id}')">Copy link</button>
        <button class="btn secondary small" onclick="previewExam('${e.id}')">👁 Xem trước</button>
        <button class="btn secondary small" onclick="toggleExam('${e.id}', ${!e.active}, this)">${e.active ? 'Tắt đề' : 'Bật đề'}</button>
        <button class="btn danger small" onclick="deleteExam('${e.id}')">Xoá đề</button>
      </div>
      <div class="exam-settings">
      <div class="set-row">
        <span class="set-label">Đáp án:</span>
        <select id="ansMode_${e.id}" onchange="ansModeChanged('${e.id}')" style="margin:0">
          <option value="off" ${e.showAnswers === 'off' || !e.showAnswers ? 'selected' : ''}>Không cho xem đáp án</option>
          <option value="immediate" ${e.showAnswers === 'immediate' ? 'selected' : ''}>Cho xem ngay sau khi nộp</option>
          <option value="scheduled" ${e.showAnswers === 'scheduled' ? 'selected' : ''}>Cho xem từ thời điểm…</option>
        </select>
        <input type="datetime-local" id="ansAt_${e.id}" value="${toLocalInput(e.answersReleaseAt)}" onchange="saveAnswerSettings('${e.id}')" style="margin:0;${e.showAnswers === 'scheduled' ? '' : 'display:none'}">
        <span id="ansMinWrap_${e.id}" style="align-items:center;gap:6px;${e.showAnswers && e.showAnswers !== 'off' ? 'display:flex' : 'display:none'}">
          <span class="muted">Điểm tối thiểu để xem:</span>
          <input type="text" inputmode="decimal" id="ansMin_${e.id}" value="${e.answersMinScore ?? ''}" placeholder="VD: 8,5" onchange="saveAnswerSettings('${e.id}')" style="max-width:110px;margin:0">
        </span>
        <span class="muted" id="ansMsg_${e.id}"></span>
      </div>
      <div class="set-row">
        <span class="set-label">Đảo đề:</span>
        <select id="shuffleSel_${e.id}" onchange="saveShuffleSettings('${e.id}')" style="margin:0">
          <option value="off" ${!e.shuffle ? 'selected' : ''}>Không đảo</option>
          <option value="on" ${e.shuffle ? 'selected' : ''}>Đảo thứ tự câu và đáp án</option>
        </select>
        <span class="muted" id="shuffleMsg_${e.id}"></span>
      </div>${e.active ? '' : `
      <div class="set-row">
        <span class="set-label">⏰ Lịch mở đề:</span>
        <input type="datetime-local" id="openAt_${e.id}" value="${toLocalInput(e.openAt)}" onchange="saveOpenSchedule('${e.id}')" style="margin:0">
        ${e.openAt ? `<button class="btn secondary small" onclick="clearOpenSchedule('${e.id}')">Huỷ lịch</button>` : ''}
        <span class="muted" id="openMsg_${e.id}"></span>
      </div>`}${e.active ? `
      <div class="set-row">
        <span class="set-label">⏰ Lịch tắt đề:</span>
        <input type="datetime-local" id="closeAt_${e.id}" value="${toLocalInput(e.closeAt)}" onchange="saveCloseSchedule('${e.id}')" style="margin:0">
        ${e.closeAt ? `<button class="btn secondary small" onclick="clearCloseSchedule('${e.id}')">Huỷ lịch</button>` : ''}
        <span class="muted" id="closeMsg_${e.id}"></span>
      </div>` : ''}${e.part4Count ? `
      <div class="set-row">
        <span class="set-label">✍️ Tự luận:</span>
        <select id="essaySel_${e.id}" onchange="saveEssaySettings('${e.id}')" style="margin:0">
          <option value="auto" ${e.essayAuto ? 'selected' : ''}>AI chấm tự động ngay khi học sinh nộp</option>
          <option value="manual" ${!e.essayAuto ? 'selected' : ''}>Giáo viên tự chấm (AI chỉ gợi ý khi bấm nút)</option>
        </select>
        <span class="muted" id="essayMsg_${e.id}"></span>
      </div>` : ''}
      <div class="set-row">
        <span class="set-label">🎯 Điểm từng phần:</span>
        <span class="muted">Phần I</span><input type="text" inputmode="decimal" id="ps1_${e.id}" value="${fmtPs(psDefaults(e).p1)}" style="max-width:60px;margin:0">
        <span class="muted">II</span><input type="text" inputmode="decimal" id="ps2_${e.id}" value="${fmtPs(psDefaults(e).p2)}" style="max-width:60px;margin:0">
        <span class="muted">III</span><input type="text" inputmode="decimal" id="ps3_${e.id}" value="${fmtPs(psDefaults(e).p3)}" style="max-width:60px;margin:0">
        <span class="muted">IV</span><input type="text" inputmode="decimal" id="ps4_${e.id}" value="${fmtPs(psDefaults(e).p4)}" style="max-width:60px;margin:0">
        <button class="btn secondary small" onclick="savePartScores('${e.id}')">Lưu điểm</button>
        <span class="muted" id="psMsg_${e.id}">${!e.partScores && e.part4Count ? '⚠️ Chưa phân bổ: nhập điểm 4 phần, tổng đúng 10 thì mới mở đề được' : e.offScale ? `⚠️ Thang điểm đang lệch (tối đa ${fmtPs(e.defaultMax)} điểm): bấm Lưu điểm để quy về thang 10, chưa lưu thì không mở lại đề được` : ''}</span>
      </div>
      <div class="set-row">
        <span class="set-label">🔑 Mã HS:</span>
        <select id="codeSel_${e.id}" onchange="saveCodeSettings('${e.id}')" style="margin:0">
          <option value="off" ${!e.requireCode ? 'selected' : ''}>Không yêu cầu mã (học sinh tự gõ họ tên, lớp)</option>
          <option value="on" ${e.requireCode ? 'selected' : ''}>Bắt buộc mã học sinh (chống nhập hộ)</option>
        </select>
        <span class="muted" id="codeMsg_${e.id}"></span>
      </div>
      <div class="set-row">
        <span class="set-label">📘 Môn:</span>
        <input type="text" id="subject_${e.id}" value="${esc(e.subject || '')}" placeholder="VD: Hóa học" style="max-width:180px;margin:0">
        <button class="btn secondary small" onclick="saveSubject('${e.id}')">Lưu môn</button>
        <span class="muted" id="subjectMsg_${e.id}"></span>
      </div>
      <div class="set-row">
        <span class="set-label">🏫 Phân lớp:</span>
        <span style="position:relative;flex:1;display:flex;gap:6px">
          <input type="text" id="classes_${e.id}" value="${esc((e.classes || []).join(', '))}" placeholder="VD: 12A4, 12A5, 12A6 — để trống = học sinh tự gõ lớp" style="flex:1;margin:0" onchange="saveClasses('${e.id}')">
          <button type="button" class="btn secondary small" onclick="toggleGroupPanel('${e.id}')">Chọn nhóm ▾</button>
          <span id="groupPanel_${e.id}" style="display:none;position:absolute;z-index:40;top:calc(100% + 4px);right:0;min-width:200px;max-height:280px;overflow-y:auto;background:#fff;border:1px solid #cbd5e1;border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.18);padding:4px 0"></span>
        </span>
        <span class="muted" id="classesMsg_${e.id}"></span>
      </div>
      </div>${aiBlock(e)}
      </div>
    </div>`).join('') : '<p>Chưa có đề nào.</p>';
  updateBulkBar();
}
// Cập nhật số học sinh đang thi trên thẻ đề mỗi 20 giây (chỉ khi đang xem
// tab Cài đặt đề) để giáo viên theo dõi trực tiếp, không phải tải lại trang.
setInterval(async () => {
  const tab = $('tabSettings');
  if (!tab || tab.style.display === 'none' || document.hidden) return;
  if (!document.querySelector('[data-taking]')) return;
  try {
    const counts = await api('/api/admin/taking');
    document.querySelectorAll('[data-taking]').forEach((el) => {
      const n = counts[el.getAttribute('data-taking')] || 0;
      if (el.textContent !== String(n)) el.textContent = String(n);
    });
  } catch { /* giữ số cũ */ }
}, 20000);

// Giờ để yên bài từng lần: "19:12:03–19:17:03" (bạn chốt 19/12/2026).
function idleTimesText(s) {
  if (!Array.isArray(s.idleWarnTimes) || !s.idleWarnTimes.length) return '';
  const hm = (iso) => new Date(iso).toLocaleTimeString('vi-VN', { hour12: false });
  return s.idleWarnTimes.map((t) => hm(t.at)).join('; ');
}

// Điểm danh trực tiếp một đề (bạn chốt 15/12/2026): hộp hiện ba nhóm
// Đang làm bài / Đã nộp / Chưa vào thi (nhóm cuối chỉ khi đề bật mã học
// sinh), tự làm mới mỗi 10 giây khi hộp đang mở.
let attExamId = null;
let attTimer = null;
let attData = null;
let attClassFilter = '';
let attTarget = 'attModalBody';
let earlyByClass = {};
window.attPickClass = (cls) => { attClassFilter = cls; if (attData) drawAttendance(attData); };
async function renderAttendance() {
  if (!attExamId) return;
  try {
    const d = await api('/api/admin/attendance?examId=' + encodeURIComponent(attExamId));
    attData = d;
    drawAttendance(d);
  } catch (e) {
    $(attTarget).innerHTML = '<p class="err">Không tải được điểm danh: ' + esc(e.message) + '</p>';
  }
}
function drawAttendance(d) {
  {
    // Nút chọn nhóm lớp (bạn chốt 15/12/2026): đề phân lớp nào thì điểm
    // danh chỉ hiện các lớp đó; ấn nút một lớp (vd 12CB) để xem riêng số
    // học sinh đang thi / đã nộp / chưa vào thi của lớp ấy.
    const assigned = (d.exam.classes || []).filter(Boolean);
    const inAssigned = (x) => !assigned.length
      || assigned.some((c) => c.toLowerCase() === String(x.className || '').toLowerCase());
    const takingAll = d.taking.filter(inAssigned);
    const submittedAll = d.submitted.filter(inAssigned);
    const notYetAll = d.notYet === null ? null : d.notYet.filter(inAssigned);
    const classNames = assigned.length ? assigned
      : [...new Set([...takingAll, ...submittedAll, ...(notYetAll || [])].map((x) => x.className || '(chưa rõ lớp)'))];
    if (attClassFilter && !classNames.includes(attClassFilter)) attClassFilter = '';
    const pick = (list) => (attClassFilter ? list.filter((x) => (x.className || '(chưa rõ lớp)') === attClassFilter) : list);
    const taking = pick(takingAll);
    const submitted = pick(submittedAll);
    const notYet = notYetAll === null ? null : pick(notYetAll);
    const countOf = (list, cls) => list.filter((x) => (x.className || '(chưa rõ lớp)') === cls).length;
    const chip = (cls, label) => `<button class="btn small${attClassFilter === cls ? '' : ' ghost'}" style="margin:0 4px 6px 0" onclick="attPickClass('${esc(cls).replace(/'/g, "\\'")}')">${esc(label)}</button>`;
    const chipsHtml = classNames.length > 1 ? `<div style="margin:4px 0 2px">${chip('', 'Tất cả (' + (submittedAll.length + takingAll.length + (notYetAll ? notYetAll.length : 0)) + ')')}${classNames.map((cls) => chip(cls, cls + ' (' + (countOf(submittedAll, cls) + countOf(takingAll, cls) + (notYetAll ? countOf(notYetAll, cls) : 0)) + ')')).join('')}</div>` : '';
    const hhmm = (ts) => new Date(ts).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    const row = (inner) => `<div style="padding:4px 0;border-bottom:1px solid #f1f5f9">${inner}</div>`;
    // Điểm danh theo nhóm lớp (bạn góp ý 15/12/2026): mỗi nhóm Đang làm /
    // Đã nộp / Chưa vào thi chia tiếp theo lớp, tiêu đề lớp kèm sĩ số.
    const groupHtml = (list, rowFn, emptyText, afterFn) => {
      if (!list.length) return `<p class="muted">${emptyText}</p>`;
      const groups = new Map();
      for (const x of list) {
        const cls = x.className || '(chưa rõ lớp)';
        if (!groups.has(cls)) groups.set(cls, []);
        groups.get(cls).push(x);
      }
      return [...groups.entries()].map(([cls, items]) =>
        `<div style="margin-top:8px;padding:4px 8px;background:#f0f9ff;border-radius:6px"><b>Lớp ${esc(cls)} (${items.length})</b></div>`
        + items.map(rowFn).join('') + (afterFn ? afterFn(cls) : '')).join('');
    };
    const takingHtml = groupHtml(taking,
      (t) => row(`<b>${esc(t.name || '(chưa rõ tên)')}</b> <span class="muted">vào lúc ${hhmm(t.since)}</span>`),
      'Chưa có học sinh nào đang làm bài.');
    const submittedHtml = groupHtml(submitted,
      (s) => row(`<b>${esc(s.name)}</b> <span class="muted">nộp lúc ${hhmm(s.submittedAt)}${s.attempts > 1 ? ' • ' + s.attempts + ' lần nộp' : ''}</span> — <b>${s.total} điểm</b>`),
      'Chưa có bài nộp nào.');
    // Nộp sớm hiện ĐỘC LẬP theo từng lớp (sửa 20/12/2026): trước đây hộp
    // nộp sớm chỉ gắn sau nhóm chưa vào thi của lớp, nên lớp nào học sinh
    // đã vào thi hết (chưa vào thi = 0, vd 12CB) thì hộp bị ẩn luôn dù có
    // em nộp sớm. Nay duyệt mọi lớp của đề: lớp có chưa vào thi thì hiện
    // danh sách rồi hộp nộp sớm ngay dưới; lớp không còn ai chưa thi vẫn
    // hiện hộp nộp sớm của lớp đó.
    const earlySrc = d.earlyByClass || earlyByClass || {};
    const earlyBox = (cls) => {
      const sts = earlySrc[cls] || [];
      return sts.length ? `<div style="margin:6px 0 10px;padding:8px 10px;background:#fffbeb;border:1px solid #f59e0b;border-radius:8px"><b>⚠️ Nộp sớm lớp ${esc(cls)} (${sts.length}):</b> ${sts.map((st) => esc(st.name) + (st.attempts > 1 ? ' <span class="muted">×' + st.attempts + ' lần</span>' : '')).join(', ')}<div class="muted" style="font-size:.85em">Mọi lần làm đều không quá 2/3 thời gian; có một lần làm không nộp sớm là không tính.</div></div>` : '';
    };
    const shownClasses = attClassFilter ? [attClassFilter]
      : [...new Set([...classNames, ...Object.keys(earlySrc).filter((cls) => inAssigned({ className: cls }))])];
    const notYetByClass = new Map();
    for (const t of (notYet || [])) {
      const cls = t.className || '(chưa rõ lớp)';
      if (!notYetByClass.has(cls)) notYetByClass.set(cls, []);
      notYetByClass.get(cls).push(t);
    }
    const classSections = shownClasses.map((cls) => {
      const items = notYetByClass.get(cls) || [];
      const listHtml = items.length
        ? `<div style="margin-top:8px;padding:4px 8px;background:#f0f9ff;border-radius:6px"><b>Lớp ${esc(cls)} (${items.length})</b></div>`
          + items.map((t) => row(`<b>${esc(t.name)}</b>`)).join('')
        : '';
      return listHtml + earlyBox(cls);
    }).join('');
    const notYetHtml = notYet === null ? classSections : `
      <h4 style="margin:14px 0 4px">⏳ Chưa vào thi (${notYet.length})</h4>
      ${classSections || '<p class="muted">Tất cả học sinh đã cấp mã đều đã vào thi.</p>'}`;
    $(attTarget).innerHTML = `
      <h3 style="margin-top:0">📋 Điểm danh — ${esc(d.exam.title)}</h3>
      <p class="muted" style="margin:2px 0 8px">Tự cập nhật mỗi 10 giây.${d.exam.requireCode ? ' Đề bật mã học sinh: tên hiện theo mã đã cấp.' : ''}</p>
      ${chipsHtml}
      <h4 style="margin:10px 0 4px">✍️ Đang làm bài (${taking.length})</h4>${takingHtml}
      <h4 style="margin:14px 0 4px">✅ Đã nộp (${submitted.length})</h4>${submittedHtml}
      ${notYetHtml}`;
  }
}
window.openAttendance = (id) => {
  attTarget = 'attModalBody';
  attExamId = id;
  attClassFilter = '';
  attData = null;
  $('attModal').style.display = 'block';
  $('attModalBody').innerHTML = '<p class="muted">Đang tải điểm danh…</p>';
  renderAttendance();
  if (attTimer) clearInterval(attTimer);
  attTimer = setInterval(() => { if (!document.hidden) renderAttendance(); }, 10000);
};
function closeAttendance() {
  attExamId = null;
  if (attTimer) clearInterval(attTimer);
  attTimer = null;
  $('attModal').style.display = 'none';
}
$('attModalClose').addEventListener('click', closeAttendance);
$('attModal').addEventListener('click', (e) => { if (e.target === $('attModal')) closeAttendance(); });
// Điểm danh từ tab Kết quả thi HS (bạn chốt 19/12/2026): ấn nút là nổi
// cửa sổ điểm danh của đề đang lọc, thống kê nộp sớm từng lớp nằm ngay
// dưới danh sách chưa vào thi của lớp đó để chụp một lần gửi nhóm.
window.openAttFromResults = () => {
  const id = $('filterExam').value;
  if (!id) { alert('Bạn chọn một đề trước rồi ấn Điểm danh nhé.'); return; }
  openAttendance(id);
};
// Viết nhận xét cho từng câu của một bài nộp (bạn chốt 15/12/2026):
// ấn vào câu trong chi tiết bài nộp -> hộp soạn nhận xét -> lưu; học
// sinh xem lại bài thấy ngay dưới câu đó. Lưu xong vẽ lại chi tiết để
// dấu 💬 cập nhật ngay.
let cmtSubId = null;
let cmtKey = null;
window.openComment = async (subId, key, label) => {
  cmtSubId = subId;
  cmtKey = key;
  $('cmtTitle').textContent = 'Nhận xét — ' + label;
  $('cmtErr').textContent = '';
  $('cmtText').value = '';
  $('cmtContext').innerHTML = '<span class="muted">Đang tải câu hỏi…</span>';
  $('cmtModal').style.display = 'block';
  try {
    const d = await api('/api/admin/submissions/' + subId);
    if (cmtSubId !== subId || cmtKey !== key) return;
    const tcs = (d.submission && d.submission.teacherComments) || {};
    $('cmtText').value = tcs[key] || '';
    // Hiện nguyên câu hỏi + đáp án học sinh đã chọn + đáp án đúng ngay
    // trong hộp nhận xét (bạn góp ý 15/12/2026: không hiện câu hỏi thì
    // không biết nhận xét gì).
    const s = d.submission, ex = d.exam || {}, ck = d.correctAnswers || {};
    const [part, iStr, jStr] = key.split('-');
    const i = Number(iStr), j = Number(jStr);
    const qImgs = (q) => {
      const srcs = [...(q && q.image ? [q.image] : []), ...((q && Array.isArray(q.images)) ? q.images : [])];
      return srcs.map((src) => `\n<img src="${esc(src)}" alt="Hình câu hỏi" style="max-width:100%;border-radius:6px;margin-top:6px">`).join('');
    };
    let ctx = '';
    if (part === 'p1') {
      const q = (ex.part1 || [])[i] || {};
      const given = (s.answers.part1 || [])[i] || '(bỏ trống)';
      const right = (ck.part1 || [])[i] || '—';
      ctx = `<b>Câu ${i + 1}.</b> ${esc(q.question || '')}${qImgs(q)}\n`
        + ['A', 'B', 'C', 'D'].filter((k) => q.options && q.options[k]).map((k) => `${k}. ${esc(q.options[k])}`).join('\n')
        + `\n\nHọc sinh chọn: <b>${esc(given)}</b> — Đáp án đúng: <b>${esc(right)}</b>`;
    } else if (part === 'p2') {
      const q = (ex.part2 || [])[i] || {};
      const it = (q.items || [])[j] || {};
      const v = ((s.answers.part2 || [])[i] || [])[j];
      const given = (v === null || v === undefined || v === '') ? '(bỏ trống)' : (v === true ? 'Đúng' : v === false ? 'Sai' : String(v));
      const rightRaw = ((ck.part2 || [])[i] || [])[j];
      const right = rightRaw === 'Đ' ? 'Đúng' : rightRaw === 'S' ? 'Sai' : (rightRaw || '—');
      ctx = `<b>Câu ${i + 1}.</b> ${esc(q.question || '')}${qImgs(q)}\n`
        + (q.items || []).map((x, k) => `${'abcd'[k]}) ${esc(x.text || '')}`).join('\n')
        + `\n\nÝ ${'abcd'[j] || ''}: học sinh chọn <b>${esc(given)}</b> — Đáp án đúng: <b>${esc(right)}</b>`;
    } else if (part === 'p3') {
      const q = (ex.part3 || [])[i] || {};
      const given = (s.answers.part3 || [])[i];
      ctx = `<b>Câu ${i + 1}.</b> ${esc(q.question || '')}${qImgs(q)}`
        + `\n\nHọc sinh ghi: <b>${esc(given === '' || given === null || given === undefined ? '(bỏ trống)' : given)}</b> — Đáp án đúng: <b>${esc((ck.part3 || [])[i] ?? '—')}</b>`;
    } else if (part === 'p4') {
      const q = (ex.part4 || [])[i] || {};
      const e = ((s.answers && s.answers.part4) || [])[i] || {};
      ctx = `<b>Câu ${i + 1}.</b> ${esc(q.question || '')}${qImgs(q)}`
        + `\n\nBài làm của học sinh:\n${e.text ? esc(e.text) : '(không gõ bài làm)'}`
        + (Array.isArray(e.images) && e.images.length ? `\n(kèm ${e.images.length} ảnh bài làm)` : '');
    }
    $('cmtContext').innerHTML = ctx || '<span class="muted">Không tải được nội dung câu hỏi.</span>';
  } catch {
    $('cmtContext').innerHTML = '<span class="muted">Không tải được nội dung câu hỏi.</span>';
  }
  $('cmtText').focus();
};
$('cmtCancel').addEventListener('click', () => { $('cmtModal').style.display = 'none'; });
$('cmtModal').addEventListener('click', (e) => { if (e.target === $('cmtModal')) $('cmtModal').style.display = 'none'; });
$('cmtSave').addEventListener('click', async () => {
  if (!cmtSubId || !cmtKey) return;
  try {
    await api('/api/admin/submissions/' + cmtSubId + '/comment', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: cmtKey, text: $('cmtText').value }),
    });
    $('cmtModal').style.display = 'none';
    await viewSub(cmtSubId);
  } catch (e) {
    $('cmtErr').textContent = 'Không lưu được: ' + e.message;
  }
});
window.copyLink = (id) => {
  const url = `${location.origin}/thi/${id}`;
  navigator.clipboard.writeText(url).then(() => alert('Đã copy link: ' + url)).catch(() => prompt('Copy link này:', url));
};
window.previewExam = (id) => {
  // Trang XEM TRƯỚC RIÊNG (từ 04/12/2026): /xem-truoc/<id> — chỉ xem,
  // hiện sẵn đáp án đúng toàn đề, không tích chọn được; muốn sửa thì từ
  // trang đó bấm "✏️ Sửa đề" sang trang sửa /thi/<id>?preview=1. Mở NGAY
  // TRONG CÙNG TAB như trước (mở tab mới khiến nút Back của điện thoại
  // không quay lại được trang quản lý — anh Sinh phản ánh 30/11/2026).
  location.href = '/xem-truoc/' + id;
};
window.toggleExam = async (id, active, btn) => {
  if (btn && btn.disabled) return;
  const oldText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = active ? 'Đang bật…' : 'Đang tắt…'; }
  try {
    await api('/api/admin/exams/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ active }) });
    const e = examsCache.find((x) => x.id === id);
    if (e) { e.active = active; renderExams(); } else showPanel();
  } catch (err) {
    if (btn) { btn.disabled = false; btn.textContent = oldText; }
    alert('Chưa ' + (active ? 'bật' : 'tắt') + ' được đề: ' + err.message);
  }
};
window.deleteExam = async (id) => {
  if (!confirm(`Xoá đề "${id}"? Bài nộp của đề này vẫn được giữ lại.`)) return;
  await api('/api/admin/exams/' + id, { method: 'DELETE' });
  showPanel();
};

$('examFile').addEventListener('change', () => {
  const f = $('examFile').files[0];
  $('fileName').textContent = f ? f.name : 'Chưa chọn file nào (.docx hoặc .json)';
  $('fileDrop').classList.toggle('has-file', !!f);
});

// Tự chuyển ID đề giáo viên gõ thành dạng hợp lệ cho link thi (giống hệt
// phía máy chủ): chữ thường không dấu, số và dấu gạch ngang.
function slugifyIdClient(raw) {
  let s = String(raw || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  s = s.replace(/[đĐ]/g, 'd').toLowerCase();
  s = s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length > 61) s = s.slice(0, 61).replace(/-+$/g, '');
  return s.length >= 2 ? s : '';
}

// ===== Nén hình trong file Word ngay trên trình duyệt trước khi gửi lên
// (05/12/2026, sau sự cố một GV tải đề Vật lí bị báo "Lỗi 413"): file .docx
// được gửi lên dạng base64 nên phình thêm ~1/3, mà máy chủ chứa web chỉ
// nhận ~4,5 MB mỗi lần gửi — file Word quá ~3,1 MB là bị chặn ngay ở cửa,
// trước khi máy chủ kịp tự nén hình, và GV chỉ thấy dòng "Lỗi 413" không
// hiểu gì (anh Sinh dặn: lỗi phải báo rõ bằng lời thường). Xử lý ở đây:
// file nặng thì mở gói zip ngay trên máy, thu nhỏ các hình lớn trong
// word/media (đổi PNG chụp ảnh sang JPEG khi cần, sửa luôn rels +
// content-types cho khớp), đóng gói lại rồi mới gửi. Mọi trục trặc đều
// quay về gửi file gốc như trước. HEAVY_FILE_MSG là câu báo rõ ràng dùng
// cho cả trường hợp nén rồi vẫn nặng và trường hợp máy chủ trả 413.
const UPLOAD_DOCX_MAX = Math.floor(3.1 * 1024 * 1024);
const HEAVY_FILE_MSG = 'File Word quá nặng — máy chủ chứa web chỉ nhận tối đa khoảng 3 MB cho mỗi lần tải lên, web đã tự nén hình trong file mà vẫn vượt. Thầy/cô hãy nén hình ngay trong Word (ấn vào hình → Format Picture → Compress Pictures) rồi tải lại, hoặc gửi file cho quản trị để được hỗ trợ.';

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();
function crc32(bytes) {
  let c = -1;
  for (let i = 0; i < bytes.length; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ bytes[i]) & 0xFF];
  return (c ^ -1) >>> 0;
}
async function inflateRawZip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function zipReadEntries(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) return null;
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const comp = bytes.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = new Uint8Array(comp);
    else if (method === 8) data = await inflateRawZip(comp);
    else return null;
    entries.push({ name, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
function zipStoreEntries(entries) {
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  const push = (u8) => { chunks.push(u8); offset += u8.length; };
  for (const e of entries) {
    const nameBytes = enc.encode(e.name);
    const crc = crc32(e.data);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(4, 20, true);
    head.setUint16(6, 0x0800, true);
    head.setUint16(8, 0, true);
    head.setUint32(14, crc, true);
    head.setUint32(18, e.data.length, true);
    head.setUint32(22, e.data.length, true);
    head.setUint16(26, nameBytes.length, true);
    const localOff = offset;
    push(new Uint8Array(head.buffer)); push(nameBytes); push(e.data);
    central.push({ nameBytes, crc, size: e.data.length, localOff });
  }
  const cdStart = offset;
  for (const c of central) {
    const head = new DataView(new ArrayBuffer(46));
    head.setUint32(0, 0x02014b50, true);
    head.setUint16(4, 20, true);
    head.setUint16(6, 20, true);
    head.setUint16(8, 0x0800, true);
    head.setUint16(10, 0, true);
    head.setUint32(16, c.crc, true);
    head.setUint32(20, c.size, true);
    head.setUint32(24, c.size, true);
    head.setUint16(28, c.nameBytes.length, true);
    head.setUint32(42, c.localOff, true);
    push(new Uint8Array(head.buffer)); push(c.nameBytes);
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, central.length, true);
  end.setUint16(10, central.length, true);
  end.setUint32(12, offset - cdStart, true);
  end.setUint32(16, cdStart, true);
  push(new Uint8Array(end.buffer));
  return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}
async function shrinkOneImageClient(blob, ext) {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
  if (scale >= 1 && blob.size <= 1024 * 1024) return null;
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  ctx.drawImage(bmp, 0, 0, w, h);
  const toBlobP = (type, q) => new Promise((r) => cv.toBlob(r, type, q));
  const asBytes = async (b) => new Uint8Array(await b.arrayBuffer());
  if (ext === 'png') {
    const pngOut = await toBlobP('image/png');
    if (pngOut && pngOut.size < blob.size && pngOut.size <= 1100 * 1024) return { data: await asBytes(pngOut), ext: 'png' };
    // PNG vẫn nặng (thường là ảnh chụp): lót nền trắng rồi chuyển JPEG.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    const jpgOut = await toBlobP('image/jpeg', 0.85);
    if (jpgOut && jpgOut.size < blob.size) return { data: await asBytes(jpgOut), ext: 'jpg' };
    return null;
  }
  const jpgOut = await toBlobP('image/jpeg', 0.85);
  return (jpgOut && jpgOut.size < blob.size) ? { data: await asBytes(jpgOut), ext: 'jpg' } : null;
}
async function shrinkDocxForUpload(file) {
  try {
    if (typeof DecompressionStream === 'undefined' || typeof createImageBitmap === 'undefined') return file;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const entries = await zipReadEntries(bytes);
    if (!entries) return file;
    const renames = [];
    let changed = false;
    for (const e of entries) {
      const m = e.name.match(/^word\/media\/(.+)\.(png|jpe?g)$/i);
      if (!m || e.data.length < 500 * 1024) continue;
      const smaller = await shrinkOneImageClient(new Blob([e.data]), m[2].toLowerCase());
      if (!smaller) continue;
      const oldName = e.name;
      e.data = smaller.data;
      if (smaller.ext !== m[2].toLowerCase().replace('jpeg', 'jpg')) {
        e.name = `word/media/${m[1]}.${smaller.ext}`;
        renames.push([oldName, e.name]);
      }
      changed = true;
    }
    if (!changed) return file;
    if (renames.length) {
      const dec = new TextDecoder();
      const enc = new TextEncoder();
      for (const e of entries) {
        if (/\.rels$/i.test(e.name) || e.name === '[Content_Types].xml') {
          let text = dec.decode(e.data);
          const before = text;
          for (const [oldName, newName] of renames) {
            text = text.split(oldName.replace('word/', '')).join(newName.replace('word/', ''));
            text = text.split('/' + oldName).join('/' + newName);
          }
          if (e.name === '[Content_Types].xml' && !/Extension="jpg"/i.test(text)) {
            text = text.replace('</Types>', '<Default Extension="jpg" ContentType="image/jpeg"/></Types>');
          }
          if (text !== before) e.data = enc.encode(text);
        }
      }
    }
    const blob = zipStoreEntries(entries);
    return new File([blob], file.name, { type: file.type });
  } catch { return file; }
}

$('uploadBtn').addEventListener('click', async () => {
  const f = $('examFile').files[0];
  const msg = $('uploadMsg');
  if (!f) { msg.className = 'err'; msg.textContent = 'Thầy/cô hãy chọn file .json hoặc .docx trước.'; return; }
  // Tên đề, môn và thời gian do giáo viên nhập ở form phía trên (không lấy
  // từ file đề): bắt buộc nhập đủ trước khi tải lên, và ghi đè các thông tin
  // tương ứng đọc được từ file.
  const title = $('upTitle').value.trim();
  const subject = $('upSubject').value.trim();
  const durationMinutes = Number($('upDuration').value);
  if (!title || !subject || !Number.isFinite(durationMinutes) || durationMinutes <= 0) {
    msg.className = 'err';
    msg.textContent = 'Thầy/cô hãy nhập đủ Tên đề, Môn và Thời gian (phút) trước khi tải lên.';
    return;
  }
  // ID đề ở form (không bắt buộc): có nhập thì dùng ID này cho đề (ghi đè
  // dòng "ID đề:" trong file Word / trường id trong file JSON); để trống
  // thì lấy ID từ chính file như trước.
  const examIdRaw = $('upId').value.trim();
  const examId = examIdRaw ? slugifyIdClient(examIdRaw) : '';
  // Lớp ở form (không bắt buộc): có nhập thì áp cho đề, để trống thì lấy
  // dòng "Lớp:" trong file Word như trước.
  const grade = $('upGrade').value.trim();
  if (examIdRaw && !examId) {
    msg.className = 'err';
    msg.textContent = 'ID đề không dùng được — hãy gõ ID có chữ hoặc số (ví dụ de-ly-10); web tự chuyển thành dạng hợp lệ cho link thi.';
    return;
  }
  const upBtn = $('uploadBtn');
  upBtn.disabled = true;
  // Vòng xoay để giáo viên biết đề đang được tải lên (anh Sinh yêu cầu
  // 04/12/2026, giống bên tab Trộn đề); thông báo kết quả/lỗi ghi đè sau
  // đó sẽ thay thế nó.
  msg.className = '';
  msg.innerHTML = '<span class="spinner"></span>Đang tải đề lên, chờ một chút…';
  try {
    let res;
    if (/\.docx$/i.test(f.name)) {
      // File nặng quá ngưỡng gửi: nén hình ngay trên máy trước (xem
      // shrinkDocxForUpload ở trên); nén rồi vẫn nặng thì báo rõ bằng lời
      // thường và dừng, không gửi lên để khỏi nhận "Lỗi 413" khó hiểu.
      let upFile = f;
      if (f.size > UPLOAD_DOCX_MAX) {
        msg.innerHTML = '<span class="spinner"></span>File hơi nặng — web đang tự nén hình trong file ngay trên máy, chờ một chút…';
        upFile = await shrinkDocxForUpload(f);
        if (upFile.size > UPLOAD_DOCX_MAX) {
          upBtn.disabled = false;
          msg.className = 'err';
          msg.textContent = HEAVY_FILE_MSG;
          return;
        }
        msg.innerHTML = '<span class="spinner"></span>Đang tải đề lên, chờ một chút…';
      }
      // File Word theo mẫu: gửi nội dung file dạng base64 kèm thông tin đã
      // nhập ở form, server tự phân tích và áp thông tin form cho đề
      const dataUrl = await new Promise((resolve, reject) => {
        const rd = new FileReader();
        rd.onload = () => resolve(rd.result);
        rd.onerror = () => reject(new Error('Không đọc được file đã chọn'));
        rd.readAsDataURL(upFile);
      });
      const base64 = String(dataUrl).split(',')[1];
      if (!base64) throw new Error('Không đọc được nội dung file Word');
      res = await api('/api/admin/exams', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docxBase64: base64, filename: f.name, meta: { title, subject, durationMinutes, id: examId || undefined, grade: grade || undefined } }),
      });
    } else {
      const exam = JSON.parse(await f.text());
      exam.title = title;
      exam.subject = subject;
      exam.durationMinutes = durationMinutes;
      if (examId) exam.id = examId;
      if (grade) exam.grade = /^lớp/i.test(grade) ? grade : 'Lớp ' + grade;
      res = await api('/api/admin/exams', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(exam) });
    }
    msg.className = 'ok';
    msg.innerHTML = `<span style="display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;background:#16a34a;color:#fff;font-weight:700;margin-right:6px;vertical-align:-5px">✓</span>Đã thêm đề thành công! Link thi để gửi học sinh: <b>${location.origin}${res.link}</b> (bấm “Copy link” ở tab “Cài đặt đề”).` +
      (res.aiHint ? ' Đề đang ở trạng thái tắt — bấm nút “Duyệt bằng AI” ngay bên dưới để AI soi trước, xem báo cáo rồi qua tab Cài đặt đề Bật đề khi sẵn sàng.' : '');
    if (res.warnings && res.warnings.length) {
      // Đề tải lên được nhưng có câu chưa có đáp án: liệt kê cảnh báo và tự
      // mở trang sửa đề để giáo viên bổ sung ngay (câu thiếu đáp án có gắn
      // nhãn ⚠️ ngay trên trang sửa).
      msg.innerHTML += `<div style="margin-top:8px;padding:10px 12px;border:1px solid #f59e0b;background:#fffbeb;border-radius:8px;color:#92400e;text-align:left">⚠️ <b>Đề đã tải lên, nhưng có ${res.warnings.length} câu chưa có đáp án:</b><ul style="margin:6px 0 6px 18px;padding:0">` +
        res.warnings.map((w) => `<li>${esc(w)}</li>`).join('') +
        `</ul>Đang mở trang sửa đề để thầy/cô bổ sung đáp án…</div>`;
      setTimeout(() => { location.href = res.link + '?preview=1'; }, 2500);
    }
    upBtn.disabled = false;
    showUploadAi(res);
    $('upTitle').value = '';
    $('upId').value = '';
    $('upSubject').value = '';
    $('upGrade').value = '';
    $('upDuration').value = '';
    showPanel();
  } catch (e) { upBtn.disabled = false; msg.className = 'err'; msg.textContent = 'Tải đề thất bại: ' + (/\b413\b/.test(e.message) ? HEAVY_FILE_MSG : e.message); }
});

// Đề MỚI NHẤT lên đầu mọi danh sách chọn đề (anh Sinh yêu cầu
// 06/12/2026): examsCache lưu theo thứ tự nạp lên (cũ trước), nên chỉ
// cần đảo ngược — giáo viên nhiều đề khỏi phải đi tìm đề mới nhất.
const examsNewestFirst = () => [...examsCache].reverse();

let filterExamTouched = false;
function renderFilter() {
  const sel = $('filterExam');
  const cur = sel.value;
  sel.innerHTML = '<option value="">— Tất cả các đề —</option>' + examsNewestFirst().map((e) => `<option value="${e.id}">${esc(e.title)} (${e.id})</option>`).join('');
  // Mặc định hiện kết quả của ĐỀ MỚI NHẤT (bạn chốt 12/12/2026) thay vì
  // tất cả các đề trộn lẫn; giáo viên đã tự chọn (kể cả "Tất cả các đề")
  // thì giữ nguyên lựa chọn đó.
  const newest = examsNewestFirst()[0];
  sel.value = filterExamTouched ? cur : (newest ? newest.id : '');
  updateExportLink();
}
// CHỌN NHIỀU LỚP kiểu danh sách (anh Sinh chốt lại 06/12/2026 sau khi
// xem ảnh mẫu: một ô bấm mở ra danh sách lớp, mỗi lớp một hàng, vòng
// tròn bên phải — ấn vào là chọn, chọn 1, 2, 3, 4… lớp tuỳ ý; KHÔNG
// chia Lớp 1/Lớp 2, KHÔNG dùng hàng ô tích). Dùng chung cho tab Kết
// quả thi HS ('results') và Báo cáo chuyên cần ('report').
const classPickState = { results: new Set(), report: new Set() };
const classPickEls = {
  results: { btn: 'subClassBtn', panel: 'subClassPanel' },
  report: { btn: 'repClassBtn', panel: 'repClassPanel' },
};
function renderClassPicker(which, classes) {
  const els = classPickEls[which];
  const btn = $(els.btn), panel = $(els.panel);
  if (!btn || !panel) return;
  const set = classPickState[which];
  for (const c of [...set]) if (!classes.includes(c)) set.delete(c);
  panel.innerHTML = classes.length
    ? classes.map((c) => `<span class="class-row${set.has(c) ? ' sel' : ''}" onclick="pickClassRow('${which}', '${esc(c)}', event)"><span>${esc(c)}</span><span class="class-dot"></span></span>`).join('')
    : '<span class="class-row muted">Chưa có lớp nào</span>';
  btn.textContent = set.size ? [...set].sort().join(', ') : '— Tất cả các lớp —';
}
window.toggleClassPanel = (which, ev) => {
  if (ev) ev.stopPropagation();
  const panel = $(classPickEls[which].panel);
  if (!panel) return;
  const willOpen = panel.style.display === 'none';
  for (const k of Object.keys(classPickEls)) { const p2 = $(classPickEls[k].panel); if (p2) p2.style.display = 'none'; }
  panel.style.display = willOpen ? 'block' : 'none';
};
window.pickClassRow = (which, cls, ev) => {
  if (ev) ev.stopPropagation();
  const set = classPickState[which];
  if (set.has(cls)) set.delete(cls); else set.add(cls);
  // Chỉ đổi vòng tròn ngay trên hàng vừa ấn, KHÔNG vẽ lại cả bảng và
  // chặn sự kiện nổi bọt — trước đây vẽ lại bảng làm hàng bị gỡ khỏi
  // trang giữa cú ấn, bộ xử lý ấn-ra-ngoài tưởng ấn ngoài nên tắt bảng
  // sau mỗi lớp (anh Sinh báo 06/12/2026: chọn xong, khi nào muốn mới
  // tắt). Bảng giờ chỉ tắt khi ấn lại nút chọn lớp hoặc ấn ra ngoài.
  const panel = $(classPickEls[which].panel);
  if (panel) for (const row of panel.querySelectorAll('.class-row')) {
    const lab = row.querySelector('span');
    if (lab && lab.textContent === cls) row.classList.toggle('sel', set.has(cls));
  }
  const btn = $(classPickEls[which].btn);
  if (btn) btn.textContent = set.size ? [...set].sort().join(', ') : '— Tất cả các lớp —';
  if (which === 'results') { updateExportLink(); loadSubs(); }
};
document.addEventListener('click', (e) => {
  if (e.target.closest && e.target.closest('.class-pick')) return;
  for (const k of Object.keys(classPickEls)) { const p2 = $(classPickEls[k].panel); if (p2) p2.style.display = 'none'; }
});
function subSelectedClasses() {
  return [...classPickState.results];
}
function updateExportLink() {
  const id = $('filterExam').value;
  const cls = subSelectedClasses().join(',');
  const qs = [];
  if (id) qs.push('examId=' + encodeURIComponent(id));
  if (cls) qs.push('class=' + encodeURIComponent(cls));
  $('exportBtn').href = '/api/admin/export.csv' + (qs.length ? '?' + qs.join('&') : '');
}
$('filterExam').addEventListener('change', () => { filterExamTouched = true; classPickState.results.clear(); updateExportLink(); loadSubs(); });

$('deleteOrphanSubsBtn').addEventListener('click', async (ev) => {
  const btn = ev.currentTarget;
  if (!btn.dataset.armed) {
    const info = await api('/api/admin/submissions/orphans');
    if (!info.total) { alert('Không còn bài nộp nào của đề đã xoá.'); return; }
    btn.dataset.armed = '1';
    btn.textContent = `Ấn nữa để xoá hẳn ${info.total} bài`;
    setTimeout(() => { delete btn.dataset.armed; btn.textContent = '🗑 Xoá bài nộp đề đã xoá'; }, 8000);
    return;
  }
  delete btn.dataset.armed;
  btn.disabled = true; btn.textContent = 'Đang xoá…';
  const r = await api('/api/admin/submissions/orphans', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  btn.disabled = false; btn.textContent = '🗑 Xoá bài nộp đề đã xoá';
  alert(`Đã xoá ${r.deleted} bài nộp của đề đã xoá.`);
});
$('deleteAllSubsBtn').addEventListener('click', async () => {
  const id = $('filterExam').value;
  const qs = id ? '?examId=' + encodeURIComponent(id) : '';
  const list = await api('/api/admin/submissions' + qs);
  if (!list.length) { alert('Chưa có bài nộp nào để xoá.'); return; }
  const scope = id ? `của đề đang chọn ở bộ lọc (${id})` : 'của TẤT CẢ các đề';
  if (!confirm(`Xoá toàn bộ ${list.length} bài nộp ${scope}?\nHành động này không khôi phục được.`)) return;
  const r = await api('/api/admin/submissions' + qs, { method: 'DELETE' });
  $('subDetail').innerHTML = '';
  renderExams();
  await loadSubs();
  alert(`Đã xoá ${r.deleted} bài nộp.`);
});

// Điểm tổng cuối của bài nộp = điểm trắc nghiệm (total) + điểm tự luận
// giáo viên chấm tay (essayScore). Bài của đề có Phần IV luôn mang trường
// essayScore (null = chưa chấm); bài của đề không có Phần IV thì không có
// trường này và điểm tổng cuối chính là total.
const finalOf = (s) => Math.round(((s.total || 0) + (typeof s.essayScore === 'number' ? s.essayScore : 0)) * 100) / 100;
const hasEssay = (s) => Object.prototype.hasOwnProperty.call(s, 'essayScore');

// Chống chồng lần tải: nhiều nguồn gọi loadSubs cùng lúc (mở tab, bộ
// lọc, tự làm mới định kỳ) — đang tải dở thì bỏ qua lần gọi mới.
async function loadSubs() {
  if (loadSubs._busy) return;
  loadSubs._busy = true;
  try { await loadSubsInner(); } finally { loadSubs._busy = false; }
}
async function loadSubsInner() {
  const id = $('filterExam').value;
  const all = await api('/api/admin/submissions' + (id ? '?examId=' + encodeURIComponent(id) : ''));
  // Lọc theo LỚP (anh Sinh yêu cầu 06/12/2026): danh sách lớp lấy từ
  // chính các bài nộp đang có (theo đề đang lọc); xuất CSV cũng lọc.
  const classes = [...new Set(all.map((s) => normClassKey(s.className)).filter(Boolean))].sort();
  renderClassPicker('results', classes);
  const selClasses = subSelectedClasses();
  const list = selClasses.length ? all.filter((s) => selClasses.includes(normClassKey(s.className))) : all;
  // Tổng số bài nộp đang hiển thị, đặt ở vị trí cũ của nút Xoá hết (nút
  // đã chuyển sang phải) — anh Sinh yêu cầu tối 05/12/2026.
  // Cờ ⚠️ nộp sớm (bạn chốt 12/12/2026): bài làm không quá 2/3 thời gian
  // quy định của đề thì gắn cờ cạnh tên và đếm riêng ở dòng tổng.
  const durByExam = {};
  (examsCache || []).forEach((x) => { durByExam[x.id] = x.durationMinutes; });
  const isEarly = (s) => typeof s.durationSec === 'number' && durByExam[s.examId] && s.durationSec <= (durByExam[s.examId] * 60 * 2) / 3;
  const earlyCount = list.filter(isEarly).length;
  // Cờ ⚠️ để yên bài (bạn chốt 13/12/2026): bài bị trang thi nhắc "để yên
  // bài làm 5 phút" từ 1 lần trở lên thì gắn cờ cạnh tên kèm số lần và
  // đếm riêng ở dòng tổng, giống cờ nộp sớm.
  const idleCount = list.filter((s) => (s.idleWarns ?? 0) > 0).length;
  const sc = $('subCount');
  if (sc) sc.textContent = 'Tổng số bài nộp: ' + list.length
    + (earlyCount ? ` • ⚠️ ${earlyCount} bài nộp sớm (làm không quá 2/3 thời gian)` : '')
    + (idleCount ? ` • ⚠️ ${idleCount} bài bị nhắc để yên bài` : '');
  // Thống kê nộp sớm theo lớp (bạn chốt 19/12/2026): chỉ tính học sinh
  // mà MỌI lần làm đề này đều nộp sớm (không quá 2/3 thời gian). Em nào
  // có dù chỉ một lần làm không nộp sớm, trước hay sau, đều không tính.
  // Bài nộp cũ không có thời gian làm thì không xác minh được, cũng loại.
  // Kết quả lưu theo lớp để cửa sổ điểm danh hiện ngay dưới danh sách
  // chưa vào thi của từng lớp.
  {
    const byStu = new Map();
    for (const s of list) {
      const k = s.examId + '|' + normNameKey(s.name) + '|' + normClassKey(s.className);
      if (!byStu.has(k)) byStu.set(k, { name: s.name, className: s.className, attempts: [] });
      byStu.get(k).attempts.push(s);
    }
    earlyByClass = {};
    for (const st of byStu.values()) {
      if (st.attempts.length && st.attempts.every((s) => isEarly(s))) {
        const cls = st.className || '(chưa rõ lớp)';
        (earlyByClass[cls] = earlyByClass[cls] || []).push({ name: st.name, attempts: st.attempts.length });
      }
    }
    for (const cls of Object.keys(earlyByClass)) earlyByClass[cls].sort((a, b) => a.name.localeCompare(b.name));
  }
  $('subList').innerHTML = list.length ? `
    <table><tr><th>Thời gian nộp</th><th>Đề</th><th>Họ tên</th><th>Lớp</th><th>Điểm</th><th>Rời tab thi</th><th></th></tr>
    ${list.map((s) => `<tr>
      <td>${new Date(s.submittedAt).toLocaleString('vi-VN')}${typeof s.durationSec === 'number' ? ` <span style="color:#64748b">(${Math.round(s.durationSec / 60)}')</span>` : ''}</td><td>${esc(s.examId)}</td>
      <td>${esc(s.name)}${isEarly(s) ? ' <span style="color:#b45309;font-weight:bold" title="Nộp sớm: làm không quá 2/3 thời gian quy định">⚠️ nộp sớm</span>' : ''}${(s.idleWarns ?? 0) > 0 ? ` <span style="color:#b45309;font-weight:bold" title="Bị nhắc để yên bài làm ${s.idleWarns} lần (mỗi lần 5 phút không thao tác)">⚠️ để yên bài ×${s.idleWarns}</span>` : ''}</td><td>${esc(s.className)}</td><td>${hasEssay(s) ? (typeof s.essayScore === 'number' ? `<b>${finalOf(s)}</b> <span class="muted">(TN ${s.total} + TL ${s.essayScore})</span>` : `<b>${s.total}</b> <span style="color:#b45309">(chưa chấm TL)</span>`) : `<b>${s.total}</b>`}${typeof s.durationSec === 'number' ? ` <span style="color:#64748b">(${Math.round(s.durationSec / 60)}')</span>` : ''}</td>
      <td>${(s.violations ?? 0) > 0 ? `<b style="color:#b91c1c">${s.violations} lần</b>` : '0'}</td>
      <td class="flex"><button class="btn secondary small" onclick="viewSub('${s.id}')">Xem</button>
      <button class="btn danger small" onclick="delSub('${s.id}')">Xoá</button></td></tr>`).join('')}
    </table>` : '<p>Chưa có bài nộp nào.</p>';
}
// TỰ làm mới danh sách bài nộp (anh Sinh chốt tối 05/12/2026: bài mới
// phải TỰ HIỆN, không ấn nút gì): tab Kết quả đang mở thì cứ 20 giây tự
// nạp lại một lần, và nạp lại ngay khi quay lại trang/trình duyệt. Đang
// xem chi tiết một bài (subModal mở) thì không nạp lại để khỏi giật.
setInterval(() => {
  const t = $('tabResults');
  if (!t || t.style.display === 'none' || document.hidden) return;
  const modal = $('subModal');
  if (modal && modal.style.display === 'block') return;
  loadSubs();
}, 20000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  const t = $('tabResults');
  if (t && t.style.display !== 'none') loadSubs();
});
window.addEventListener('focus', () => {
  const t = $('tabResults');
  if (t && t.style.display !== 'none') loadSubs();
});
window.viewSub = async (id) => {
  const d = await api('/api/admin/submissions/' + id);
  const s = d.submission;
  // Số lần học sinh này đã làm đề này (anh Sinh yêu cầu tối 05/12/2026):
  // em làm lại nhiều lần thì đạt điểm cao trong thời gian ngắn là chấp
  // nhận được, nên chi tiết bài nộp phải ghi rõ đây là lần thứ mấy.
  let attemptLine = '';
  try {
    const all = await api('/api/admin/submissions?examId=' + encodeURIComponent(s.examId));
    const mine = all
      .filter((x) => normNameKey(x.name) === normNameKey(s.name) && normClassKey(x.className) === normClassKey(s.className))
      .sort((a, b) => new Date(a.submittedAt) - new Date(b.submittedAt));
    if (mine.length) {
      const idx = mine.findIndex((x) => x.id === s.id);
      attemptLine = `Số lần làm đề này: ${mine.length} lần${mine.length > 1 && idx >= 0 ? ` (bài đang xem là lần thứ ${idx + 1})` : ''}`;
      // Tóm tắt từng lần làm ngay trong chi tiết (bạn chốt 19/12/2026):
      // khỏi quay ra danh sách tìm bài lần trước của cùng học sinh.
      if (mine.length > 1) {
        const hm2 = (iso) => { const t = new Date(iso); const p = (n) => String(n).padStart(2, '0'); return p(t.getHours()) + ':' + p(t.getMinutes()) + ' ' + p(t.getDate()) + '/' + p(t.getMonth() + 1); };
        attemptLine += '\n' + mine.map((x, i) =>
          `Lần ${i + 1}: nộp ${hm2(x.submittedAt)} • làm ${typeof x.durationSec === 'number' ? Math.round(x.durationSec / 60) + ' phút' : '—'} • ${x.total} điểm${x.id === s.id ? ' (đang xem)' : ''}`
        ).join('\n');
      }
    }
  } catch { /* không tải được danh sách thì bỏ qua dòng này */ }
  const txt = [
    `${s.name} — Lớp ${s.className} — Đề ${s.examId}`,
    `Nộp lúc: ${new Date(s.submittedAt).toLocaleString('vi-VN')}`,
    `Thời gian làm bài: ${typeof s.durationSec === 'number' ? Math.round(s.durationSec / 60) + ' phút' : '— (bài nộp trước khi có tính năng này)'}`,
    `Điểm: Phần I ${s.scorePart1} • Phần II ${s.scorePart2} • Phần III ${s.scorePart3} • Tổng ${s.total}`,
    ...(hasEssay(s) ? [`Điểm tự luận: ${typeof s.essayScore === 'number' ? s.essayScore : 'chưa chấm'} • Tổng điểm cuối: ${finalOf(s)}`] : []),
    `Số lần rời khỏi tab thi: ${s.violations ?? 0}`,
    ...(typeof s.idleWarns === 'number' ? [`Số lần bị nhắc để yên bài làm: ${s.idleWarns}${idleTimesText(s) ? ' (bị nhắc lúc ' + idleTimesText(s) + ')' : ''}`] : []),
    ...(attemptLine ? [attemptLine] : []),
  ].join('\n');
  // Đáp án học sinh đã làm: dãy chữ cái trần kiểu cũ bị anh Sinh chê
  // "hơi vô nghĩa" (tối 05/12/2026) vì phải tự đối chiếu với đáp án đúng
  // ở dòng khác. Nay hiện từng câu kèm đúng/sai: đúng thì ✓ nền xanh,
  // sai hoặc bỏ trống thì ✗ nền đỏ kèm đáp án đúng ngay bên cạnh. Đúng/sai
  // lấy từ detail do máy chủ chấm lại (d.detail) cho khớp điểm đã lưu.
  let ansHtml = '';
  const ck = d.correctAnswers, det = d.detail;
  if (ck && det) {
    // Ấn vào từng câu/ý để viết nhận xét riêng cho học sinh (bạn chốt
    // 15/12/2026); câu đã có nhận xét hiện dấu 💬. Học sinh xem lại bài
    // thấy nhận xét ngay dưới câu đó.
    const tcs = (s.teacherComments && typeof s.teacherComments === 'object') ? s.teacherComments : {};
    const chip = (label, given, ok, right, key, partLabel) => {
      const has = !!tcs[key];
      const inner = ok ? `${label}: ${esc(given)} ✓` : `${label}: ${esc(given)} ✗ (đúng: ${esc(right)})`;
      return `<span class="ans-chip ${ok ? 'ok' : 'bad'}" style="cursor:pointer" title="Ấn để viết nhận xét cho học sinh ở câu này" onclick="openComment('${s.id}','${key}','${partLabel} câu ${label}')">${inner}${has ? ' 💬' : ''}</span>`;
    };
    const p1 = (s.answers.part1 || []).map((a, i) => chip(String(i + 1), a || '—', det.part1[i] === true, ck.part1[i], 'p1-' + i, 'Phần I'));
    const p2 = (s.answers.part2 || []).map((q, i) => (q || []).map((v, j) => {
      const given = (v === null || v === undefined || v === '') ? '—' : (v === true ? 'Đ' : v === false ? 'S' : String(v));
      const right = ((ck.part2[i] || [])[j]) || '—';
      const ok = det.part2[i] && det.part2[i].items[j] === true;
      return chip(`${i + 1}${'abcd'[j] || ''}`, given, ok, right, `p2-${i}-${j}`, 'Phần II');
    }).join('')).join('');
    const p3 = (s.answers.part3 || []).map((a, i) => chip(String(i + 1), (a === '' || a === null || a === undefined) ? '—' : a, det.part3[i] === true, ck.part3[i], 'p3-' + i, 'Phần III'));
    ansHtml = '<h4>Đáp án học sinh đã làm</h4>'
      + '<p class="muted" style="margin:2px 0 6px">Ấn vào từng câu để viết nhận xét cho học sinh; câu đã có nhận xét hiện dấu 💬.</p>'
      + (p1.length ? `<p style="margin:4px 0"><b>Phần I:</b> ${p1.join(' ')}</p>` : '')
      + (p2 ? `<p style="margin:4px 0"><b>Phần II:</b> ${p2}</p>` : '')
      + (p3.length ? `<p style="margin:4px 0"><b>Phần III:</b> ${p3.join(' ')}</p>` : '');
  }
  // Phần IV tự luận: hiện bài làm (chữ + ảnh chụp) và form chấm điểm tay.
  // Chi tiết lấy từ endpoint bài nộp đơn lẻ nên có đủ ảnh đầy đủ (danh sách
  // bài nộp chỉ kèm số ảnh cho nhẹ).
  let essayHtml = '';
  const p4 = (d.exam && Array.isArray(d.exam.part4)) ? d.exam.part4 : [];
  if (p4.length) {
    const a4 = (s.answers && Array.isArray(s.answers.part4)) ? s.answers.part4 : [];
    essayHtml = '<h4>Phần IV — Tự luận</h4>' + p4.map((q, i) => {
      const e = a4[i] || {};
      const hasCmt = !!(s.teacherComments && s.teacherComments['p4-' + i]);
      return `<div style="margin-bottom:14px"><div><b>Câu ${i + 1}.</b> ${esc(q.question)}</div>`
        + `<div style="white-space:pre-wrap;margin:6px 0">${e.text ? esc(e.text) : '<span class="muted">(học sinh không gõ bài làm)</span>'}</div>`
        + (Array.isArray(e.images) ? e.images.map((src) => `<img class="essay-full" src="${src}" alt="Ảnh bài làm">`).join('') : '')
        + `<div style="margin-top:4px"><button class="btn secondary small" onclick="openComment('${s.id}','p4-${i}','Phần IV câu ${i + 1}')">${hasCmt ? '💬 Sửa nhận xét' : '💬 Viết nhận xét cho học sinh'}</button></div>`
        + '</div>';
    }).join('')
      + (s.aiGrade ? `<div style="border:1px solid #c4b5fd;background:#f5f3ff;border-radius:8px;padding:10px 12px;margin:10px 0">
          <b>🤖 AI đã chấm tự động: ${s.aiGrade.totalScore} điểm</b> <span class="muted">(${esc(s.aiGrade.model || '')}${s.aiGrade.at ? ', ' + new Date(s.aiGrade.at).toLocaleString('vi-VN') : ''})</span>
          ${s.aiGrade.questions.map((q) => `<div style="margin-top:6px">Câu ${q.num}: <b>${q.score}/${q.maxScore}</b> — ${esc(q.comment)}</div>`).join('')}
          ${s.aiGrade.comment ? `<div style="margin-top:6px"><i>${esc(s.aiGrade.comment)}</i></div>` : ''}
          <div class="muted" style="margin-top:6px">Bạn sửa điểm ở ô phía dưới nếu thấy chưa đúng.</div>
        </div>` : '')
      + `<div class="flex" style="align-items:flex-end;gap:8px;flex-wrap:wrap">
          <div><label for="essayScoreInput">Điểm tự luận (Phần IV)</label>
          <input type="number" id="essayScoreInput" min="0" max="10" step="0.25" value="${typeof s.essayScore === 'number' ? s.essayScore : ''}" placeholder="Chưa chấm" style="max-width:170px"></div>
          <button class="btn small" onclick="gradeEssay('${s.id}')">Lưu điểm tự luận</button>
          ${typeof s.essayScore === 'number' ? `<button class="btn secondary small" onclick="clearEssay('${s.id}')">Xoá điểm</button>` : ''}
        </div>
        <p class="muted">${typeof s.essayScore === 'number' ? `Đã chấm${s.essayGradedBy ? ' bởi ' + esc(s.essayGradedBy) : ''}${s.essayGradedAt ? ' lúc ' + new Date(s.essayGradedAt).toLocaleString('vi-VN') : ''} — tổng điểm cuối: <b>${finalOf(s)}</b>` : 'Chưa chấm tự luận — tổng điểm hiện tại chưa gồm Phần IV.'}</p>`
      + (aiStatus.configured ? `<div style="margin-top:10px">
          <button class="btn ai-btn small" id="aiGradeBtn" onclick="runAiGrade('${s.id}')">🤖 Chấm bằng AI (gợi ý)</button>
          <span class="muted">AI đọc bài làm (chữ và ảnh chụp) rồi đề xuất điểm kèm nhận xét — bạn kiểm tra, chỉnh lại nếu cần rồi mới bấm “Lưu điểm tự luận”.</span>
          <div id="aiGradeResult" style="margin-top:8px"></div>
        </div>` : '');
  }
  // Hai thông tin anh Sinh chọn thêm tối 05/12/2026 cho chi tiết bài nộp:
  // (ý 5) dòng cảnh báo bất thường ngay đầu chi tiết — làm bài quá nhanh
  // mà điểm cao, hoặc rời tab từ 2 lần (mức tự nộp bài); (ý 2) vị trí của
  // bài này so với cả đề — thứ hạng theo điểm và điểm trung bình của đề,
  // lấy từ cùng dữ liệu analytics của tab Thống kê (mỗi em tính bài tốt
  // nhất). Lỗi lấy analytics thì bỏ qua lặng lẽ, chi tiết vẫn hiện đủ.
  const warnFlags = [];
  const durMin = d.exam && d.exam.durationMinutes;
  if (durMin && typeof s.durationSec === 'number' && s.durationSec < durMin * 60 * 0.4 && finalOf(s) >= 8) {
    warnFlags.push(`làm bài rất nhanh — chỉ ${Math.round(s.durationSec / 60)} phút trong ${durMin} phút quy định mà đạt ${finalOf(s)} điểm`);
  } else if (durMin && typeof s.durationSec === 'number' && s.durationSec <= (durMin * 60 * 2) / 3) {
    warnFlags.push(`nộp sớm — chỉ làm ${Math.round(s.durationSec / 60)} phút trong ${durMin} phút quy định (không quá 2/3 thời gian)`);
  }
  if ((s.violations ?? 0) >= 2) warnFlags.push(`rời khỏi tab thi ${s.violations} lần`);
  if ((s.idleWarns ?? 0) > 0) warnFlags.push(`bị nhắc để yên bài làm ${s.idleWarns} lần${idleTimesText(s) ? ' — bị nhắc lúc ' + idleTimesText(s) : ' (mỗi lần 5 phút không thao tác gì)'}`);
  const warnHtml = warnFlags.length
    ? `<div style="border:1px solid #f59e0b;background:#fffbeb;border-radius:8px;padding:8px 12px;margin:0 0 10px"><b>⚠ Cần lưu ý:</b> ${esc(warnFlags.join(' • '))}.</div>`
    : '';
  let standHtml = '';
  try {
    const an = await loadAnalytics(s.examId);
    if (an && an.count) {
      const my = finalOf(s);
      const rank = 1 + an.students.filter((x) => x.score > my).length;
      standHtml = `<p class="muted" style="margin:2px 0 8px">So với cả đề: bài này đứng thứ <b>${rank}/${an.count}</b> học sinh • Điểm trung bình của đề là <b>${an.avg}</b>.</p>`;
    }
  } catch { /* bỏ qua */ }
  // Hiện chi tiết dạng cửa sổ bật ngay giữa màn hình (nhất là trên điện
  // thoại): bấm Xem là thấy ngay, bấm Đóng là quay lại đúng vị trí cũ
  // trong danh sách, khỏi cuộn lên xuống.
  // Nhận xét cả bài (bạn chốt 19/12/2026): ô viết ngay trong chi tiết,
  // học sinh vào trang Đề của em thấy báo giáo viên đã nhận xét, ấn xem
  // lại bài là đọc được ngay đầu trang, kể cả khi đáp án chưa mở.
  const overallHtml = `<div style="border:1px solid #f59e0b;background:#fffbeb;border-radius:10px;padding:10px 12px;margin:10px 0">
    <b>💬 Nhận xét cả bài cho học sinh</b>
    <div class="muted" style="font-size:.9em;margin:2px 0 6px">Học sinh vào trang Đề của em sẽ thấy báo giáo viên đã nhận xét, ấn xem lại bài là đọc được. Để trống rồi lưu là xoá nhận xét.</div>
    <textarea id="overallCmt" rows="2" style="width:100%" placeholder="Ví dụ: Điểm hơi thấp. Làm lại đi em.">${esc((s.teacherComments && s.teacherComments.overall) || '')}</textarea>
    <button class="btn small" style="margin-top:6px" onclick="saveOverallComment('${s.id}')">Gửi nhận xét</button>
    <span id="overallCmtMsg" class="muted"></span>
  </div>`;
  $('subModalBody').innerHTML = `<h4 style="margin-top:0">Chi tiết bài nộp</h4>` + warnHtml + `<pre class="detail">${esc(txt)}</pre>` + standHtml + overallHtml + ansHtml + essayHtml;
  $('subModal').style.display = 'block';
};
window.closeSubModal = () => { $('subModal').style.display = 'none'; };
window.saveOverallComment = async (id) => {
  const text = $('overallCmt').value.trim();
  try {
    await api('/api/admin/submissions/' + id + '/comment', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'overall', text }),
    });
    $('overallCmtMsg').textContent = text ? 'Đã gửi nhận xét cho học sinh.' : 'Đã xoá nhận xét.';
  } catch (e) { alert('Gửi nhận xét thất bại: ' + e.message); }
};
$('subModalClose').addEventListener('click', window.closeSubModal);
$('subModal').addEventListener('click', (e) => { if (e.target === $('subModal')) window.closeSubModal(); });
window.gradeEssay = async (id) => {
  const v = $('essayScoreInput').value.trim();
  if (v === '') { alert('Thầy/cô hãy nhập điểm tự luận (từ 0 đến 10).'); return; }
  try {
    await api('/api/admin/submissions/' + id + '/essay-score', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ essayScore: v }) });
    await loadSubs();
    viewSub(id);
  } catch (e) { alert('Lưu điểm tự luận thất bại: ' + e.message); }
};
// AI chấm tự luận: chỉ lấy điểm ĐỀ XUẤT + nhận xét về hiển thị, không tự
// lưu — giáo viên ưng thì bấm "Dùng điểm này" (điền vào ô điểm) rồi bấm
// Lưu điểm như chấm tay.
window.runAiGrade = async (id) => {
  const btn = $('aiGradeBtn');
  const box = $('aiGradeResult');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ AI đang chấm…'; }
  if (box) box.innerHTML = '';
  try {
    const res = await api('/api/admin/submissions/' + id + '/ai-grade', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const g = res.suggested;
    if (box) box.innerHTML = `<div style="border:1px solid #c4b5fd;background:#f5f3ff;border-radius:8px;padding:10px 12px">
      <b>🤖 AI đề xuất: ${g.totalScore} điểm</b> <span class="muted">(model ${esc(res.model || '')})</span>
      ${g.questions.map((q) => `<div style="margin-top:6px">Câu ${q.num}: <b>${q.score}/${q.maxScore}</b> — ${esc(q.comment)}</div>`).join('')}
      ${g.comment ? `<div style="margin-top:6px"><i>${esc(g.comment)}</i></div>` : ''}
      <div style="margin-top:8px"><button class="btn small" onclick="useAiGrade(${g.totalScore})">Dùng điểm này</button> <span class="muted">Điểm sẽ được điền vào ô điểm phía trên — bạn kiểm tra rồi bấm “Lưu điểm tự luận” để chốt.</span></div>
    </div>`;
  } catch (e) {
    if (box) box.innerHTML = `<p class="err">Chấm bằng AI thất bại: ${esc(e.message)}</p>`;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🤖 Chấm bằng AI (gợi ý)'; }
  }
};
window.useAiGrade = (score) => {
  const inp = $('essayScoreInput');
  if (inp) { inp.value = score; inp.focus(); }
};
window.clearEssay = async (id) => {
  if (!confirm('Xoá điểm tự luận đã chấm của bài nộp này?')) return;
  try {
    await api('/api/admin/submissions/' + id + '/essay-score', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ essayScore: null }) });
    await loadSubs();
    viewSub(id);
  } catch (e) { alert('Xoá điểm tự luận thất bại: ' + e.message); }
};
window.delSub = async (id) => {
  if (!confirm('Xoá bài nộp này?')) return;
  await api('/api/admin/submissions/' + id, { method: 'DELETE' });
  $('subDetail').innerHTML = '';
  loadSubs();
};

// ---------- Đối chiếu 2 đề (điểm danh) ----------
// Ghép học sinh giữa 2 đề theo họ tên + lớp đã chuẩn hoá: họ tên bỏ dấu
// tiếng Việt, chữ thường, gộp khoảng trắng (học sinh gõ tên không thống
// nhất hoa/thường và dấu giữa các lần nộp); lớp viết hoa, bỏ khoảng trắng
// (12a3 / 12 A3 -> 12A3). Mỗi học sinh nộp nhiều lần chỉ tính 1 người,
// điểm lấy lần cao nhất, tên hiển thị lấy theo lần nộp mới nhất.
function normNameKey(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim();
}
function normClassKey(s) { return String(s || '').toUpperCase().replace(/\s+/g, ''); }

function renderCompare() {
  const a = $('cmpExamA'), b = $('cmpExamB');
  if (!a || !b) return;
  const curA = a.value, curB = b.value;
  const opts = examsNewestFirst().map((e) => `<option value="${e.id}">${esc(e.title)} (${e.id})</option>`).join('');
  a.innerHTML = opts;
  b.innerHTML = opts;
  const ids = examsNewestFirst().map((e) => e.id);
  a.value = ids.includes(curA) ? curA : (ids[0] || '');
  b.value = ids.includes(curB) ? curB : (ids[1] || ids[0] || '');
  // Ba thẻ thống kê mới (phổ điểm / phân tích câu / xếp hạng) dùng chung
  // danh sách đề này.
  for (const sid of ['distExam', 'anaExam', 'rankExam']) {
    const sel = $(sid);
    if (!sel) continue;
    const cur = sel.value;
    sel.innerHTML = opts;
    sel.value = ids.includes(cur) ? cur : (ids[0] || '');
  }
}

let cmpSubs = { a: [], b: [] };
async function cmpRefreshClasses() {
  const aId = $('cmpExamA').value, bId = $('cmpExamB').value;
  if (!aId || !bId) return;
  const [subsA, subsB] = await Promise.all([
    api('/api/admin/submissions?examId=' + encodeURIComponent(aId)),
    api('/api/admin/submissions?examId=' + encodeURIComponent(bId)),
  ]);
  cmpSubs = { a: subsA, b: subsB };
  const classes = [...new Set([...subsA, ...subsB].map((s) => normClassKey(s.className)).filter(Boolean))].sort();
  const cur = $('cmpClass').value;
  $('cmpClass').innerHTML = '<option value="">— Tất cả các lớp —</option>' + classes.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  if (classes.includes(cur)) $('cmpClass').value = cur;
}
$('cmpExamA').addEventListener('change', () => cmpRefreshClasses().catch(() => {}));
$('cmpExamB').addEventListener('change', () => cmpRefreshClasses().catch(() => {}));

function bestByStudent(subs) {
  const map = new Map();
  for (const s of subs) {
    const key = normNameKey(s.name) + '|' + normClassKey(s.className);
    let e = map.get(key);
    if (!e) { e = { key, name: s.name, className: s.className, best: finalOf(s), count: 0, latestAt: 0 }; map.set(key, e); }
    e.count += 1;
    if (finalOf(s) > e.best) e.best = finalOf(s);
    const t = new Date(s.submittedAt).getTime() || 0;
    if (t >= e.latestAt) { e.latestAt = t; e.name = s.name; e.className = s.className; }
  }
  return map;
}

let cmpLists = {};
window.cmpCopy = (which) => {
  const names = cmpLists[which] || [];
  if (!names.length) { alert('Danh sách trống.'); return; }
  const text = names.map((n, i) => `${i + 1}. ${n}`).join('\n');
  const done = () => alert(`Đã chép ${names.length} học sinh.`);
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  else fallbackCopy(text, done);
};
function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); done(); } catch { alert('Không chép tự động được, anh bôi đen danh sách để chép tay.'); }
  ta.remove();
}

$('cmpBtn').addEventListener('click', async () => {
  const aId = $('cmpExamA').value, bId = $('cmpExamB').value;
  if (!aId || !bId) { alert('Chưa có đủ đề để đối chiếu.'); return; }
  if (aId === bId) { alert('Chọn 2 đề khác nhau để đối chiếu.'); return; }
  const titleOf = (id) => { const e = examsCache.find((x) => x.id === id); return e ? e.title : id; };
  try {
    await cmpRefreshClasses();
    const cls = $('cmpClass').value;
    const inClass = (e) => !cls || normClassKey(e.className) === cls;
    const mapA = bestByStudent(cmpSubs.a), mapB = bestByStudent(cmpSubs.b);
    const both = [], onlyA = [], onlyB = [];
    for (const e of mapA.values()) {
      if (!inClass(e)) continue;
      const bb = mapB.get(e.key);
      if (bb) both.push({ name: e.name, className: e.className, a: e, b: bb });
      else onlyA.push(e);
    }
    for (const e of mapB.values()) if (inClass(e) && !mapA.has(e.key)) onlyB.push(e);
    const byCN = (x, y) => normClassKey(x.className).localeCompare(normClassKey(y.className)) || normNameKey(x.name).localeCompare(normNameKey(y.name));
    both.sort(byCN); onlyA.sort(byCN); onlyB.sort(byCN);

    // Danh sách lớp dán thêm: bạn có tên trong danh sách mà chưa làm cả 2 đề
    let rosterMissing = null;
    const rosterText = $('cmpRoster').value.trim();
    if (rosterText) {
      if (!cls) {
        $('cmpResult').innerHTML = '<p class="err">Anh đã dán danh sách lớp — chọn đúng 1 lớp ở ô Lớp phía trên rồi bấm Đối chiếu lại giúp em.</p>';
        return;
      }
      const doneKeys = new Set([...mapA.keys(), ...mapB.keys()]);
      const seen = new Set();
      rosterMissing = [];
      for (const line of rosterText.split(/\r?\n/)) {
        const n = line.trim();
        if (!n) continue;
        const k = normNameKey(n) + '|' + cls;
        if (seen.has(k)) continue;
        seen.add(k);
        if (!doneKeys.has(k)) rosterMissing.push({ name: n, className: cls });
      }
      rosterMissing.sort(byCN);
    }

    cmpLists = {
      onlyA: onlyA.map((e) => `${e.name} — ${e.className}`),
      roster: rosterMissing ? rosterMissing.map((e) => `${e.name} — ${e.className}`) : [],
    };
    const rows = (list, cols) => list.map((e, i) => `<tr><td>${i + 1}</td><td>${esc(e.name)}</td><td>${esc(e.className)}</td>${cols(e)}</tr>`).join('');
    $('cmpResult').innerHTML = `
      <p style="margin-top:12px">Đối chiếu <b>${esc(titleOf(aId))}</b> → <b>${esc(titleOf(bId))}</b>${cls ? ` • Lớp <b>${esc(cls)}</b>` : ' • Tất cả các lớp'}:</p>
      <h4>✅ Đã làm cả 2 đề (${both.length})</h4>
      ${both.length ? `<table><tr><th>#</th><th>Họ tên</th><th>Lớp</th><th>Điểm đề trước</th><th>Điểm đề sau</th></tr>${rows(both, (e) => `<td><b>${e.a.best}</b>${e.a.count > 1 ? ` (${e.a.count} lần)` : ''}</td><td><b>${e.b.best}</b>${e.b.count > 1 ? ` (${e.b.count} lần)` : ''}</td>`)}</table>` : '<p class="muted">Chưa có học sinh nào làm cả 2 đề.</p>'}
      <h4>🟡 Đã làm đề trước, chưa làm đề sau (${onlyA.length}) <button class="btn secondary small" onclick="cmpCopy('onlyA')">📋 Chép danh sách</button></h4>
      ${onlyA.length ? `<table><tr><th>#</th><th>Họ tên</th><th>Lớp</th><th>Điểm đề trước</th></tr>${rows(onlyA, (e) => `<td><b>${e.best}</b>${e.count > 1 ? ` (${e.count} lần)` : ''}</td>`)}</table>` : '<p class="muted">Không có — ai làm đề trước cũng đã làm đề sau.</p>'}
      <h4>🔵 Chỉ làm đề sau (${onlyB.length})</h4>
      ${onlyB.length ? `<table><tr><th>#</th><th>Họ tên</th><th>Lớp</th><th>Điểm đề sau</th></tr>${rows(onlyB, (e) => `<td><b>${e.best}</b>${e.count > 1 ? ` (${e.count} lần)` : ''}</td>`)}</table>` : '<p class="muted">Không có.</p>'}
      ${rosterMissing !== null ? `<h4>❌ Có trong danh sách lớp ${esc(cls)}, chưa làm cả 2 đề (${rosterMissing.length}) <button class="btn secondary small" onclick="cmpCopy('roster')">📋 Chép danh sách</button></h4>
      ${rosterMissing.length ? `<table><tr><th>#</th><th>Họ tên</th><th>Lớp</th></tr>${rows(rosterMissing, () => '')}</table>` : '<p class="muted">Cả lớp đã làm ít nhất 1 đề.</p>'}` : ''}`;
  } catch (e) { alert(e.message); }
});

// ---------- Báo cáo chuyên cần & tiến bộ ----------
// === REPORT-CORE-BEGIN ===
// Tổng hợp chuyên cần & tiến bộ của từng học sinh qua nhiều đề.
// exams: [{id, title, durationMinutes}] theo thứ tự thời gian (đề trước
// đến trước). subsByExam: { examId: [bài nộp...] }. roster: [{name,
// className}] — học sinh trong danh sách lớp chưa làm đề nào vẫn hiện.
// Điểm dùng cho báo cáo là điểm cuối (trắc nghiệm + tự luận nếu đã chấm).
// Xu hướng tiến bộ tính bằng (điểm cao nhất của học sinh − điểm trung
// bình lớp trong cùng đề) ở đề đầu so với đề cuối đã làm, để tránh lệch
// do các đề khó dễ khác nhau. Các nhãn kèm lý do cụ thể, chỉ là tín
// hiệu gợi ý cho giáo viên xem xét — không phải kết luận về học sinh.
function buildStudentReport(exams, subsByExam, roster) {
  const r2 = (v) => Math.round(v * 100) / 100;
  const fin = (s) => r2((s.total || 0) + (typeof s.essayScore === 'number' ? s.essayScore : 0));
  const perExam = exams.map((exam) => {
    const subs = Array.isArray(subsByExam[exam.id]) ? subsByExam[exam.id] : [];
    const byStudent = new Map();
    for (const s of subs) {
      const key = normNameKey(s.name) + '|' + normClassKey(s.className);
      let e = byStudent.get(key);
      if (!e) { e = { key, name: s.name, className: s.className, latestAt: 0, list: [] }; byStudent.set(key, e); }
      e.list.push(s);
      const t = new Date(s.submittedAt).getTime() || 0;
      if (t >= e.latestAt) { e.latestAt = t; e.name = s.name; e.className = s.className; }
    }
    const stats = new Map();
    const durLimit = (exam.durationMinutes || 0) * 60;
    for (const [key, e] of byStudent) {
      const sorted = [...e.list].sort((a, b) => (new Date(a.submittedAt).getTime() || 0) - (new Date(b.submittedAt).getTime() || 0));
      const first = fin(sorted[0]);
      let best = -Infinity, bestSub = null;
      for (const s of sorted) { const f = fin(s); if (f > best) { best = f; bestSub = s; } }
      let viol = 0, fastHigh = false, fastLow = false;
      const ratios = [];
      for (const s of e.list) {
        viol += s.violations || 0;
        if (typeof s.durationSec === 'number' && durLimit > 0) {
          const r = s.durationSec / durLimit;
          ratios.push(r);
          if (r < 0.4 && fin(s) >= 8) fastHigh = true;
          if ((r < 0.2 || s.durationSec < 120) && fin(s) <= 2) fastLow = true;
        }
      }
      stats.set(key, {
        attempts: e.list.length, first, best,
        parts: bestSub ? { p1: bestSub.scorePart1, p2: bestSub.scorePart2, p3: bestSub.scorePart3 } : {},
        violations: viol,
        avgRatio: ratios.length ? ratios.reduce((a, b) => a + b, 0) / ratios.length : null,
        fastHigh, fastLow,
      });
    }
    const acc = new Map();
    for (const [key, st] of stats) {
      const cn = normClassKey(byStudent.get(key).className);
      if (!acc.has(cn)) acc.set(cn, []);
      acc.get(cn).push(st.best);
    }
    const meanByClass = new Map();
    for (const [cn, arr] of acc) meanByClass.set(cn, arr.reduce((a, b) => a + b, 0) / arr.length);
    return { exam, byStudent, stats, meanByClass };
  });

  const students = new Map();
  const getRow = (key, name, className) => {
    let r = students.get(key);
    if (!r) {
      r = { key, name, className, taken: 0, totalAttempts: 0, bestSum: 0, violations: 0, ratios: [], rels: [], fastHighTitles: [], fastLowCount: 0, retakeImprove: false, detail: [], latestAt: 0 };
      students.set(key, r);
    }
    return r;
  };
  for (const pe of perExam) {
    for (const [key, e] of pe.byStudent) {
      const st = pe.stats.get(key);
      const r = getRow(key, e.name, e.className);
      if (e.latestAt >= r.latestAt) { r.latestAt = e.latestAt; r.name = e.name; r.className = e.className; }
      r.taken += 1;
      r.totalAttempts += st.attempts;
      r.bestSum += st.best;
      r.violations += st.violations;
      if (st.avgRatio !== null) r.ratios.push(st.avgRatio);
      if (st.fastHigh) r.fastHighTitles.push(pe.exam.title);
      if (st.fastLow) r.fastLowCount += 1;
      if (st.attempts >= 2 && st.best > st.first) r.retakeImprove = true;
      const mean = pe.meanByClass.get(normClassKey(e.className));
      r.rels.push(typeof mean === 'number' ? r2(st.best - mean) : null);
      r.detail.push({ title: pe.exam.title, attempts: st.attempts, first: st.first, best: st.best, avgRatio: st.avgRatio, violations: st.violations, parts: st.parts });
    }
  }
  for (const item of roster || []) {
    const key = normNameKey(item.name) + '|' + normClassKey(item.className);
    if (!students.has(key)) {
      const r = getRow(key, item.name, item.className);
      r.fromRoster = true;
    }
  }

  const rows = [];
  for (const r of students.values()) {
    const rels = r.rels.filter((v) => typeof v === 'number');
    const relFirst = rels.length ? rels[0] : null;
    const relLast = rels.length ? rels[rels.length - 1] : null;
    const trend = rels.length >= 2 ? r2(relLast - relFirst) : null;
    const avgBest = r.taken ? r2(r.bestSum / r.taken) : null;
    const durAvg = r.ratios.length ? r.ratios.reduce((a, b) => a + b, 0) / r.ratios.length : null;
    const labels = [];
    if (r.taken === 0) {
      labels.push({ t: '❌ Chưa làm đề nào', reason: 'có trong danh sách lớp nhưng chưa nộp bài ở đề nào trong báo cáo' });
    } else {
      const warnReasons = [];
      if (r.fastHighTitles.length) warnReasons.push('làm rất nhanh (dưới 40% thời gian) mà điểm cao ở: ' + r.fastHighTitles.join(', '));
      if (r.violations >= 3) warnReasons.push('rời tab tổng cộng ' + r.violations + ' lần');
      if (warnReasons.length) labels.push({ t: '⚠️ Dấu hiệu bất thường', reason: warnReasons.join('; ') });
      if (r.fastLowCount >= 1 && avgBest !== null && avgBest < 6) labels.push({ t: '🐢 Làm cho có', reason: 'có bài làm rất nhanh mà điểm rất thấp (dưới 2 điểm)' });
      if ((relLast !== null && relLast <= -1.5) || (trend !== null && trend <= -1)) labels.push({ t: '📉 Cần hỗ trợ', reason: 'điểm đang dưới mặt bằng lớp hoặc đi xuống qua các đề' });
      if (r.taken === exams.length && trend !== null && trend >= 0.5) labels.push({ t: '🌟 Chuyên cần & tiến bộ', reason: 'làm đủ mọi đề và điểm so với mặt bằng lớp tăng rõ' });
      if (r.retakeImprove && r.taken && r.totalAttempts / r.taken >= 1.5) labels.push({ t: '🔁 Ôn tập tích cực', reason: 'làm lại nhiều lần và điểm có tăng so với lần đầu' });
    }
    rows.push({
      key: r.key, name: r.name, className: r.className, taken: r.taken, totalExams: exams.length,
      totalAttempts: r.totalAttempts, avgBest, relFirst, relLast, trend, durAvg,
      violations: r.violations, labels: labels.slice(0, 2), detail: r.detail,
      attention: labels.some((l) => l.t.startsWith('⚠️') || l.t.startsWith('🐢')),
    });
  }
  return { rows, examCount: exams.length };
}
// === REPORT-CORE-END ===

// Mặc định chỉ tích sẵn ĐỀ MỚI NHẤT trong báo cáo chuyên cần (anh Sinh
// yêu cầu 06/12/2026 — trước đây tích sẵn tất cả các đề). Giáo viên đã
// tự tay tích/bỏ tích thì giữ nguyên lựa chọn đó (repExamsTouched).
window.repExamsTouched = false;
function renderReportExams() {
  const box = $('repExams');
  if (!box) return;
  const prev = new Set([...box.querySelectorAll('input[type=checkbox]:checked')].map((i) => i.value));
  box.innerHTML = examsNewestFirst().map((e, i) => {
    const on = window.repExamsTouched ? prev.has(e.id) : i === 0;
    return `<label style="font-weight:normal"><input type="checkbox" value="${e.id}" ${on ? 'checked' : ''} onchange="window.repExamsTouched=true;repRefreshClasses().catch(()=>{})"> ${esc(e.title)}</label>`;
  }).join('');
}
function repSelectedExams() {
  const ids = [...document.querySelectorAll('#repExams input[type=checkbox]:checked')].map((i) => i.value);
  return examsCache.filter((e) => ids.includes(e.id));
}
let repSubsCache = {};
async function repFetchSubs(exams) {
  for (const e of exams) {
    if (!repSubsCache[e.id]) repSubsCache[e.id] = await api('/api/admin/submissions?examId=' + encodeURIComponent(e.id));
  }
}
async function repRefreshClasses() {
  const exams = repSelectedExams();
  if (!exams.length) return;
  await repFetchSubs(exams);
  const classes = [...new Set(exams.flatMap((e) => (repSubsCache[e.id] || []).map((s) => normClassKey(s.className))).filter(Boolean))].sort();
  renderClassPicker('report', classes);
}
// Các lớp đang chọn trong báo cáo chuyên cần (danh sách chọn nhiều
// lớp dùng chung). Chưa chọn lớp nào = tất cả các lớp.
function repSelectedClasses() {
  return [...classPickState.report];
}

let repLastRows = [];
window.repToggle = (i) => {
  const tr = document.getElementById('repDetail' + i);
  if (tr) tr.style.display = tr.style.display === 'none' ? '' : 'none';
};
// Ô nhận xét của báo cáo chuyên cần (anh Sinh yêu cầu 05/12/2026):
// cột Nhận xét trong bảng chỉ còn một biểu tượng nhỏ — ✓ xanh khi bạn đó
// ổn, ⚠ vàng khi có dấu hiệu bất thường / làm cho có / chưa làm đề nào —
// để hàng không bị kéo dài tuột trên điện thoại. Ấn vào biểu tượng thì ô
// nhận xét đầy đủ TRƯỢT TỪ BÊN TRÁI vào và dừng NGAY CHỖ VỪA ẤN (cạnh
// biểu tượng đó): bản đầu để ô ở góc phải trên cùng, điện thoại của anh
// phải zoom nhỏ mới thấy và nó nằm tít trên cùng, xa chỗ đang xem — anh
// yêu cầu sửa lại như thế này. Ấn vùng trống xung quanh, vuốt trái trên
// ô hoặc nút Đóng để đóng.
window.repNote = (i, btn) => {
  const r = repLastRows[i];
  if (!r) return;
  $('repDrawerTitle').textContent = `${r.name} — ${r.className}`;
  $('repDrawerBody').innerHTML = r.labels.length
    ? r.labels.map((l) => `<div class="rep-note-item"><b>${esc(l.t)}</b><br><span class="muted">${esc(l.reason)}</span></div>`).join('')
    : '<p class="muted">Không có nhận xét nào — bạn này ổn.</p>';
  const d = $('repDrawer');
  const rect = btn && btn.getBoundingClientRect ? btn.getBoundingClientRect() : { left: 8, top: 8, bottom: 40 };
  const w = Math.min(window.innerWidth * 0.75, 430);
  d.style.width = w + 'px';
  d.style.left = Math.max(4, Math.min(rect.left - 4, window.innerWidth - w - 4)) + 'px';
  // Đo chiều cao thật (ô ôm theo nội dung) rồi chọn đặt ô ngay dưới biểu
  // tượng vừa ấn; nếu sát đáy màn hình thì đặt ngay phía trên cho khỏi tràn.
  d.style.top = '0px';
  const h = d.offsetHeight;
  let top = rect.bottom + 6;
  if (top + h > window.innerHeight - 4) top = Math.max(4, rect.top - h - 6);
  d.style.top = top + 'px';
  document.body.classList.add('rep-open');
};
window.repNoteClose = () => document.body.classList.remove('rep-open');
$('repScrim').addEventListener('click', () => window.repNoteClose());
$('repDrawerClose').addEventListener('click', () => window.repNoteClose());
let repTouchX = null;
$('repDrawer').addEventListener('touchstart', (e) => { repTouchX = e.touches[0].clientX; }, { passive: true });
$('repDrawer').addEventListener('touchend', (e) => { if (repTouchX !== null && repTouchX - e.changedTouches[0].clientX > 60) window.repNoteClose(); repTouchX = null; }, { passive: true });
$('repBtn').addEventListener('click', async () => {
  const exams = repSelectedExams();
  if (!exams.length) { alert('Bạn hãy chọn ít nhất 1 đề để làm báo cáo.'); return; }
  try {
    await repFetchSubs(exams);
    await repRefreshClasses();
    const selClasses = repSelectedClasses();
    const cls = selClasses.length === 1 ? selClasses[0] : '';
    const subsByExam = {};
    for (const e of exams) subsByExam[e.id] = (repSubsCache[e.id] || []).filter((s) => !selClasses.length || selClasses.includes(normClassKey(s.className)));
    let roster = [];
    const rosterText = $('repRoster').value.trim();
    if (rosterText) {
      if (!cls) { $('repResult').innerHTML = '<p class="err">Bạn đã dán danh sách lớp — hãy chọn đúng 1 lớp trong ô chọn lớp phía trên rồi bấm Tạo báo cáo lại giúp mình.</p>'; return; }
      const seen = new Set();
      for (const line of rosterText.split(/\r?\n/)) {
        const n = line.trim();
        if (!n) continue;
        const k = normNameKey(n) + '|' + cls;
        if (seen.has(k)) continue;
        seen.add(k);
        roster.push({ name: n, className: cls });
      }
    }
    const { rows } = buildStudentReport(exams, subsByExam, roster);
    rows.sort((x, y) => normClassKey(x.className).localeCompare(normClassKey(y.className)) || (y.attention - x.attention) || normNameKey(x.name).localeCompare(normNameKey(y.name)));
    repLastRows = rows;
    $('repCsvBtn').disabled = !rows.length;
    const fmt = (v, suf) => (v === null || v === undefined ? '—' : v + (suf || ''));
    const trendTxt = (r) => (r.trend === null ? '—' : (r.trend > 0 ? '▲ +' + r.trend : r.trend < 0 ? '▼ ' + r.trend : '➖ 0'));
    const nWarn = rows.filter((r) => r.labels.some((l) => l.t.startsWith('⚠️'))).length;
    const nLazy = rows.filter((r) => r.labels.some((l) => l.t.startsWith('🐢'))).length;
    const nStar = rows.filter((r) => r.labels.some((l) => l.t.startsWith('🌟'))).length;
    const nNone = rows.filter((r) => r.taken === 0).length;
    const body = rows.map((r, i) => `
      <tr>
        <td>${i + 1}</td>
        <td><a href="#" onclick="repToggle(${i});return false"><b>${esc(r.name)}</b></a></td>
        <td>${esc(r.className)}</td>
        <td>${r.taken}/${r.totalExams}</td>
        <td>${r.totalAttempts}</td>
        <td>${fmt(r.avgBest)}</td>
        <td>${trendTxt(r)}</td>
        <td>${r.durAvg === null ? '—' : Math.round(r.durAvg * 100) + '%'}</td>
        <td>${r.violations || 0}</td>
        <td><button type="button" class="rep-flag ${(r.attention || r.taken === 0) ? 'warn' : 'ok'}" onclick="repNote(${i}, this);return false" title="Xem nhận xét">${(r.attention || r.taken === 0) ? '⚠' : '✓'}</button></td>
      </tr>
      <tr id="repDetail${i}" style="display:none"><td colspan="10" style="background:#f8fafc">${r.detail.length ? `<table><tr><th>Đề</th><th>Lượt làm</th><th>Điểm lần đầu</th><th>Điểm cao nhất</th><th>Điểm từng phần (bài cao nhất)</th><th>Thời gian làm TB</th><th>Rời tab</th></tr>${r.detail.map((d) => `<tr><td>${esc(d.title)}</td><td>${d.attempts}</td><td>${d.first}</td><td><b>${d.best}</b></td><td>${[d.parts.p1, d.parts.p2, d.parts.p3].map((v) => (typeof v === 'number' ? v : '—')).join(' / ')}</td><td>${d.avgRatio === null ? '—' : Math.round(d.avgRatio * 100) + '% thời gian quy định'}</td><td>${d.violations}</td></tr>`).join('')}</table>` : '<span class="muted">Chưa làm đề nào trong báo cáo này.</span>'}</td></tr>`).join('');
    $('repResult').innerHTML = rows.length ? `
      <p style="margin-top:12px">Báo cáo qua <b>${exams.length} đề</b>${selClasses.length ? ` • Lớp <b>${selClasses.map((c) => esc(c)).join(', ')}</b>` : ' • Tất cả các lớp'}: <b>${rows.length} học sinh</b>${nNone ? ` • ${nNone} bạn chưa làm đề nào` : ''} • ${nWarn} bạn có dấu hiệu bất thường • ${nLazy} bạn làm cho có • ${nStar} bạn chuyên cần &amp; tiến bộ. Bấm vào tên học sinh để xem chi tiết từng đề; bấm biểu tượng ✓ hoặc ⚠ ở cột Nhận xét để xem nhận xét.</p>
      <table><tr><th>#</th><th>Họ tên</th><th>Lớp</th><th>Đề đã làm</th><th>Tổng lượt</th><th>Điểm TB (cao nhất)</th><th>Xu hướng so với lớp</th><th>Thời gian làm TB</th><th>Rời tab</th><th>Nhận xét gợi ý</th></tr>${body}</table>
      <p class="muted">Xu hướng: chênh lệch điểm của học sinh so với điểm trung bình của lớp, lấy đề cuối đã làm trừ đề đầu đã làm. Thời gian làm TB tính theo % thời gian quy định của đề, chỉ tính các bài nộp có ghi thời gian.</p>`
      : '<p class="muted" style="margin-top:12px">Chưa có bài nộp nào ở các đề và lớp đã chọn.</p>';
  } catch (e) { alert(e.message); }
});
$('repCsvBtn').addEventListener('click', () => {
  if (!repLastRows.length) return;
  const head = ['Họ tên', 'Lớp', 'Đề đã làm', 'Tổng số đề', 'Tổng lượt làm', 'Điểm TB (cao nhất)', 'Xu hướng so với lớp', 'Thời gian làm TB (%)', 'Tổng lần rời tab', 'Nhận xét gợi ý'];
  const lines = [head.join(',')];
  const q = (v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
  for (const r of repLastRows) {
    lines.push([q(r.name), q(r.className), r.taken, r.totalExams, r.totalAttempts, r.avgBest === null ? '' : r.avgBest, r.trend === null ? '' : r.trend, r.durAvg === null ? '' : Math.round(r.durAvg * 100), r.violations || 0, q(r.labels.map((l) => l.t + ' (' + l.reason + ')').join('; '))].join(','));
  }
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'bao-cao-chuyen-can-tien-bo.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});

// ----- Thống kê một đề: phổ điểm / phân tích từng câu / xếp hạng -----
// (anh Sinh chốt thêm cả 3 ý tối 05/12/2026; cả 3 thẻ đều thu gọn như
// danh sách đề, ấn tiêu đề mới mở.) Dữ liệu lấy từ endpoint analytics:
// mỗi học sinh chỉ tính bài tốt nhất.
const anaDataCache = {};
async function loadAnalytics(examId) {
  if (!examId) throw new Error('Hãy chọn một đề.');
  if (anaDataCache[examId]) return anaDataCache[examId];
  const d = await api('/api/admin/exams/' + examId + '/analytics');
  anaDataCache[examId] = d;
  return d;
}
const fmtDurShort = (sec) => (typeof sec === 'number' ? Math.floor(sec / 60) + ' phút ' + String(sec % 60).padStart(2, '0') + ' giây' : '—');
const anaNote = (d) => `<p style="margin-top:12px">Đề <b>${esc(d.title)}</b>: <b>${d.count} học sinh</b> (${d.attempts} lượt nộp, mỗi em tính bài tốt nhất).${d.pendingEssay ? ` Còn ${d.pendingEssay} bài chưa chấm tự luận nên điểm chưa gồm phần tự luận của các bài đó.` : ''}</p>`;
const pctBar = (v) => `<div style="background:#e5e7eb;height:10px;border-radius:5px;min-width:80px"><div style="width:${v}%;height:10px;border-radius:5px;background:${v < 50 ? '#dc2626' : v < 75 ? '#f59e0b' : '#16a34a'}"></div></div>`;

$('distBtn').addEventListener('click', async () => {
  const box = $('distResult');
  try {
    const d = await loadAnalytics($('distExam').value);
    if (!d.count) { box.innerHTML = '<p class="muted" style="margin-top:12px">Đề này chưa có bài nộp nào.</p>'; return; }
    const bandRows = d.bands.map((b) => `<tr><td>${esc(b.label)}</td><td><b>${b.n}</b></td><td>${Math.round((b.n / d.count) * 1000) / 10}%</td></tr>`).join('');
    const classRows = d.perClass.map((c) => `<tr><td>${esc(c.className)}</td><td>${c.count}</td><td><b>${c.avg}</b></td><td>${c.max}</td><td>${c.bands[0]}</td><td>${c.bands[1]}</td><td>${c.bands[2]}</td><td>${c.bands[3]}</td></tr>`).join('');
    box.innerHTML = `${anaNote(d)}
      <p>Điểm trung bình: <b>${d.avg}</b> • Cao nhất: <b>${d.max}</b> • Thấp nhất: <b>${d.min}</b></p>
      <table><tr><th>Khoảng điểm</th><th>Số học sinh</th><th>Tỉ lệ</th></tr>${bandRows}</table>
      <p style="margin-top:12px"><b>Theo từng lớp:</b></p>
      <table><tr><th>Lớp</th><th>Số em</th><th>Điểm TB</th><th>Cao nhất</th><th>Dưới 5</th><th>5–6,5</th><th>6,5–8</th><th>≥ 8</th></tr>${classRows}</table>`;
  } catch (e) { box.innerHTML = '<p class="err" style="margin-top:12px">Lỗi: ' + esc(e.message) + '</p>'; }
});

$('anaBtn').addEventListener('click', async () => {
  const box = $('anaResult');
  try {
    const d = await loadAnalytics($('anaExam').value);
    if (!d.count) { box.innerHTML = '<p class="muted" style="margin-top:12px">Đề này chưa có bài nộp nào.</p>'; return; }
    const q = d.questions;
    const rows13 = (arr) => arr.map((v, i) => `<tr><td>Câu ${i + 1}</td><td>${pctBar(v)}</td><td><b>${v}%</b></td></tr>`).join('');
    const rows2 = q.part2.map((it, i) => `<tr><td>Câu ${i + 1}</td>${it.items.map((v) => `<td>${v}%</td>`).join('')}<td><b>${it.full}%</b></td></tr>`).join('');
    box.innerHTML = `${anaNote(d)}
      ${q.part1.length ? `<p style="margin-top:12px"><b>Phần I — trắc nghiệm:</b></p><table><tr><th>Câu</th><th>Tỉ lệ đúng</th><th></th></tr>${rows13(q.part1)}</table>` : ''}
      ${q.part2.length ? `<p style="margin-top:12px"><b>Phần II — đúng/sai</b> (cột Trọn câu = % em đúng cả 4 ý):</p><table><tr><th>Câu</th><th>Ý a</th><th>Ý b</th><th>Ý c</th><th>Ý d</th><th>Trọn câu</th></tr>${rows2}</table>` : ''}
      ${q.part3.length ? `<p style="margin-top:12px"><b>Phần III — trả lời ngắn:</b></p><table><tr><th>Câu</th><th>Tỉ lệ đúng</th><th></th></tr>${rows13(q.part3)}</table>` : ''}
      <p class="muted">Thanh đỏ: dưới 50% làm đúng • vàng: 50–75% • xanh: trên 75%.</p>`;
  } catch (e) { box.innerHTML = '<p class="err" style="margin-top:12px">Lỗi: ' + esc(e.message) + '</p>'; }
});

let rankLastRows = [];
async function renderRanking() {
  const box = $('rankResult');
  const d = await loadAnalytics($('rankExam').value);
  const clsSel = $('rankClass');
  const classes = [...new Set(d.students.map((s) => s.className))].sort((x, y) => String(x).localeCompare(String(y), 'vi'));
  const curCls = clsSel.value;
  clsSel.innerHTML = '<option value="">— Tất cả các lớp —</option>' + classes.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  clsSel.value = classes.includes(curCls) ? curCls : '';
  const cls = clsSel.value;
  let rows = d.students.filter((s) => !cls || s.className === cls);
  rows.sort((x, y) => (y.score - x.score) || ((x.durationSec === null ? 1e9 : x.durationSec) - (y.durationSec === null ? 1e9 : y.durationSec)) || String(x.name).localeCompare(String(y.name), 'vi'));
  let rank = 0, prev = null;
  rankLastRows = rows.map((s, i) => {
    if (prev === null || s.score !== prev) { rank = i + 1; prev = s.score; }
    return { rank, ...s };
  });
  $('rankCsvBtn').disabled = !rankLastRows.length;
  box.innerHTML = rankLastRows.length
    ? `${anaNote(d)}<p>${cls ? `Lớp <b>${esc(cls)}</b>: ` : 'Tất cả các lớp: '}<b>${rankLastRows.length} học sinh</b>. Đồng điểm thì em làm nhanh hơn xếp trên.</p>
      <table><tr><th>Hạng</th><th>Họ tên</th><th>Lớp</th><th>Điểm</th><th>Thời gian làm</th></tr>${rankLastRows.map((r) => `<tr><td><b>${r.rank}</b></td><td>${esc(r.name)}</td><td>${esc(r.className)}</td><td><b>${r.score}</b></td><td>${fmtDurShort(r.durationSec)}</td></tr>`).join('')}</table>`
    : '<p class="muted" style="margin-top:12px">Chưa có bài nộp nào ở lựa chọn này.</p>';
}
$('rankBtn').addEventListener('click', async () => {
  try { await renderRanking(); }
  catch (e) { $('rankResult').innerHTML = '<p class="err" style="margin-top:12px">Lỗi: ' + esc(e.message) + '</p>'; }
});
$('rankExam').addEventListener('change', () => {
  $('rankClass').innerHTML = '<option value="">— Tất cả các lớp —</option>';
  $('rankResult').innerHTML = '';
  $('rankCsvBtn').disabled = true;
  rankLastRows = [];
});
$('rankCsvBtn').addEventListener('click', () => {
  if (!rankLastRows.length) return;
  const q = (v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
  const lines = [['Hạng', 'Họ tên', 'Lớp', 'Điểm', 'Thời gian làm (giây)'].join(',')];
  for (const r of rankLastRows) lines.push([r.rank, q(r.name), q(r.className), r.score, r.durationSec === null ? '' : r.durationSec].join(','));
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'xep-hang-theo-lop.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});


// ----- Ma trận & bản đặc tả -----
// Chỉ còn 3 mức độ theo Công văn 7991/BGDĐT-GDTrH (06/12/2026):
// Nhận biết (Biết) / Thông hiểu (Hiểu) / Vận dụng — bỏ Vận dụng cao.
const MX_LV = [['NB', 'Nhận biết'], ['TH', 'Thông hiểu'], ['VD', 'Vận dụng']];
const MX_PT = [['p1', 'Phần I'], ['p2', 'Phần II'], ['p3', 'Phần III'], ['p4', 'Phần IV (tự luận)']];
const MX_CHAPTERS = {
  '10': ['Chương 1. Cấu tạo nguyên tử', 'Chương 2. Bảng tuần hoàn các nguyên tố hóa học và định luật tuần hoàn', 'Chương 3. Liên kết hóa học', 'Chương 4. Phản ứng oxi hóa – khử', 'Chương 5. Năng lượng hóa học', 'Chương 6. Tốc độ phản ứng', 'Chương 7. Nguyên tố nhóm VIIA (halogen)'],
  '11': ['Chương 1. Cân bằng hóa học', 'Chương 2. Nitrogen – Sulfur', 'Chương 3. Đại cương về hóa học hữu cơ', 'Chương 4. Hydrocarbon', 'Chương 5. Dẫn xuất halogen – Alcohol – Phenol', 'Chương 6. Hợp chất carbonyl – Carboxylic acid'],
  '12': ['Chương 1. Ester – Lipid', 'Chương 2. Carbohydrate', 'Chương 3. Hợp chất chứa nitrogen', 'Chương 4. Polymer', 'Chương 5. Pin điện và điện phân', 'Chương 6. Đại cương về kim loại', 'Chương 7. Nguyên tố nhóm IA và nhóm IIA', 'Chương 8. Sơ lược về dãy kim loại chuyển tiếp thứ nhất và phức chất'],
};

// Danh sách BÀI theo từng chương của SGK Hóa học Kết nối tri thức
// (đối chiếu mục lục SGK 06/12/2026): ma trận làm theo BÀI thay vì
// theo chương vì chương bao quát quá (anh Sinh yêu cầu 06/12/2026).
const MX_LESSONS = {
  '10': [
    ['Chương 1. Cấu tạo nguyên tử', ['Bài 1. Thành phần của nguyên tử', 'Bài 2. Nguyên tố hóa học', 'Bài 3. Cấu trúc lớp vỏ electron nguyên tử', 'Bài 4. Ôn tập chương 1']],
    ['Chương 2. Bảng tuần hoàn các nguyên tố hóa học và định luật tuần hoàn', ['Bài 5. Cấu tạo của bảng tuần hoàn các nguyên tố hóa học', 'Bài 6. Xu hướng biến đổi một số tính chất của nguyên tử các nguyên tố trong một chu kì và trong một nhóm', 'Bài 7. Xu hướng biến đổi thành phần và một số tính chất của hợp chất trong một chu kì', 'Bài 8. Định luật tuần hoàn. Ý nghĩa của bảng tuần hoàn các nguyên tố hóa học', 'Bài 9. Ôn tập chương 2']],
    ['Chương 3. Liên kết hóa học', ['Bài 10. Quy tắc octet', 'Bài 11. Liên kết ion', 'Bài 12. Liên kết cộng hóa trị', 'Bài 13. Liên kết hydrogen và tương tác van der Waals', 'Bài 14. Ôn tập chương 3']],
    ['Chương 4. Phản ứng oxi hóa – khử', ['Bài 15. Phản ứng oxi hóa – khử', 'Bài 16. Ôn tập chương 4']],
    ['Chương 5. Năng lượng hóa học', ['Bài 17. Biến thiên enthalpy trong các phản ứng hóa học', 'Bài 18. Ôn tập chương 5']],
    ['Chương 6. Tốc độ phản ứng', ['Bài 19. Tốc độ phản ứng', 'Bài 20. Ôn tập chương 6']],
    ['Chương 7. Nguyên tố nhóm VIIA (halogen)', ['Bài 21. Nhóm halogen', 'Bài 22. Hydrogen halide. Muối halide', 'Bài 23. Ôn tập chương 7']],
  ],
  '11': [
    ['Chương 1. Cân bằng hóa học', ['Bài 1. Khái niệm về cân bằng hóa học', 'Bài 2. Cân bằng trong dung dịch nước', 'Bài 3. Ôn tập chương 1']],
    ['Chương 2. Nitrogen – Sulfur', ['Bài 4. Nitrogen', 'Bài 5. Ammonia. Muối ammonium', 'Bài 6. Một số hợp chất của nitrogen với oxygen', 'Bài 7. Sulfur và sulfur dioxide', 'Bài 8. Sulfuric acid và muối sulfate', 'Bài 9. Ôn tập chương 2']],
    ['Chương 3. Đại cương về hóa học hữu cơ', ['Bài 10. Hợp chất hữu cơ và hóa học hữu cơ', 'Bài 11. Phương pháp tách biệt và tinh chế hợp chất hữu cơ', 'Bài 12. Công thức phân tử hợp chất hữu cơ', 'Bài 13. Cấu tạo hóa học hợp chất hữu cơ', 'Bài 14. Ôn tập chương 3']],
    ['Chương 4. Hydrocarbon', ['Bài 15. Alkane', 'Bài 16. Hydrocarbon không no', 'Bài 17. Arene (Hydrocarbon thơm)', 'Bài 18. Ôn tập chương 4']],
    ['Chương 5. Dẫn xuất halogen – Alcohol – Phenol', ['Bài 19. Dẫn xuất halogen', 'Bài 20. Alcohol', 'Bài 21. Phenol', 'Bài 22. Ôn tập chương 5']],
    ['Chương 6. Hợp chất carbonyl – Carboxylic acid', ['Bài 23. Hợp chất carbonyl', 'Bài 24. Carboxylic acid', 'Bài 25. Ôn tập chương 6']],
  ],
  '12': [
    ['Chương 1. Ester – Lipid', ['Bài 1. Ester – Lipid', 'Bài 2. Xà phòng và chất giặt rửa tổng hợp', 'Bài 3. Ôn tập chương 1']],
    ['Chương 2. Carbohydrate', ['Bài 4. Giới thiệu về carbohydrate. Glucose và fructose', 'Bài 5. Saccharose và maltose', 'Bài 6. Tinh bột và cellulose', 'Bài 7. Ôn tập chương 2']],
    ['Chương 3. Hợp chất chứa nitrogen', ['Bài 8. Amine', 'Bài 9. Amino acid và peptide', 'Bài 10. Protein và enzyme', 'Bài 11. Ôn tập chương 3']],
    ['Chương 4. Polymer', ['Bài 12. Đại cương về polymer', 'Bài 13. Vật liệu polymer', 'Bài 14. Ôn tập chương 4']],
    ['Chương 5. Pin điện và điện phân', ['Bài 15. Thế điện cực và nguồn điện hóa học', 'Bài 16. Điện phân', 'Bài 17. Ôn tập chương 5']],
    ['Chương 6. Đại cương về kim loại', ['Bài 18. Cấu tạo và liên kết trong tinh thể kim loại', 'Bài 19. Tính chất vật lí và tính chất hóa học của kim loại', 'Bài 20. Kim loại trong tự nhiên và phương pháp tách kim loại', 'Bài 21. Hợp kim', 'Bài 22. Sự ăn mòn kim loại', 'Bài 23. Ôn tập chương 6']],
    ['Chương 7. Nguyên tố nhóm IA và nhóm IIA', ['Bài 24. Nguyên tố nhóm IA', 'Bài 25. Nguyên tố nhóm IIA', 'Bài 26. Ôn tập chương 7']],
    ['Chương 8. Sơ lược về dãy kim loại chuyển tiếp thứ nhất và phức chất', ['Bài 27. Đại cương về kim loại chuyển tiếp dãy thứ nhất', 'Bài 28. Sơ lược về phức chất', 'Bài 29. Một số tính chất và ứng dụng của phức chất', 'Bài 30. Ôn tập chương 8']],
  ],
};

// Danh sách BÀI các môn Toán, Vật lí, Sinh học KNTT (đối chiếu mục
// lục SGK từ nhiều nguồn 06/12/2026, theo yêu cầu của anh Sinh: làm
// tên bài cho cả 3 môn này như Hóa học).
const MX_LESSONS_TOAN = {
  '10': [
    ['Chương I. Mệnh đề và tập hợp', ['Bài 1. Mệnh đề', 'Bài 2. Tập hợp và các phép toán trên tập hợp', 'Bài tập cuối chương I']],
    ['Chương II. Bất phương trình và hệ bất phương trình bậc nhất hai ẩn', ['Bài 3. Bất phương trình bậc nhất hai ẩn', 'Bài 4. Hệ bất phương trình bậc nhất hai ẩn', 'Bài tập cuối chương II']],
    ['Chương III. Hệ thức lượng trong tam giác', ['Bài 5. Giá trị lượng giác của một góc từ 0° đến 180°', 'Bài 6. Hệ thức lượng trong tam giác', 'Bài tập cuối chương III']],
    ['Chương IV. Vectơ', ['Bài 7. Các khái niệm mở đầu', 'Bài 8. Tổng và hiệu của hai vectơ', 'Bài 9. Tích của một vectơ với một số', 'Bài 10. Vectơ trong mặt phẳng tọa độ', 'Bài 11. Tích vô hướng của hai vectơ', 'Bài tập cuối chương IV']],
    ['Chương V. Các số đặc trưng của mẫu số liệu không ghép nhóm', ['Bài 12. Số gần đúng và sai số', 'Bài 13. Các số đặc trưng đo xu thế trung tâm', 'Bài 14. Các số đặc trưng đo độ phân tán', 'Bài tập cuối chương V']],
    ['Chương VI. Hàm số, đồ thị và ứng dụng', ['Bài 15. Hàm số', 'Bài 16. Hàm số bậc hai', 'Bài 17. Dấu của tam thức bậc hai', 'Bài 18. Phương trình quy về phương trình bậc hai', 'Bài tập cuối chương VI']],
    ['Chương VII. Phương pháp tọa độ trong mặt phẳng', ['Bài 19. Phương trình đường thẳng', 'Bài 20. Vị trí tương đối giữa hai đường thẳng. Góc và khoảng cách', 'Bài 21. Đường tròn trong mặt phẳng tọa độ', 'Bài 22. Ba đường conic', 'Bài tập cuối chương VII']],
    ['Chương VIII. Đại số tổ hợp', ['Bài 23. Quy tắc đếm', 'Bài 24. Hoán vị, chỉnh hợp và tổ hợp', 'Bài 25. Nhị thức Newton', 'Bài tập cuối chương VIII']],
    ['Chương IX. Tính xác suất theo định nghĩa cổ điển', ['Bài 26. Biến cố và định nghĩa cổ điển của xác suất', 'Bài 27. Thực hành tính xác suất theo định nghĩa cổ điển', 'Bài tập cuối chương IX']],
  ],
  '11': [
    ['Chương I. Hàm số lượng giác và phương trình lượng giác', ['Bài 1. Giá trị lượng giác của góc lượng giác', 'Bài 2. Công thức lượng giác', 'Bài 3. Hàm số lượng giác', 'Bài 4. Phương trình lượng giác cơ bản', 'Bài tập cuối chương I']],
    ['Chương II. Dãy số. Cấp số cộng và cấp số nhân', ['Bài 5. Dãy số', 'Bài 6. Cấp số cộng', 'Bài 7. Cấp số nhân', 'Bài tập cuối chương II']],
    ['Chương III. Các số đặc trưng đo xu thế trung tâm của mẫu số liệu ghép nhóm', ['Bài 8. Mẫu số liệu ghép nhóm', 'Bài 9. Các số đặc trưng đo xu thế trung tâm', 'Bài tập cuối chương III']],
    ['Chương IV. Quan hệ song song trong không gian', ['Bài 10. Đường thẳng và mặt phẳng trong không gian', 'Bài 11. Hai đường thẳng song song', 'Bài 12. Đường thẳng và mặt phẳng song song', 'Bài 13. Hai mặt phẳng song song', 'Bài 14. Phép chiếu song song', 'Bài tập cuối chương IV']],
    ['Chương V. Giới hạn. Hàm số liên tục', ['Bài 15. Giới hạn của dãy số', 'Bài 16. Giới hạn của hàm số', 'Bài 17. Hàm số liên tục', 'Bài tập cuối chương V']],
    ['Chương VI. Hàm số mũ và hàm số lôgarit', ['Bài 18. Lũy thừa với số mũ thực', 'Bài 19. Lôgarit', 'Bài 20. Hàm số mũ và hàm số lôgarit', 'Bài 21. Phương trình, bất phương trình mũ và lôgarit', 'Bài tập cuối chương VI']],
    ['Chương VII. Quan hệ vuông góc trong không gian', ['Bài 22. Hai đường thẳng vuông góc', 'Bài 23. Đường thẳng vuông góc với mặt phẳng', 'Bài 24. Phép chiếu vuông góc. Góc giữa đường thẳng và mặt phẳng', 'Bài 25. Hai mặt phẳng vuông góc', 'Bài 26. Khoảng cách', 'Bài 27. Thể tích', 'Bài tập cuối chương VII']],
    ['Chương VIII. Các quy tắc tính xác suất', ['Bài 28. Biến cố hợp, biến cố giao, biến cố độc lập', 'Bài 29. Công thức cộng xác suất', 'Bài 30. Công thức nhân xác suất cho hai biến cố độc lập', 'Bài tập cuối chương VIII']],
    ['Chương IX. Đạo hàm', ['Bài 31. Định nghĩa và ý nghĩa của đạo hàm', 'Bài 32. Các quy tắc tính đạo hàm', 'Bài 33. Đạo hàm cấp hai', 'Bài tập cuối chương IX']],
  ],
  '12': [
    ['Chương I. Ứng dụng đạo hàm để khảo sát và vẽ đồ thị của hàm số', ['Bài 1. Tính đơn điệu và cực trị của hàm số', 'Bài 2. Giá trị lớn nhất và giá trị nhỏ nhất của hàm số', 'Bài 3. Đường tiệm cận của đồ thị hàm số', 'Bài 4. Khảo sát sự biến thiên và vẽ đồ thị của hàm số', 'Bài 5. Ứng dụng đạo hàm để giải quyết một số vấn đề liên quan đến thực tiễn', 'Bài tập cuối chương I']],
    ['Chương II. Vectơ và hệ trục tọa độ trong không gian', ['Bài 6. Vectơ trong không gian', 'Bài 7. Hệ trục tọa độ trong không gian', 'Bài 8. Biểu thức tọa độ của các phép toán vectơ', 'Bài tập cuối chương II']],
    ['Chương III. Các số đặc trưng đo mức độ phân tán của mẫu số liệu ghép nhóm', ['Bài 9. Khoảng biến thiên và khoảng tứ phân vị', 'Bài 10. Phương sai và độ lệch chuẩn', 'Bài tập cuối chương III']],
    ['Chương IV. Nguyên hàm và tích phân', ['Bài 11. Nguyên hàm', 'Bài 12. Tích phân', 'Bài 13. Ứng dụng hình học của tích phân', 'Bài tập cuối chương IV']],
    ['Chương V. Phương pháp tọa độ trong không gian', ['Bài 14. Phương trình mặt phẳng', 'Bài 15. Phương trình đường thẳng trong không gian', 'Bài 16. Công thức tính góc trong không gian', 'Bài 17. Phương trình mặt cầu', 'Bài tập cuối chương V']],
    ['Chương VI. Xác suất có điều kiện', ['Bài 18. Xác suất có điều kiện', 'Bài 19. Công thức xác suất toàn phần và công thức Bayes', 'Bài tập cuối chương VI']],
  ],
};
const MX_LESSONS_LY = {
  '10': [
    ['Chương I. Mở đầu', ['Bài 1. Làm quen với Vật lí', 'Bài 2. Các quy tắc an toàn trong phòng thực hành Vật lí', 'Bài 3. Thực hành tính sai số trong phép đo. Ghi kết quả đo']],
    ['Chương II. Động học', ['Bài 4. Độ dịch chuyển và quãng đường đi được', 'Bài 5. Tốc độ và vận tốc', 'Bài 6. Thực hành: Đo tốc độ của vật chuyển động', 'Bài 7. Đồ thị độ dịch chuyển – thời gian', 'Bài 8. Chuyển động biến đổi. Gia tốc', 'Bài 9. Chuyển động thẳng biến đổi đều', 'Bài 10. Sự rơi tự do', 'Bài 11. Thực hành: Đo gia tốc rơi tự do', 'Bài 12. Chuyển động ném']],
    ['Chương III. Động lực học', ['Bài 13. Tổng hợp và phân tích lực. Cân bằng lực', 'Bài 14. Định luật 1 Newton', 'Bài 15. Định luật 2 Newton', 'Bài 16. Định luật 3 Newton', 'Bài 17. Trọng lực và lực căng', 'Bài 18. Lực ma sát', 'Bài 19. Lực cản và lực nâng', 'Bài 20. Một số ví dụ về cách giải các bài toán thuộc phần động lực học', 'Bài 21. Moment lực. Cân bằng của vật rắn', 'Bài 22. Thực hành: Tổng hợp lực']],
    ['Chương IV. Năng lượng, công, công suất', ['Bài 23. Năng lượng. Công cơ học', 'Bài 24. Công suất', 'Bài 25. Động năng, thế năng', 'Bài 26. Cơ năng và định luật bảo toàn cơ năng', 'Bài 27. Hiệu suất']],
    ['Chương V. Động lượng', ['Bài 28. Động lượng', 'Bài 29. Định luật bảo toàn động lượng', 'Bài 30. Thực hành: Xác định động lượng của vật trước và sau va chạm']],
    ['Chương VI. Chuyển động tròn', ['Bài 31. Động học của chuyển động tròn đều', 'Bài 32. Lực hướng tâm và gia tốc hướng tâm']],
    ['Chương VII. Biến dạng của vật rắn. Áp suất chất lỏng', ['Bài 33. Biến dạng của vật rắn', 'Bài 34. Khối lượng riêng. Áp suất chất lỏng']],
  ],
  '11': [
    ['Chương 1. Dao động', ['Bài 1. Dao động điều hoà', 'Bài 2. Mô tả dao động điều hoà', 'Bài 3. Vận tốc, gia tốc trong dao động điều hoà', 'Bài 4. Bài tập về dao động điều hoà', 'Bài 5. Động năng. Thế năng. Sự chuyển hoá giữa động năng và thế năng trong dao động điều hoà', 'Bài 6. Dao động tắt dần. Dao động cưỡng bức. Hiện tượng cộng hưởng', 'Bài 7. Bài tập về sự chuyển năng lượng trong dao động điều hoà']],
    ['Chương 2. Sóng', ['Bài 8. Mô tả sóng', 'Bài 9. Sóng ngang, sóng dọc, sự truyền năng lượng của sóng cơ', 'Bài 10. Thực hành: Đo tần số của sóng âm', 'Bài 11. Sóng điện từ', 'Bài 12. Giao thoa sóng', 'Bài 13. Sóng dừng', 'Bài 14. Bài tập về sóng', 'Bài 15. Thực hành: Đo tốc độ truyền âm']],
    ['Chương 3. Điện trường', ['Bài 16. Lực tương tác giữa hai điện tích', 'Bài 17. Khái niệm điện trường', 'Bài 18. Điện trường đều', 'Bài 19. Thế năng điện', 'Bài 20. Điện thế', 'Bài 21. Tụ điện']],
    ['Chương 4. Dòng điện. Mạch điện', ['Bài 22. Cường độ dòng điện', 'Bài 23. Điện trở. Định luật Ohm', 'Bài 24. Nguồn điện', 'Bài 25. Năng lượng điện và công suất điện', 'Bài 26. Thực hành: Đo suất điện động và điện trở trong của pin điện hoá']],
  ],
  '12': [
    ['Chương I. Vật lí nhiệt', ['Bài 1. Cấu trúc của chất. Sự chuyển thể', 'Bài 2. Nội năng. Định luật I của nhiệt động lực học', 'Bài 3. Nhiệt độ. Thang nhiệt độ – nhiệt kế', 'Bài 4. Nhiệt dung riêng', 'Bài 5. Nhiệt nóng chảy riêng', 'Bài 6. Nhiệt hoá hơi riêng', 'Bài 7. Bài tập về vật lí nhiệt']],
    ['Chương II. Khí lí tưởng', ['Bài 8. Mô hình động học phân tử chất khí', 'Bài 9. Định luật Boyle', 'Bài 10. Định luật Charles', 'Bài 11. Phương trình trạng thái của khí lí tưởng', 'Bài 12. Áp suất khí theo mô hình động học phân tử. Quan hệ giữa động năng phân tử và nhiệt độ', 'Bài 13. Bài tập về khí lí tưởng']],
    ['Chương III. Từ trường', ['Bài 14. Từ trường', 'Bài 15. Lực từ tác dụng lên dây dẫn mang dòng điện. Cảm ứng từ', 'Bài 16. Từ thông. Hiện tượng cảm ứng điện từ', 'Bài 17. Máy phát điện xoay chiều', 'Bài 18. Ứng dụng hiện tượng cảm ứng điện từ', 'Bài 19. Điện từ trường. Mô hình sóng điện từ', 'Bài 20. Bài tập về từ trường']],
    ['Chương IV. Vật lí hạt nhân', ['Bài 21. Cấu trúc hạt nhân', 'Bài 22. Phản ứng hạt nhân và năng lượng liên kết', 'Bài 23. Hiện tượng phóng xạ', 'Bài 24. Công nghiệp hạt nhân', 'Bài 25. Bài tập về vật lí hạt nhân']],
  ],
};
const MX_LESSONS_SINH = {
  '10': [
    ['Phần mở đầu', ['Bài 1. Giới thiệu khái quát môn sinh học', 'Bài 2. Phương pháp nghiên cứu và học tập môn sinh học', 'Bài 3. Các cấp độ tổ chức của thế giới sống']],
    ['Chương 1. Thành phần hóa học của tế bào', ['Bài 4. Các nguyên tố hóa học và nước', 'Bài 5. Các phân tử sinh học', 'Bài 6. Thực hành: Nhận biết một số phân tử sinh học']],
    ['Chương 2. Cấu trúc tế bào', ['Bài 7. Tế bào nhân sơ', 'Bài 8. Tế bào nhân thực', 'Bài 9. Thực hành: Quan sát tế bào']],
    ['Chương 3. Trao đổi chất qua màng và truyền tin tế bào', ['Bài 10. Trao đổi chất qua màng tế bào', 'Bài 11. Thực hành: Thí nghiệm co và phản co nguyên sinh', 'Bài 12. Truyền tin tế bào']],
    ['Chương 4. Chuyển hóa năng lượng trong tế bào', ['Bài 13. Khái quát về chuyển hóa vật chất và năng lượng', 'Bài 14. Phân giải và tổng hợp các chất trong tế bào', 'Bài 15. Thực hành: Thí nghiệm phân tích ảnh hưởng của một số yếu tố đến hoạt tính của enzyme và kiểm tra hoạt tính của enzyme amylase']],
    ['Chương 5. Chu kì tế bào và phân bào', ['Bài 16. Chu kì tế bào và nguyên phân', 'Bài 17. Giảm phân', 'Bài 18. Thực hành: Làm và quan sát tiêu bản quá trình nguyên phân và giảm phân', 'Bài 19. Công nghệ tế bào']],
    ['Chương 6. Sinh học vi sinh vật', ['Bài 20. Sự đa dạng và phương pháp nghiên cứu vi sinh vật', 'Bài 21. Trao đổi chất, sinh trưởng và sinh sản ở vi sinh vật', 'Bài 22. Vai trò và ứng dụng của vi sinh vật', 'Bài 23. Thực hành: Một số phương pháp nghiên cứu vi sinh vật thông dụng, tìm hiểu về các sản phẩm công nghệ vi sinh vật và làm một số sản phẩm lên men từ vi sinh vật']],
    ['Chương 7. Virus', ['Bài 24. Khái quát về virus', 'Bài 25. Một số bệnh do virus và các thành tựu nghiên cứu ứng dụng virus', 'Bài 26. Thực hành: Điều tra một số bệnh do virus và tuyên truyền phòng chống bệnh']],
  ],
  '11': [
    ['Chương 1. Trao đổi chất và chuyển hóa năng lượng ở sinh vật', ['Bài 1. Khái quát về trao đổi chất và chuyển hóa năng lượng', 'Bài 2. Trao đổi nước và khoáng ở thực vật', 'Bài 3. Thực hành: Trao đổi nước và khoáng ở thực vật', 'Bài 4. Quang hợp ở thực vật', 'Bài 5. Thực hành: Quang hợp ở thực vật', 'Bài 6. Hô hấp ở thực vật', 'Bài 7. Thực hành: Hô hấp ở thực vật', 'Bài 8. Dinh dưỡng và tiêu hóa ở động vật', 'Bài 9. Hô hấp ở động vật', 'Bài 10. Tuần hoàn ở động vật', 'Bài 11. Thực hành: Một số thí nghiệm về tuần hoàn', 'Bài 12. Miễn dịch ở người và động vật', 'Bài 13. Bài tiết và cân bằng nội môi']],
    ['Chương 2. Cảm ứng ở sinh vật', ['Bài 14. Khái quát về cảm ứng ở sinh vật', 'Bài 15. Cảm ứng ở thực vật', 'Bài 16. Thực hành: Cảm ứng ở thực vật', 'Bài 17. Cảm ứng ở động vật', 'Bài 18. Tập tính ở động vật']],
    ['Chương 3. Sinh trưởng và phát triển ở sinh vật', ['Bài 19. Khái quát về sinh trưởng và phát triển ở sinh vật', 'Bài 20. Sinh trưởng và phát triển ở thực vật', 'Bài 21. Thực hành: Bấm ngọn, tỉa cành, xử lí kích thích tố và tính tuổi cây', 'Bài 22. Sinh trưởng và phát triển ở động vật', 'Bài 23. Thực hành: Quan sát biến thái ở động vật']],
    ['Chương 4. Sinh sản ở sinh vật', ['Bài 24. Khái quát về sinh sản ở sinh vật', 'Bài 25. Sinh sản ở thực vật', 'Bài 26. Thực hành: Nhân giống vô tính và thụ phấn cho cây', 'Bài 27. Sinh sản ở động vật']],
    ['Chương 5. Mối quan hệ giữa các quá trình sinh lí trong cơ thể sinh vật và một số ngành nghề liên quan đến sinh học cơ thể', ['Bài 28. Mối quan hệ giữa các quá trình sinh lí trong cơ thể sinh vật', 'Bài 29. Một số ngành nghề liên quan đến sinh học cơ thể']],
  ],
  '12': [
    ['Chương 1. Di truyền phân tử', ['Bài 1. DNA và cơ chế tái bản DNA', 'Bài 2. Gene, quá trình truyền đạt thông tin di truyền và hệ gene', 'Bài 3. Điều hoà biểu hiện gene', 'Bài 4. Đột biến gene', 'Bài 5. Công nghệ gene', 'Bài 6. Thực hành: Tách chiết DNA']],
    ['Chương 2. Di truyền nhiễm sắc thể', ['Bài 7. Cấu trúc và chức năng của nhiễm sắc thể', 'Bài 8. Học thuyết di truyền của Mendel', 'Bài 9. Mở rộng học thuyết Mendel', 'Bài 10. Di truyền giới tính và di truyền liên kết với giới tính', 'Bài 11. Liên kết gene và hoán vị gene', 'Bài 12. Đột biến nhiễm sắc thể', 'Bài 13. Di truyền học người và di truyền y học', 'Bài 14. Thực hành: Quan sát một số dạng đột biến nhiễm sắc thể']],
    ['Chương 3. Mở rộng học thuyết di truyền nhiễm sắc thể', ['Bài 15. Di truyền gene ngoài nhân', 'Bài 16. Tương tác giữa kiểu gene với môi trường và thành tựu chọn giống', 'Bài 17. Thực hành: Thí nghiệm về thường biến ở cây trồng']],
    ['Chương 4. Di truyền quần thể', ['Bài 18. Di truyền quần thể']],
    ['Chương 5. Bằng chứng và các học thuyết tiến hoá', ['Bài 19. Các bằng chứng tiến hoá', 'Bài 20. Quan niệm của Darwin về chọn lọc tự nhiên và hình thành loài', 'Bài 21. Học thuyết tiến hoá tổng hợp hiện đại', 'Bài 22. Tiến hoá lớn và quá trình phát sinh chủng loại']],
    ['Chương 6. Môi trường và sinh thái học quần thể', ['Bài 23. Môi trường và các nhân tố sinh thái', 'Bài 24. Sinh thái học quần thể', 'Bài 25. Thực hành: Xác định một số đặc trưng của quần thể']],
    ['Chương 7. Sinh thái học quần xã', ['Bài 26. Quần xã sinh vật', 'Bài 27. Thực hành: Tìm hiểu một số đặc trưng cơ bản của quần xã trong tự nhiên', 'Bài 28. Hệ sinh thái', 'Bài 29. Trao đổi vật chất và chuyển hoá năng lượng trong hệ sinh thái', 'Bài 30. Diễn thế sinh thái', 'Bài 31. Sinh quyển, khu sinh học và chu trình sinh – địa – hoá', 'Bài 32. Thực hành: Thiết kế một hệ sinh thái nhân tạo']],
    ['Chương 8. Sinh thái học phục hồi, bảo tồn và phát triển bền vững', ['Bài 33. Sinh thái học phục hồi và bảo tồn đa dạng sinh vật', 'Bài 34. Phát triển bền vững', 'Bài 35. Dự án: Tìm hiểu thực trạng bảo tồn sinh thái tại địa phương và đề xuất giải pháp bảo tồn']],
  ],
};
const MX_LESSONS_BY_SUBJECT = { hoa: MX_LESSONS, toan: MX_LESSONS_TOAN, ly: MX_LESSONS_LY, sinh: MX_LESSONS_SINH };
function mxSubjectKey() {
  const subj = mxSubjectValue().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');
  if (subj.includes('hoa')) return 'hoa';
  if (subj.includes('toan')) return 'toan';
  if (subj.includes('sinh')) return 'sinh';
  if (subj.includes('vat li') || subj.includes('vat ly') || subj.trim() === 'ly') return 'ly';
  return null;
}
function mxLessonsFor() {
  const key = mxSubjectKey();
  const g = (mxGradeValue().match(/1[012]/) || [])[0];
  if (!key || !g) return null;
  const groups = (MX_LESSONS_BY_SUBJECT[key] || {})[g];
  if (!groups) return null;
  return { grade: g, groups, flat: groups.flatMap(([, ls]) => ls) };
}
function mxSubjectValue() { const s = $('mxSubjectSel'); return s.value === '__custom' ? $('mxSubjectCustom').value.trim() : s.value; }
function mxGradeValue() { const s = $('mxGradeSel'); return s.value === '__custom' ? $('mxGradeCustom').value.trim() : s.value; }
function mxSetPick(selId, customId, v) {
  const sel = $(selId); v = v || '';
  const vals = [...sel.options].map((o) => o.value);
  if (v && vals.includes(v)) { sel.value = v; $(customId).style.display = 'none'; }
  else if (v) { sel.value = '__custom'; $(customId).value = v; $(customId).style.display = 'block'; }
  else { sel.value = ''; $(customId).style.display = 'none'; }
}
function mxChaptersFor() {
  const subj = mxSubjectValue().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');
  const g = (mxGradeValue().match(/1[012]/) || [])[0];
  if (!g || !subj.includes('hoa')) return null;
  return { grade: g, list: MX_CHAPTERS[g] };
}
function mxRefreshChapterList() { if (mxCurrent && $('mxEditor').style.display !== 'none') { mxCurrent.rows = mxCollect().rows; mxRenderRows(); mxUpdateSummary(); } }
function mxBlankCounts() { const c = {}; for (const [p] of MX_PT) { c[p] = {}; for (const [lv] of MX_LV) c[p][lv] = 0; } return c; }
function mxBlankSpec() { const s = {}; for (const [lv] of MX_LV) s[lv] = ''; return s; }
const MX_SPEC_PH = {
  NB: 'Nhận biết được… (nêu được, nhận ra được kiến thức cơ bản)',
  TH: 'Hiểu được… (giải thích được, phân biệt được, so sánh được)',
  VD: 'Vận dụng được… (áp dụng kiến thức vào bài toán quen thuộc)',
};
// Yêu cầu cần đạt MẪU theo 3 mức độ, viết chung cho mọi môn: ô đặc tả
// được điền sẵn câu mẫu này để giáo viên chỉ cần sửa lại cho sát nội
// dung, đỡ phải gõ từ đầu (giữ giống hệt phía máy chủ khi xuất bản).
const MX_SPEC_DEFAULTS = {
  NB: 'Nhận biết được các kiến thức cơ bản về nội dung đã học: nêu, nhận ra, liệt kê được khái niệm, sự kiện, công thức, quy tắc liên quan.',
  TH: 'Hiểu và giải thích được nội dung kiến thức đã học; phân biệt, so sánh, phân loại được các đối tượng, hiện tượng liên quan.',
  VD: 'Vận dụng kiến thức đã học để giải quyết các bài tập, vấn đề quen thuộc trong phạm vi nội dung đã học.',
};
let mxCurrent = null;

function mxBlankRow() {
  const counts = {};
  for (const [pt] of MX_PT) { counts[pt] = {}; for (const [lv] of MX_LV) counts[pt][lv] = 0; }
  return { unit: '', counts, spec: { ...MX_SPEC_DEFAULTS } };
}
function mxParts() { return ($('mxHasP4') && $('mxHasP4').checked) ? MX_PT : MX_PT.slice(0, 3); }
function mxApplyP4() { const on = $('mxHasP4').checked; $('mxP4Wrap').style.display = on ? '' : 'none'; $('mxP4PtsWrap').style.display = on ? '' : 'none'; }
function mxStructureFromForm() {
  const hasP4 = $('mxHasP4').checked;
  return {
    p1: +$('mxP1').value || 0, p2: +$('mxP2').value || 0, p3: +$('mxP3').value || 0, p4: hasP4 ? (+$('mxP4').value || 0) : 0,
    p1Points: +$('mxP1Pts').value || 0, p2Points: +$('mxP2Pts').value || 0, p3Points: +$('mxP3Pts').value || 0, p4Points: hasP4 ? (+$('mxP4Pts').value || 0) : 0,
  };
}
function mxPerQ(s, pt) { return s[pt] > 0 ? (s[pt + 'Points'] || 0) / s[pt] : 0; }
function mxFmt(x) { return String(Math.round((Number(x) || 0) * 100) / 100).replace('.', ','); }

async function loadMatrixList() {
  const box = $('matrixList');
  try {
    const list = await api('/api/admin/matrices');
    box.innerHTML = list.length ? list.map((m) => `
      <div class="flex" style="justify-content:space-between;border-bottom:1px dashed #e2e8f0;padding:6px 0">
        <span><b>${esc(m.title)}</b> <span class="muted">${esc([m.subject, m.grade].filter(Boolean).join(' • '))} — ${m.rows} nội dung — sửa ${m.updatedAt ? new Date(m.updatedAt).toLocaleDateString('vi-VN') : ''}</span></span>
        <span class="flex">
          <button class="btn secondary small" data-mx-open="${m.id}">Mở</button>
          <button class="btn secondary small" data-mx-word="${m.id}">⬇ Word</button>
          <button class="btn secondary small" data-mx-print="${m.id}">🖨 In</button>
          <button class="btn danger small" data-mx-del="${m.id}">Xoá</button>
        </span>
      </div>`).join('') : '<p class="muted">Chưa có ma trận nào — bấm "Tạo ma trận mới" để bắt đầu.</p>';
  } catch (e) { box.textContent = 'Không tải được danh sách ma trận: ' + e.message; }
}
$('matrixList').addEventListener('click', (e) => {
  const open = e.target.closest('[data-mx-open]');
  const print = e.target.closest('[data-mx-print]');
  const word = e.target.closest('[data-mx-word]');
  const del = e.target.closest('[data-mx-del]');
  if (open) mxOpenEditor(open.dataset.mxOpen);
  if (print) window.open('/print-matrix/' + print.dataset.mxPrint, '_blank');
  if (word) window.open('/api/admin/matrices/' + word.dataset.mxWord + '/word', '_blank');
  if (del) mxDeleteMatrix(del.dataset.mxDel);
});
async function mxDeleteMatrix(id) {
  if (!confirm('Xoá hẳn ma trận này?')) return;
  try {
    await api('/api/admin/matrices/' + id, { method: 'DELETE' });
    if (mxCurrent && mxCurrent.id === id) { mxCurrent = null; $('mxEditor').style.display = 'none'; }
    loadMatrixList();
  } catch (e) { alert('Xoá thất bại: ' + e.message); }
}
function mxFoldLegacyVDC(m) {
  // Ma trận soạn khi còn mức Vận dụng cao: dồn số câu VDC vào Vận
  // dụng và gộp câu chữ đặc tả, để tổng câu/điểm không đổi.
  for (const r of (m.rows || [])) {
    for (const part of ['p1', 'p2', 'p3', 'p4']) {
      const c = (r.counts || {})[part];
      if (!c) continue;
      if (c.VDC) c.VD = (Number(c.VD) || 0) + (Number(c.VDC) || 0);
      delete c.VDC;
    }
    if (r.spec && r.spec.VDC) {
      const vd = String(r.spec.VD || '').trim(), vdc = String(r.spec.VDC || '').trim();
      if (vdc && vdc !== vd) r.spec.VD = vd ? vd + ' ' + vdc : vdc;
      delete r.spec.VDC;
    }
  }
}
function mxNormalizeP2(m) {
  // Từ 06/12/2026 Phần II đếm theo Ý như bản đặc tả chuẩn. Ma trận cũ
  // chưa có cờ p2Mode mà tổng Phần II đúng bằng số CÂU cấu trúc là
  // nhập theo câu -> nhân 4 thành ý ngay khi mở (lưu lại là xong).
  const s = m.structure || {};
  const n2 = Number(s.p2) || 0;
  if (m.p2Mode === 'y' || !n2) { m.p2Mode = 'y'; return; }
  let sum = 0;
  for (const r of (m.rows || [])) for (const [lv] of MX_LV) sum += Number((((r.counts || {}).p2) || {})[lv]) || 0;
  if (sum === n2 && sum !== n2 * 4) {
    for (const r of (m.rows || [])) for (const [lv] of MX_LV) {
      const c = (r.counts || {}).p2;
      if (c) c[lv] = (Number(c[lv]) || 0) * 4;
    }
  }
  m.p2Mode = 'y';
}
function mxFillEditor(m) {
  mxFoldLegacyVDC(m);
  mxNormalizeP2(m);
  mxCurrent = m;
  $('mxEditor').style.display = 'block';
  $('mxEditorTitle').textContent = m.id ? 'Sửa ma trận: ' + m.title : 'Soạn ma trận mới';
  $('mxTitle').value = m.title || '';
  mxSetPick('mxSubjectSel', 'mxSubjectCustom', m.subject || '');
  mxSetPick('mxGradeSel', 'mxGradeCustom', m.grade || '');
  $('mxDuration').value = m.durationMin || '';
  $('mxOrg').value = m.org || '';
  $('mxExamType').value = m.examType || '';
  $('mxForm').value = m.form || '';
  $('mxScope').value = m.scope || '';
  $('mxNote').value = m.note || '';
  const s = m.structure || {};
  $('mxP1').value = s.p1 ?? 18; $('mxP2').value = s.p2 ?? 4; $('mxP3').value = s.p3 ?? 6; $('mxP4').value = s.p4 ?? 0;
  $('mxP1Pts').value = s.p1Points ?? 4.5; $('mxP2Pts').value = s.p2Points ?? 4; $('mxP3Pts').value = s.p3Points ?? 1.5; $('mxP4Pts').value = s.p4Points ?? 0;
  $('mxHasP4').checked = !!(m.hasP4 ?? ((s.p4 || 0) > 0 || (m.rows || []).some((r) => MX_LV.some(([lv]) => (((r.counts || {}).p4 || {})[lv] || 0) > 0))));
  mxApplyP4();
  if (!m.id) { const ls = mxLessonsFor(); if (ls && ls.flat.length && m.rows && m.rows[0]) m.rows[0].unit = ls.flat[0]; }
  mxRenderRows();
  mxUpdateSummary();
  $('mxMsg').textContent = '';
  $('mxEditor').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function mxUnitControl(r, i) {
  const ls = mxLessonsFor();
  const u = r.unit || '';
  if (!ls) return `<input type="text" class="mx-unit" data-i="${i}" value="${esc(u)}" placeholder="Nội dung ${i + 1} (bài)…" style="flex:1;margin:0">`;
  const isCustom = u && !ls.flat.includes(u);
  const groups = ls.groups.map(([chName, lessons]) =>
    `<optgroup label="${esc(chName)}">` +
    lessons.map((b) => `<option value="${esc(b)}" ${b === u ? 'selected' : ''}>${esc(b)}</option>`).join('') +
    `</optgroup>`).join('');
  const opts = `<option value="">— Chọn bài —</option>` + groups +
    `<option value="__custom" ${isCustom ? 'selected' : ''}>Khác (tự nhập)…</option>`;
  return `<span style="flex:1"><select class="mx-unit" data-i="${i}" style="margin:0">${opts}</select>` +
    `<input type="text" class="mx-unit-custom" data-i="${i}" value="${isCustom ? esc(u) : ''}" placeholder="Nhập nội dung khác…" style="margin:6px 0 0;display:${isCustom ? 'block' : 'none'}"></span>`;
}
function mxChapterShort(chName) { return String(chName || '').replace(/^Chương\s+\S+\.\s*/, ''); }
function mxTopicControl(r, i) {
  const ls = mxLessonsFor();
  const t = r.topic || '';
  if (!ls) return `<input type="text" class="mx-topic" data-i="${i}" value="${esc(t)}" placeholder="Chủ đề (tên chương)…" style="margin:0 0 6px">`;
  const chapters = [...new Set(ls.groups.map(([ch]) => mxChapterShort(ch)))];
  const isCustom = t && !chapters.includes(t);
  const opts = `<option value="">— Chọn chương (chủ đề) —</option>` +
    chapters.map((ch) => `<option value="${esc(ch)}" ${ch === t ? 'selected' : ''}>${esc(ch)}</option>`).join('') +
    `<option value="__custom" ${isCustom ? 'selected' : ''}>Khác (tự nhập)…</option>`;
  return `<span style="display:block;margin:0 0 6px"><select class="mx-topic" data-i="${i}" style="margin:0">${opts}</select>` +
    `<input type="text" class="mx-topic-custom" data-i="${i}" value="${isCustom ? esc(t) : ''}" placeholder="Nhập chủ đề khác…" style="margin:6px 0 0;display:${isCustom ? 'block' : 'none'}"></span>`;
}
function mxRenderRows() {
  $('mxRows').innerHTML = (mxCurrent.rows || []).map((r, i) => `
    <div class="mxrow" style="border:1px solid #e2e8f0;border-radius:10px;padding:10px;margin-bottom:10px">
      ${mxTopicControl(r, i)}
      <div class="flex">
        ${mxUnitControl(r, i)}
        <button class="btn danger small mx-delrow" data-i="${i}" type="button">Xoá dòng</button>
      </div>
      ${mxParts().map(([pt, pl]) => `
      <div style="margin-top:10px">
        <div><b>${pl} — ${pt === 'p2' ? 'số ý (mỗi câu 4 ý)' : 'số câu'}</b></div>
        <div class="flex" style="flex-wrap:nowrap;gap:6px;margin-top:2px">
        ${MX_LV.map(([lv, ln]) => `<label style="flex:1;display:flex;align-items:center;gap:4px;margin:0;font-weight:normal" title="${ln}">${lv}<input type="number" class="mx-cnt" data-i="${i}" data-p="${pt}" data-lv="${lv}" value="${(r.counts[pt] || {})[lv] || 0}" min="0" max="99" style="flex:1;min-width:0;margin:0"></label>`).join('')}
        </div>
      </div>`).join('')}
      <details style="margin-top:8px">
        <summary class="muted" style="cursor:pointer">Câu chữ bản đặc tả của nội dung này</summary>
        ${MX_LV.map(([lv, ln]) => `<label style="font-weight:normal">${ln}<textarea class="mx-spec" data-i="${i}" data-lv="${lv}" rows="2" placeholder="${esc(MX_SPEC_PH[lv])}">${esc(((r.spec || {})[lv] || '').trim() || MX_SPEC_DEFAULTS[lv])}</textarea></label>`).join('')}
      </details>
    </div>`).join('');
}
function mxCollect() {
  const rows = (mxCurrent.rows || []).map((r, i) => {
    const unitEl = document.querySelector(`.mx-unit[data-i="${i}"]`);
    let unitVal = unitEl ? unitEl.value : '';
    if (unitVal === '__custom') { const c = document.querySelector(`.mx-unit-custom[data-i="${i}"]`); unitVal = c ? c.value : ''; }
    const counts = {};
    for (const [pt] of MX_PT) {
      counts[pt] = {};
      for (const [lv] of MX_LV) {
        const inp = document.querySelector(`.mx-cnt[data-i="${i}"][data-p="${pt}"][data-lv="${lv}"]`);
        counts[pt][lv] = inp ? Math.max(0, Math.round(+inp.value || 0)) : 0;
      }
    }
    const spec = {};
    for (const [lv] of MX_LV) {
      const ta = document.querySelector(`.mx-spec[data-i="${i}"][data-lv="${lv}"]`);
      spec[lv] = ta ? ta.value : '';
    }
    const topicEl = document.querySelector(`.mx-topic[data-i="${i}"]`);
    let topicVal = topicEl ? topicEl.value : '';
    if (topicVal === '__custom') { const tc = document.querySelector(`.mx-topic-custom[data-i="${i}"]`); topicVal = tc ? tc.value : ''; }
    return { unit: unitVal, topic: topicVal.trim(), counts, spec };
  });
  return {
    id: mxCurrent.id || undefined,
    org: $('mxOrg').value.trim(), examType: $('mxExamType').value.trim(),
    timing: '', form: $('mxForm').value.trim(),
    scope: $('mxScope').value.trim(), note: $('mxNote').value.trim(),
    p2Mode: 'y',
    title: $('mxTitle').value.trim(), subject: mxSubjectValue(),
    grade: mxGradeValue(), durationMin: +$('mxDuration').value || '',
    hasP4: $('mxHasP4').checked,
    structure: mxStructureFromForm(), rows,
  };
}
function mxUpdateSummary() {
  if (!mxCurrent) return;
  const data = mxCollect();
  const s = data.structure;
  const perPart = {}; for (const [p] of MX_PT) perPart[p] = 0;
  const lvQ = { NB: 0, TH: 0, VD: 0 };
  let totQ = 0, totP = 0;
  const perOf = (pt) => pt === 'p2' ? (Number(s.p2Points) || 0) / Math.max(1, 4 * (Number(s.p2) || 0)) : mxPerQ(s, pt);
  for (const r of data.rows) for (const [pt] of MX_PT) for (const [lv] of MX_LV) {
    const c = r.counts[pt][lv] || 0;
    perPart[pt] += c; totQ += c; totP += c * perOf(pt); lvQ[lv] += c;
  }
  const chk = (pt, pl) => pt === 'p2'
    ? `${pl}: ${perPart[pt]}/${(s[pt] || 0) * 4} ý ${perPart[pt] === (s[pt] || 0) * 4 ? '✔' : '⚠️ lệch'}`
    : `${pl}: ${perPart[pt]}/${s[pt]} câu ${perPart[pt] === s[pt] ? '✔' : '⚠️ lệch'}`;
  $('mxSummary').innerHTML =
    `<b>Tổng: ${totQ} lệnh hỏi — ${mxFmt(totP)} điểm.</b> ` +
    mxParts().map(([pt, pl]) => chk(pt, pl)).join(' • ') + '<br>' +
    'Tỉ lệ theo lệnh hỏi: ' + MX_LV.map(([lv, ln]) => `${ln} ${totQ > 0 ? mxFmt(lvQ[lv] / totQ * 100) : 0}%`).join(' • ');
}
$('mxRows').addEventListener('input', mxUpdateSummary);
// Ô điền số câu: chạm vào là bôi đen sẵn số 0 để gõ số mới đè lên
// luôn, và tự bỏ số 0 ở đầu nếu lỡ thành "01" (bạn dặn 06/12/2026).
$('mxRows').addEventListener('focusin', (e) => {
  if (e.target.classList && e.target.classList.contains('mx-cnt')) {
    const inp = e.target;
    setTimeout(() => { try { inp.select(); } catch (_) {} }, 0);
  }
});
$('mxRows').addEventListener('input', (e) => {
  if (e.target.classList && e.target.classList.contains('mx-cnt') && /^0\d/.test(e.target.value)) {
    e.target.value = String(parseInt(e.target.value, 10) || 0);
  }
});
$('mxRows').addEventListener('click', (e) => {
  const del = e.target.closest('.mx-delrow');
  if (!del) return;
  mxCurrent.rows = mxCollect().rows;
  mxCurrent.rows.splice(+del.dataset.i, 1);
  mxRenderRows(); mxUpdateSummary();
});
for (const id of ['mxP1', 'mxP2', 'mxP3', 'mxP4', 'mxP1Pts', 'mxP2Pts', 'mxP3Pts', 'mxP4Pts']) $(id).addEventListener('input', mxUpdateSummary);
$('mxHasP4').addEventListener('change', () => { mxApplyP4(); if (mxCurrent) { mxCurrent.rows = mxCollect().rows; mxRenderRows(); mxUpdateSummary(); } });
for (const [selId, customId] of [['mxSubjectSel', 'mxSubjectCustom'], ['mxGradeSel', 'mxGradeCustom']]) {
  $(selId).addEventListener('change', () => { $(customId).style.display = $(selId).value === '__custom' ? 'block' : 'none'; mxRefreshChapterList(); });
  $(customId).addEventListener('change', mxRefreshChapterList);
}
$('mxRows').addEventListener('change', (e) => {
  const tSel = e.target.closest('select.mx-topic');
  if (tSel) {
    const tc = document.querySelector(`.mx-topic-custom[data-i="${tSel.dataset.i}"]`);
    if (tc) tc.style.display = tSel.value === '__custom' ? 'block' : 'none';
    return;
  }
  const sel = e.target.closest('select.mx-unit');
  if (!sel) return;
  const c = document.querySelector(`.mx-unit-custom[data-i="${sel.dataset.i}"]`);
  if (c) c.style.display = sel.value === '__custom' ? 'block' : 'none';
  const topicEl = document.querySelector(`select.mx-topic[data-i="${sel.dataset.i}"]`);
  if (topicEl && !topicEl.value && sel.value && sel.value !== '__custom') {
    const ls = mxLessonsFor();
    if (ls) {
      const g = ls.groups.find(([, lessons]) => lessons.includes(sel.value));
      if (g) topicEl.value = mxChapterShort(g[0]);
    }
  }
});
$('mxAddRowBtn').addEventListener('click', () => {
  mxCurrent.rows = mxCollect().rows;
  const r = mxBlankRow();
  const ls = mxLessonsFor();
  if (ls) {
    const used = new Set(mxCurrent.rows.map((x) => x.unit));
    const next = ls.flat.find((c) => !used.has(c));
    if (next) r.unit = next;
  }
  mxCurrent.rows.push(r);
  mxRenderRows(); mxUpdateSummary();
});
// Trộn nhanh không lưu đề: đọc file Word ngay trên máy, gửi lên trộn, tải
// zip về. Máy chủ không lưu đề này vào hệ thống.
async function doQuickShuffle() {
  const msg = document.getElementById('shQMsg');
  const fileInput = document.getElementById('shQFile');
  const file = fileInput.files && fileInput.files[0];
  if (!file) { msg.textContent = 'Hãy chọn file Word (.docx) trước.'; return; }
  const count = Math.min(24, Math.max(1, parseInt(document.getElementById('shQCount').value, 10) || 4));
  const startCode = Math.min(9999, Math.max(1, parseInt(document.getElementById('shQStart').value, 10) || 101));
  const btn = document.getElementById('shQGoBtn');
  btn.disabled = true;
  // Vòng xoay để giáo viên biết đề đang được trộn (anh Sinh yêu cầu
  // 04/12/2026); các thông báo kết quả/lỗi ghi đè sau đó sẽ thay thế nó.
  msg.innerHTML = '<span class="spinner"></span>Đang đọc file và trộn đề, chờ một chút…';
  try {
    // File nặng: nén hình ngay trên máy trước khi gửi, như bên tab Tải đề.
    let upFile = file;
    if (file.size > UPLOAD_DOCX_MAX) {
      msg.innerHTML = '<span class="spinner"></span>File hơi nặng — web đang tự nén hình trong file ngay trên máy, chờ một chút…';
      upFile = await shrinkDocxForUpload(file);
      if (upFile.size > UPLOAD_DOCX_MAX) { msg.textContent = HEAVY_FILE_MSG; return; }
      msg.innerHTML = '<span class="spinner"></span>Đang đọc file và trộn đề, chờ một chút…';
    }
    const dataUrl = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(upFile);
    });
    const docxBase64 = String(dataUrl).split(',')[1] || '';
    const qTitle = document.getElementById('shQTitle').value.trim();
    const qDuration = parseInt(document.getElementById('shQDuration').value, 10) || 45;
    const qSmas = document.getElementById('shQSmas').checked;
    const qTnmaker = document.getElementById('shQTnmaker').checked;
    const resp = await fetch('/api/admin/shuffle-quick', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ docxBase64, count, startCode, durationMinutes: qDuration, ...(qTitle ? { title: qTitle } : {}), ...(qSmas ? { smas: true } : {}), ...(qTnmaker ? { tnmaker: true } : {}) }),
    });
    if (!resp.ok) {
      if (resp.status === 413) throw new Error(HEAVY_FILE_MSG);
      const d = await resp.json().catch(() => ({}));
      throw new Error(d.error || 'Không trộn được đề');
    }
    const blob = await resp.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'tron-de-nhanh.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    msg.textContent = `Đã tạo ${count} mã đề (${startCode}–${startCode + count - 1}) kèm bảng đáp án${qSmas ? ' và phiếu soi Smastest' : ''}${qTnmaker ? ' và file đáp án TNMaker (dap-an-tnmaker.xlsx)' : ''}.${qTnmaker ? ' File TNMaker: nếu nạp trực tiếp vào app không được thì đưa file lên tnmaker.net lấy mã QR rồi quét trong app.' : ''}`;
  } catch (e) {
    msg.textContent = 'Lỗi: ' + e.message;
  } finally {
    btn.disabled = false;
  }
}
document.getElementById('shQGoBtn').addEventListener('click', doQuickShuffle);

// Thống kê sử dụng (chỉ quản trị): hiện trong cửa sổ nổi mở từ ô tab
// "Thống kê sử dụng"; máy chủ tự tính lại số liệu mỗi lần mở.
window.openUsageModal = () => { $('usageModal').style.display = 'flex'; loadUsageStats(); };
window.closeUsageModal = () => { $('usageModal').style.display = 'none'; };
$('usageModalClose').addEventListener('click', window.closeUsageModal);
$('usageModal').addEventListener('click', (e) => { if (e.target === $('usageModal')) window.closeUsageModal(); });
// Định dạng dung lượng: dưới 0,1 MB thì hiện KB cho dễ đọc, còn lại
// hiện MB với 2 số lẻ.
function fmtStorage(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return b + ' B';
  if (b < 0.1 * 1024 * 1024) return (b / 1024).toFixed(1).replace('.', ',') + ' KB';
  return (b / (1024 * 1024)).toFixed(2).replace('.', ',') + ' MB';
}
// Gửi cảnh báo cho một giáo viên (anh Sinh chốt tối 05/12/2026): nội
// dung có sẵn câu mẫu nhắc xoá bớt bài nộp cũ nhất, quản trị sửa thêm
// nếu muốn; giáo viên thấy ở đầu trang quản lý của họ.
window.notifyTeacher = async (id, name, mb) => {
  const def = `Dung lượng lưu trữ của bạn trên Trang Tri Thức - CMG đang ở mức ${mb}. Để giảm dung lượng, bạn vui lòng xoá bớt các bài nộp cũ nhất không còn cần nữa. Cảm ơn bạn!`;
  const message = prompt(`Gửi cảnh báo cho ${name}:`, def);
  if (message === null) return;
  if (!message.trim()) { alert('Nội dung cảnh báo đang trống, chưa gửi.'); return; }
  try {
    await api('/api/admin/users/' + id + '/notify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: message.trim() }),
    });
    alert('Đã gửi cảnh báo cho ' + name + ' ✓ — họ sẽ thấy ở đầu trang quản lý khi vào web.');
  } catch (e) { alert('Gửi cảnh báo thất bại: ' + e.message); }
};
async function loadUsageStats() {
  const box = document.getElementById('usageStats');
  if (!box) return;
  try {
    const d = await api('/api/admin/usage-stats');
    const rows = (d.rows || []).slice().sort((a, b) => (b.storageBytes || 0) - (a.storageBytes || 0) || b.submissions - a.submissions);
    const totE = rows.reduce((s, r) => s + r.exams, 0);
    const totS = rows.reduce((s, r) => s + r.submissions, 0);
    const totSh = rows.reduce((s, r) => s + (r.shuffles || 0), 0);
    const totMx = rows.reduce((s, r) => s + (r.matrices || 0), 0);
    const totMB = fmtStorage(d.totalStorageBytes !== undefined ? d.totalStorageBytes : rows.reduce((s, r) => s + (r.storageBytes || 0), 0));
    box.innerHTML = '<div style="overflow-x:auto"><table style="min-width:600px"><thead><tr><th>Giáo viên (' + rows.length + ')</th><th>Số đề đã đưa lên</th><th>Số lượt HS nộp</th><th>Số lượt trộn đề</th><th>Số ma trận đã tạo</th><th>Dung lượng đang lưu</th><th></th></tr></thead><tbody>' +
      rows.map((r) => `<tr><td>${esc(r.displayName)} (${esc(r.username)})</td><td>${r.exams}</td><td>${r.submissions}</td><td>${r.shuffles || 0}</td><td>${r.matrices || 0}</td><td><strong>${fmtStorage(r.storageBytes)}</strong></td><td>${r.username === 'admin' ? '' : `<button class="btn secondary small" onclick="notifyTeacher('${r.id}', '${esc(r.displayName)}', '${fmtStorage(r.storageBytes)}')">📩 Gửi cảnh báo</button>`}</td></tr>`).join('') +
      `<tr><td><strong>Tổng cộng</strong></td><td><strong>${totE}</strong></td><td><strong>${totS}</strong></td><td><strong>${totSh}</strong></td><td><strong>${totMx}</strong></td><td><strong>${totMB}</strong></td><td></td></tr>` +
      '</tbody></table></div>' +
      '<p class="muted" style="margin-top:6px">Dung lượng gồm đề, hình trong đề, bài nộp và ma trận của từng giáo viên. Tổng kho dữ liệu đang dùng chung một mức 250 MB.</p>';
  } catch (e) {
    box.textContent = 'Không tải được thống kê: ' + e.message;
  }
}
$('mxNewBtn').addEventListener('click', () => {
  mxFillEditor({ title: '', subject: 'Hóa học', grade: 'Lớp 12', durationMin: 45, structure: { p1: 18, p2: 4, p3: 6, p4: 0, p1Points: 4.5, p2Points: 4, p3Points: 1.5, p4Points: 0 }, rows: [mxBlankRow()] });
});
async function mxOpenEditor(id) {
  try { mxFillEditor(await api('/api/admin/matrices/' + id)); }
  catch (e) { alert('Không mở được ma trận: ' + e.message); }
}
$('mxSaveBtn').addEventListener('click', async () => {
  const msg = $('mxMsg');
  try {
    const saved = await api('/api/admin/matrices', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mxCollect()),
    });
    mxCurrent = saved;
    $('mxEditorTitle').textContent = 'Sửa ma trận: ' + saved.title;
    msg.className = 'ok'; msg.textContent = 'Đã lưu ma trận ✔';
    loadMatrixList();
  } catch (e) { msg.className = 'err'; msg.textContent = 'Lưu thất bại: ' + e.message; }
});
$('mxPrintBtn').addEventListener('click', () => {
  if (!mxCurrent || !mxCurrent.id) { $('mxMsg').className = 'err'; $('mxMsg').textContent = 'Hãy bấm Lưu ma trận trước rồi mới in.'; return; }
  window.open('/print-matrix/' + mxCurrent.id, '_blank');
});
$('mxWordBtn').addEventListener('click', async () => {
  const msg = $('mxMsg');
  try {
    const saved = await api('/api/admin/matrices', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mxCollect()),
    });
    mxCurrent = saved;
    $('mxEditorTitle').textContent = 'Sửa ma trận: ' + saved.title;
    msg.className = 'ok'; msg.textContent = 'Đã lưu — đang tải file Word…';
    loadMatrixList();
    window.open('/api/admin/matrices/' + saved.id + '/word', '_blank');
  } catch (e) { msg.className = 'err'; msg.textContent = 'Xuất Word thất bại: ' + e.message; }
});
$('mxDeleteBtn').addEventListener('click', () => {
  if (!mxCurrent || !mxCurrent.id) { $('mxEditor').style.display = 'none'; mxCurrent = null; return; }
  mxDeleteMatrix(mxCurrent.id);
});

// Nếu đã có cookie đăng nhập từ trước thì vào thẳng panel
showPanel();


// ----- Ngân hàng câu hỏi Hóa (riêng từng giáo viên) -----
// Chia 5 mục (bạn chốt 10/12/2026): Lớp 10, Lớp 11, Lớp 12, Ôn thi
// TNTHPT, Ôn HSG. Mục là trục chính của tab; bài/mức độ là nhãn phụ.
const QB_CATS = [['', 'Tất cả'], ['lop10', 'Lớp 10'], ['lop11', 'Lớp 11'], ['lop12', 'Lớp 12'], ['tnthpt', 'Ôn thi TNTHPT'], ['hsg', 'Ôn HSG']];
const QB_CAT_NAME = { lop10: 'Lớp 10', lop11: 'Lớp 11', lop12: 'Lớp 12', tnthpt: 'Ôn thi TNTHPT', hsg: 'Ôn HSG' };
const QB_CAT_GRADE = { lop10: '10', lop11: '11', lop12: '12', tnthpt: '12', hsg: '' };
let qbSummaries = null; // null = chưa tải
let qbCategory = ''; // mục đang xem, '' = tất cả
let qbEditId = null;
let qbEditImages = null; // giữ trường hình của câu đang sửa để lưu không làm mất hình
let qbSel = new Set(); // các câu đã tích chọn để ráp đề (đợt 2)

function qbEffCat(r) {
  return r.category || (r.grade === '10' ? 'lop10' : r.grade === '11' ? 'lop11' : r.grade === '12' ? 'lop12' : '');
}
function qbLessonsOf(grade) {
  const out = [];
  for (const [chapter, lessons] of (MX_LESSONS[grade] || [])) for (const lesson of lessons) out.push({ chapter, lesson });
  return out;
}
function qbFillLessonSelect(sel, grade, current, emptyLabel) {
  const items = qbLessonsOf(grade);
  sel.innerHTML = `<option value="">${esc(emptyLabel)}</option>` + items.map(({ chapter, lesson }) =>
    `<option value="${esc(lesson)}" data-chapter="${esc(chapter)}">${esc(lesson)}</option>`).join('');
  if (current) sel.value = current;
}
function qbChapterOfLesson(grade, lesson) {
  const f = qbLessonsOf(grade).find((x) => x.lesson === lesson);
  return f ? f.chapter : '';
}
async function loadQBank() {
  const sel = $('qbImpExam');
  const cur = sel.value;
  sel.innerHTML = '<option value="">— Chọn đề —</option>' + (examsCache || []).map((e) => `<option value="${esc(e.id)}">${esc(e.title || e.id)}</option>`).join('');
  if (cur) sel.value = cur;
  try {
    qbSummaries = await api('/api/admin/qbank');
  } catch (e) {
    $('qbMsg').className = 'err';
    $('qbMsg').textContent = 'Không tải được ngân hàng: ' + e.message;
    return;
  }
  renderQbCats();
  renderQBank();
}
function renderQbCats() {
  const counts = {};
  for (const r of (qbSummaries || [])) { const c = qbEffCat(r); counts[c] = (counts[c] || 0) + 1; }
  $('qbCats').innerHTML = QB_CATS.map(([cat, name]) => {
    const n = cat === '' ? (qbSummaries || []).length : (counts[cat] || 0);
    const active = qbCategory === cat;
    return `<button type="button" onclick="qbSetCategory('${cat}')" style="border:1px solid ${active ? '#0284c7' : '#bae6fd'};background:${active ? '#0284c7' : '#f0f9ff'};color:${active ? '#fff' : '#0369a1'};border-radius:999px;padding:6px 14px;cursor:pointer;font-size:14px">${esc(name)} • ${n} câu</button>`;
  }).join('');
}
window.qbSetCategory = (cat) => {
  qbCategory = cat;
  qbFillLessonSelect($('qbFilterLesson'), QB_CAT_GRADE[cat] || '', '', 'Tất cả bài');
  renderQbCats();
  renderQBank();
  qbOpenModal();
};
// Danh sách câu mở trong cửa sổ riêng (bạn yêu cầu 10/12/2026): ấn vào một
// mục của ngân hàng thì cửa sổ bật lên, trang phía sau không còn bị kéo dài
// theo danh sách 700+ câu nữa.
function qbOpenModal() {
  const counts = {};
  for (const r of (qbSummaries || [])) { const c = qbEffCat(r); counts[c] = (counts[c] || 0) + 1; }
  const n = qbCategory === '' ? (qbSummaries || []).length : (counts[qbCategory] || 0);
  $('qbModalTitle').textContent = `🏦 ${qbCategory ? QB_CAT_NAME[qbCategory] : 'Tất cả câu hỏi'} • ${n} câu`;
  $('qbModal').style.display = 'block';
  $('qbModal').scrollTop = 0;
  document.body.style.overflow = 'hidden';
}
function qbCloseModal() {
  const m = $('qbModal');
  if (m) m.style.display = 'none';
  document.body.style.overflow = '';
}
function qbFiltered() {
  const les = $('qbFilterLesson').value, lv = $('qbFilterLevel').value, tp = $('qbFilterType').value;
  const kw = $('qbSearch').value.trim().toLowerCase();
  return (qbSummaries || []).filter((r) =>
    (!qbCategory || qbEffCat(r) === qbCategory) &&
    (!les || r.lesson === les) &&
    (!lv || (lv === 'none' ? !r.level : r.level === lv)) &&
    (!tp || r.type === tp) &&
    (!kw || r.snippet.toLowerCase().includes(kw)));
}
function renderQBank() {
  if (!qbSummaries) return;
  const list = qbFiltered();
  $('qbCount').textContent = `Đang hiện ${list.length} câu${qbCategory ? ` trong mục ${QB_CAT_NAME[qbCategory]}` : ''} / tổng ${qbSummaries.length} câu trong ngân hàng của bạn.`;
  const typeName = { p1: 'Phần I', p2: 'Phần II', p3: 'Phần III' };
  const chip = (t) => `<span style="background:#f0f9ff;border:1px solid #bae6fd;border-radius:999px;padding:1px 8px">${esc(t)}</span>`;
  $('qbList').innerHTML = list.slice(0, 200).map((r) => `
    <div style="border-bottom:1px solid #e2e8f0;padding:10px 0">
      <div style="display:flex;gap:6px;flex-wrap:wrap;font-size:12px">
        ${chip(typeName[r.type] || r.type)}
        ${chip(QB_CAT_NAME[qbEffCat(r)] || 'Chưa phân mục')}
        ${chip(r.lesson || 'Chưa gắn bài')}
        ${chip(r.level || 'Chưa gắn mức')}
        ${r.hasImage ? chip('🖼 Có hình') : ''}
      </div>
      <div style="margin:6px 0">${esc(r.snippet)}${r.snippet.length >= 160 ? '…' : ''}</div>
      <div class="muted" style="font-size:13px">Đáp án: <b>${esc(r.answer)}</b>${r.source ? ` • Nguồn: ${esc(r.source)}` : ''}</div>
      <div style="margin-top:6px;display:flex;gap:6px;align-items:center;flex-wrap:wrap">
        <label style="display:flex;align-items:center;gap:4px;font-size:13px;cursor:pointer"><input type="checkbox" ${qbSel.has(r.id) ? 'checked' : ''} onchange="qbToggleSel('${r.id}', this.checked)" style="width:17px;height:17px"> Chọn ráp đề</label>
        <button class="btn secondary small" onclick="qbEdit('${r.id}')">✏️ Sửa</button>
        <button class="btn secondary small" style="color:#b91c1c" onclick="qbDelete('${r.id}')">🗑 Xoá</button>
      </div>
    </div>`).join('') || '<p class="muted">Chưa có câu nào trong mục này. Đóng cửa sổ này rồi nạp câu từ một đề có sẵn hoặc file Word ở phần “Nạp câu vào ngân hàng”.</p>';
  qbRenderSelInfo();
}
async function qbDeleteBulk(btn, cat, label) {
  const n = cat ? (qbSummaries || []).filter((r) => qbEffCat(r) === cat).length : (qbSummaries || []).length;
  if (!n) { alert('Không có câu nào để xoá.'); return; }
  if (!btn.dataset.armed) {
    btn.dataset.armed = '1';
    btn.textContent = `Ấn nữa để xoá hẳn ${n} câu ${label}`;
    setTimeout(() => { delete btn.dataset.armed; btn.textContent = btn.dataset.label; }, 8000);
    return;
  }
  delete btn.dataset.armed;
  btn.disabled = true; btn.textContent = 'Đang xoá…';
  try {
    const r = await api('/api/admin/qbank' + (cat ? '?category=' + encodeURIComponent(cat) : ''), { method: 'DELETE' });
    qbSel.clear();
    await loadQBank();
    if (cat) qbOpenModal();
    alert(`Đã xoá ${r.deleted} câu ${label}.`);
  } catch (e) { alert(e.message); }
  btn.disabled = false; btn.textContent = btn.dataset.label;
}
window.qbDelete = async (id) => {
  if (!confirm('Xoá câu này khỏi ngân hàng?')) return;
  try {
    await api('/api/admin/qbank/' + encodeURIComponent(id), { method: 'DELETE' });
    qbSel.delete(id);
    qbSummaries = (qbSummaries || []).filter((r) => r.id !== id);
    renderQbCats();
    renderQBank();
  } catch (e) { alert(e.message); }
};
window.qbEdit = async (id) => {
  try {
    const rec = await api('/api/admin/qbank/' + encodeURIComponent(id));
    qbOpenEditor(rec);
  } catch (e) { alert(e.message); }
};
function qbOpenEditor(rec) {
  qbEditId = rec ? rec.id : null;
  const q = rec ? rec.q : { question: '', explanation: '', options: { A: '', B: '', C: '', D: '' }, answer: 'A', items: [{ text: '', answer: 'S' }, { text: '', answer: 'S' }, { text: '', answer: 'S' }, { text: '', answer: 'S' }] };
  qbEditImages = rec ? { image: q.image || null, images: q.images || null } : null;
  const type = rec ? rec.type : 'p1';
  const cat = rec ? (rec.category || qbEffCat(rec)) : qbCategory;
  const items = q.items && q.items.length ? q.items : [{ text: '', answer: 'S' }, { text: '', answer: 'S' }, { text: '', answer: 'S' }, { text: '', answer: 'S' }];
  $('qbEditBox').innerHTML = `
    <h4 style="margin-top:0">${rec ? '✏️ Sửa câu hỏi' : '＋ Thêm câu hỏi mới'}</h4>
    <div style="display:flex;gap:6px;flex-wrap:wrap">
      <label style="flex:1;min-width:110px">Loại câu
        <select id="qbEType" ${rec ? 'disabled' : ''} style="width:100%">
          <option value="p1" ${type === 'p1' ? 'selected' : ''}>Phần I — trắc nghiệm</option>
          <option value="p2" ${type === 'p2' ? 'selected' : ''}>Phần II — đúng/sai</option>
          <option value="p3" ${type === 'p3' ? 'selected' : ''}>Phần III — trả lời ngắn</option>
        </select></label>
      <label style="flex:1;min-width:120px">Mục
        <select id="qbECategory" style="width:100%">
          <option value="">— Mục —</option>
          ${Object.keys(QB_CAT_NAME).map((c) => `<option value="${c}" ${cat === c ? 'selected' : ''}>${QB_CAT_NAME[c]}</option>`).join('')}
        </select></label>
      <label style="flex:2;min-width:170px">Bài
        <select id="qbELesson" style="width:100%"></select></label>
      <label style="flex:1;min-width:100px">Mức độ
        <select id="qbELevel" style="width:100%">
          <option value="">— Mức —</option>
          ${[['NB', 'Nhận biết'], ['TH', 'Thông hiểu'], ['VD', 'Vận dụng']].map(([v, t]) => `<option value="${v}" ${rec && rec.level === v ? 'selected' : ''}>${t}</option>`).join('')}
        </select></label>
    </div>
    <label>Nội dung câu hỏi
      <textarea id="qbEQuestion" rows="3" style="width:100%">${esc(q.question || '')}</textarea></label>
    <div id="qbEP1">
      ${['A', 'B', 'C', 'D'].map((L) => `<label>Phương án ${L}<input type="text" id="qbEOpt${L}" value="${esc((q.options || {})[L] || '')}" style="width:100%"></label>`).join('')}
      <label>Đáp án đúng
        <select id="qbEAnswer1">${['A', 'B', 'C', 'D'].map((L) => `<option value="${L}" ${q.answer === L ? 'selected' : ''}>${L}</option>`).join('')}</select></label>
    </div>
    <div id="qbEP2">
      ${items.map((it, i) => `<div style="display:flex;gap:6px;margin:4px 0">
        <input type="text" id="qbEItemText${i}" value="${esc(it.text || '')}" placeholder="Ý ${i + 1}" style="flex:1">
        <select id="qbEItemAns${i}"><option value="Đ" ${it.answer === 'Đ' ? 'selected' : ''}>Đúng</option><option value="S" ${it.answer !== 'Đ' ? 'selected' : ''}>Sai</option></select>
      </div>`).join('')}
    </div>
    <div id="qbEP3">
      <label>Đáp án (số hoặc chữ)<input type="text" id="qbEAnswer3" value="${esc(type === 'p3' ? String(q.answer ?? '') : '')}" style="width:100%"></label>
    </div>
    <label>Hướng dẫn giải
      <textarea id="qbEExplanation" rows="2" style="width:100%">${esc(q.explanation || '')}</textarea></label>
    <p style="display:flex;gap:6px;margin-bottom:0">
      <button class="btn small" id="qbESave" type="button">Lưu câu hỏi</button>
      <button class="btn secondary small" id="qbECancel" type="button">Huỷ</button>
    </p>`;
  $('qbEditBox').style.display = 'block';
  const catSel = $('qbECategory'), lessonSel = $('qbELesson');
  qbFillLessonSelect(lessonSel, QB_CAT_GRADE[catSel.value] || '', rec ? rec.lesson : '', '— Bài (không bắt buộc) —');
  catSel.addEventListener('change', () => qbFillLessonSelect(lessonSel, QB_CAT_GRADE[catSel.value] || '', '', '— Bài (không bắt buộc) —'));
  const typeSel = $('qbEType');
  const syncType = () => {
    const t = typeSel.value;
    $('qbEP1').style.display = t === 'p1' ? 'block' : 'none';
    $('qbEP2').style.display = t === 'p2' ? 'block' : 'none';
    $('qbEP3').style.display = t === 'p3' ? 'block' : 'none';
  };
  typeSel.addEventListener('change', syncType);
  syncType();
  $('qbECancel').addEventListener('click', () => { $('qbEditBox').style.display = 'none'; qbEditId = null; });
  $('qbESave').addEventListener('click', qbSaveEditor);
  $('qbEditBox').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
async function qbSaveEditor() {
  const type = $('qbEType').value;
  const category = $('qbECategory').value;
  const grade = QB_CAT_GRADE[category] || '';
  const lesson = $('qbELesson').value;
  const chapter = lesson ? qbChapterOfLesson(grade, lesson) : '';
  const q = { question: $('qbEQuestion').value, explanation: $('qbEExplanation').value };
  if (qbEditImages) {
    if (qbEditImages.image) q.image = qbEditImages.image;
    if (qbEditImages.images && qbEditImages.images.length) q.images = qbEditImages.images;
  }
  if (type === 'p1') {
    q.options = { A: $('qbEOptA').value, B: $('qbEOptB').value, C: $('qbEOptC').value, D: $('qbEOptD').value };
    q.answer = $('qbEAnswer1').value;
  } else if (type === 'p2') {
    q.items = [0, 1, 2, 3].map((i) => ({ text: $('qbEItemText' + i).value, answer: $('qbEItemAns' + i).value }));
  } else {
    q.answer = $('qbEAnswer3').value;
  }
  const payload = { type, category, lesson, chapter, level: $('qbELevel').value, q };
  try {
    if (qbEditId) {
      await api('/api/admin/qbank/' + encodeURIComponent(qbEditId), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    } else {
      await api('/api/admin/qbank', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    }
    $('qbEditBox').style.display = 'none';
    qbEditId = null;
    $('qbMsg').className = 'ok';
    $('qbMsg').textContent = 'Đã lưu câu hỏi ✔';
    await loadQBank();
  } catch (e) { alert(e.message); }
}
function qbImpLabels() {
  const category = $('qbImpCategory').value;
  const lesson = $('qbImpLesson').value;
  const chapter = lesson ? qbChapterOfLesson(QB_CAT_GRADE[category] || '', lesson) : '';
  return { category, lesson, chapter, level: $('qbImpLevel').value };
}
function qbImpReport(r) {
  let s = `Đã nạp thêm ${r.added} câu`;
  if (r.skippedDup) s += ` • bỏ ${r.skippedDup} câu trùng đã có`;
  if (r.skippedNoAnswer) s += ` • bỏ ${r.skippedNoAnswer} câu thiếu đáp án`;
  if (r.warnings && r.warnings.length) s += ` • file có ${r.warnings.length} cảnh báo đọc`;
  return s;
}
$('qbImpCategory').addEventListener('change', () => qbFillLessonSelect($('qbImpLesson'), QB_CAT_GRADE[$('qbImpCategory').value] || '', '', '— Bài (không bắt buộc) —'));
for (const id of ['qbFilterLesson', 'qbFilterLevel', 'qbFilterType']) $(id).addEventListener('change', renderQBank);
$('qbSearch').addEventListener('input', renderQBank);
$('qbAddBtn').addEventListener('click', () => qbOpenEditor(null));
$('qbImpExamBtn').addEventListener('click', async () => {
  const examId = $('qbImpExam').value;
  const msg = $('qbImpMsg');
  if (!examId) { msg.className = 'err'; msg.textContent = 'Hãy chọn một đề trước.'; return; }
  msg.className = 'muted'; msg.textContent = 'Đang nạp…';
  try {
    const r = await api('/api/admin/qbank/import-exam', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ examId, ...qbImpLabels() }) });
    msg.className = 'ok'; msg.textContent = qbImpReport(r) + ' ✔';
    await loadQBank();
  } catch (e) { msg.className = 'err'; msg.textContent = 'Nạp thất bại: ' + e.message; }
});
$('qbImpDocxBtn').addEventListener('click', () => {
  const f = $('qbImpFile').files[0];
  const msg = $('qbImpMsg');
  if (!f) { msg.className = 'err'; msg.textContent = 'Hãy chọn file Word trước.'; return; }
  msg.className = 'muted'; msg.textContent = 'Đang đọc và nạp file…';
  const rd = new FileReader();
  rd.onload = async () => {
    try {
      const docxBase64 = String(rd.result).split(',')[1] || '';
      const r = await api('/api/admin/qbank/import-docx', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ docxBase64, filename: f.name, ...qbImpLabels() }) });
      msg.className = 'ok'; msg.textContent = qbImpReport(r) + ' ✔';
      await loadQBank();
    } catch (e) { msg.className = 'err'; msg.textContent = 'Nạp thất bại: ' + e.message; }
  };
  rd.onerror = () => { msg.className = 'err'; msg.textContent = 'Không đọc được file.'; };
  rd.readAsDataURL(f);
});
$('qbAiTagBtn').addEventListener('click', async () => {
  if (!qbCategory) { alert('Hãy bấm vào một mục (Lớp 10, Lớp 11, Lớp 12 hoặc Ôn thi TNTHPT) ở phía trên trước, để AI gắn nhãn theo đúng danh sách bài của mục đó.'); return; }
  if (qbCategory === 'hsg') { alert('Mục Ôn HSG không gắn theo bài SGK nên AI không gắn nhãn bài cho mục này; mức độ bạn tự gắn khi sửa từng câu nhé.'); return; }
  const grade = QB_CAT_GRADE[qbCategory];
  const targets = (qbSummaries || []).filter((r) => qbEffCat(r) === qbCategory && (!r.lesson || !r.level)).slice(0, 40);
  if (!targets.length) { alert('Không có câu chưa gắn nhãn nào trong mục này.'); return; }
  const items = qbLessonsOf(grade);
  const lessonChapter = {};
  for (const x of items) lessonChapter[x.lesson] = x.chapter;
  const btn = $('qbAiTagBtn');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = `🤖 AI đang gắn nhãn cho ${targets.length} câu…`;
  try {
    const r = await api('/api/admin/qbank/ai-tag', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: targets.map((t) => t.id), lessons: items.map((x) => x.lesson), lessonChapter }) });
    $('qbMsg').className = 'ok';
    $('qbMsg').textContent = `AI đã gắn nhãn cho ${r.updated}/${targets.length} câu ✔`;
    await loadQBank();
  } catch (e) { alert(e.message); }
  btn.disabled = false;
  btn.textContent = old;
});

// ===== Ngân hàng câu hỏi đợt 2: chọn câu → ráp đề online / xuất Word =====
// Cửa sổ danh sách câu: nút Đóng, ấn ra ngoài khung, hoặc phím Esc đều đóng được.
$('qbModalCloseBtn').addEventListener('click', qbCloseModal);
$('qbModal').addEventListener('click', (e) => { if (e.target === $('qbModal')) qbCloseModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('qbModal').style.display !== 'none') qbCloseModal(); });
// Khung ráp đề mặc định đóng; ấn nút mới bật ra (bạn yêu cầu 10/12/2026).
$('qbAsmToggleBtn').addEventListener('click', () => {
  const panel = $('qbAsmPanel');
  panel.style.display = panel.style.display === 'none' ? '' : 'none';
});
$('qbAsmCloseBtn').addEventListener('click', () => { $('qbAsmPanel').style.display = 'none'; });
function qbSelectedIds() {
  return (qbSummaries || []).filter((r) => qbSel.has(r.id)).map((r) => r.id);
}
function qbRenderSelInfo() {
  const el = $('qbSelInfo');
  if (!el) return;
  const sel = (qbSummaries || []).filter((r) => qbSel.has(r.id));
  const tgl = $('qbAsmToggleBtn');
  if (tgl) tgl.textContent = `🧩 Ráp đề từ các câu đã chọn (${sel.length} câu)`;
  if (!sel.length) {
    el.textContent = 'Chưa chọn câu nào — tích ô “Chọn ráp đề” ở mỗi câu trong danh sách, hoặc dùng các nút chọn nhanh dưới đây.';
    return;
  }
  const c = { p1: 0, p2: 0, p3: 0 };
  for (const r of sel) c[r.type] = (c[r.type] || 0) + 1;
  el.textContent = `Đã chọn ${sel.length} câu (Phần I: ${c.p1} • Phần II: ${c.p2} • Phần III: ${c.p3}).`;
}
window.qbToggleSel = (id, on) => {
  if (on) qbSel.add(id); else qbSel.delete(id);
  qbRenderSelInfo();
};
$('qbPickFilteredBtn').addEventListener('click', () => {
  for (const r of qbFiltered()) qbSel.add(r.id);
  renderQBank();
  qbRenderSelInfo();
});
$('qbClearSelBtn').addEventListener('click', () => {
  qbSel.clear();
  renderQBank();
  qbRenderSelInfo();
});
$('qbRandomBtn').addEventListener('click', () => {
  const want = { p1: parseInt($('qbRnd1').value, 10) || 0, p2: parseInt($('qbRnd2').value, 10) || 0, p3: parseInt($('qbRnd3').value, 10) || 0 };
  if (!want.p1 && !want.p2 && !want.p3) { alert('Hãy nhập số câu muốn chọn ngẫu nhiên cho ít nhất một phần.'); return; }
  const pool = qbFiltered();
  qbSel = new Set();
  const short = [];
  for (const t of ['p1', 'p2', 'p3']) {
    if (!want[t]) continue;
    const arr = pool.filter((r) => r.type === t);
    for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
    if (arr.length < want[t]) short.push(`Phần ${t === 'p1' ? 'I' : t === 'p2' ? 'II' : 'III'} chỉ có ${arr.length} câu đang hiện (bạn xin ${want[t]})`);
    for (const r of arr.slice(0, want[t])) qbSel.add(r.id);
  }
  renderQBank();
  qbRenderSelInfo();
  const msg = $('qbAsmMsg');
  msg.className = short.length ? 'err' : 'ok';
  msg.textContent = short.length ? ('Đã chọn được ' + qbSel.size + ' câu. Lưu ý: ' + short.join('; ') + '.') : `Đã chọn ngẫu nhiên ${qbSel.size} câu ✔`;
});
function qbAsmPayload() {
  return {
    ids: qbSelectedIds(),
    title: $('qbAsmTitle').value.trim(),
    id: $('qbAsmId').value.trim(),
    durationMinutes: parseInt($('qbAsmDur').value, 10) || 50,
    code: parseInt($('qbAsmCode').value, 10) || 101,
  };
}
$('qbAssembleBtn').addEventListener('click', async () => {
  const msg = $('qbAsmMsg');
  const payload = qbAsmPayload();
  if (!payload.ids.length) { msg.className = 'err'; msg.textContent = 'Chưa chọn câu nào để ráp đề.'; return; }
  if (!payload.title) { msg.className = 'err'; msg.textContent = 'Hãy nhập tên đề.'; return; }
  const btn = $('qbAssembleBtn');
  btn.disabled = true;
  msg.className = 'muted'; msg.textContent = 'Đang tạo đề…';
  try {
    const r = await api('/api/admin/qbank/assemble', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    msg.className = 'ok';
    msg.innerHTML = `Đã tạo đề <b>${esc(r.exam.title)}</b> (Phần I: ${r.exam.counts.p1} • Phần II: ${r.exam.counts.p2} • Phần III: ${r.exam.counts.p3}). Link cho học sinh: <b>${esc(location.origin + r.link)}</b>. Đề đang ${r.exam.active ? 'MỞ' : 'TẮT'} — chỉnh thêm (lịch mở, đảo đề, phân lớp…) ở tab Cài đặt đề.`;
    try { examsCache = await api('/api/admin/exams?fresh=1'); renderExams(); } catch { /* giữ danh sách cũ */ }
  } catch (e) { msg.className = 'err'; msg.textContent = 'Tạo đề thất bại: ' + e.message; }
  btn.disabled = false;
});
$('qbExportBtn').addEventListener('click', async () => {
  const msg = $('qbAsmMsg');
  const payload = qbAsmPayload();
  if (!payload.ids.length) { msg.className = 'err'; msg.textContent = 'Chưa chọn câu nào để xuất.'; return; }
  const btn = $('qbExportBtn');
  btn.disabled = true;
  msg.className = 'muted'; msg.textContent = 'Đang tạo file Word…';
  try {
    const resp = await fetch('/api/admin/qbank/export-word', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    if (!resp.ok) {
      const d = await resp.json().catch(() => ({}));
      throw new Error(d.error || 'Không xuất được file');
    }
    const blob = await resp.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'de-tu-ngan-hang.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    msg.className = 'ok';
    msg.textContent = `Đã xuất file zip gồm đề mã ${payload.code} (file de-${payload.code}.docx) và bang-dap-an.docx ✔`;
  } catch (e) { msg.className = 'err'; msg.textContent = 'Xuất file thất bại: ' + e.message; }
  btn.disabled = false;
});

// Chống ấn nhiều lần (22/12/2026, bạn phản ánh nút Bật đề): mọi nút thao
// tác bất đồng bộ trong trang quản trị, ấn một lần là nút mờ đi kèm dấu …
// và không ấn lại được cho tới khi xong, tránh tưởng chưa ăn rồi ấn thêm
// thành thao tác ngược (bật/tắt qua lại, xoá/lưu hai lần).
(() => {
  const names = ['toggleUser', 'resetUserPw', 'deleteUser', 'saveShuffleSettings',
    'saveEssaySettings', 'saveCodeSettings', 'saveSubject', 'savePartScores',
    'saveAnswerSettings', 'runAiReview', 'bulkDeleteSelected', 'deleteExam',
    'saveOverallComment', 'gradeEssay', 'runAiGrade', 'clearEssay', 'delSub',
    'notifyTeacher', 'qbDelete', 'dismissNotice'];
  for (const name of names) {
    const orig = window[name];
    if (typeof orig !== 'function' || orig._busyWrapped) continue;
    const wrapped = async function (...args) {
      const btn = (window.event && window.event.currentTarget) || document.activeElement;
      const isBtn = btn && btn.tagName === 'BUTTON';
      if (isBtn && btn.disabled) return;
      const oldText = isBtn ? btn.textContent : '';
      if (isBtn) { btn.disabled = true; btn.textContent = oldText + ' …'; }
      try { return await orig.apply(this, args); }
      finally {
        if (isBtn && btn.isConnected) { btn.disabled = false; btn.textContent = oldText; }
      }
    };
    wrapped._busyWrapped = true;
    window[name] = wrapped;
  }
})();

(() => {
  const all = $('qbDeleteAllBtn');
  if (all) { all.dataset.label = all.textContent; all.addEventListener('click', () => qbDeleteBulk(all, '', 'toàn bộ ngân hàng')); }
  const cat = $('qbDeleteCatBtn');
  if (cat) { cat.dataset.label = cat.textContent; cat.addEventListener('click', () => qbDeleteBulk(cat, qbCategory, qbCategory ? `mục ${QB_CAT_NAME[qbCategory]}` : 'toàn bộ ngân hàng')); }
})();
