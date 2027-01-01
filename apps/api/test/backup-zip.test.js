const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const yazl = require("yazl");
const zip = require("../classes/backup-zip");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "jg-zip-"));
}

const manifestBase = { createdAt: "2026-12-02T19:00:00.000Z", appVersion: "1.4.3", database: "jellyglance", postgres: { server: "16.16", pgDump: "18.7" }, tables: 34, migrations: { count: 110, latest: "110_x.js" } };

async function makeFull(dir, name = "full.zip") {
  const dump = path.join(dir, "database.dump.src");
  fs.writeFileSync(dump, Buffer.concat([Buffer.from("PGDMP"), Buffer.alloc(2048, 7)]));
  const zipPath = path.join(dir, name);
  const manifest = await zip.writeFullZip({ zipPath, dumpPath: dump, config: { app_config: [{ ID: 1, settings: { a: 1 } }] }, manifest: manifestBase });
  return { zipPath, manifest, dump };
}

// A zip built by hand, to produce broken ones.
function handmade(zipPath, entries) {
  return new Promise((resolve, reject) => {
    const file = new yazl.ZipFile();
    const out = fs.createWriteStream(zipPath);
    out.on("close", resolve).on("error", reject);
    file.outputStream.pipe(out);
    for (const [name, content] of entries) file.addBuffer(Buffer.from(content), name);
    file.end();
  });
}

test("a Full zip holds the manifest, config and dump and passes inspection", async () => {
  const dir = tempDir();
  const { zipPath, manifest } = await makeFull(dir);
  assert.equal(manifest.format, zip.MANIFEST_FORMAT);
  assert.deepEqual(Object.keys(manifest.files).sort(), ["config.json", "database.dump"]);
  const result = await zip.inspectZip(zipPath);
  assert.equal(result.ok, true);
  assert.equal(result.manifest.postgres.server, "16.16");
  assert.equal(result.manifest.tables, 34);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("extracting verifies the checksums and returns the dump and config", async () => {
  const dir = tempDir();
  const { zipPath, dump } = await makeFull(dir);
  const tempDir2 = path.join(dir, "out");
  const extracted = await zip.extractVerified(zipPath, tempDir2);
  assert.equal(fs.readFileSync(extracted.dumpPath).equals(fs.readFileSync(dump)), true);
  assert.equal(extracted.config.app_config[0].ID, 1);
  assert.equal(extracted.manifest.appVersion, "1.4.3");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a zip without the three files is not a Full backup", async () => {
  const dir = tempDir();
  const zipPath = path.join(dir, "other.zip");
  await handmade(zipPath, [["readme.txt", "hello"]]);
  const result = await zip.inspectZip(zipPath);
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid");
  assert.match(result.error, /manifest\.json/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("something that is not a zip is rejected", async () => {
  const dir = tempDir();
  const file = path.join(dir, "fake.zip");
  fs.writeFileSync(file, "not a zip at all");
  const result = await zip.inspectZip(file);
  assert.deepEqual({ ok: result.ok, code: result.code }, { ok: false, code: "not-a-zip" });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a manifest from another program or a newer format is refused", async () => {
  const dir = tempDir();
  const wrong = path.join(dir, "wrong.zip");
  await handmade(wrong, [["manifest.json", JSON.stringify({ format: "other", formatVersion: 1 })], ["database.dump", "PGDMP"], ["config.json", "{}"]]);
  assert.equal((await zip.inspectZip(wrong)).code, "invalid");

  const sha = "0".repeat(64);
  const newer = path.join(dir, "newer.zip");
  await handmade(newer, [["manifest.json", JSON.stringify({ format: zip.MANIFEST_FORMAT, formatVersion: 2, files: { "database.dump": { size: 5, sha256: sha }, "config.json": { size: 2, sha256: sha } } })], ["database.dump", "PGDMP"], ["config.json", "{}"]]);
  assert.equal((await zip.inspectZip(newer)).code, "newer-format");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a dump that does not match its checksum is caught when extracting", async () => {
  const dir = tempDir();
  const sha = "a".repeat(64);
  const bad = path.join(dir, "bad.zip");
  const manifest = { format: zip.MANIFEST_FORMAT, formatVersion: 1, files: { "database.dump": { size: 5, sha256: sha }, "config.json": { size: 2, sha256: require("crypto").createHash("sha256").update("{}").digest("hex") } } };
  await handmade(bad, [["manifest.json", JSON.stringify(manifest)], ["database.dump", "PGDMP"], ["config.json", "{}"]]);
  assert.equal((await zip.inspectZip(bad)).ok, true, "the structure is fine, only the checksum is wrong");
  await assert.rejects(() => zip.extractVerified(bad, path.join(dir, "o")), (error) => error.code === "checksum");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a size that disagrees with the manifest is refused up front", async () => {
  const dir = tempDir();
  const sha = "b".repeat(64);
  const file = path.join(dir, "size.zip");
  await handmade(file, [["manifest.json", JSON.stringify({ format: zip.MANIFEST_FORMAT, formatVersion: 1, files: { "database.dump": { size: 999, sha256: sha }, "config.json": { size: 2, sha256: sha } } })], ["database.dump", "PGDMP"], ["config.json", "{}"]]);
  assert.equal((await zip.inspectZip(file)).code, "checksum");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("extra entries in the zip are never extracted, only the dump is written", async () => {
  const dir = tempDir();
  const crypto = require("crypto");
  const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
  const file = path.join(dir, "extra.zip");
  const manifest = { format: zip.MANIFEST_FORMAT, formatVersion: 1, files: { "database.dump": { size: 5, sha256: sha("PGDMP") }, "config.json": { size: 2, sha256: sha("{}") } } };
  await handmade(file, [["manifest.json", JSON.stringify(manifest)], ["database.dump", "PGDMP"], ["config.json", "{}"], ["evil.sh", "rm -rf /"], ["nested/other.txt", "x"]]);
  const out = path.join(dir, "out");
  await zip.extractVerified(file, out);
  assert.deepEqual(fs.readdirSync(out), ["database.dump"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("verifyZip catches a changed dump that the cheap inspection cannot", async () => {
  const dir = tempDir();
  const { zipPath } = await makeFull(dir);
  assert.equal((await zip.verifyZip(zipPath)).ok, true);
  const bytes = fs.readFileSync(zipPath);
  // the dump is stored uncompressed, so a byte flipped inside it keeps every size intact
  const index = bytes.indexOf(Buffer.alloc(64, 7));
  assert.ok(index > 0);
  bytes[index + 10] = 9;
  fs.writeFileSync(zipPath, bytes);
  assert.equal((await zip.inspectZip(zipPath)).ok, true);
  const result = await zip.verifyZip(zipPath);
  assert.deepEqual({ ok: result.ok, code: result.code }, { ok: false, code: "checksum" });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("verifyZip and inspectZip refuse entries larger than maxEntryBytes before hashing them", async () => {
  const dir = tempDir();
  const { zipPath } = await makeFull(dir);
  assert.equal((await zip.verifyZip(zipPath, { maxEntryBytes: 1024 * 1024 })).ok, true);
  const inspected = await zip.inspectZip(zipPath, { maxEntryBytes: 1024 });
  assert.deepEqual({ ok: inspected.ok, code: inspected.code }, { ok: false, code: "too-large" });
  const verified = await zip.verifyZip(zipPath, { maxEntryBytes: 1024 });
  assert.deepEqual({ ok: verified.ok, code: verified.code }, { ok: false, code: "too-large" });
  fs.rmSync(dir, { recursive: true, force: true });
});
