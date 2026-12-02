// ws.js
const socketIO = require("socket.io");
const webSocketServerSingleton = require("./ws-server-singleton.js");
const SocketIoClient = require("./socket-io-client.js");
const jwt = require("jsonwebtoken");
const { visibleSessions } = require("./classes/session-visibility");

let socketClient;
let io; // Store the socket.io server instance
// Looks up a signed-in user's current role and permissions (server.js resolveTokenAccess).
let resolveAccess = null;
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
  try {
    access = await resolveAccess(decoded.user);
  } catch {
    throw new Error("JellyGlance is busy, try again in a moment");
  }
  if (!access?.permissions?.dashboard) {
    throw new Error("Authentication error: This account is disabled in JellyGlance");
  }

  socket.user = access.user;
  socket.permissions = access.permissions;
  socket.internal = false;
}

const setupWebSocketServer = (server, namespacePath, options = {}) => {
  resolveAccess = typeof options.resolveAccess === "function" ? options.resolveAccess : null;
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
// account may see (see classes/session-visibility.js).
const emitSessions = (ioInstance, sessions) => {
  for (const socket of ioInstance.sockets.sockets.values()) {
    socket.emit("sessions", visibleSessions(socket, sessions));
  }
};

const sendUpdate = async (tag, message) => {
  // const ignoredTags = ["task-list", "sessions"];
  // if (!ignoredTags.includes(tag)) {
  //   console.log(`Sending update - Tag: ${tag}, Message: ${JSON.stringify(message)}`);
  // }
  const ioInstance = webSocketServerSingleton.getInstance();
  if (ioInstance) {
    if (tag === "sessions") {
      emitSessions(ioInstance, message);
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

module.exports = { setupWebSocketServer, sendToAllClients, sendUpdate, closeWebSocketServer };
