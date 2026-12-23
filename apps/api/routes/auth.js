const express = require("express");
const { mediaServerAuthHeaders, chooseServerType, withServerType, saveServerType, serverLabel, probeServerInfo } = require("../classes/server-type");
const { publicAuth } = require("../classes/client-config");
const { createHash, randomUUID } = require("crypto");
const db = require("../db");
const jwt = require("jsonwebtoken");
const configClass = require("../classes/config");
const packageJson = require("../package.json");
const API = require("../classes/api-loader");
const { axios } = require("../classes/axios");
const TaskManager = require("../classes/task-manager-singleton");
const triggertype = require("../logging/triggertype");

const { getRolePermissions } = require("../classes/role-permissions");
const {
  authRateLimit,
  createRouteRateLimiter,
  hashPassword,
  isEmptyPassword,
  isQuickConnectSecret,
  joinSafeHttpUrl,
  sanitizeForLog,
  stripTrailingSlashes,
  timingSafeEqualString,
  toSafeHttpUrl,
  verifyPassword,
} = require("../utils/security");
const oidc = require("../classes/oidc");
const { encryptSecret, decryptSecret } = require("../classes/integration-store");
const { sessionClient, sessionTtl } = require("../classes/session-refresh");
const authSessions = require("../classes/auth-sessions");

const router = express.Router();
// The one rate limit for /auth (server.js mounts this router without its own).
// The setup screens repeat a few status checks on their own: polling Quick Connect
// approval, checking the server URL while it is typed and reading the setup state
// (GET /isConfigured, also read on every page load). Counting those against the
// sign-in limit locked people out of setup after a few minutes of waiting for
// approval, so they get their own, roomier limit.
const SETUP_POLL_PATHS = new Set(["/jellyfin-quick-connect/status", "/probe-server"]);
const setupPollRateLimit = createRouteRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.AUTH_POLL_RATE_LIMIT_MAX || 600),
  message: "Too many status checks. Try again shortly.",
});

router.use((req, res, next) => {
  const isPoll =
    (req.method === "GET" && req.path === "/isConfigured") || (req.method === "POST" && SETUP_POLL_PATHS.has(req.path));
  if (isPoll) return setupPollRateLimit(req, res, next);
  return authRateLimit(req, res, next);
});

const JWT_SECRET = process.env.JWT_SECRET;
const JS_USER = process.env.JS_USER;
const JS_PASSWORD = process.env.JS_PASSWORD;
if (JWT_SECRET === undefined) {
  console.log("JWT Secret cannot be undefined");
  process.exit(1); // end the program with error status code
}

function signSetupToken(username) {
  return new Promise((resolve, reject) => {
    const user = { id: 1, username };
    jwt.sign({ user }, JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" }, (err, token) => {
      if (err) {
        reject(err);
      } else {
        resolve(token);
      }
    });
  });
}

// client "app" (the companion app) gets a 7 day session; see classes/session-refresh.js.
// Each sign-in is recorded (classes/auth-sessions.js) so it can be listed and signed out.
async function signAuthToken(user, client, req) {
  const expiresIn = sessionTtl(client);
  const sid = await authSessions.createSession({ req, user, client, expiresIn });
  return new Promise((resolve, reject) => {
    jwt.sign({ user, client, sid }, JWT_SECRET, { algorithm: "HS256", expiresIn }, (err, token) => {
      if (err) {
        reject(err);
      } else {
        resolve(token);
      }
    });
  });
}

// Local accounts' sign-ins don't expire, but they are still recorded so they can be signed out.
async function signLocalToken(user, req, client) {
  const sid = await authSessions.createSession({ req, user, client, expiresIn: null });
  return new Promise((resolve, reject) => {
    jwt.sign({ user, client, sid }, JWT_SECRET, { algorithm: "HS256" }, (err, token) => {
      if (err) {
        reject(err);
      } else {
        resolve(token);
      }
    });
  });
}

function signOidcState(payload) {
  return new Promise((resolve, reject) => {
    jwt.sign(payload, JWT_SECRET, { algorithm: "HS256", expiresIn: "10m" }, (err, token) => {
      if (err) {
        reject(err);
      } else {
        resolve(token);
      }
    });
  });
}

function verifyOidcState(state) {
  return new Promise((resolve, reject) => {
    try {
      const decoded = jwt.verify(state, JWT_SECRET, { algorithms: ["HS256"] });
      resolve(decoded);
    } catch (err) {
      reject(err);
    }
  });
}

function getJellyfinAuthHeaders(deviceId = "jellyglance-web") {
  const authHeader = `MediaBrowser Client="JellyGlance", Device="JellyGlance Web", DeviceId="${deviceId}", Version="${packageJson.version}"`;

  return {
    Authorization: authHeader,
    "X-Emby-Authorization": authHeader,
    "User-Agent": `JellyGlance/${packageJson.version}`,
  };
}

function normalizeJellyfinUrl(url) {
  return stripTrailingSlashes(url);
}

// eslint-disable-next-line no-unused-vars -- existing code, kept unchanged
function queueSetupJellyfinTasks() {
  const taskManager = new TaskManager().getInstance();
  const taskQueue = ["JellyfinSync", "PartialJellyfinSync", "JellyfinPlaybackReportingPluginSync", "RefreshDashboardStats"];
  let index = 0;

  const startNextTask = () => {
    const taskKey = taskQueue[index];
    index += 1;

    if (!taskKey) {
      return;
    }

    const task = taskManager.taskList[taskKey];
    if (!task || taskManager.isTaskRunning(task.name)) {
      startNextTask();
      return;
    }

    const added = taskManager.addTask({
      task,
      onComplete: startNextTask,
      onError: (error) => {
        console.log(`[SETUP] ${task.name} failed: ${error.message}`);
        startNextTask();
      },
      onExit: startNextTask,
    });

    if (!added) {
      startNextTask();
      return;
    }

    taskManager.startTask(task, triggertype.Automatic);
  };

  startNextTask();
}


