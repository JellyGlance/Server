// What authenticate() in server.js answers for an x-api-token header.
//
// Both failures are 401 (not 403, which JellyGlance uses for "signed in, but not allowed"),
// and each carries a code so apps and widget dashboards can tell them apart:
// - no_api_keys: this server has no API keys at all yet
// - invalid_api_key: the key sent doesn't match any saved key
const NO_API_KEYS = Object.freeze({
  message: "No API keys are configured in JellyGlance. Create one in Settings → API Keys.",
  code: "no_api_keys",
});
const INVALID_API_KEY = Object.freeze({ message: "Invalid API key", code: "invalid_api_key" });

function checkApiKey(savedKeys, apiKey) {
  const keys = Array.isArray(savedKeys) ? savedKeys.filter((item) => item && typeof item.key === "string" && item.key) : [];
  if (keys.length === 0) {
    return { ok: false, status: 401, body: { ...NO_API_KEYS } };
  }
  const match = keys.find((item) => item.key === apiKey);
  if (!match) {
    return { ok: false, status: 401, body: { ...INVALID_API_KEY } };
  }
  return { ok: true, match };
}

module.exports = { checkApiKey, NO_API_KEYS, INVALID_API_KEY };
