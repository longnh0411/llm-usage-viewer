// Stub cho phần ghi log usage của 9Router.
// Bản rút gọn không port DB thống kê 9Router (quyết định: bỏ thống kê 9router),
// nên các hook ghi log request trở thành no-op.

/** Ghi 1 dòng log request — no-op. */
export function appendRequestLog() {
  return Promise.resolve();
}

/** Đánh dấu request đang chạy / đã xong — no-op. */
export function trackPendingRequest() {
  // no-op
}