function assertMediaServerLoginAllowed(config) {
  // First-run (state < 2) may use media-server login to bootstrap the owner.
  // After setup, only the quick-connect auth mode may issue tokens this way —
  // otherwise local/OIDC instances would accept any Jellyfin/Emby password (GHSA-cc95-rjqv-xcr8).
  if (config.state != null && config.state < 2) {
    return null;
  }
  const mode = config.settings?.auth?.mode;
  if (mode === "quick-connect") {
    return null;
  }
  return {
    status: 403,
    errorMessage: "Media server sign-in is disabled. Use the configured authentication method instead.",
  };
}

async function getQuickConnectConfig() {
  const config = await new configClass().getConfig();

  if (config.error || config.state < 1 || !config.JF_HOST) {
    return { errorMessage: "Jellyfin must be connected before Quick Connect can be used" };
  }

  return {
    host: normalizeJellyfinUrl(config.JF_HOST),
    settings: config.settings || {},
    state: config.state,
    serverType: config.SERVER_TYPE || "jellyfin",
  };
}

async function authenticateWithQuickConnect(host, secret) {
  const headers = getJellyfinAuthHeaders();
  const payloads = [{ Secret: secret }, { secret }];
  let lastError = null;

  for (const payload of payloads) {
    try {
      return await axios.post(joinSafeHttpUrl(host, "/Users/AuthenticateWithQuickConnect"), payload, {
        headers,
        timeout: 12000,
      });
    } catch (error) {
      lastError = error;
      if (error?.response?.status !== 400) {
        throw error;
      }
    }
  }

  throw lastError;
}

function normalizeIssuerUrl(url) {
  try {
    const trimmed = stripTrailingSlashes(url);
    return trimmed ? stripTrailingSlashes(toSafeHttpUrl(trimmed)) : "";
  } catch {
    return "";
  }
}

function getRequestOrigin(req) {
  return `${req.protocol}://${req.get("host")}`;
}

function getOidcRedirectUri(req, auth) {
  return auth.redirectUri || `${getRequestOrigin(req)}/auth/oidc/callback`;
}

function getOidcDisplayName(claims) {
  return claims?.preferred_username || claims?.name || claims?.email || claims?.sub || "oidc-user";
}

const OIDC_BINDING_COOKIE = "jg_oidc_binding";

function readCookie(req, name) {
  const header = req.headers?.cookie || "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key !== name) continue;
    try {
      return decodeURIComponent(rest.join("="));
    } catch {
      // A malformed cookie is treated as missing rather than failing the request.
      return "";
    }
  }
  return "";
}

