const test = require("node:test");
const assert = require("node:assert/strict");
const progress = require("../classes/first-run-progress");
const { fractionFrom } = progress;

test("tracks stages, detail messages and the overall percent", () => {
  progress.start();
  assert.equal(progress.snapshot().percent, 0);
  progress.stepStarted("JellyfinSync");
  progress.message("FullSyncTask", { type: "Update", message: "Data Fetched for Library : Movies" });
  let snap = progress.snapshot();
  assert.equal(snap.steps[0].status, "running");
  assert.equal(snap.steps[0].detail, "Data Fetched for Library : Movies");
  assert.equal(snap.percent, 2); // running, no position yet: a small head start (3% of 70)
  progress.stepFinished("JellyfinSync");
  progress.stepFinished("JellyfinSync", "failed"); // a second report for the same stage is ignored
  assert.equal(progress.snapshot().steps[0].status, "done");
  progress.stepFinished("PartialJellyfinSync", "skipped");
  progress.stepStarted("JellyfinPlaybackReportingPluginSync");
  progress.stepFinished("JellyfinPlaybackReportingPluginSync", "failed");
  progress.stepStarted("RefreshDashboardStats");
  progress.stepFinished("RefreshDashboardStats");
  progress.finish();
  snap = progress.snapshot();
  assert.equal(snap.status, "finished_with_errors");
  assert.equal(snap.percent, 100);
});

test("ignores messages for stages that are not running", () => {
  progress.start();
  progress.message("FullSyncTask", "Syncing User Data");
  assert.equal(progress.snapshot().steps[0].detail, "");
});

test("reads stage progress from sync messages and never moves the bar back", () => {
  assert.equal(fractionFrom("Syncing Library : TV Shows (17/19) - 3.78%").toFixed(3), ((16 + 0.0378) / 19).toFixed(3));
  assert.equal(fractionFrom("Data Fetched for Library : Movies"), null);
  progress.start();
  progress.stepStarted("JellyfinSync");
  progress.message("FullSyncTask", "Syncing Library : Movies (10/20) - 0%");
  assert.equal(progress.snapshot().percent, 32); // 70 * 9/20 = 31.5
  progress.message("FullSyncTask", "Syncing Library : Movies (2/20) - 0%");
  assert.equal(progress.snapshot().percent, 32);
});
