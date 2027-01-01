// Progress of the first sync started from the setup wizard, so the last setup step can show a
// progress bar instead of sending people to an empty dashboard. The stages run one after another
// (see queueFirstRunJellyfinTasks); task workers' status messages arrive through ws.onUpdate.

// weight: rough share of the total time, so the bar moves at a realistic pace (the full library
// sync is most of the work).
const STEPS = [
  { key: "JellyfinSync", label: "Libraries and users", wsTag: "FullSyncTask", weight: 70 },
  { key: "PartialJellyfinSync", label: "Recently added", wsTag: "PartialSyncTask", weight: 10 },
  { key: "JellyfinPlaybackReportingPluginSync", label: "Playback history", wsTag: "PlaybackSyncTask", weight: 15 },
  { key: "RefreshDashboardStats", label: "Dashboard stats", wsTag: null, weight: 5 },
];

function freshState() {
  return {
    status: "idle",
    startedAt: null,
    finishedAt: null,
    steps: STEPS.map((step) => ({ key: step.key, label: step.label, weight: step.weight, status: "pending", detail: "", fraction: 0, startedAt: null, finishedAt: null })),
  };
}

let state = freshState();

function stepFor(key) {
  return state.steps.find((step) => step.key === key) || null;
}

function start() {
  state = freshState();
  state.status = "running";
  state.startedAt = new Date().toISOString();
}

function stepStarted(key) {
  const step = stepFor(key);
  if (!step) return;
  step.status = "running";
  step.startedAt = new Date().toISOString();
  step.detail = "";
  step.fraction = 0;
}

// Sync messages such as "Syncing Library : TV Shows (17/19) - 3.78%" say how far a stage is:
// item 17 of 19, 3.78% through it. Returns 0..1, or null when the message has no position.
function fractionFrom(text) {
  const position = /\((\d+)\s*\/\s*(\d+)\)/.exec(text);
  if (!position) return null;
  const index = Number(position[1]);
  const total = Number(position[2]);
  if (!(total > 0) || index < 1) return null;
  const within = /([\d.]+)\s*%/.exec(text.slice(position.index + position[0].length));
  const inner = within ? Math.min(Math.max(Number(within[1]) / 100, 0), 1) : 0;
  return Math.min((index - 1 + inner) / total, 0.99);
}

// Idempotent: a task can report both completion and exit.
function stepFinished(key, status = "done") {
  const step = stepFor(key);
  if (!step || !["running", "pending"].includes(step.status)) return;
  step.status = status;
  step.finishedAt = new Date().toISOString();
}

function finish() {
  if (state.status !== "running") return;
  state.status = state.steps.some((step) => step.status === "failed") ? "finished_with_errors" : "complete";
  state.finishedAt = new Date().toISOString();
}

function message(tag, payload) {
  if (state.status !== "running") return;
  const def = STEPS.find((step) => step.wsTag && step.wsTag === tag);
  const step = def && stepFor(def.key);
  if (!step || step.status !== "running") return;
  const text = typeof payload === "string" ? payload : payload?.message;
  if (typeof text === "string" && text.trim()) {
    step.detail = text.trim().slice(0, 160);
    const fraction = fractionFrom(step.detail);
    // Only forward: a later message about a smaller sub-task never moves the bar back.
    if (fraction !== null && fraction > step.fraction) step.fraction = fraction;
  }
}

// Share of the work done, by stage weight: finished stages count fully, the running one by how far
// its messages say it is (a small head start when it has not said yet).
function percent(snapshotState = state) {
  if (snapshotState.status === "complete" || snapshotState.status === "finished_with_errors") return 100;
  const total = snapshotState.steps.reduce((sum, step) => sum + (step.weight || 1), 0);
  const done = snapshotState.steps.reduce((sum, step) => {
    const weight = step.weight || 1;
    if (["done", "failed", "skipped"].includes(step.status)) return sum + weight;
    if (step.status === "running") return sum + weight * Math.max(step.fraction || 0, 0.03);
    return sum;
  }, 0);
  return Math.min(99, Math.round((done / total) * 100));
}

function snapshot() {
  return { ...state, steps: state.steps.map((step) => ({ ...step })), percent: percent() };
}

let unsubscribe = null;
function listen(ws = require("../ws")) {
  if (!unsubscribe && typeof ws.onUpdate === "function") unsubscribe = ws.onUpdate(message);
}

module.exports = { STEPS, start, stepStarted, stepFinished, finish, message, percent, snapshot, listen, fractionFrom };