function hashBinding(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

// Checks that a verified state token belongs to an OIDC login started in this browser.
// Every comparison runs on every callback; nothing taken from the request can skip one.
function isValidOidcCallbackState(statePayload, binding) {
  const payload = statePayload && typeof statePayload === "object" ? statePayload : {};
  const checks = [
    payload.type === "oidc",
    typeof payload.verifier === "string" && payload.verifier.length > 0,
    typeof payload.nonce === "string" && payload.nonce.length > 0,
    typeof payload.binding === "string" && payload.binding.length > 0,
    typeof binding === "string" && binding.length > 0,
    oidc.safeEqual(hashBinding(binding ?? ""), payload.binding),
  ];
  return checks.every(Boolean);
}

const OIDC_CALLBACK_FALLBACK_ERROR = "Unable to complete OIDC login";
// Fixed, user-facing text per known failure. Exception messages can carry provider or
// request data, so they are only ever logged, never sent back to the browser.
const OIDC_CALLBACK_ERRORS = new Map([
  ["bad_alg", "Unable to complete OIDC login: the ID token uses an algorithm that is not allowed"],
  ["bad_discovery", "Unable to complete OIDC login: the provider's discovery document is invalid"],
  ["bad_nonce", "Unable to complete OIDC login: the ID token does not match this sign-in attempt"],
  ["bad_token", "Unable to complete OIDC login: the ID token was rejected"],
  ["blocked_host", "Unable to complete OIDC login: the provider address is not allowed"],
  ["endpoint_host", "Unable to complete OIDC login: a provider endpoint is not on the issuer's host"],
  ["invalid_url", "Unable to complete OIDC login: the provider URL is not valid"],
  ["issuer_mismatch", "Unable to complete OIDC login: the provider's issuer does not match the configured issuer"],
  ["missing_issuer", "Unable to complete OIDC login: no issuer URL is configured"],
  ["unknown_key", "Unable to complete OIDC login: no matching signing key was found"],
]);

function describeOidcCallbackError(error) {
  const code = error instanceof oidc.OidcError ? error.code : "";
  const errorMessage = OIDC_CALLBACK_ERRORS.get(code);
  if (errorMessage) return { status: 400, errorMessage };
  return { status: 502, errorMessage: OIDC_CALLBACK_FALLBACK_ERROR };
}

// Bearer-like values (JWTs, long opaque tokens) are masked before an error reaches the log.
function redactOidcErrorDetail(value) {
  return sanitizeForLog(
    String(value ?? "")
      .replace(/eyJ[\w-]*\.[\w-]*\.[\w-]*/g, "[redacted-jwt]")
      .replace(/[A-Za-z0-9_\-+/=]{32,}/g, "[redacted]")
  );
}

// Media server users JellyGlance knows about, from the last sync or live as a fallback.
async function listMediaUsers() {
  const { rows } = await db.query('SELECT "Id", "Name", "PrimaryImageTag", "IsAdministrator" FROM jf_users');
  const users = rows.length ? rows : await API.getUsers(true).catch(() => []);
  return users.map((user) => ({
    id: user.Id,
    name: user.Name,
    email: user.Email || user.email || null,
    primaryImageTag: user.PrimaryImageTag || null,
    isAdministrator: Boolean(user.IsAdministrator ?? user?.Policy?.IsAdministrator),
  }));
}

async function saveOidcLink(key, link, options) {
  return oidc.saveLinkAtomically(db.pool, key, link, options);
}

function getOidcAppPath(auth) {
  try {
    const redirectPath = new URL(auth.redirectUri).pathname;
    const authPathIndex = redirectPath.indexOf("/auth/oidc/callback");
    if (authPathIndex > 0) {
      return redirectPath.slice(0, authPathIndex);
    }
  } catch {
    // Relative or unset redirect URIs use the app root.
  }

  return "";
}

function renderOidcCallbackPage({ token, errorMessage, appPath = "" }) {
  const safeToken = JSON.stringify(token || "");
  const safeError = JSON.stringify(errorMessage || "");
  const safeSuccessPath = JSON.stringify(`${appPath || ""}/`.replace(/\/{2,}/g, "/"));
  const safeErrorPath = JSON.stringify(`${appPath || ""}/login`.replace(/\/{2,}/g, "/"));

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>JellyGlance OIDC</title>
  </head>
  <body>
    <script>
      const token = ${safeToken};
      const errorMessage = ${safeError};
      if (token) {
        localStorage.setItem("token", token);
        localStorage.removeItem("jellyglance_logged_out");
        window.location.replace(${safeSuccessPath});
      } else {
        sessionStorage.setItem("jellyglance_oidc_error", errorMessage || "OIDC login failed");
        window.location.replace(${safeErrorPath});
      }
    </script>
  </body>
</html>`;
}

// Optional OIDC settings accepted from the setup and settings forms.
function pickOidcOptions(body = {}) {
  const options = {};
  if (typeof body.scopes === "string") options.scopes = body.scopes.trim() || oidc.DEFAULT_SCOPES;
  if (typeof body.groupsClaim === "string") options.groupsClaim = body.groupsClaim.trim() || "groups";
  if (typeof body.roleMapping === "string" || (body.roleMapping && typeof body.roleMapping === "object")) {
    options.roleMapping = oidc.parseRoleMapping(body.roleMapping);
  }
  if (oidc.LINK_POLICIES.includes(body.linkPolicy)) options.linkPolicy = body.linkPolicy;
  if (body.autoProvision !== undefined) options.autoProvision = body.autoProvision === true || body.autoProvision === "true";
  if (typeof body.defaultRole === "string" && body.defaultRole) options.defaultRole = body.defaultRole;
  if (typeof body.label === "string" && body.label.trim()) options.label = body.label.trim().slice(0, 60);
  return options;
}

async function testOidcDiscovery(issuerUrl) {
  const normalizedIssuer = normalizeIssuerUrl(issuerUrl);
  if (!normalizedIssuer) {
    return { isValid: false, errorMessage: "OIDC issuer URL is required" };
  }
  try {
    const discovery = await oidc.discover(normalizedIssuer);
    return { isValid: true, issuerUrl: normalizedIssuer, discovery };
  } catch (error) {
    return { isValid: false, errorMessage: `OIDC discovery failed: ${error.code ? error.message : error?.response?.status || error.message}` };
  }
}

router.post("/login", async (req, res) => {
  try {
    const { username, password } = req.body;

    const query = "SELECT * FROM app_config";
    const { rows: login } = await db.query(query);

    const authMode = login[0]?.settings?.auth?.mode;
    const isEmptyLogin = !username || isEmptyPassword(password);

    if (isEmptyLogin && login.length > 0 && (login[0].REQUIRE_LOGIN == true || authMode === "quick-connect")) {
      res.sendStatus(401);
      return;
    }

    const configRow = login[0] || {};
    const settings = configRow.settings || {};
    const localUsers = settings.localUsers || [];
    const localUser = localUsers.find(
      (user) => user.role !== "Disabled" && user.username === username && verifyPassword(password, user.password)
    );
    const isPrimaryLocalUser = configRow.APP_USER === username && verifyPassword(password, configRow.APP_PASSWORD);
    const isFallbackEnvUser =
      Boolean(JS_USER) && Boolean(JS_PASSWORD) && username === JS_USER && timingSafeEqualString(password, JS_PASSWORD);
    const loginUser = login.filter((user) => isPrimaryLocalUser || localUser || user.REQUIRE_LOGIN == false);

    if (loginUser.length > 0 || isFallbackEnvUser) {
      const role = isFallbackEnvUser || isPrimaryLocalUser || configRow.REQUIRE_LOGIN == false ? "Owner" : localUser.role || "Viewer";
      const user = {
        id: isFallbackEnvUser || isPrimaryLocalUser ? 1 : localUser.id,
        username: username,
        authMode: "local",
        role,
        permissions: getRolePermissions(settings, role),
      };

      const token = await signLocalToken(user, req, sessionClient(req.body));
      res.json({ token });
    } else {
      res.sendStatus(401);
    }
  } catch (error) {
    console.log(error);
    if (!res.headersSent) res.sendStatus(500);
  }
});

router.post("/jellyfin-quick-connect/initiate", async (req, res) => {
  try {
    const config = await getQuickConnectConfig();

    if (config.errorMessage) {
      res.status(400).json({ errorMessage: config.errorMessage });
      return;
    }

    const mediaAuthBlock = assertMediaServerLoginAllowed(config);
    if (mediaAuthBlock) {
      res.status(mediaAuthBlock.status).json({ errorMessage: mediaAuthBlock.errorMessage });
      return;
    }

    const response = await axios.post(joinSafeHttpUrl(config.host, "/QuickConnect/Initiate"), null, {
      headers: getJellyfinAuthHeaders(),
      timeout: 12000,
    });

    const data = response?.data || {};
    if (!data.Code || !data.Secret) {
      res.status(502).json({ errorMessage: "Jellyfin did not return a Quick Connect code" });
      return;
    }

    res.json({
      code: data.Code,
      secret: data.Secret,
      // JG_QUICK_CONNECT_URL_BASE: the address people open Jellyfin on, when JF_HOST is an internal-only name.
      // Jellyfin's Quick Connect page fills in ?code= itself, so the admin only has to press Authorize.
      quickConnectUrl: `${process.env.JG_QUICK_CONNECT_URL_BASE || config.host}/web/#/quickconnect?code=${encodeURIComponent(data.Code)}`,
      authenticated: data.Authenticated === true,
      dateAdded: data.DateAdded || null,
    });
  } catch (error) {
    const status = error?.response?.status || 500;
    const errorMessage =
      status === 401 || status === 403
        ? "Quick Connect is disabled or blocked on Jellyfin"
        : `Unable to start Jellyfin Quick Connect: ${error?.response?.status || error.message}`;

    console.log("[QUICK-CONNECT] initiate failed", error?.response?.status || error.message);
    res.status(status === 404 ? 404 : status >= 500 ? 502 : status).json({ errorMessage });
  }
});

