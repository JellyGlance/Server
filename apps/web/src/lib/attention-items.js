// Home "Needs Attention" helpers. The ops digest can report the same problem many times (for example
// one "Discord delivery failed" row per failed webhook send), so repeats are merged into one chip.

export function groupAttentionItems(items) {
  const groups = new Map();
  for (const item of items || []) {
    if (!item || !item.key) continue;
    const existing = groups.get(item.key);
    if (existing) {
      existing.count += 1;
      if (!existing.to && item.to) existing.to = item.to;
    } else {
      groups.set(item.key, { ...item, count: 1 });
    }
  }
  return [...groups.values()];
}

export function attentionItemLabel(item) {
  return item.count > 1 ? `${item.label} ×${item.count}` : item.label;
}

export function dismissAllAttention(dismissedAlerts, items, now = new Date()) {
  const stamp = now.toISOString();
  const next = { ...(dismissedAlerts || {}) };
  for (const item of items || []) {
    if (item?.key) next[item.key] = stamp;
  }
  return next;
}
