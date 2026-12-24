#!/usr/bin/env node
// JellyGlance demo server: a real JellyGlance on fixture data, for screenshots, the companion app's
// emulator tests and trying things out. One command:
//
//   npm run demo -w @jellyglance/api
//
// It starts the stand-in Jellyfin and Seerr (demo/fake-upstream.js), a throwaway Postgres in Docker
// unless POSTGRES_IP is set, and JellyGlance pointed at them. JellyGlance's own sync fills the
// library; a few weeks of playback are then seeded. Sign in with demo/demo-login.json.
//
// Environment (all optional):
//   DEMO_PORT          JellyGlance port (default 3456)
//   DEMO_UPSTREAM_PORT stand-in Jellyfin/Seerr port (default 3457)
//   DEMO_PUBLIC_URL    address clients use to reach JellyGlance, for artwork links
//                      (default http://127.0.0.1:DEMO_PORT; the Android emulator wants http://10.0.2.2:3456)
//   DEMO_WRITABLE=1    allow changes (by default the demo is read-only)
//   POSTGRES_IP / POSTGRES_PORT / POSTGRES_USER / POSTGRES_PASSWORD / POSTGRES_DB
//                      use this Postgres instead of a Docker one. POSTGRES_DB (default jellyglance_demo)
//                      must contain "demo": it is dropped and recreated on every start.
const { spawn, execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { buildFixtures } = require("./fixtures");
const { createFakeUpstream } = require("./fake-upstream");

const API_DIR = path.join(__dirname, "..");
const LOGIN = JSON.parse(fs.readFileSync(path.join(__dirname, "demo-login.json"), "utf8"));
const UPSTREAM_KEY = "demo-upstream-key";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, { timeoutMs, label, intervalMs = 1000 }) {
  const until = Date.now() + timeoutMs;
  let last;
  while (Date.now() < until) {
    try {
      last = await check();
      if (last) return last;
    } catch {
      // not ready yet
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

// One throwaway container per port, so a test run never removes a demo that is already running.
const dockerDbName = (port) => `jg-demo-db-${port}`;

function startDockerDb(port) {
  const name = dockerDbName(port);
  execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  execFileSync(
    "docker",
    ["run", "-d", "--rm", "--name", name, "-e", "POSTGRES_USER=demo", "-e", "POSTGRES_PASSWORD=demo", "-e", "POSTGRES_DB=jellyglance_demo", "-p", `127.0.0.1:${port}:5432`, "postgres:17-alpine"],
    { stdio: "ignore" }
  );
  return { POSTGRES_IP: "127.0.0.1", POSTGRES_PORT: String(port), POSTGRES_USER: "demo", POSTGRES_PASSWORD: "demo", POSTGRES_DB: "jellyglance_demo" };
}

async function waitForDb(env) {
  const { Client } = require("pg");
  await waitFor(
    async () => {
      const client = new Client({ host: env.POSTGRES_IP, port: Number(env.POSTGRES_PORT), user: env.POSTGRES_USER, password: env.POSTGRES_PASSWORD, database: "postgres" });
      await client.connect();
      await client.end();
      return true;
    },
    { timeoutMs: 60000, label: "Postgres" }
  );
}

// Seerr, Wizarr and Tdarr, connected the way the Integrations page saves them.
async function seedIntegrations(upstreamUrl) {
  const { saveIntegrations, getIntegrations } = require("../classes/integration-store");
  const current = await getIntegrations();
  const demoIds = new Set(["demo-seerr", "demo-wizarr", "demo-tdarr"]);
  const keep = (list) => (list || []).filter((app) => !demoIds.has(app.instanceId));
  const connect = (name, instanceId, path) => ({ name, slug: name.toLowerCase(), instanceId, connected: true, values: { url: `${upstreamUrl}${path}`, secret: UPSTREAM_KEY } });
  await saveIntegrations({
    ...current,
    arrApps: [...keep(current.arrApps), connect("Jellyseerr", "demo-seerr", "/seerr")],
    thirdParty: [...keep(current.thirdParty), connect("Wizarr", "demo-wizarr", "/wizarr"), connect("Tdarr", "demo-tdarr", "/tdarr")],
  });
}

// A widgets-only API key, a disabled webhook and a small backup file, so those settings screens
// have something to show.
async function seedSettings(backupDir) {
  fs.writeFileSync(path.join(backupDir, "backup_demo-library.json"), JSON.stringify([{ demo: true, note: "Placeholder backup from the demo server" }]));
  const db = require("../db");
  const keys = [{ name: "Homepage dashboard (demo)", key: crypto.randomUUID(), scope: "widgets", lastUsed: new Date().toISOString(), expiresAt: null }];
  await db.pool.query(`UPDATE app_config SET api_keys = $1 WHERE "ID" = 1`, [JSON.stringify(keys)]);
  await db.pool.query(
    `INSERT INTO webhooks (name, url, method, trigger_type, webhook_type, event_type, enabled) VALUES ($1, $2, 'POST', 'event', 'discord', 'playback_started', false)`,
    ["Discord: now playing (demo)", "https://discord.demo.invalid/api/webhooks/demo"]
  );
}

async function seedPlayback(fixtures) {
  const db = require("../db");
  const { columnsPlayback } = require("../models/jf_playback_activity");
  await db.pool.query("DELETE FROM jf_playback_activity WHERE \"ServerId\" = $1", [fixtures.serverId]);
  const result = await db.insertBulk("jf_playback_activity", fixtures.playback, columnsPlayback);
  if (result?.Result === "ERROR") throw new Error(`Playback seed failed: ${result.message}`);
  await require("../classes/playback-rollups").rollupPlayback(db.pool).catch((error) => console.warn("[DEMO] rollup:", error.message));
  await db.flushMaterializedViewRefreshes();
}

async function syncFinished() {
  const db = require("../db");
  const { rows } = await db.pool.query(`SELECT "Result" FROM jf_logging WHERE "Name" = 'Full Jellyfin Sync' ORDER BY "TimeRun" DESC LIMIT 1`);
  if (rows[0]?.Result === "Failed") throw Object.assign(new Error("The demo library sync failed; see the JellyGlance log"), { fatal: true });
  return rows[0]?.Result === "Success";
}

async function startDemo(options = {}) {
  const port = Number(options.port || process.env.DEMO_PORT || 3456);
  const upstreamPort = Number(options.upstreamPort || process.env.DEMO_UPSTREAM_PORT || 3457);
  const publicUrl = String(options.publicUrl || process.env.DEMO_PUBLIC_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, "");
  const writable = options.writable ?? process.env.DEMO_WRITABLE === "1";
  const log = options.log || ((line) => console.log(`[DEMO] ${line}`));
  const cleanups = [];
  const stop = async () => {
    for (const cleanup of cleanups.reverse()) await Promise.resolve().then(cleanup).catch(() => {});
  };

  try {
    let dbEnv;
    if (process.env.POSTGRES_IP && !options.dockerDb) {
      dbEnv = { POSTGRES_IP: process.env.POSTGRES_IP, POSTGRES_PORT: process.env.POSTGRES_PORT || "5432", POSTGRES_USER: process.env.POSTGRES_USER, POSTGRES_PASSWORD: process.env.POSTGRES_PASSWORD, POSTGRES_DB: process.env.POSTGRES_DB || "jellyglance_demo" };
      // The demo drops and recreates its database, so it refuses a name that could be a real install.
      if (!/demo/i.test(dbEnv.POSTGRES_DB)) {
        throw new Error(`POSTGRES_DB "${dbEnv.POSTGRES_DB}" doesn't contain "demo". The demo drops and recreates its database; use a throwaway name like jellyglance_demo.`);
      }
    } else {
      const dbPort = Number(options.dbPort || process.env.DEMO_DB_PORT || 55440);
      log(`starting a throwaway Postgres in Docker (${dockerDbName(dbPort)}, port ${dbPort})`);
      dbEnv = startDockerDb(dbPort);
      cleanups.push(() => execFileSync("docker", ["rm", "-f", dockerDbName(dbPort)], { stdio: "ignore" }));
    }
    Object.assign(process.env, dbEnv);
    await waitForDb(dbEnv);

    const fixtures = buildFixtures();
    const upstream = createFakeUpstream({ fixtures, apiKey: UPSTREAM_KEY });
    await new Promise((resolve, reject) => upstream.once("error", reject).listen(upstreamPort, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => upstream.close(resolve)));
    const upstreamUrl = `http://127.0.0.1:${upstreamPort}`;
    log(`stand-in Jellyfin and Seerr on ${upstreamUrl}`);

    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "jg-demo-"));
    cleanups.push(() => fs.rmSync(scratch, { recursive: true, force: true }));
    const jwtSecret = crypto.randomBytes(32).toString("hex");
    process.env.JWT_SECRET = jwtSecret; // the same secret encrypts the Seerr key below
    const serverEnv = {
      ...process.env,
      ...dbEnv,
      PORT: String(port),
      JWT_SECRET: jwtSecret,
      TZ: process.env.TZ || "UTC",
      CONFIG_DIR: path.join(scratch, "config"),
      BACKUP_DIR: path.join(scratch, "backups"),
      JF_HOST: upstreamUrl,
      JF_API_KEY: UPSTREAM_KEY,
      JS_AUTH_MODE: "local",
      JS_USER: LOGIN.username,
      JS_PASSWORD: LOGIN.password,
      JS_SKIP_FIRST_RUN: "true",
      JS_AUTO_START_SYNC: "true",
      JG_DEMO: "1",
      JG_DEMO_READONLY: writable ? "0" : "1",
      JG_READONLY_SEERR: writable ? "0" : "1",
      JG_DEMO_SESSIONS: "1",
      JG_DEMO_SESSIONS_MODE: "3",
      JG_DISABLE_SERVER_AUTOMATION: "1",
      JG_DISABLE_NOTIFICATIONS: "1",
      JG_TMDB_IMAGE_BASE: `${publicUrl}/demo-images/tmdb`,
      JS_PUBLIC_URL: publicUrl,
      API_RATE_LIMIT_MAX: "100000",
      STATIC_RATE_LIMIT_MAX: "100000",
      IMAGE_RATE_LIMIT_MAX: "100000",
      AUTH_RATE_LIMIT_MAX: "100000",
    };
    fs.mkdirSync(serverEnv.CONFIG_DIR, { recursive: true });
    fs.mkdirSync(serverEnv.BACKUP_DIR, { recursive: true });

    // A clean database each run, so the demo always looks the same.
    await resetDatabase(dbEnv);

    const server = spawn(process.execPath, ["server.js"], { cwd: API_DIR, env: serverEnv, stdio: options.quietServer ? ["ignore", "pipe", "pipe"] : "inherit" });
    let serverLog = "";
    if (options.quietServer) {
      const keep = (chunk) => (serverLog = (serverLog + chunk).slice(-20000));
      server.stdout.on("data", keep);
      server.stderr.on("data", keep);
    }
    let exited = false;
    server.once("exit", (code) => {
      exited = true;
      if (!options.stopping) log(`JellyGlance exited (${code})`);
    });
    cleanups.push(
      () =>
        new Promise((resolve) => {
          if (exited) return resolve();
          server.once("exit", resolve);
          server.kill("SIGTERM");
          setTimeout(() => server.kill("SIGKILL"), 8000).unref();
        })
    );

    const url = `http://127.0.0.1:${port}`;
    await waitFor(
      async () => {
        if (exited) throw new Error("JellyGlance stopped while starting");
        const response = await fetch(`${url}/auth/isConfigured`);
        return (await response.json()).state === 2;
      },
      { timeoutMs: 120000, label: "JellyGlance to start" }
    ).catch((error) => {
      throw new Error(`${error.message}${serverLog ? `\n${serverLog.slice(-4000)}` : ""}`);
    });
    log("JellyGlance is up; syncing the demo library");

    await seedIntegrations(upstreamUrl);
    await seedSettings(serverEnv.BACKUP_DIR);
    const settingsSeededAt = Date.now();
    await waitFor(
      async () => {
        try {
          return await syncFinished();
        } catch (error) {
          if (error.fatal) throw error;
          return false;
        }
      },
      { timeoutMs: 180000, label: "the library sync" }
    );
    await seedPlayback(fixtures);
    log(`seeded ${fixtures.playback.length} plays for ${fixtures.users.length} users`);
    // JellyGlance keeps its settings cached for 8 seconds; wait that out so the seeded ones show.
    await sleep(Math.max(0, settingsSeededAt + 8500 - Date.now()));

    const ready = { url, publicUrl, login: LOGIN, fixtures, readOnly: !writable, stop, serverLog: () => serverLog };
    log(`ready at ${publicUrl} (sign in as "${LOGIN.username}", password in demo/demo-login.json)${writable ? "" : " - read-only"}`);
    return ready;
  } catch (error) {
    await stop();
    throw error;
  }
}

async function resetDatabase(env) {
  const { Client } = require("pg");
  const admin = new Client({ host: env.POSTGRES_IP, port: Number(env.POSTGRES_PORT), user: env.POSTGRES_USER, password: env.POSTGRES_PASSWORD, database: "postgres" });
  await admin.connect();
  try {
    const name = env.POSTGRES_DB.replace(/"/g, "");
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
}

module.exports = { startDemo };

if (require.main === module) {
  startDemo().then(
    (demo) => {
      const shutdown = async () => {
        console.log("[DEMO] stopping");
        await demo.stop();
        await require("../db").pool.end().catch(() => {});
        process.exit(0);
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    },
    (error) => {
      console.error(`[DEMO] ${error.message}`);
      process.exit(1);
    }
  );
}
