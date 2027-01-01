// ws.js
const socketIO = require("socket.io");
const webSocketServerSingleton = require("./ws-server-singleton.js");
const SocketIoClient = require("./socket-io-client.js");
const jwt = require("jsonwebtoken");
const { visibleSessions } = require("./classes/session-visibility");
const authSessions = require("./classes/auth-sessions");

let socketClient;
let io; // Store the socket.io server instance
// Looks up a signed-in user's current role and permissions (server.js resolveTokenAccess).
let resolveAccess = null;
// How long a socket's role and permissions are trusted before they are looked up again. Sessions
// are pushed about once a second, so this keeps the lookup off the hot path while a role change,
// a disabled account or an expired sign-in still takes effect on open sockets.
const ACCESS_RECHECK_MS = 15 * 1000;
let accessRecheckMs = ACCESS_RECHECK_MS;
const JWT_SECRET = process.env.JWT_SECRET;
const INTERNAL_USER = "internal";
const DEFAULT_INTERNAL_URL = "http://127.0.0.1:3000";

function createInternalToken() {
  if (!JWT_SECRET) {
    throw new Error("JWT Secret cannot be undefined");
  }

  return jwt.sign({ user: INTERNAL_USER }, JWT_SECRET, { algorithm: "HS256" });
}

function getSocketClient(internalUrl = DEFAULT_INTERNAL_URL) {
  if (!socketClient) {
    const token = createInternalToken();
    socketClient = new SocketIoClient(internalUrl, { auth: { token } });
  }

  return socketClient;
}

// Checks a socket handshake the same way authenticate() in server.js checks a REST call:
// a valid HS256 token, and an account that is still allowed into the dashboard.
async function authorizeSocket(socket) {
  const token = socket.handshake.auth?.token || socket.handshake.query?.token;
  if (!token) {
    throw new Error("Authentication error: No token provided");
  }

  let decoded;
  try {
    decoded = jwt.verify(String(token), JWT_SECRET, { algorithms: ["HS256"] });
  } catch {
    throw new Error("Authentication error: Invalid token");
  }
  if (!decoded || typeof decoded !== "object" || decoded.user == null) {
    throw new Error("Authentication error: Invalid token");
  }

  if (decoded.user === INTERNAL_USER) {
    socket.user = INTERNAL_USER;
    socket.internal = true;
    return;
  }

  if (typeof resolveAccess !== "function") {
    throw new Error("Authentication error: Access check unavailable");
  }

  let access;
  let session;
  try {
    session = await authSessions.checkClaims(decoded);
    access = session.ok ? await resolveAccess(decoded.user) : null;
  } catch {
    throw new Error("JellyGlance is busy, try again in a moment");
  }
  if (!session.ok) {
    throw new Error("Authentication error: This session was signed out");
  }
  if (!access?.permissions?.dashboard) {
    throw new Error("Authentication error: This account is disabled in JellyGlance");
  }

  socket.user = access.user;
  socket.permissions = access.permissions;
  socket.internal = false;
  socket.tokenUser = decoded.user;
  socket.tokenClaims = decoded;
  socket.tokenExp = typeof decoded.exp === "number" ? decoded.exp : null;
  socket.accessCheckedAt = Date.now();
}

// Whether an open socket may still receive live data. Its access is looked up again once it is
// older than accessRecheckMs; a lookup that fails keeps the last known access rather than
// dropping everyone while the database is busy.
async function refreshSocketAccess(socket, now = Date.now()) {
  if (socket.internal) return true;
  if (socket.tokenExp && now >= socket.tokenExp * 1000) return false;
  if (now - (socket.accessCheckedAt || 0) < accessRecheckMs) return true;
  if (!socket.accessPending) {
    socket.accessPending = Promise.resolve()
      .then(async () => {
        // A session signed out in Settings > Sessions loses its live updates too.
        const session = await authSessions.checkClaims(socket.tokenClaims || { user: socket.tokenUser });
        return session.ok ? resolveAccess(socket.tokenUser) : null;
      })
      .then(
        (access) => {
          socket.accessCheckedAt = Date.now();
          if (!access?.permissions?.dashboard) return false;
          socket.user = access.user;
          socket.permissions = access.permissions;
          return true;
        },
        () => true
      )
      .finally(() => {
        socket.accessPending = null;
      });
  }
  return socket.accessPending;
}

