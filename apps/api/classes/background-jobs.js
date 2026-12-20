// Light in-process jobs that run every few minutes: the daily calendar digest and
// scheduled collection builders. Each job decides for itself whether it is due.
const CHECK_EVERY_MS = 10 * 60 * 1000;
const SCHEDULE_CHECK_EVERY_MS = 60 * 1000;
let timer = null;
let scheduleTimer = null;
let running = false;
let scheduleRunning = false;

// The backup schedule is minute-accurate, so it has its own check. Whether it starts anything is decided in backup-run
// (schedule enabled and due, JG_DISABLE_SERVER_AUTOMATION not set).
async function scheduleTick() {
  if (scheduleRunning) return;
  scheduleRunning = true;
  try {
    await require("./backup-run").maybeRunScheduledBackup();
  } catch (error) {
    console.error("[BACKGROUND] Scheduled backup check failed:", error.message);
  } finally {
    scheduleRunning = false;
  }
}

async function tick() {
  if (running) return;
  running = true;
  try {
    const feed = require("./calendar-feed");
    await feed.maybeSendDigest().catch((error) => console.error("[BACKGROUND] Calendar digest failed:", error.message));
    const libraryTools = require("./library-tools");
    await libraryTools.maybeRunUpgradeBatch().catch((error) => console.error("[BACKGROUND] Upgrade searches failed:", error.message));
    // Letterboxd diaries, friends and watchlists for linked accounts (see letterboxd).
    await require("./letterboxd").maybeSync().catch((error) => console.error("[BACKGROUND] Letterboxd sync failed:", error.message));
    // Weekly restore test of the newest Database or Full backup (see backup-verify).
    await require("./backup-verify").maybeVerify().catch((error) => console.error("[BACKGROUND] Backup restore test failed:", error.message));
    const collections = require("./auto-collections");
    if (typeof collections.runScheduledBuilders === "function") {
      await collections.runScheduledBuilders().catch((error) => console.error("[BACKGROUND] Scheduled collections failed:", error.message));
    }
  } finally {
    running = false;
  }
}

function start() {
  // Off in tests and when scheduled tasks are disabled; each job also checks its own switches
  // (digest: enabled + JG_DISABLE_NOTIFICATIONS, upgrades/collections: JG_DISABLE_SERVER_AUTOMATION).
  if (timer || process.env.NODE_ENV === "test" || process.env.JG_DISABLE_SCHEDULED_TASKS === "1") return;
  // First check a minute after start, so a restart does not delay a due digest by ten minutes.
  setTimeout(tick, 60 * 1000).unref?.();
  timer = setInterval(tick, CHECK_EVERY_MS);
  timer.unref?.();
  setTimeout(scheduleTick, 20 * 1000).unref?.();
  scheduleTimer = setInterval(scheduleTick, SCHEDULE_CHECK_EVERY_MS);
  scheduleTimer.unref?.();
}

module.exports = { start, tick, scheduleTick };
