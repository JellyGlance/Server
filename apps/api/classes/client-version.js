// Clients name themselves with an X-Client header ("companion/1.0.10"). The value is kept on the
// request (req.clientVersion) and recorded on the sign-in session, and each new value is logged once,
// so admins can see which app versions are in use and old ones can be warned about later.
const MAX_LENGTH = 64;
const seen = new Set();
const SEEN_LIMIT = 200;

function parseClientVersion(value) {
  const raw = String(value || "").trim().slice(0, MAX_LENGTH);
  const match = /^([a-z][a-z0-9-]*)\/([0-9A-Za-z.+-]+)$/i.exec(raw);
  return match ? { name: match[1].toLowerCase(), version: match[2], raw: `${match[1].toLowerCase()}/${match[2]}` } : null;
}

function readClientVersion(req, res, next) {
  const parsed = parseClientVersion(req.headers["x-client"]);
  if (parsed) {
    req.clientVersion = parsed.raw;
    if (!seen.has(parsed.raw) && seen.size < SEEN_LIMIT) {
      seen.add(parsed.raw);
      // The regex already rules out line breaks; strip them again so the log line cannot be forged.
      console.log(`[CLIENT] ${parsed.raw.replace(/[\r\n]/g, "")} connected`);
    }
  }
  next();
}

module.exports = { parseClientVersion, readClientVersion };