const setupWebSocketServer = (server, namespacePath, options = {}) => {
  resolveAccess = typeof options.resolveAccess === "function" ? options.resolveAccess : null;
  accessRecheckMs = Number.isFinite(options.accessRecheckMs) ? options.accessRecheckMs : ACCESS_RECHECK_MS;
  io = socketIO(server, { path: namespacePath + "/socket.io" });

  getSocketClient(options.internalUrl || DEFAULT_INTERNAL_URL).connect();

  io.use((socket, next) => {
    authorizeSocket(socket).then(
      () => next(),
      (error) => next(error instanceof Error ? error : new Error("Authentication error"))
    );
  });

  io.on("connection", (socket) => {
    // console.log("Client connected to namespace:", namespacePath);

    socket.on("message", (message) => {
      // Only JellyGlance's own background client may broadcast updates; a browser or app
      // socket must never be able to push events to everyone else.
      if (!socket.internal) return;
      try {
        const payload = JSON.parse(message);
        if (typeof payload === "object" && payload !== null) {
          if (payload.tag && payload.message) {
            sendUpdate(payload.tag, payload.message);
          }
        }
      } catch {
        // ignore malformed relay messages
      }
    });
  });

  webSocketServerSingleton.setInstance(io);
};

const sendToAllClients = (message) => {
  const ioInstance = webSocketServerSingleton.getInstance();
  if (ioInstance) {
    ioInstance.emit("message", message);
  }
};

// Live sessions name who is watching what, from where, so each socket gets only what its
// account may see now (see classes/session-visibility.js); a socket that has lost access is
// disconnected instead.
const emitSessions = async (ioInstance, sessions) => {
  await Promise.all(
    [...ioInstance.sockets.sockets.values()].map(async (socket) => {
      if (!(await refreshSocketAccess(socket))) {
        socket.disconnect(true);
        return;
      }
      socket.emit("sessions", visibleSessions(socket, sessions));
    })
  );
};

// In-process listeners for updates (task workers relay theirs through this server), e.g. the
// first-run sync progress tracker. A listener error never stops the broadcast.
const updateListeners = new Set();
const onUpdate = (listener) => {
  updateListeners.add(listener);
  return () => updateListeners.delete(listener);
};

const sendUpdate = async (tag, message) => {
  for (const listener of updateListeners) {
    try {
      listener(tag, message);
    } catch {
      /* ignore listener errors */
    }
  }
  // const ignoredTags = ["task-list", "sessions"];
  // if (!ignoredTags.includes(tag)) {
  //   console.log(`Sending update - Tag: ${tag}, Message: ${JSON.stringify(message)}`);
  // }
  const ioInstance = webSocketServerSingleton.getInstance();
  if (ioInstance) {
    if (tag === "sessions") {
      await emitSessions(ioInstance, message);
    } else {
      ioInstance.emit(tag, message);
    }
  } else {
    const client = getSocketClient();
    if (client.client == null || client.client.connected == false) {
      client.connect();
      await client.waitForConnection();
    }

    client.sendMessage({ tag: tag, message: message });
  }
};

// Closes the internal client and the socket server (shutdown and tests).
const closeWebSocketServer = async () => {
  if (socketClient?.client) {
    socketClient.client.removeAllListeners();
    socketClient.client.close();
  }
  socketClient = undefined;
  const ioInstance = webSocketServerSingleton.getInstance();
  webSocketServerSingleton.setInstance(null);
  io = undefined;
  if (ioInstance) await new Promise((resolve) => ioInstance.close(() => resolve()));
};

module.exports = { setupWebSocketServer, sendToAllClients, sendUpdate, closeWebSocketServer, onUpdate };