router.post("/jellyfin-quick-connect/status", async (req, res) => {
  try {
    const secret = req.body?.secret;
    const config = await getQuickConnectConfig();

    if (!isQuickConnectSecret(secret)) {
      res.status(400).json({ errorMessage: "Quick Connect secret is required" });
      return;
    }

    if (config.errorMessage) {
      res.status(400).json({ errorMessage: config.errorMessage });
      return;
    }

    const mediaAuthBlock = assertMediaServerLoginAllowed(config);
    if (mediaAuthBlock) {
      res.status(mediaAuthBlock.status).json({ errorMessage: mediaAuthBlock.errorMessage });
      return;
    }

    const response = await axios.get(joinSafeHttpUrl(config.host, "/QuickConnect/Connect"), {
      headers: getJellyfinAuthHeaders(),
      params: { secret },
      timeout: 12000,
    });

    const data = response?.data || {};
    res.json({
      authenticated: data.Authenticated === true,
      code: data.Code || null,
    });
  } catch (error) {
    console.log("[QUICK-CONNECT] status failed", error?.response?.status || error.message);
    res.status(error?.response?.status || 502).json({
      errorMessage: `Unable to check Jellyfin Quick Connect: ${error?.response?.status || error.message}`,
    });
  }
});

// Shared by Quick Connect and username/password sign-in: checks the media server
// account against JellyGlance roles, records first-run auth and issues a token.
async function completeMediaServerLogin(req, res, config, jellyfinUser, method, client) {
  const serverName = serverLabel(config.serverType);
  const isFirstRunApproval = config.state < 2;
  console.log(`[SETUP-AUTH] ${method} complete. firstRun=${isFirstRunApproval} user=${sanitizeForLog(jellyfinUser.Name || jellyfinUser.Id)}`);

  if (isFirstRunApproval && !jellyfinUser?.Policy?.IsAdministrator) {
    res.status(403).json({ errorMessage: `Sign in with a ${serverName} administrator account` });
    return;
  }

  const settings = config.settings || {};
  const assignedRole = settings.userRoles?.[jellyfinUser.Id] || (jellyfinUser?.Policy?.IsAdministrator ? "Admin" : "Viewer");
  const permissions = getRolePermissions(settings, assignedRole);

  if (assignedRole === "Disabled" || !permissions.dashboard) {
    res.status(403).json({ errorMessage: `This ${serverName} account is disabled in JellyGlance` });
    return;
  }

  const defaultLabel = config.serverType === "emby" ? "Emby login" : "Jellyfin Quick Connect";
  settings.auth = {
    ...(settings.auth || {}),
    mode: isFirstRunApproval ? "quick-connect" : settings.auth?.mode || "quick-connect",
    label: isFirstRunApproval ? defaultLabel : settings.auth?.label || defaultLabel,
  };

  if (isFirstRunApproval) {
    settings.firstRunExtrasPending = true;
    await db.query('UPDATE app_config SET "APP_USER"=$1, "APP_PASSWORD"=$2, "REQUIRE_LOGIN"=$3, settings=$4 where "ID"=1', [
      "jellyfin-quick-connect",
      null,
      true,
      settings,
    ]);
    console.log(`[SETUP-AUTH] ${method} saved first-run admin auth`);
  }

  const mediaUser = {
    id: jellyfinUser.Id,
    name: jellyfinUser.Name,
    primaryImageTag: jellyfinUser.PrimaryImageTag || null,
    isAdministrator: Boolean(jellyfinUser?.Policy?.IsAdministrator),
  };
  const token = await signAuthToken({
    id: jellyfinUser.Id,
    username: jellyfinUser.Name || "jellyfin-quick-connect",
    authMode: "quick-connect",
    role: assignedRole,
    permissions,
    jellyfinUser: mediaUser,
  }, client, req);
  res.json({
    token,
    mode: "quick-connect",
    auth: { ...publicAuth(settings.auth), jellyfinUser: mediaUser },
    user: { id: mediaUser.id, name: mediaUser.name, primaryImageTag: mediaUser.primaryImageTag, role: assignedRole, permissions },
  });
}

