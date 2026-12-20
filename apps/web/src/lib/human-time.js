// Keeps a duration readable: the largest non-zero unit, plus the next one only while the largest
// is small ("1 day 2 hours", "41 minutes", "85 days"). parts are [value, unit] pairs, largest first.
export function significantParts(parts) {
  const nonZero = parts.filter(([value]) => Number(value) > 0);
  if (!nonZero.length) return [];
  const [first, second] = nonZero;
  const next = parts[parts.indexOf(first) + 1];
  return Number(first[0]) < 10 && second && second === next ? [first, second] : [first];
}

// Seconds split into day/hour/minute/second parts for significantParts.
export function splitSeconds(totalSeconds, { days = true } = {}) {
  const total = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const d = days ? Math.floor(total / 86400) : 0;
  const h = Math.floor((total - d * 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [
    [d, "day"],
    [h, "hour"],
    [m, "minute"],
    [s, "second"],
  ];
}
