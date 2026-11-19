export const fmtInt = (n: number | null | undefined): string =>
  (n ?? 0).toLocaleString('vi-VN');

/** Token gọn: 1234567 → "1,23 M" */
export const fmtTokens = (n: number | null | undefined): string => {
  const v = n ?? 0;
  if (v >= 1_000_000_000) return (v / 1_000_000_000).toFixed(2) + ' B';
  if (v >= 1_000_000) return (v / 1_000_000).toFixed(v >= 10_000_000 ? 1 : 2) + ' M';
  if (v >= 1_000) return (v / 1_000).toFixed(v >= 100_000 ? 0 : 1) + ' K';
  return String(v);
};

export const fmtExact = (n: number | null | undefined): string =>
  (n ?? 0).toLocaleString('vi-VN') + ' token';

export const fmtBytes = (n: number | null | undefined): string => {
  const v = n ?? 0;
  if (v >= 1_048_576) return (v / 1_048_576).toFixed(1) + ' MB';
  if (v >= 1_024) return (v / 1_024).toFixed(0) + ' KB';
  return String(v) + ' B';
};

export const fmtMs = (ms: number | null | undefined): string => {
  const v = ms ?? 0;
  if (v >= 3_600_000) return (v / 3_600_000).toFixed(1) + ' h';
  if (v >= 60_000) return (v / 60_000).toFixed(1) + ' phút';
  if (v >= 1_000) return (v / 1_000).toFixed(1) + ' s';
  return String(v) + ' ms';
};

export const fmtDateTime = (ts: number | null | undefined): string =>
  ts
    ? new Date(ts).toLocaleString('vi-VN', {
        day: '2-digit',
        month: '2-digit',
        year: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';

export const fmtRelative = (ts: number | null | undefined): string => {
  if (!ts) return '—';
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60_000);
  if (min < 60) return `${min} phút trước`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} giờ trước`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} ngày trước`;
  return fmtDateTime(ts);
};

export const fmtSourceBytes = (n: number): string => {
  if (n >= 1_048_576) return (n / 1_048_576).toFixed(0) + ' MB';
  if (n >= 1_024) return (n / 1_024).toFixed(0) + ' KB';
  return n + ' B';
};

/** tách số + đơn vị kiểu mockup: 413.1 M / 1.06 B / 776 K */
export const fmtSplit = (v: number): { num: string; unit: string } => {
  const av = Math.abs(v);
  if (av >= 1_000_000_000) return { num: (v / 1_000_000_000).toFixed(2), unit: 'B' };
  if (av >= 1_000_000) return { num: (v / 1_000_000).toFixed(1), unit: 'M' };
  if (av >= 1_000) return { num: Math.round(v / 1_000).toString(), unit: 'K' };
  return { num: fmtInt(v), unit: '' };
};