router.post("/jellyfin-quick-connect/complete", async (req, res) => {
  try {
    const { secret } = req.body;
    const config = await getQuickConnectConfig();

    if (!isQuickConnectSecret(secret)) {
      res.status(400).json({ errorMessage: "Quick Connect secret is required" });
      return;
    }

    if (config.errorMessage) {
      res.status(400).json({ errorMessage: config.errorMessage });
      return;
    }

    const mediaAuthBlock = assertMediaServerLoginAllowed(config);
    if (mediaAuthBlock) {
      res.status(mediaAuthBlock.status).json({ errorMessage: mediaAuthBlock.errorMessage });
      return;
    }

    const response = await authenticateWithQuickConnect(config.host, secret);
    const jellyfinUser = response?.data?.User;
    if (!jellyfinUser?.Id) {
      res.status(502).json({ errorMessage: "Jellyfin did not return an authenticated user" });
      return;
    }

    await completeMediaServerLogin(req, res, config, jellyfinUser, "Quick Connect", sessionClient(req.body));
  } catch (error) {
    const status = error?.response?.status || 502;
    console.log("[QUICK-CONNECT] complete failed", error?.response?.status || error.message);
    res.status(status).json({
      errorMessage: `Unable to complete Jellyfin Quick Connect: ${error?.response?.status || error.message}`,
    });
  }
});

// Username/password sign-in against the media server. Emby has no Quick Connect, so this
// is how Emby installs sign in; it also works for Jellyfin. The password goes only to the
// media server and is never stored.
router.post("/media-server-login", async (req, res) => {
  try {
    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const config = await getQuickConnectConfig();

    if (!username || username.length > 128 || password.length > 1024) {
      res.status(400).json({ errorMessage: "Username and password are required" });
      return;
    }
    if (config.errorMessage) {
      res.status(400).json({ errorMessage: config.errorMessage });
      return;
    }

    const mediaAuthBlock = assertMediaServerLoginAllowed(config);
    if (mediaAuthBlock) {
      res.status(mediaAuthBlock.status).json({ errorMessage: mediaAuthBlock.errorMessage });
      return;
    }

    const response = await axios.post(
      joinSafeHttpUrl(config.host, "/Users/AuthenticateByName"),
      { Username: username, Pw: password },
      { headers: { ...getJellyfinAuthHeaders(), "Content-Type": "application/json" }, timeout: 12000 }
    );
    const mediaUser = response?.data?.User;
    if (!mediaUser?.Id) {
      res.status(502).json({ errorMessage: `${serverLabel(config.serverType)} did not return an authenticated user` });
      return;
    }

    await completeMediaServerLogin(req, res, config, mediaUser, "Password sign-in", sessionClient(req.body));
  } catch (error) {
    const status = error?.response?.status;
    if (status === 401 || status === 403) {
      res.status(401).json({ errorMessage: "Wrong username or password" });
      return;
    }
    console.log("[MEDIA-LOGIN] sign-in failed", status || error.message);
    res.status(502).json({ errorMessage: "Unable to reach the media server to sign in" });
  }
});

router.get("/oidc/login", async (req, res) => {
  try {
    const config = await new configClass().getConfig();
    const auth = config.settings?.auth || {};
    if (auth.mode !== "oidc") {
      res.status(400).json({ errorMessage: "OIDC login is not enabled" });
      return;
    }
    const options = oidc.resolveSettings(auth, process.env, decryptSecret);
    if (!options.clientId || !options.issuerUrl) {
      res.status(400).json({ errorMessage: "OIDC settings are incomplete" });
      return;
    }

    const discovery = await oidc.discover(options.issuerUrl);
    const verifier = oidc.createVerifier();
    const nonce = oidc.createNonce();
    const binding = oidc.createVerifier();
    const state = await signOidcState({ type: "oidc", nonce, verifier, binding: hashBinding(binding) });

    // Ties the callback to this browser, so a stolen callback link cannot sign someone else in.
    res.cookie(OIDC_BINDING_COOKIE, binding, {
      httpOnly: true,
      sameSite: "lax",
      secure: req.secure,
      maxAge: 10 * 60 * 1000,
      path: "/auth/oidc",
    });
    res.redirect(
      oidc.buildAuthorizationUrl(discovery, {
        clientId: options.clientId,
        redirectUri: getOidcRedirectUri(req, options),
        scopes: options.scopes,
        state,
        nonce,
        verifier,
      })
    );
  } catch (error) {
    console.log("[OIDC] login start failed", sanitizeForLog(error.code || error.message));
    res.status(502).json({ errorMessage: "Unable to start OIDC login" });
  }
});

