const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const loc = require("../classes/backup-locations");
const adaptersModule = require("../classes/backup-adapters");
const { createLocationStore } = require("../classes/backup-copy");

const enc = (value) => `enc:${value}`;
const dec = (value) => String(value).replace(/^enc:/, "");
let ids = 0;
const idFactory = () => `id${++ids}`;

test("validates each location type", () => {
  const ok = (input) => loc.normalizeLocation(input, { encrypt: enc, idFactory, backupDir: "/data/backups" });
  assert.deepEqual(ok({ type: "webdav", url: "https://dav.example.com/backups/", username: "u", password: "p" }).errors, []);
  assert.deepEqual(ok({ type: "webdav", url: "ftp://dav.example.com" }).errors, ["url"]);
  assert.deepEqual(ok({ type: "webdav", url: "http://169.254.169.254/latest" }).errors, ["url"]);
  assert.deepEqual(ok({ type: "webdav", url: "https://user:pw@dav.example.com" }).errors, ["url"]);
  assert.deepEqual(ok({ type: "s3", url: "https://s3.example.com", bucket: "", password: "k" }).errors, ["bucket"]);
  assert.deepEqual(ok({ type: "s3", url: "https://s3.example.com", bucket: "b" }).errors, ["password"]);

  const smb = ok({ type: "smb", host: "nas.local", share: "backups", folder: "/jellyglance/", username: "me", password: "pw" });
  assert.deepEqual(smb.errors, []);
  assert.equal(smb.location.port, 445);
  assert.equal(smb.location.folder, "/jellyglance");
  assert.deepEqual(ok({ type: "smb", host: "nas local", share: "a/b", folder: "../etc", username: "" }).errors.sort(), ["folder", "host", "share", "username"]);

  const ftp = ok({ type: "ftp", host: "ftp.example.com", security: "implicit", port: "990" });
  assert.deepEqual(ftp.errors, []);
  assert.equal(ftp.location.security, "implicit");
  assert.equal(ftp.location.port, 990);
  assert.equal(ok({ type: "ftp", host: "ftp.example.com", security: "weird" }).location.security, "none");
  assert.deepEqual(ok({ type: "ftp", host: "ftp.example.com", port: 70000 }).location.port, 65535);

  assert.deepEqual(ok({ type: "sftp", host: "box", username: "me" }).errors, ["password"]);
  const sftp = ok({ type: "sftp", host: "10.0.0.5", username: "me", privateKey: "-----KEY-----\n", hostFingerprint: "abc=" });
  assert.deepEqual(sftp.errors, []);
  assert.equal(sftp.location.hostFingerprint, "SHA256:abc");
  assert.equal(sftp.location.privateKey, "enc:-----KEY-----");

  assert.deepEqual(ok({ type: "nfs", path: "/mnt/nas-backups/" }).errors, []);
  assert.equal(ok({ type: "nfs", path: "/mnt/nas-backups/" }).location.path, "/mnt/nas-backups");
  assert.deepEqual(ok({ type: "nfs", path: "relative/dir" }).errors, ["path"]);
  assert.deepEqual(ok({ type: "nfs", path: "/" }).errors, ["path"]);
  assert.deepEqual(ok({ type: "nfs", path: "/data/backups/remote" }).errors, ["path"]);
  assert.equal(ok({ type: "nfs", path: "/mnt/x", password: "nope" }).location.password, undefined);
  assert.deepEqual(ok({ type: "gopher" }).errors, ["type"]);
});

