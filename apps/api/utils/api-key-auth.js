// What authenticate() in server.js answers for an x-api-token header.
//
// Both failures are 401 (not 403, which JellyGlance uses for "signed in, but not allowed"),
// and each carries a code so apps and widget dashboards can tell them apart:
// - no_api_keys: this server has no API keys at all yet
// - invalid_api_key: the key sent doesn't match any saved key
// - expired_api_key: the key matches but its optional expiresAt has passed
const NO_API_KEYS = Object.freeze({
  message: "No API keys are configured in JellyGlance. Create one in Settings → API Keys.",
  code: "no_api_keys",
});
const INVALID_API_KEY = Object.freeze({ message: "Invalid API key", code: "invalid_api_key" });
const EXPIRED_API_KEY = Object.freeze({ message: "This API key has expired", code: "expired_api_key" });

// Expiry is optional. Anything missing, blank or unparseable means "never expires"
// for keys already saved; routes validate new values with parseApiKeyExpiry first.
function isApiKeyExpired(item, now = Date.now()) {
  if (!item?.expiresAt) return false;
  const time = Date.parse(item.expiresAt);
  return Number.isFinite(time) && time <= now;
}

// A request value for expiresAt: null/"" clears it, otherwise it must be a date in the future.
function parseApiKeyExpiry(value, now = Date.now()) {
  if (value === null || value === undefined || value === "") return { ok: true, value: null };
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) return { ok: false, error: "expiresAt must be a date" };
  if (time <= now) return { ok: false, error: "expiresAt must be in the future" };
  return { ok: true, value: new Date(time).toISOString() };
}

function checkApiKey(savedKeys, apiKey, now = Date.now()) {
  const keys = Array.isArray(savedKeys) ? savedKeys.filter((item) => item && typeof item.key === "string" && item.key) : [];
  if (keys.length === 0) {
    return { ok: false, status: 401, body: { ...NO_API_KEYS } };
  }
  const match = keys.find((item) => item.key === apiKey);
  if (!match) {
    return { ok: false, status: 401, body: { ...INVALID_API_KEY } };
  }
  if (isApiKeyExpired(match, now)) {
    return { ok: false, status: 401, body: { ...EXPIRED_API_KEY } };
  }
  return { ok: true, match };
}

module.exports = { checkApiKey, isApiKeyExpired, parseApiKeyExpiry, NO_API_KEYS, INVALID_API_KEY, EXPIRED_API_KEY };