router.get("/oidc/callback", async (req, res) => {
  let appPath = "";
  const fail = (status, errorMessage) => res.status(status).send(renderOidcCallbackPage({ errorMessage, appPath }));
  try {
    const config = await new configClass().getConfig();
    const settings = config.settings || {};
    const auth = settings.auth || {};
    appPath = getOidcAppPath(auth);

    if (auth.mode !== "oidc") return fail(400, "OIDC login is not enabled");

    const binding = readCookie(req, OIDC_BINDING_COOKIE);
    res.clearCookie(OIDC_BINDING_COOKIE, { path: "/auth/oidc" });
    let statePayload;
    try {
      statePayload = await verifyOidcState(typeof req.query.state === "string" ? req.query.state : "");
    } catch {
      return fail(400, "OIDC callback is missing or invalid state");
    }
    if (!isValidOidcCallbackState(statePayload, binding)) {
      return fail(400, "OIDC state is invalid or was started in another browser");
    }
    if (typeof req.query.error === "string") {
      return fail(400, "OIDC login was denied or cancelled");
    }
    const code = typeof req.query.code === "string" ? req.query.code : "";
    if (!code) return fail(400, "OIDC login was denied or incomplete");

    const options = oidc.resolveSettings(auth, process.env, decryptSecret);
    const discovery = await oidc.discover(options.issuerUrl);
    const redirectUri = getOidcRedirectUri(req, options);
    const tokenData = await oidc.exchangeCode(discovery, {
      code,
      redirectUri,
      clientId: options.clientId,
      clientSecret: options.clientSecret,
      verifier: statePayload.verifier,
    });
    if (!tokenData?.id_token) return fail(400, "The OIDC provider did not return an ID token");

    const idClaims = await oidc.verifyIdToken(tokenData.id_token, {
      discovery,
      clientId: options.clientId,
      nonce: statePayload.nonce,
    });
    const userInfo = await oidc.fetchUserInfo(discovery, tokenData.access_token, idClaims.sub).catch(() => ({}));
    // ID token claims win over userinfo for anything security relevant.
    const claims = { ...userInfo, ...idClaims, groups: idClaims.groups ?? userInfo.groups };

    const links = settings.oidcLinks || {};
    const key = oidc.linkKey(discovery.issuer, claims.sub);
    const mediaUsers = await listMediaUsers();
    const { mediaUser, linkedBy, staleLink } = oidc.resolveLinkedUser({ claims, issuer: discovery.issuer, links, mediaUsers, linkPolicy: options.linkPolicy });

    if (!mediaUser && linkedBy !== "provisioned" && !options.autoProvision) {
      return fail(403, "No JellyGlance account is linked to this sign-in yet. Ask an admin to link it or enable auto-provisioning.");
    }

    const groups = oidc.claimGroups(claims, options.groupsClaim);
    const role = oidc.resolveRole({
      groups,
      roleMapping: options.roleMapping,
      assignedRole: mediaUser ? settings.userRoles?.[mediaUser.id] : linkedBy === "provisioned" ? links[key].role : undefined,
      isMediaAdmin: mediaUser?.isAdministrator,
      defaultRole: options.defaultRole,
      validRoles: settings.roles?.length ? settings.roles : undefined,
    });
    const permissions = getRolePermissions(settings, role);
    if (role === "Disabled" || !permissions.dashboard) {
      return fail(403, "This account is disabled in JellyGlance");
    }

    try {
      if (mediaUser && linkedBy !== "link") {
        await saveOidcLink(key, { mediaUserId: mediaUser.id, linkedBy, linkedAt: new Date().toISOString() }, { expected: staleLink });
      } else if (!mediaUser && linkedBy !== "provisioned") {
        await saveOidcLink(
          key,
          { mediaUserId: null, provisioned: true, role: options.defaultRole, name: getOidcDisplayName(claims), linkedAt: new Date().toISOString() },
          { expected: staleLink }
        );
      }
    } catch (error) {
      if (error instanceof oidc.OidcLinkConflict) return fail(403, "This sign-in conflicts with an existing account link. Ask an admin to check it.");
      throw error;
    }

    const jellyfinUser = mediaUser
      ? { id: mediaUser.id, name: mediaUser.name, primaryImageTag: mediaUser.primaryImageTag, isAdministrator: mediaUser.isAdministrator }
      : null;
    const token = await signAuthToken({
      id: `oidc:${claims.sub}`,
      username: getOidcDisplayName(claims),
      authMode: "oidc",
      role,
      permissions,
      jellyfinUser,
      oidcUser: {
        sub: claims.sub,
        subject: claims.sub,
        issuer: discovery.issuer,
        email: claims.email || null,
        emailVerified: claims.email_verified === true,
        name: claims.name || null,
        preferredUsername: claims.preferred_username || null,
      },
    }, undefined, req);
    return res.send(renderOidcCallbackPage({ token, appPath }));
  } catch (error) {
    console.log(
      "[OIDC] callback failed",
      redactOidcErrorDetail(error?.code || error?.response?.status || "error"),
      redactOidcErrorDetail(error?.message)
    );
    const { status, errorMessage } = describeOidcCallbackError(error);
    return fail(status, errorMessage);
  }
});

function resolveAuthSummary(config) {
  const auth = config.settings?.auth;
  if (auth?.mode) {
    return auth;
  }

  if (config.APP_USER === "jellyfin-quick-connect") {
    return { mode: "quick-connect", label: "Jellyfin Quick Connect" };
  }
  if (config.APP_USER === "oidc") {
    return { mode: "oidc", label: "OIDC / Authentik" };
  }
  if (config.APP_USER === "local-auth" || (config.APP_USER && config.APP_PASSWORD)) {
    return { mode: "local", username: config.APP_USER === "local-auth" ? config.settings?.auth?.username || undefined : config.APP_USER };
  }

  if (Array.isArray(config.settings?.localUsers) && config.settings.localUsers.some((user) => user?.username)) {
    return { mode: "local", username: config.settings.localUsers.find((user) => user?.username)?.username };
  }

  return auth || null;
}

router.pickOidcOptions = pickOidcOptions;
router.isValidOidcCallbackState = isValidOidcCallbackState;
router.describeOidcCallbackError = describeOidcCallbackError;
router.testOidcDiscovery = testOidcDiscovery;

router.get("/isConfigured", async (req, res) => {
  try {
    const config = await new configClass().getConfig();
    res.json({
      state: config.state,
      version: packageJson.version,
      auth: publicAuth(resolveAuthSummary(config)),
      serverType: config.SERVER_TYPE || "jellyfin",
      requireLogin: config.REQUIRE_LOGIN,
    });
  } catch (error) {
    console.log(error);
    res.sendStatus(500);
  }
});

