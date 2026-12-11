// One small adapter per kind of backup location. Each has upload(location, localPath, remoteName) and
// remove(location, remoteName); location already carries decrypted secrets. Clients and runners are injected
// so the tests can replace the network with fakes.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { pipeline } = require("stream/promises");
const crypto = require("crypto");

const TEST_FILE = "jellyglance-connection-test.txt";
const CONNECT_TIMEOUT_MS = 20000;

function remotePath(folder, name) {
  return folder ? `${folder.replace(/\/+$/, "")}/${name}` : name;
}

// ---- SMB: Samba's smbclient (SMB2/3, NTLMv2 and signing). The password goes in a 0600 auth file, never argv.
function defaultRunSmbclient(args, { timeoutMs = 0 } = {}) {
  return new Promise((resolve) => {
    execFile("smbclient", args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: { PATH: process.env.PATH, HOME: os.tmpdir(), LANG: "C" } }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, missing: error?.code === "ENOENT", stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}

const NT_STATUS = /NT_STATUS_[A-Z_]+/;
const SMB_HINTS = {
  NT_STATUS_LOGON_FAILURE: "The user name or password was rejected.",
  NT_STATUS_BAD_NETWORK_NAME: "The share name was not found on that server.",
  NT_STATUS_ACCESS_DENIED: "Access denied: this user cannot write to the share or folder.",
  NT_STATUS_HOST_UNREACHABLE: "The server could not be reached.",
  NT_STATUS_IO_TIMEOUT: "The server did not answer in time.",
  NT_STATUS_CONNECTION_REFUSED: "The server refused the connection on that port.",
  NT_STATUS_NETWORK_UNREACHABLE: "The server's network cannot be reached from here.",
  NT_STATUS_BAD_NETWORK_PATH: "The server could not be found.",
  NT_STATUS_OBJECT_PATH_NOT_FOUND: "The folder was not found on the share.",
  NT_STATUS_DISK_FULL: "The share is full.",
};

// smbclient says NT_STATUS_UNSUCCESSFUL for many connect failures; the "Connection to … failed" line tells them apart.
function smbConnectHint(output, status) {
  if (status === "NT_STATUS_UNSUCCESSFUL" && /Connection to .+ failed/.test(output)) return "Could not connect to the server: check the name or address, and that this server can reach it.";
  return null;
}

function smbError(result) {
  if (result.missing) return new Error("SMB copies need smbclient, which is not installed in this image. Mount the share on the host instead and add it as an NFS / mounted folder location.");
  const output = `${result.stdout}\n${result.stderr}`;
  const status = output.match(NT_STATUS)?.[0];
  const hint = SMB_HINTS[status] || smbConnectHint(output, status);
  if (status) return new Error(hint ? `${hint} (${status})` : status);
  const line = output.split("\n").map((item) => item.trim()).filter(Boolean).pop();
  return new Error(line ? line.slice(0, 200) : "smbclient failed");
}

function smbQuote(value) {
  if (/["\n\r;]/.test(value)) throw new Error("This name cannot be used on an SMB share");
  return `"${value}"`;
}

function createSmbAdapter({ runSmbclient = defaultRunSmbclient, fsImpl = fs } = {}) {
  async function withAuth(location, fn) {
    const dir = fsImpl.mkdtempSync(path.join(os.tmpdir(), "jg-smb-"));
    const authFile = path.join(dir, "auth");
    try {
      const lines = [`username = ${location.username || ""}`, `password = ${location.password || ""}`];
      if (location.domain) lines.push(`domain = ${location.domain}`);
      fsImpl.writeFileSync(authFile, `${lines.join("\n")}\n`, { mode: 0o600 });
      return await fn(authFile);
    } finally {
      fsImpl.rmSync(dir, { recursive: true, force: true });
    }
  }
  function base(location, authFile) {
    return [`//${location.host}/${location.share}`, "-A", authFile, "-p", String(location.port || 445), "-m", "SMB3", "-t", String(CONNECT_TIMEOUT_MS / 1000)];
  }
  async function run(location, authFile, commands, options) {
    const result = await runSmbclient([...base(location, authFile), "-c", commands.join("; ")], options);
    const failed = result.code !== 0 || result.missing || (NT_STATUS.test(`${result.stdout}${result.stderr}`) && !/NT_STATUS_OBJECT_NAME_COLLISION/.test(`${result.stdout}${result.stderr}`));
    if (failed) throw smbError(result);
    return result;
  }
  async function ensureFolder(location, authFile) {
    const parts = String(location.folder || "").split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}\\${part}` : part;
      // An existing folder answers NT_STATUS_OBJECT_NAME_COLLISION, which is fine.
      const result = await runSmbclient([...base(location, authFile), "-c", `mkdir ${smbQuote(current)}`], { timeoutMs: CONNECT_TIMEOUT_MS * 2 });
      if (result.missing) throw smbError(result);
      const output = `${result.stdout}${result.stderr}`;
      if (result.code !== 0 && !/NT_STATUS_OBJECT_NAME_COLLISION/.test(output)) throw smbError(result);
    }
  }
  const folderCommand = (location) => (location.folder ? [`cd ${smbQuote(location.folder.replace(/^\/+/, "").replace(/\//g, "\\"))}`] : []);
  return {
    async upload(location, localPath, name) {
      await withAuth(location, async (authFile) => {
        await ensureFolder(location, authFile);
        await run(location, authFile, [...folderCommand(location), `put ${smbQuote(localPath)} ${smbQuote(name)}`], { timeoutMs: 0 });
      });
    },
    async remove(location, name) {
      await withAuth(location, (authFile) => run(location, authFile, [...folderCommand(location), `del ${smbQuote(name)}`], { timeoutMs: CONNECT_TIMEOUT_MS * 2 }));
    },
  };
}

// ---- FTP / FTPS: basic-ftp. security "explicit" is AUTH TLS on port 21, "implicit" is FTPS on 990.
function createFtpAdapter({ Client = null } = {}) {
  const FtpClient = () => new (Client || require("basic-ftp").Client)(CONNECT_TIMEOUT_MS);
  async function connect(location) {
    const client = FtpClient();
    const secure = location.security === "explicit" ? true : location.security === "implicit" ? "implicit" : false;
    await client.access({
      host: location.host,
      port: location.port || 21,
      user: location.username || "anonymous",
      password: location.password || "",
      secure,
      secureOptions: secure ? { rejectUnauthorized: !location.allowSelfSigned, servername: location.host } : undefined,
    });
    return client;
  }
  return {
    async upload(location, localPath, name) {
      const client = await connect(location);
      try {
        if (location.folder) await client.ensureDir(location.folder);
        await client.uploadFrom(localPath, name);
      } finally {
        client.close();
      }
    },
    async remove(location, name) {
      const client = await connect(location);
      try {
        await client.remove(remotePath(location.folder, name));
      } finally {
        client.close();
      }
    },
  };
}

// ---- SFTP: ssh2-sftp-client. With a pinned fingerprint the host key must match; the test reports the key it saw.
function fingerprintOf(key) {
  return `SHA256:${crypto.createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
}

function createSftpAdapter({ Client = null } = {}) {
  async function connect(location, seen = {}) {
    const client = new (Client || require("ssh2-sftp-client"))();
    await client.connect({
      host: location.host,
      port: location.port || 22,
      username: location.username,
      password: location.password || undefined,
      privateKey: location.privateKey || undefined,
      readyTimeout: CONNECT_TIMEOUT_MS,
      hostVerifier: (key) => {
        seen.fingerprint = fingerprintOf(key);
        return !location.hostFingerprint || location.hostFingerprint === seen.fingerprint;
      },
    });
    return client;
  }
  return {
    fingerprintOf,
    async upload(location, localPath, name, seen = {}) {
      const client = await connect(location, seen);
      try {
        if (location.folder && !(await client.exists(location.folder))) await client.mkdir(location.folder, true);
        await client.fastPut(localPath, remotePath(location.folder, name));
      } finally {
        await client.end().catch(() => {});
      }
    },
    async remove(location, name, seen = {}) {
      const client = await connect(location, seen);
      try {
        await client.delete(remotePath(location.folder, name), true);
      } finally {
        await client.end().catch(() => {});
      }
    },
  };
}

// ---- NFS (or any share mounted on the host and bind-mounted in): plain file copies into that folder.
// The folder must be a mount point, so an unmounted share never fills the container's own disk.
function createFolderAdapter({ fsImpl = fs } = {}) {
  function checkMounted(location) {
    let stat;
    try {
      stat = fsImpl.statSync(location.path);
    } catch {
      throw new Error(`${location.path} does not exist in the container. Mount the NFS export there first.`);
    }
    if (!stat.isDirectory()) throw new Error(`${location.path} is not a folder.`);
    const parent = fsImpl.statSync(path.dirname(location.path));
    if (parent.dev === stat.dev && location.path !== "/") throw new Error(`Nothing is mounted at ${location.path}. Mount the NFS export there (see docs/backup-locations.md), then test again.`);
  }
  function target(location, name) {
    const resolved = path.resolve(location.path, name);
    if (path.dirname(resolved) !== path.resolve(location.path)) throw new Error("Invalid file name");
    return resolved;
  }
  return {
    async upload(location, localPath, name) {
      checkMounted(location);
      const finalPath = target(location, name);
      const partial = `${finalPath}.part`;
      try {
        await pipeline(fsImpl.createReadStream(localPath), fsImpl.createWriteStream(partial));
        fsImpl.renameSync(partial, finalPath);
      } catch (error) {
        fsImpl.rmSync(partial, { force: true });
        throw error;
      }
    },
    async remove(location, name) {
      checkMounted(location);
      fsImpl.rmSync(target(location, name), { force: true });
    },
  };
}

// ---- WebDAV and S3 reuse the existing HTTP code (streaming PUT, SigV4 for S3).
function createHttpAdapter({ send = null, remove = null, describe = null } = {}) {
  const cc = () => require("./command-center");
  const legacy = (location) => ({ kind: location.type, url: location.url, username: location.username, secret: location.password, bucket: location.bucket, region: location.region, prefix: location.prefix, pathStyle: location.pathStyle });
  return {
    async upload(location, localPath, name) {
      const body = await (describe || cc().describeFile)(localPath);
      await (send || cc().sendToDestination)(legacy(location), name, body);
    },
    async remove(location, name) {
      await (remove || cc().deleteFromDestination)(legacy(location), name);
    },
  };
}

function httpMessage(error) {
  const status = error?.response?.status;
  if (status === 401 || status === 403) return `The destination answered ${status}: check the user name and password or keys.`;
  if (status === 404) return "The destination answered 404: check the URL, bucket or folder.";
  if (status) return `The destination answered ${status}.`;
  return null;
}

const NETWORK_HINTS = {
  ENOTFOUND: "The host name could not be resolved.",
  EAI_AGAIN: "The host name could not be resolved.",
  ECONNREFUSED: "The connection was refused: check the host and port.",
  EHOSTUNREACH: "The host could not be reached from this server.",
  ENETUNREACH: "The network is unreachable from this server.",
  ETIMEDOUT: "The connection timed out.",
  ECONNRESET: "The connection was closed by the server.",
};

// Turns a library error into one plain sentence for the page.
function describeError(error) {
  const http = httpMessage(error);
  if (http) return http;
  const code = error?.code;
  if (code && NETWORK_HINTS[code]) return `${NETWORK_HINTS[code]} (${code})`;
  const message = String(error?.message || error || "Copy failed");
  const embedded = Object.keys(NETWORK_HINTS).find((key) => message.includes(key));
  if (embedded) return `${NETWORK_HINTS[embedded]} (${embedded})`;
  if (/All configured authentication methods failed|Login incorrect|530/i.test(message)) return "The user name or password was rejected.";
  if (/Timed out while waiting for handshake|Timeout/i.test(message)) return "The connection timed out.";
  return message.slice(0, 200);
}

function createAdapters(deps = {}) {
  const http = createHttpAdapter(deps.http);
  return {
    webdav: http,
    s3: http,
    smb: createSmbAdapter(deps.smb),
    ftp: createFtpAdapter(deps.ftp),
    sftp: createSftpAdapter(deps.sftp),
    nfs: createFolderAdapter(deps.folder),
  };
}

// Writes and removes a small marker file, so a wrong address or password shows up before the first real copy.
async function testLocation(location, { adapters = createAdapters(), tmpDir = os.tmpdir(), now = () => Date.now() } = {}) {
  const adapter = adapters[location.type];
  if (!adapter) return { ok: false, message: "Unknown location type." };
  const started = now();
  const dir = fs.mkdtempSync(path.join(tmpDir, "jg-test-"));
  const localPath = path.join(dir, TEST_FILE);
  const seen = {};
  try {
    fs.writeFileSync(localPath, `JellyGlance connection test ${new Date().toISOString()}\n`);
    await adapter.upload(location, localPath, TEST_FILE, seen);
    let cleanedUp = true;
    try {
      await adapter.remove(location, TEST_FILE, seen);
    } catch {
      cleanedUp = false;
    }
    return { ok: true, ms: now() - started, cleanedUp, fingerprint: seen.fingerprint || null, message: cleanedUp ? "Connected. A test file was written and removed." : "Connected and wrote a test file, but it could not be removed." };
  } catch (error) {
    const pinnedMismatch = location.type === "sftp" && location.hostFingerprint && seen.fingerprint && seen.fingerprint !== location.hostFingerprint;
    return { ok: false, ms: now() - started, fingerprint: seen.fingerprint || null, message: pinnedMismatch ? `The server's host key (${seen.fingerprint}) does not match the pinned fingerprint.` : describeError(error) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

let smbclientAvailable = null;
async function toolStatus(run = defaultRunSmbclient) {
  if (smbclientAvailable === null) {
    const result = await run(["--version"], { timeoutMs: 5000 });
    smbclientAvailable = !result.missing && result.code === 0;
  }
  return { smbclient: smbclientAvailable };
}

module.exports = {
  TEST_FILE,
  createAdapters,
  createSmbAdapter,
  createFtpAdapter,
  createSftpAdapter,
  createFolderAdapter,
  createHttpAdapter,
  describeError,
  fingerprintOf,
  testLocation,
  toolStatus,
};