test("keeps, replaces and clears saved secrets, and never exposes them", () => {
  const first = loc.normalizeLocation({ type: "ftp", name: "Box", host: "ftp.example.com", username: "me", password: "one" }, { encrypt: enc, idFactory }).location;
  assert.equal(first.password, "enc:one");
  const kept = loc.normalizeLocation({ type: "ftp", host: "ftp.example.com", password: "" }, { saved: first, encrypt: enc }).location;
  assert.equal(kept.password, "enc:one");
  assert.equal(kept.id, first.id);
  assert.equal(kept.name, "Box");
  const changed = loc.normalizeLocation({ password: "two" }, { saved: first, encrypt: enc }).location;
  assert.equal(changed.password, "enc:two");
  const cleared = loc.normalizeLocation({ clear_password: true }, { saved: first, encrypt: enc }).location;
  assert.equal(cleared.password, "");
  const view = loc.publicLocation(first);
  assert.equal(view.password, undefined);
  assert.equal(view.hasPassword, true);
  assert.ok(!JSON.stringify(view).includes("enc:one"));
  assert.equal(loc.withSecrets(first, dec).password, "one");
  assert.equal(loc.scrubMessage("login as me:one failed", { password: "one" }), "login as me:*** failed");
});

test("migrates the old single destination into the list", () => {
  const webdav = loc.migrateLegacy(
    { BackupDestination: { kind: "webdav", url: "https://dav.example.com/b/", username: "u", secret: "s3cret" }, BackupOffbox: { "a.json.gz": { ok: true, at: "2026-11-01T00:00:00Z", kind: "webdav" }, "b.zip": { ok: false, at: "2026-11-02T00:00:00Z", error: "503" } } },
    { encrypt: enc }
  );
  assert.equal(webdav.changed, true);
  assert.equal(webdav.locations.length, 1);
  assert.deepEqual({ ...webdav.locations[0], retention: undefined }, { id: "migrated", type: "webdav", name: "WebDAV", enabled: true, retention: undefined, url: "https://dav.example.com/b", username: "u", password: "enc:s3cret" });
  assert.deepEqual(webdav.copies["a.json.gz"].migrated, { ok: true, at: "2026-11-01T00:00:00Z", error: null, name: "WebDAV", type: "webdav" });
  assert.equal(webdav.copies["b.zip"].migrated.ok, false);

  const s3 = loc.migrateLegacy({ BackupDestination: { kind: "s3", url: "https://s3.example.com", bucket: "bk", region: "eu-west-2", prefix: "jg", username: "AK", secret: "SK" } }, { encrypt: enc });
  assert.equal(s3.locations[0].type, "s3");
  assert.equal(s3.locations[0].bucket, "bk");
  assert.equal(s3.locations[0].region, "eu-west-2");
  assert.equal(s3.locations[0].password, "enc:SK");

  const local = loc.migrateLegacy({ BackupDestination: { kind: "local" } });
  assert.deepEqual(local, { locations: [], copies: {}, changed: true });
  const none = loc.migrateLegacy({});
  assert.deepEqual(none.locations, []);

  const already = loc.migrateLegacy({ BackupDestinations: [{ id: "x", type: "nfs", path: "/mnt/a" }, { id: "bad", type: "floppy" }], BackupDestination: { kind: "webdav", url: "https://old" } });
  assert.equal(already.changed, false);
  assert.deepEqual(already.locations.map((item) => item.id), ["x"]);
});

