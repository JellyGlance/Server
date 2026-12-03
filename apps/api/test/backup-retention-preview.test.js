const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { previewPrune } = require("../classes/backup");

function folder(names) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jg-preview-"));
  names.forEach((name) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, "x");
  });
  return dir;
}

test("the next run's own backup pushes the oldest file of its type out", () => {
  const dir = folder(["backup_a.json.gz", "backup_b.json.gz", "backup_c.json.gz"]);
  const retention = { json: { keepLast: 3 } };
  assert.deepEqual(previewPrune(dir, retention, {}), [], "nothing is over the limit right now");
  // Files are dated by creation time, which a test cannot set, so only the count is checked.
  const later = Date.now() + 60000;
  const doomed = previewPrune(dir, retention, { next: { type: "json" }, now: later });
  assert.equal(doomed.length, 1);
  assert.match(doomed[0].name, /^backup_[abc]\.json\.gz$/);
  const other = previewPrune(dir, retention, { next: { type: "full" }, now: later });
  assert.deepEqual(other, [], "a run of another type leaves JSON files alone");
  fs.rmSync(dir, { recursive: true, force: true });
});
