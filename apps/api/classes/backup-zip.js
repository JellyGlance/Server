const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const yazl = require("yazl");
const yauzl = require("yauzl");

// Full backup file: a .zip holding the database dump, an export of app_config and a manifest.
//   manifest.json  what the backup is, which versions made it and a checksum of each file
//   database.dump  pg_dump custom-format archive of the whole database
//   config.json    app_config rows (settings, sign-in and integration settings) exactly as stored
// Nothing is extracted by entry name: the three names below are the only ones read, each to a path we choose.

const MANIFEST_NAME = "manifest.json";
const DUMP_NAME = "database.dump";
const CONFIG_NAME = "config.json";
const MANIFEST_FORMAT = "jellyglance-full-backup";
const MANIFEST_VERSION = 1;
const MAX_ENTRIES = 32;
const MAX_JSON_BYTES = 64 * 1024 * 1024;

class BackupZipError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "BackupZipError";
    this.code = code;
  }
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    let size = 0;
    fs.createReadStream(filePath)
      .on("data", (chunk) => {
        size += chunk.length;
        hash.update(chunk);
      })
      .on("error", reject)
      .on("end", () => resolve({ sha256: hash.digest("hex"), size }));
  });
}

function sha256Buffer(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

// Writes the zip. The dump is already compressed, so it is stored as is.
async function writeFullZip({ zipPath, dumpPath, config, manifest }) {
  const configBuffer = Buffer.from(JSON.stringify(config, null, 2), "utf8");
  const dumpInfo = await sha256File(dumpPath);
  const fullManifest = {
    format: MANIFEST_FORMAT,
    formatVersion: MANIFEST_VERSION,
    ...manifest,
    files: {
      [DUMP_NAME]: { size: dumpInfo.size, sha256: dumpInfo.sha256 },
      [CONFIG_NAME]: { size: configBuffer.length, sha256: sha256Buffer(configBuffer) },
    },
  };
  const manifestBuffer = Buffer.from(JSON.stringify(fullManifest, null, 2), "utf8");
  await new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    const out = fs.createWriteStream(zipPath);
    out.on("close", resolve);
    out.on("error", reject);
    zip.outputStream.on("error", reject).pipe(out);
    zip.addBuffer(manifestBuffer, MANIFEST_NAME, { compress: true });
    zip.addBuffer(configBuffer, CONFIG_NAME, { compress: true });
    zip.addFile(dumpPath, DUMP_NAME, { compress: false, forceZip64Format: dumpInfo.size > 3 * 1024 * 1024 * 1024 });
    zip.end();
  });
  return fullManifest;
}

function openZip(zipPath) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true }, (error, zipfile) => {
      if (error) reject(new BackupZipError("This file is not a valid zip archive", "not-a-zip"));
      else resolve(zipfile);
    });
  });
}

function listEntries(zipfile) {
  return new Promise((resolve, reject) => {
    const entries = new Map();
    zipfile.on("error", reject);
    zipfile.on("end", () => resolve(entries));
    zipfile.on("entry", (entry) => {
      if (entries.size >= MAX_ENTRIES) {
        reject(new BackupZipError("The zip holds too many files for a backup", "invalid"));
        return;
      }
      entries.set(entry.fileName, entry);
      zipfile.readEntry();
    });
    zipfile.readEntry();
  });
}

function openEntry(zipfile, entry) {
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (error, stream) => {
      if (error) reject(new BackupZipError(`Unable to read ${entry.fileName} from the zip`, "corrupt"));
      else resolve(stream);
    });
  });
}

async function readEntryBuffer(zipfile, entry, limit = MAX_JSON_BYTES) {
  if (entry.uncompressedSize > limit) throw new BackupZipError(`${entry.fileName} is too large`, "invalid");
  const stream = await openEntry(zipfile, entry);
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > limit) {
      stream.destroy();
      throw new BackupZipError(`${entry.fileName} is too large`, "invalid");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function extractEntry(zipfile, entry, destination) {
  const stream = await openEntry(zipfile, entry);
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(destination, { mode: 0o600 });
    stream.on("error", reject);
    out.on("error", reject);
    out.on("close", resolve);
    stream.pipe(out);
  });
}

function isSafeEntryName(name) {
  return !name.startsWith("/") && !name.includes("..") && !name.includes("\\") && !name.includes(":");
}

// maxEntryBytes (optional) caps the unpacked size of each file, so an upload that is small on disk
// cannot force unpacking and hashing far more than that (used where uploads are not signed in).
function validateManifest(manifest, entries, { maxEntryBytes = null } = {}) {
  if (!manifest || typeof manifest !== "object" || manifest.format !== MANIFEST_FORMAT) {
    throw new BackupZipError("manifest.json is not a JellyGlance Full backup manifest", "invalid");
  }
  if (!Number.isInteger(manifest.formatVersion) || manifest.formatVersion < 1) {
    throw new BackupZipError("manifest.json has no valid format version", "invalid");
  }
  if (manifest.formatVersion > MANIFEST_VERSION) {
    throw new BackupZipError("This backup was made by a newer JellyGlance (newer backup format)", "newer-format");
  }
  for (const name of [DUMP_NAME, CONFIG_NAME]) {
    const declared = manifest.files?.[name];
    if (!declared || typeof declared.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(declared.sha256) || !Number.isFinite(declared.size)) {
      throw new BackupZipError(`manifest.json does not describe ${name}`, "invalid");
    }
    if (entries.get(name).uncompressedSize !== declared.size) {
      throw new BackupZipError(`${name} does not match the size in the manifest`, "checksum");
    }
    if (maxEntryBytes && declared.size > maxEntryBytes) {
      throw new BackupZipError(`${name} is larger than this server accepts here`, "too-large");
    }
  }
}

