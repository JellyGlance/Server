// Renews a sign-in before it ends, so the companion app (and anything else holding a
// session) isn't signed out every 12 hours while it's still in use. Mounted behind
// authenticate, which has already verified the token and looked up the account's current
// role, so a disabled account or an expired token never gets this far.
const jwt = require("jsonwebtoken");

const SESSION_TTL = "12h";
// Sign-ins from the companion app last 7 days (and renew as 7 days), so a phone that's been
// offline for a day isn't signed out. Browser sessions keep the shorter 12 hours.
const APP_SESSION_TTL = "7d";
const APP_CLIENT = "app";

// What a sign-in request asks for ({ "client": "app" }); anything else is a browser session.
function sessionClient(body) {
  return body?.client === APP_CLIENT ? APP_CLIENT : undefined;
}

function sessionTtl(client) {
  return client === APP_CLIENT ? APP_SESSION_TTL : SESSION_TTL;
}

function bearerToken(req) {
  const authorization = req.headers.authorization;
  return typeof authorization === "string" && authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
}

// Who the session belongs to, in the same shape the sign-in routes return.
function publicUser(user) {
  return {
    id: user.jellyfinUser?.id || user.id,
    name: user.jellyfinUser?.name || user.username,
    role: user.role,
    permissions: user.permissions,
  };
}

function refreshSession(secret) {
  return (req, res) => {
    res.set("Cache-Control", "no-store");
    const user = req.user;
    // API keys and the internal user have no session; local sign-ins never expire.
    const claims = jwt.decode(bearerToken(req));
    const exp = claims?.exp;
    // The app can ask in the body too, so sessions from before 7 day sign-ins move over on renewal.
    const client = sessionClient(claims) || sessionClient(req.body);
    if (!user || typeof user !== "object" || !exp) {
      return res.status(400).json({ message: "Only a signed-in session that expires can be renewed" });
    }
    // The renewed token keeps the same sign-in session (sid), so it stays listed and revocable.
    const sid = typeof claims.sid === "string" ? claims.sid : undefined;
    const expiresIn = sessionTtl(client);
    jwt.sign({ user, client, sid }, secret, { algorithm: "HS256", expiresIn }, (err, token) => {
      if (err) {
        console.log("[AUTH] session refresh failed", err.message);
        return res.sendStatus(500);
      }
      require("./auth-sessions")
        .renewSession(sid, expiresIn)
        .catch((error) => console.warn("[AUTH] session renewal not recorded:", error.message));
      res.json({ token, user: publicUser(user) });
    });
  };
}

module.exports = { refreshSession, sessionClient, sessionTtl, SESSION_TTL, APP_SESSION_TTL };
