// "Compared with the previous period" for the Statistics summary. The API counts plays over the last
// N days, so the previous N days are the last 2N minus the last N; no extra endpoint is needed.

const playsOf = (row = {}) => Number(row.Plays ?? row.Count ?? 0);
const isDirect = (row = {}) => String(row.Name || "").toLowerCase() === "directplay";
const isTranscode = (row = {}) => String(row.Name || "").toLowerCase().startsWith("transcode");

function sums(rows = []) {
  const list = Array.isArray(rows) ? rows : [];
  return {
    total: list.reduce((sum, row) => sum + playsOf(row), 0),
    direct: list.filter(isDirect).reduce((sum, row) => sum + playsOf(row), 0),
    transcode: list.filter(isTranscode).reduce((sum, row) => sum + playsOf(row), 0),
  };
}

const share = (part, total) => (total ? Math.round((part / total) * 100) : null);

// current: method stats for the last N days; doubled: the same for the last 2N days.
export function comparePeriods(current, doubled) {
  const now = sums(current);
  const both = sums(doubled);
  const before = { total: Math.max(0, both.total - now.total), direct: Math.max(0, both.direct - now.direct), transcode: Math.max(0, both.transcode - now.transcode) };
  const nowDirect = share(now.direct, now.total);
  const beforeDirect = share(before.direct, before.total);
  const nowTranscode = share(now.transcode, now.total);
  const beforeTranscode = share(before.transcode, before.total);
  return {
    previousTotal: before.total,
    // Percent change in plays; null when the previous period had none (no meaningful percentage).
    totalChange: before.total ? Math.round(((now.total - before.total) / before.total) * 100) : null,
    // Change in percentage points for the shares.
    directChange: nowDirect != null && beforeDirect != null ? nowDirect - beforeDirect : null,
    transcodeChange: nowTranscode != null && beforeTranscode != null ? nowTranscode - beforeTranscode : null,
  };
}

export function signed(value) {
  if (value == null) return "";
  return value > 0 ? `+${value}` : `${value}`;
}
