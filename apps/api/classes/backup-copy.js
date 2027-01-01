// Reads and saves the backup locations list, and copies finished backups to it.
const fs = require("fs");
const path = require("path");
const locations = require("./backup-locations");
const { createAdapters, describeError, testLocation, toolStatus } = require("./backup-adapters");

function createLocationStore(deps = {}) {
  const getSettings = deps.getSettings || (() => require("./admin-history").getSettings());
  const mergeSettings = deps.mergeSettings || ((patch) => require("./admin-history").mergeSettings(patch));
  // Locked read-modify-write (see app-settings.js), so the list is changed as stored now: a
  // saved-key unlock or a copy finishing in the meantime is not undone.
  const updateSettings =
    deps.updateSettings ||
    (deps.getSettings || deps.mergeSettings ? require("./app-settings").updateVia(getSettings, mergeSettings) : (mutate) => require("./admin-history").updateSettings(mutate));
  const encrypt = deps.encrypt || ((value) => require("./integration-store").encryptSecret(value));
  const decrypt = deps.decrypt || ((value) => require("./integration-store").decryptSecret(value));
  const adapters = deps.adapters || createAdapters();
  const backupDir = deps.backupDir || (() => require("../utils/storage-paths").getBackupDir());
  const now = deps.now || (() => new Date());
  let queue = Promise.resolve();

  // Settings writes go one at a time so two copies finishing together do not drop each other's record.
  function serial(fn) {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  }

  // Moves an old single destination into the list, in place. Call inside updateSettings.
  function migrate(settings) {
    const migrated = locations.migrateLegacy(settings, { encrypt });
    if (migrated.changed) {
      Object.assign(settings, {
        [locations.SETTINGS_KEY]: migrated.locations,
        [locations.COPIES_KEY]: migrated.copies,
        [locations.LEGACY_KEY]: null,
        [locations.LEGACY_LOG_KEY]: null,
      });
    }
    return { list: migrated.locations, copies: migrated.copies };
  }

  async function load() {
    const settings = (await getSettings().catch(() => ({}))) || {};
    if (!locations.migrateLegacy(settings, { encrypt }).changed) return migrate(settings);
    return updateSettings(migrate);
  }

  async function list() {
    return serial(load);
  }

  async function save(input, id = null) {
    return serial(() =>
      updateSettings((settings) => {
        const { list: current } = migrate(settings);
        const saved = id ? current.find((item) => item.id === id) : null;
        if (id && !saved) return { ok: false, status: 404, errors: ["id"] };
        if (!id && current.length >= locations.MAX_LOCATIONS) return { ok: false, status: 400, errors: ["limit"] };
        const result = locations.normalizeLocation(input, { saved, encrypt, backupDir: backupDir() });
        if (result.errors.length) return { ok: false, status: 400, errors: result.errors };
        settings[locations.SETTINGS_KEY] = saved ? current.map((item) => (item.id === id ? result.location : item)) : [...current, result.location];
        return { ok: true, location: result.location };
      })
    );
  }

  async function remove(id) {
    return serial(() =>
      updateSettings((settings) => {
        const { list: current, copies } = migrate(settings);
        if (!current.some((item) => item.id === id)) return { ok: false, status: 404 };
        settings[locations.SETTINGS_KEY] = current.filter((item) => item.id !== id);
        settings[locations.COPIES_KEY] = locations.forgetLocation(copies, id);
        return { ok: true };
      })
    );
  }

  // Tests the form as typed; blank secrets fall back to the saved location with that id.
  async function test(input = {}) {
    const { list: current } = await load();
    const saved = input.id ? current.find((item) => item.id === input.id) || null : null;
    const result = locations.normalizeLocation(input, { saved, encrypt, backupDir: backupDir() });
    if (result.errors.length) return { ok: false, errors: result.errors, message: `Check these fields: ${result.errors.join(", ")}.` };
    const plain = locations.withSecrets(result.location, decrypt);
    const outcome = await testLocation(plain, { adapters });
    return { ...outcome, message: locations.scrubMessage(outcome.message, plain) };
  }

  async function record(filename, location, result) {
    await serial(() =>
      updateSettings((settings) => {
        settings[locations.COPIES_KEY] = locations.recordCopy(settings[locations.COPIES_KEY] || {}, filename, location, result, now().toISOString());
      })
    );
  }

  async function prune(location, plain, refLog) {
    const settings = (await getSettings().catch(() => ({}))) || {};
    const victims = locations.retentionVictims(settings[locations.COPIES_KEY] || {}, location, now());
    for (const filename of victims) {
      try {
        await adapters[location.type].remove(plain, filename);
      } catch (error) {
        refLog?.logData?.push({ color: "orange", Message: `Could not remove old copy ${filename} from ${location.name}: ${locations.scrubMessage(describeError(error), plain)}` });
        continue;
      }
      await serial(() =>
        updateSettings((fresh) => {
          fresh[locations.COPIES_KEY] = locations.forgetCopy(fresh[locations.COPIES_KEY] || {}, filename, location.id);
        })
      );
      refLog?.logData?.push({ color: "yellow", Message: `Removed old copy ${filename} from ${location.name}` });
    }
  }

  // Copies one backup file to the chosen locations (ids null = every enabled one), one after another.
  // Returns { skipped } when there is nowhere to copy, else per-location results and an overall offbox state.
  async function copyFile(filePath, { ids = null, refLog = null } = {}) {
    const { list: current } = await list();
    const targets = locations.selectTargets(current, ids);
    if (!targets.length) return { skipped: true, results: [] };
    const filename = path.basename(filePath);
    const results = [];
    for (const location of targets) {
      const plain = locations.withSecrets(location, decrypt);
      let result;
      try {
        await adapters[location.type].upload(plain, filePath, filename);
        result = { ok: true };
        refLog?.logData?.push({ color: "lawngreen", Message: `Copied backup to ${location.name}` });
      } catch (error) {
        result = { ok: false, error: locations.scrubMessage(describeError(error), plain) };
        refLog?.logData?.push({ color: "orange", Message: `Copy to ${location.name} failed: ${result.error}` });
      }
      await record(filename, location, result);
      if (result.ok) await prune(location, plain, refLog).catch(() => {});
      results.push({ id: location.id, name: location.name, type: location.type, ...result });
    }
    const failed = results.filter((item) => !item.ok);
    return { ok: failed.length === 0, error: failed.map((item) => `${item.name}: ${item.error}`).join("; ") || null, results };
  }

  async function localInfo() {
    const dir = backupDir();
    let freeBytes = null;
    let totalBytes = null;
    try {
      const stats = fs.statfsSync(dir);
      freeBytes = Number(stats.bavail) * Number(stats.bsize);
      totalBytes = Number(stats.blocks) * Number(stats.bsize);
    } catch {
      // The folder may not exist until the first backup.
    }
    let usedBytes = 0;
    try {
      for (const name of fs.readdirSync(dir)) {
        const stat = fs.statSync(path.join(dir, name));
        if (stat.isFile()) usedBytes += stat.size;
      }
    } catch {
      usedBytes = 0;
    }
    return { path: dir, freeBytes, totalBytes, usedBytes };
  }

  async function overview() {
    const { list: current, copies } = await list();
    const lastByLocation = {};
    for (const entry of Object.values(copies)) {
      for (const [id, item] of Object.entries(entry || {})) {
        if (!lastByLocation[id] || new Date(item.at || 0) > new Date(lastByLocation[id].at || 0)) lastByLocation[id] = { ok: Boolean(item.ok), at: item.at || null, error: item.error || null };
      }
    }
    return {
      local: await localInfo(),
      locations: current.map((item) => ({ ...locations.publicLocation(item), last: lastByLocation[item.id] || null })),
      tools: await toolStatus().catch(() => ({ smbclient: false })),
    };
  }

  return { list, save, remove, test, copyFile, record, overview, localInfo };
}

let shared = null;
function store() {
  if (!shared) shared = createLocationStore();
  return shared;
}

module.exports = { createLocationStore, store };
