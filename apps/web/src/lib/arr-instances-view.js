// Pure helpers for the Arr instances panel on Automation Health.

const OVERLAP_LABELS = { radarr: "Compare Radarr instances", sonarr: "Compare Sonarr instances" };

// ok means reachable with no error-level health warning.
export function instanceSummary(instance = {}) {
  const errors = (instance.health || []).filter((row) => row.type === "error").length;
  const warnings = (instance.health || []).filter((row) => row.type === "warning").length;
  return { ok: Boolean(instance.ok) && errors === 0, errors, warnings };
}

// The comparison is offered only for a kind with two or more connected instances.
export function overlapKinds(instances = []) {
  return Object.keys(OVERLAP_LABELS)
    .filter((kind) => instances.filter((instance) => instance.kind === kind).length > 1)
    .map((kind) => ({ kind, label: OVERLAP_LABELS[kind] }));
}

export function formatBytes(bytes) {
  if (bytes == null || bytes === "") return "—";
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size >= 100 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}
