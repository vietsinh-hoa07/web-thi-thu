// Đăng ký tài khoản giáo viên bằng email: bước 1 gửi mã xác thực, bước 2
// nhập mã để tạo tài khoản (dùng ngay, hoặc chờ duyệt nếu quản trị bật).
const $ = (id) => document.getElementById(id);

async function api(path, body) {
  const r = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Có lỗi xảy ra, thầy/cô thử lại sau.');
  return d;
}

// Chưa cấu hình gửi mail thì báo ngay, khỏi để giáo viên điền form vô ích.
// Nếu quản trị đang bật chế độ duyệt tài khoản thì đổi câu chữ cho khớp.
fetch('/api/register/status').then((r) => r.json()).then((d) => {
  if (!d.configured) {
    $('rgErr1').textContent = 'Tính năng đăng ký bằng email chưa được bật — thầy/cô liên hệ quản trị để được cấp tài khoản.';
    $('rgSendBtn').disabled = true;
  }
  if (d.requireApproval) {
    $('rgNote').innerHTML = 'Điền thông tin, hệ thống sẽ gửi <b>mã xác thực 6 số</b> về email của thầy/cô. Sau khi xác thực, tài khoản ở trạng thái <b>chờ quản trị duyệt</b> — được duyệt xong mới đăng nhập được.';
  }
}).catch(() => {});

$('rgSendBtn').addEventListener('click', async () => {
  const err = $('rgErr1');
  err.textContent = '';
  const payload = {
    displayName: $('rgName').value.trim(),
    school: $('rgSchool').value.trim(),
    subject: $('rgSubject').value.trim(),
    email: $('rgEmail').value.trim(),
    username: $('rgUsername').value.trim(),
    password: $('rgPassword').value,
  };
  if (!payload.displayName || !payload.email || !payload.username || !payload.password) {
    err.textContent = 'Thầy/cô hãy điền đủ: họ tên, email, tên đăng nhập và mật khẩu.';
    return;
  }
  $('rgSendBtn').disabled = true;
  $('rgSendBtn').textContent = 'Đang gửi mã…';
  try {
    await api('/api/register/request', payload);
    $('rgEmailEcho').textContent = payload.email;
    $('step1').style.display = 'none';
    $('step2').style.display = 'block';
    $('rgCode').focus();
  } catch (e) {
    err.textContent = e.message;
    $('rgSendBtn').disabled = false;
    $('rgSendBtn').textContent = 'Gửi mã xác thực về email';
  }
});

$('rgVerifyBtn').addEventListener('click', async () => {
  const err = $('rgErr2');
  err.textContent = '';
  const code = $('rgCode').value.trim();
  if (!/^\d{6}$/.test(code)) { err.textContent = 'Mã xác thực gồm 6 chữ số.'; return; }
  $('rgVerifyBtn').disabled = true;
  try {
    const d = await api('/api/register/verify', { email: $('rgEmail').value.trim(), code });
    if (d.pending) {
      $('rgDoneText').innerHTML = 'Tài khoản của thầy/cô đã được tạo và đang <b>chờ quản trị duyệt</b>. Khi được duyệt, thầy/cô đăng nhập tại <a href="/admin">trang quản lý</a> bằng tên đăng nhập và mật khẩu vừa đăng ký.';
    }
    $('step2').style.display = 'none';
    $('step3').style.display = 'block';
  } catch (e) {
    err.textContent = e.message;
    $('rgVerifyBtn').disabled = false;
  }
});

$('rgBack').addEventListener('click', (e) => {
  e.preventDefault();
  $('step2').style.display = 'none';
  $('step1').style.display = 'block';
  $('rgSendBtn').disabled = false;
  $('rgSendBtn').textContent = 'Gửi mã xác thực về email';
});
