'use strict';
/*
 * Điểm vào cho Vercel (serverless function).
 * Toàn bộ logic nằm ở server.js; file này chỉ xuất lại handler của server.js
 * để Vercel gọi theo từng request. Khi chạy bằng `node server.js` thì không dùng file này.
 */
module.exports = require('../server');