test("records copies, picks targets and applies per-location retention", () => {
  const a = { id: "a", name: "NAS", type: "smb", enabled: true, retention: { keepLast: 2, keepDays: 0 } };
  const b = { id: "b", name: "Cloud", type: "s3", enabled: false, retention: { keepLast: 0, keepDays: 10 } };
  assert.deepEqual(loc.selectTargets([a, b]).map((item) => item.id), ["a"]);
  assert.deepEqual(loc.selectTargets([a, b], ["b", "zzz"]).map((item) => item.id), ["b"]);
  assert.deepEqual(loc.selectTargets([a, b], "a,b").map((item) => item.id), ["a", "b"]);
  assert.deepEqual(loc.selectTargets([a, b], []), []);

  let copies = {};
  copies = loc.recordCopy(copies, "1.zip", a, { ok: true }, "2026-11-01T00:00:00Z");
  copies = loc.recordCopy(copies, "2.zip", a, { ok: true }, "2026-11-02T00:00:00Z");
  copies = loc.recordCopy(copies, "3.zip", a, { ok: false, error: "x" }, "2026-11-03T00:00:00Z");
  copies = loc.recordCopy(copies, "4.zip", a, { ok: true }, "2026-11-04T00:00:00Z");
  copies = loc.recordCopy(copies, "1.zip", b, { ok: true }, "2026-11-01T00:00:00Z");
  assert.deepEqual(loc.retentionVictims(copies, a, new Date("2026-11-05T00:00:00Z")), ["1.zip"]);
  assert.deepEqual(loc.retentionVictims(copies, b, new Date("2026-11-20T00:00:00Z")), ["1.zip"]);
  assert.deepEqual(loc.retentionVictims(copies, b, new Date("2026-11-05T00:00:00Z")), []);
  assert.deepEqual(loc.retentionVictims(copies, { ...a, retention: { keepLast: 0, keepDays: 0 } }), []);

  const list = loc.copiesForFile(copies, "1.zip", [a]);
  assert.deepEqual(list.map((item) => item.id), ["a"]);
  assert.deepEqual(loc.summarizeCopies(loc.copiesForFile(copies, "3.zip", [a, b])), { ok: false, at: "2026-11-03T00:00:00Z", kind: "smb", error: "x" });
  assert.equal(loc.summarizeCopies([]), null);
  assert.deepEqual(loc.forgetLocation(copies, "a"), { "1.zip": { b: copies["1.zip"].b } });

  let many = {};
  for (let i = 0; i < 410; i += 1) many = loc.recordCopy(many, `f${i}.zip`, a, { ok: true }, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString());
  assert.equal(Object.keys(many).length, 400);
  assert.ok(many["f409.zip"] && !many["f0.zip"]);
});

function tempFile(content = "backup-bytes") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jg-loc-test-"));
  const file = path.join(dir, "jellyglance-backup.json.gz");
  fs.writeFileSync(file, content);
  return { dir, file };
}

test("FTP adapter connects with the chosen security and uploads into the folder", async () => {
  const calls = [];
  class FakeFtp {
    constructor(timeout) { calls.push(["new", timeout]); }
    async access(options) { calls.push(["access", { ...options, password: options.password ? "***" : "" }]); }
    async ensureDir(dir) { calls.push(["ensureDir", dir]); }
    async uploadFrom(local, name) { calls.push(["uploadFrom", path.basename(local), name]); }
    async remove(name) { calls.push(["remove", name]); }
    close() { calls.push(["close"]); }
  }
  const ftp = adaptersModule.createFtpAdapter({ Client: FakeFtp });
  const { file } = tempFile();
  await ftp.upload({ host: "ftp.example.com", port: 21, username: "me", password: "pw", folder: "/jg", security: "explicit", allowSelfSigned: true }, file, "a.zip");
  const access = calls.find((call) => call[0] === "access")[1];
  assert.equal(access.secure, true);
  assert.equal(access.secureOptions.rejectUnauthorized, false);
  assert.deepEqual(calls.slice(2).map((call) => call[0]), ["ensureDir", "uploadFrom", "close"]);
  calls.length = 0;
  await ftp.remove({ host: "h", security: "implicit", folder: "/jg" }, "a.zip");
  assert.equal(calls[1][1].secure, "implicit");
  assert.equal(calls[1][1].user, "anonymous");
  assert.deepEqual(calls[2], ["remove", "/jg/a.zip"]);
  calls.length = 0;
  await ftp.remove({ host: "h", security: "none" }, "a.zip");
  assert.equal(calls[1][1].secure, false);
  assert.equal(calls[1][1].secureOptions, undefined);
});