router.get("/background-posters", async (req, res) => {
  try {
    const config = await new configClass().getConfig();
    const requestedLimit = Number(req.query.limit) || 24;
    const limit = Math.min(Math.max(requestedLimit, 18), 30);

    if (config.error || config.state < 1 || !config.JF_HOST || !config.JF_API_KEY) {
      res.set("Cache-Control", "no-store");
      res.json({ configured: false, posters: [] });
      return;
    }

    const headers = {
      ...mediaServerAuthHeaders(config.JF_API_KEY),
      "User-Agent": "JellyGlance/" + packageJson.version,
    };
    const itemTypes = ["Movie", "Series", "BoxSet"];
    const perTypeLimit = Math.ceil(limit / itemTypes.length) + 10;

    const posterGroups = await Promise.all(
      itemTypes.map(async (type) => {
        try {
          const response = await axios.get(joinSafeHttpUrl(config.JF_HOST, "/Items"), {
            headers,
            params: {
              Recursive: true,
              IncludeItemTypes: type,
              ImageTypes: "Primary,Backdrop",
              Fields: "ImageTags,BackdropImageTags",
              SortBy: "Random",
              Limit: perTypeLimit,
              EnableImages: true,
              ExcludeLocationTypes: "Virtual",
            },
          });

          return (response?.data?.Items || [])
            .filter((item) => item?.Id && (item?.BackdropImageTags?.length > 0 || item?.ImageTags?.Primary))
            .flatMap((item, index) => {
              const hasBackdrop = item?.BackdropImageTags?.length > 0;
              const hasPoster = Boolean(item?.ImageTags?.Primary);
              const artwork = [];

              if (hasBackdrop) {
                artwork.push({
                  id: item.Id,
                  type: item.Type,
                  imageType: "backdrop",
                  imageTag: item.BackdropImageTags[0],
                });
              }

              if (hasPoster && (!hasBackdrop || index % 4 === 0)) {
                artwork.push({
                  id: item.Id,
                  type: item.Type,
                  imageType: "poster",
                  imageTag: item.ImageTags.Primary,
                });
              }

              return artwork;
            });
        } catch (error) {
          console.log(`[AUTH-BACKGROUND] Unable to fetch ${type} artwork`, error?.response?.status || error.message);
          return [];
        }
      })
    );

    const artwork = posterGroups
      .flat()
      .sort(() => Math.random() - 0.5)
      .slice(0, limit);

    res.set("Cache-Control", "private, max-age=300");
    res.json({ configured: true, artwork, posters: artwork });
  } catch (error) {
    console.log(error);
    res.status(500).json({ configured: false, posters: [] });
  }
});

router.post("/createuser", async (req, res) => {
  try {
    const { username, password } = req.body;
    const config = await new configClass().getConfig();

    if (!username || isEmptyPassword(password)) {
      res.status(400).json({ errorMessage: "Username and password are required" });
      return;
    }

    if (config.settings?.auth?.mode === "quick-connect" || config.settings?.auth?.mode === "oidc") {
      res.status(403).json({ errorMessage: "Local setup is disabled for the selected authentication mode" });
      return;
    }

    if (config.state != null && config.state < 2) {
      const user = { id: 1, username: username };

      let query = 'INSERT INTO app_config ("ID","APP_USER","APP_PASSWORD") VALUES (1,$1,$2)';
      if (config.state > 0) {
        query = 'UPDATE app_config SET  "APP_USER"=$1, "APP_PASSWORD"=$2 where "ID"=1';
      }

      await db.query(query, [username, hashPassword(password)]);

      const token = await signLocalToken(user, req);
      res.json({ token });
    } else {
      res.sendStatus(403);
    }
  } catch (error) {
    console.log(error);
    res.status(500).json({ errorMessage: "Unable to create setup user" });
  }
});