// Structure check, cheap: opens the zip, reads the manifest, checks names and sizes. Checksums are verified on restore.
async function inspectZip(zipPath, options = {}) {
  let zipfile;
  try {
    zipfile = await openZip(zipPath);
    const entries = await listEntries(zipfile);
    for (const name of entries.keys()) {
      if (!isSafeEntryName(name)) throw new BackupZipError("The zip contains an unsafe file name", "invalid");
    }
    for (const name of [MANIFEST_NAME, DUMP_NAME, CONFIG_NAME]) {
      if (!entries.has(name)) throw new BackupZipError(`The zip has no ${name}, so it is not a Full backup`, "invalid");
    }
    let manifest;
    try {
      manifest = JSON.parse((await readEntryBuffer(zipfile, entries.get(MANIFEST_NAME))).toString("utf8"));
    } catch (error) {
      if (error instanceof BackupZipError) throw error;
      throw new BackupZipError("manifest.json is not valid JSON", "invalid");
    }
    validateManifest(manifest, entries, options);
    return { ok: true, manifest };
  } catch (error) {
    if (error instanceof BackupZipError) return { ok: false, code: error.code, error: error.message };
    return { ok: false, code: "corrupt", error: "The zip could not be read" };
  } finally {
    zipfile?.close();
  }
}

// Extracts database.dump into tempDir and checks it, and config.json, against the manifest checksums.
async function extractVerified(zipPath, tempDir) {
  const zipfile = await openZip(zipPath);
  try {
    const entries = await listEntries(zipfile);
    for (const name of entries.keys()) if (!isSafeEntryName(name)) throw new BackupZipError("The zip contains an unsafe file name", "invalid");
    for (const name of [MANIFEST_NAME, DUMP_NAME, CONFIG_NAME]) if (!entries.has(name)) throw new BackupZipError(`The zip has no ${name}`, "invalid");
    let manifest;
    try {
      manifest = JSON.parse((await readEntryBuffer(zipfile, entries.get(MANIFEST_NAME))).toString("utf8"));
    } catch (error) {
      throw error instanceof BackupZipError ? error : new BackupZipError("manifest.json is not valid JSON", "invalid");
    }
    validateManifest(manifest, entries);
    const config = await readEntryBuffer(zipfile, entries.get(CONFIG_NAME));
    if (sha256Buffer(config) !== manifest.files[CONFIG_NAME].sha256) throw new BackupZipError("config.json does not match its checksum", "checksum");
    fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
    const dumpPath = path.join(tempDir, "database.dump");
    await extractEntry(zipfile, entries.get(DUMP_NAME), dumpPath);
    const actual = await sha256File(dumpPath);
    if (actual.sha256 !== manifest.files[DUMP_NAME].sha256) throw new BackupZipError("database.dump does not match its checksum, the backup is damaged", "checksum");
    return { manifest, dumpPath, config: JSON.parse(config.toString("utf8")) };
  } finally {
    zipfile.close();
  }
}

// Full check without writing anything: structure, then the checksum of each file by streaming it from the zip.
async function verifyZip(zipPath, { maxEntryBytes = null } = {}) {
  const structure = await inspectZip(zipPath, { maxEntryBytes });
  if (!structure.ok) return structure;
  let zipfile;
  try {
    zipfile = await openZip(zipPath);
    const entries = await listEntries(zipfile);
    for (const name of [CONFIG_NAME, DUMP_NAME]) {
      const hash = crypto.createHash("sha256");
      const stream = await openEntry(zipfile, entries.get(name));
      let total = 0;
      for await (const chunk of stream) {
        // Counted as well as declared: never hash past the cap even if the metadata lies.
        total += chunk.length;
        if (maxEntryBytes && total > maxEntryBytes) {
          stream.destroy();
          return { ok: false, code: "too-large", error: `${name} is larger than this server accepts here` };
        }
        hash.update(chunk);
      }
      if (hash.digest("hex") !== structure.manifest.files[name].sha256) {
        return { ok: false, code: "checksum", error: `${name} does not match its checksum, the backup is damaged` };
      }
    }
    return structure;
  } catch (error) {
    if (error instanceof BackupZipError) return { ok: false, code: error.code, error: error.message };
    return { ok: false, code: "corrupt", error: "The zip could not be read" };
  } finally {
    zipfile?.close();
  }
}

module.exports = {
  BackupZipError,
  verifyZip,
  MANIFEST_NAME,
  DUMP_NAME,
  CONFIG_NAME,
  MANIFEST_FORMAT,
  MANIFEST_VERSION,
  sha256File,
  writeFullZip,
  inspectZip,
  extractVerified,
};