test("SFTP adapter pins the host key and creates the folder", async () => {
  const hostKey = Buffer.from("fake-host-key");
  const fingerprint = adaptersModule.fingerprintOf(hostKey);
  assert.equal(fingerprint, `SHA256:${crypto.createHash("sha256").update(hostKey).digest("base64").replace(/=+$/, "")}`);
  const calls = [];
  class FakeSftp {
    async connect(options) {
      calls.push(["connect", options.host, options.port, Boolean(options.password), Boolean(options.privateKey)]);
      if (!options.hostVerifier(hostKey)) throw new Error("Host denied (verification failed)");
    }
    async exists() { return false; }
    async mkdir(dir, recursive) { calls.push(["mkdir", dir, recursive]); }
    async fastPut(local, remote) { calls.push(["put", remote]); }
    async delete(remote) { calls.push(["delete", remote]); }
    async end() { calls.push(["end"]); }
  }
  const adapters = { sftp: adaptersModule.createSftpAdapter({ Client: FakeSftp }) };
  const location = { type: "sftp", host: "box", port: 2222, username: "me", password: "pw", folder: "backups/jg" };
  const unpinned = await adaptersModule.testLocation(location, { adapters });
  assert.equal(unpinned.ok, true);
  assert.equal(unpinned.fingerprint, fingerprint);
  assert.deepEqual(calls.filter((call) => call[0] !== "connect" && call[0] !== "end"), [["mkdir", "backups/jg", true], ["put", "backups/jg/jellyglance-connection-test.txt"], ["delete", "backups/jg/jellyglance-connection-test.txt"]]);

  const pinnedOk = await adaptersModule.testLocation({ ...location, hostFingerprint: fingerprint }, { adapters });
  assert.equal(pinnedOk.ok, true);
  const pinnedBad = await adaptersModule.testLocation({ ...location, hostFingerprint: "SHA256:somethingelse" }, { adapters });
  assert.equal(pinnedBad.ok, false);
  assert.match(pinnedBad.message, /does not match the pinned fingerprint/);
});

test("SMB adapter runs smbclient with an auth file and explains NT_STATUS errors", async () => {
  const runs = [];
  let authSeen = null;
  const answers = [];
  const runSmbclient = async (args) => {
    runs.push(args);
    const authFile = args[args.indexOf("-A") + 1];
    authSeen = { path: authFile, text: fs.readFileSync(authFile, "utf8"), mode: fs.statSync(authFile).mode & 0o777 };
    return answers.shift() || { code: 0, stdout: "", stderr: "" };
  };
  const smb = adaptersModule.createSmbAdapter({ runSmbclient });
  const { file } = tempFile();
  const location = { host: "nas.local", port: 445, share: "backups", folder: "jg/nightly", domain: "WORKGROUP", username: "me", password: "pw" };
  answers.push({ code: 0, stdout: "", stderr: "" }, { code: 1, stdout: "NT_STATUS_OBJECT_NAME_COLLISION making remote directory", stderr: "" }, { code: 0, stdout: "putting file", stderr: "" });
  await smb.upload(location, file, "a.zip");
  assert.equal(runs.length, 3);
  assert.equal(runs[0][0], "//nas.local/backups");
  assert.ok(!runs.flat().some((arg) => arg.includes("pw")), "password must not be on the command line");
  assert.equal(runs[0][runs[0].indexOf("-c") + 1], 'mkdir "jg"');
  assert.equal(runs[1][runs[1].indexOf("-c") + 1], 'mkdir "jg\\nightly"');
  assert.equal(runs[2][runs[2].indexOf("-c") + 1], `cd "jg\\nightly"; put "${file}" "a.zip"`);
  assert.match(authSeen.text, /username = me\npassword = pw\ndomain = WORKGROUP/);
  assert.equal(authSeen.mode, 0o600);
  assert.equal(fs.existsSync(authSeen.path), false, "auth file is removed afterwards");

  answers.push({ code: 1, stdout: "session setup failed: NT_STATUS_LOGON_FAILURE", stderr: "" });
  await assert.rejects(smb.remove({ ...location, folder: "" }, "a.zip"), /user name or password was rejected/);
  answers.push({ code: 0, stdout: "NT_STATUS_ACCESS_DENIED opening remote file", stderr: "" });
  await assert.rejects(smb.remove({ ...location, folder: "" }, "a.zip"), /Access denied/);
  answers.push({ code: 1, stdout: "do_connect: Connection to nas.local failed (Error NT_STATUS_UNSUCCESSFUL)", stderr: "" });
  await assert.rejects(smb.remove({ ...location, folder: "" }, "a.zip"), /Could not connect to the server.*NT_STATUS_UNSUCCESSFUL/);
  answers.push({ code: 1, missing: true, stdout: "", stderr: "" });
  await assert.rejects(smb.remove({ ...location, folder: "" }, "a.zip"), /smbclient, which is not installed/);
  await assert.rejects(smb.remove({ ...location, folder: "" }, 'bad";name'), /cannot be used/);
});