router.post("/setup-auth", async (req, res) => {
  try {
    const { mode, username, password, issuerUrl, clientId, clientSecret, redirectUri } = req.body;
    const config = await new configClass().getConfig();
    console.log(`[SETUP-AUTH] setup-auth requested mode=${sanitizeForLog(mode)} state=${sanitizeForLog(config.state)}`);

    if (config.state == null || config.state >= 2) {
      res.sendStatus(403);
      return;
    }

    const settings = config.settings || {};
    let query = "";
    let params = [];
    let tokenUsername = username || mode;

    if (mode === "quick-connect") {
      settings.auth = {
        ...(settings.auth || {}),
        mode: "quick-connect",
        label: "Jellyfin Login / Quick Connect",
      };
      settings.firstRunExtrasPending = true;

      query =
        'UPDATE app_config SET "APP_USER"=$1, "APP_PASSWORD"=$2, "REQUIRE_LOGIN"=$3, settings=$4 where "ID"=1';
      params = ["jellyfin-quick-connect", null, true, settings];
      tokenUsername = "jellyfin-quick-connect";
    } else if (mode === "local") {
      if (!username || isEmptyPassword(password)) {
        res.status(400).json({ errorMessage: "Username and password are required for local login" });
        return;
      }

      settings.auth = {
        mode: "local",
        label: "Local JellyGlance login",
      };
      settings.firstRunExtrasPending = true;
      settings.localUsers = [
        ...(settings.localUsers || []).filter((user) => user.username !== username),
        {
          id: randomUUID(),
          username,
          password: hashPassword(password),
          role: "Admin",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ];

      query =
        'UPDATE app_config SET "APP_USER"=$1, "APP_PASSWORD"=$2, "REQUIRE_LOGIN"=$3, settings=$4 where "ID"=1';
      params = ["local-auth", null, true, settings];
    } else if (mode === "oidc") {
      if (!clientId) {
        res.status(400).json({ errorMessage: "OIDC client ID is required" });
        return;
      }

      const oidcTest = await testOidcDiscovery(issuerUrl);
      if (!oidcTest.isValid) {
        res.status(400).json(oidcTest);
        return;
      }

      settings.auth = {
        mode: "oidc",
        label: "OIDC / Authentik",
        issuerUrl: oidcTest.issuerUrl,
        clientId,
        clientSecret: clientSecret ? encryptSecret(clientSecret) : null,
        redirectUri: redirectUri || null,
        discovery: oidcTest.discovery,
        ...pickOidcOptions(req.body),
      };
      settings.firstRunExtrasPending = true;

      query =
        'UPDATE app_config SET "APP_USER"=$1, "APP_PASSWORD"=$2, "REQUIRE_LOGIN"=$3, settings=$4 where "ID"=1';
      params = ["oidc", null, true, settings];
      tokenUsername = "oidc";
    } else {
      res.status(400).json({ errorMessage: "Invalid authentication mode" });
      return;
    }

    await db.query(query, params);
    console.log(`[SETUP-AUTH] setup-auth saved mode=${mode}`);
    const token = await signSetupToken(tokenUsername);
    res.json({ token, mode });
  } catch (error) {
    console.log(error);
    res.status(500).json({ errorMessage: "Unable to save authentication setup" });
  }
});

async function setupComplete() {
  const config = await new configClass().getConfig();
  return config.state != null && config.state >= 2;
}

// Setup only: checks that a URL answers as Jellyfin or Emby before an API key is
// entered. Uses the public info endpoint, so no key is sent.
router.post("/probe-server", async (req, res) => {
  try {
    if (await setupComplete()) {
      res.sendStatus(403);
      return;
    }

    const { JF_HOST } = req.body || {};
    if (!JF_HOST || typeof JF_HOST !== "string" || JF_HOST.length > 2048) {
      res.status(400).json({ reachable: false, errorMessage: "Server URL is required" });
      return;
    }

    const info = await probeServerInfo(JF_HOST);
    if (!info) {
      res.json({ reachable: false });
      return;
    }

    res.json({
      reachable: true,
      serverType: info.type,
      serverLabel: serverLabel(info.type),
      serverName: info.name,
      version: info.version,
      cleanedUrl: info.url,
    });
  } catch (error) {
    console.log(error);
    res.status(500).json({ reachable: false, errorMessage: "Unable to check the server address" });
  }
});

router.post("/test-jellyfin", async (req, res) => {
  try {
    const { JF_HOST, JF_API_KEY, SERVER_TYPE } = req.body;
    // Setup only: once JellyGlance is configured this would let anyone make the server
    // connect to an address of their choosing.
    if (await setupComplete()) {
      res.sendStatus(403);
      return;
    }

    if (!JF_HOST || !JF_API_KEY) {
      res.status(400).json({ isValid: false, errorMessage: "Server URL and API key are required" });
      return;
    }

    const serverType = await chooseServerType(SERVER_TYPE, JF_HOST);
    const validation = await withServerType(serverType, () => API.validateSettings(JF_HOST, JF_API_KEY));
    if (validation.isValid === false) {
      res.status(validation.status || 400).json({ ...validation, serverType });
      return;
    }

    res.json({ ...validation, serverType, serverLabel: serverLabel(serverType) });
  } catch (error) {
    console.log(error);
    res.status(500).json({ isValid: false, errorMessage: "Unable to test the media server connection" });
  }
});

router.post("/configSetup", async (req, res) => {
  try {
    const { JF_HOST, JF_API_KEY, SERVER_TYPE } = req.body;
    const config = await new configClass().getConfig();
    if (config.state != null && config.state >= 2) {
      res.sendStatus(403);
      return;
    }

    if (!JF_HOST || !JF_API_KEY) {
      res.status(400).json({ isValid: false, errorMessage: "JF_HOST and JF_API_KEY are required for configuration" });
      return;
    }

    var url = JF_HOST;

    const serverType = await chooseServerType(SERVER_TYPE, url);
    const validation = await withServerType(serverType, () => API.validateSettings(url, JF_API_KEY));
    if (validation.isValid === false) {
      res.status(validation.status);
      res.send(validation);
      return;
    }

    const { rows: getConfig } = await db.query('SELECT * FROM app_config where "ID"=1');

    if (config.state != null && config.state < 2) {
      let query = 'UPDATE app_config SET "JF_HOST"=$1, "JF_API_KEY"=$2 where "ID"=1';
      if (getConfig.length === 0) {
        query = 'INSERT INTO app_config ("ID","JF_HOST","JF_API_KEY","APP_USER","APP_PASSWORD") VALUES (1,$1,$2,null,null)';
      }

      const { rows } = await db.query(query, [validation.cleanedUrl, JF_API_KEY]);
      await saveServerType(serverType);

      const systemInfo = await API.systemInfo();

      if (systemInfo && systemInfo != {}) {
        const settingsjson = await db.query('SELECT settings FROM app_config where "ID"=1').then((res) => res.rows);

        if (settingsjson.length > 0) {
          const settings = settingsjson[0].settings || {};

          settings.Tasks = systemInfo?.Id || null;

          let query = 'UPDATE app_config SET settings=$1 where "ID"=1';

          await db.query(query, [settings]);
        }
      }

      res.send(rows);
    } else {
      res.sendStatus(500);
    }
  } catch (error) {
    console.log(error);
    res.status(500).json({ isValid: false, errorMessage: "Unable to save the media server configuration" });
  }
});

// Handle other routes
router.use((req, res) => {
  res.status(404).send({ error: "Not Found" });
});

module.exports = router;