test("mounted-folder (NFS) adapter refuses unmounted folders and writes atomically", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "jg-nfs-test-"));
  const target = path.join(base, "share");
  fs.mkdirSync(target);
  const folder = adaptersModule.createFolderAdapter();
  const { file } = tempFile("nfs-bytes");
  await assert.rejects(folder.upload({ path: target }, file, "a.zip"), /Nothing is mounted/);
  await assert.rejects(folder.upload({ path: path.join(base, "missing") }, file, "a.zip"), /does not exist/);

  // Pretend the folder is a mount point by giving it a different device number.
  const fakeFs = { ...fs, statSync: (p) => { const stat = fs.statSync(p); return p === target ? Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { dev: stat.dev + 1 }) : stat; } };
  const mounted = adaptersModule.createFolderAdapter({ fsImpl: fakeFs });
  await mounted.upload({ path: target }, file, "a.zip");
  assert.equal(fs.readFileSync(path.join(target, "a.zip"), "utf8"), "nfs-bytes");
  assert.equal(fs.existsSync(path.join(target, "a.zip.part")), false);
  await assert.rejects(mounted.upload({ path: target }, file, "../escape.zip"), /Invalid file name/);
  await mounted.remove({ path: target }, "a.zip");
  assert.equal(fs.existsSync(path.join(target, "a.zip")), false);
});

test("WebDAV/S3 adapter reuses the HTTP sender and errors read plainly", async () => {
  const sent = [];
  const http = adaptersModule.createHttpAdapter({
    describe: async (p) => ({ filePath: p, size: 3, sha256: "x" }),
    send: async (dest, name, body) => sent.push(["put", dest, name, path.basename(body.filePath)]),
    remove: async (dest, name) => sent.push(["delete", dest.kind, name]),
  });
  const { file } = tempFile();
  await http.upload({ type: "s3", url: "https://s3.example.com", bucket: "b", region: "r", prefix: "p", username: "AK", password: "SK", pathStyle: true }, file, "a.zip");
  assert.deepEqual(sent[0][1], { kind: "s3", url: "https://s3.example.com", username: "AK", secret: "SK", bucket: "b", region: "r", prefix: "p", pathStyle: true });
  await http.remove({ type: "webdav", url: "https://dav" }, "a.zip");
  assert.deepEqual(sent[1], ["delete", "webdav", "a.zip"]);

  assert.match(adaptersModule.describeError({ response: { status: 401 } }), /check the user name/);
  assert.match(adaptersModule.describeError({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND nas" }), /could not be resolved/);
  assert.match(adaptersModule.describeError(new Error("connect ECONNREFUSED 10.0.0.2:21")), /refused/);
  assert.match(adaptersModule.describeError(new Error("530 Login incorrect.")), /rejected/);
});

function fakeSettings(initial = {}) {
  const state = { settings: JSON.parse(JSON.stringify(initial)), writes: 0 };
  return {
    state,
    getSettings: async () => JSON.parse(JSON.stringify(state.settings)),
    mergeSettings: async (patch) => {
      state.writes += 1;
      state.settings = { ...state.settings, ...JSON.parse(JSON.stringify(patch)) };
    },
  };
}

test("store migrates on first read, saves, tests and copies to several locations", async () => {
  const settings = fakeSettings({ BackupDestination: { kind: "webdav", url: "https://dav.example.com", username: "u", secret: "pw" }, BackupOffbox: {} });
  const uploads = [];
  const removed = [];
  const fakeAdapter = (fail) => ({
    upload: async (location, localPath, name) => {
      if (fail) throw Object.assign(new Error(`connect ECONNREFUSED as ${location.password}`), { code: "ECONNREFUSED" });
      uploads.push([location.id, location.password, name]);
    },
    remove: async (location, name) => removed.push([location.id, name]),
  });
  let clock = Date.parse("2026-12-01T00:00:00Z");
  const store = createLocationStore({ ...settings, encrypt: enc, decrypt: dec, backupDir: () => "/data/backups", now: () => new Date((clock += 60000)), adapters: { webdav: fakeAdapter(false), s3: fakeAdapter(false), ftp: fakeAdapter(true), nfs: fakeAdapter(false), smb: fakeAdapter(false), sftp: fakeAdapter(false) } });

  const first = await store.list();
  assert.equal(first.list[0].password, "enc:pw");
  assert.equal(settings.state.settings.BackupDestination, null);
  assert.equal(settings.state.settings.BackupOffbox, null);

  const bad = await store.save({ type: "ftp", host: "bad host" });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.errors, ["host"]);
  const ftp = await store.save({ type: "ftp", name: "Old FTP", host: "ftp.example.com", username: "me", password: "ftppw" });
  const nfs = await store.save({ type: "nfs", name: "NAS (NFS)", path: "/mnt/nas", retention: { keepLast: 1 } });
  assert.equal(ftp.ok && nfs.ok, true);
  assert.equal(settings.state.settings.BackupDestinations.length, 3);
  assert.equal(settings.state.settings.BackupDestinations[1].password, "enc:ftppw");

  const result = await store.copyFile("/data/backups/one.zip");
  assert.equal(result.ok, false);
  assert.deepEqual(result.results.map((item) => [item.name, item.ok]), [["WebDAV", true], ["Old FTP", false], ["NAS (NFS)", true]]);
  assert.match(result.results[1].error, /refused/);
  assert.ok(!JSON.stringify(settings.state.settings.BackupCopies).includes("ftppw"));
  assert.deepEqual(uploads[0], ["migrated", "pw", "one.zip"]);

  await store.copyFile("/data/backups/two.zip", { ids: [nfs.location.id] });
  assert.deepEqual(removed, [[nfs.location.id, "one.zip"]], "NFS keeps only the newest copy");
  const copies = settings.state.settings.BackupCopies;
  assert.equal(copies["one.zip"][nfs.location.id], undefined);
  assert.equal(copies["two.zip"][nfs.location.id].ok, true);

  assert.deepEqual(await store.copyFile("/data/backups/three.zip", { ids: [] }), { skipped: true, results: [] });

  const tested = await store.test({ id: ftp.location.id, type: "ftp", host: "ftp.example.com" });
  assert.equal(tested.ok, false);
  assert.ok(!tested.message.includes("ftppw"));
  assert.equal((await store.test({ type: "nfs", path: "nope" })).ok, false);

  const overview = await store.overview();
  assert.equal(overview.locations.length, 3);
  assert.ok(!JSON.stringify(overview.locations).includes("enc:"));
  assert.equal(overview.locations[0].hasPassword, true);
  assert.equal(overview.locations[1].last.ok, false);

  await store.remove(ftp.location.id);
  assert.equal(settings.state.settings.BackupDestinations.length, 2);
  assert.ok(!JSON.stringify(settings.state.settings.BackupCopies).includes(ftp.location.id));
  assert.equal((await store.remove("missing")).status, 404);
});
