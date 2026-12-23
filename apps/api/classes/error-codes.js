// Machine-readable error codes. Every JSON error response (status 400 and up) gets a "code" next to
// its human text, so clients can act on the kind of failure instead of matching message wording.
// A route can set its own code; otherwise one is worked out from the status and the text.
const ERROR_CODES = Object.freeze({
  AUTH_INVALID: "AUTH_INVALID",
  SESSION_EXPIRED: "SESSION_EXPIRED",
  SESSION_REVOKED: "SESSION_REVOKED",
  ACCOUNT_DISABLED: "ACCOUNT_DISABLED",
  FORBIDDEN: "FORBIDDEN",
  NOT_LINKED: "NOT_LINKED",
  NOT_FOUND: "NOT_FOUND",
  BAD_REQUEST: "BAD_REQUEST",
  SEERR_UNAVAILABLE: "SEERR_UNAVAILABLE",
  JELLYFIN_UNREACHABLE: "JELLYFIN_UNREACHABLE",
  RATE_LIMITED: "RATE_LIMITED",
  READ_ONLY_DEMO: "READ_ONLY_DEMO",
  UNAVAILABLE: "UNAVAILABLE",
  INTERNAL: "INTERNAL",
});

function bodyText(body) {
  return [body?.error, body?.message, body?.errorMessage].filter((value) => typeof value === "string").join(" ");
}

function errorCodeFor(status, body = {}) {
  const text = bodyText(body);
  if (body?.readOnly === true || /read-only demo/i.test(text)) return ERROR_CODES.READ_ONLY_DEMO;
  if (status === 429) return ERROR_CODES.RATE_LIMITED;
  if (status === 401) {
    if (/signed out/i.test(text)) return ERROR_CODES.SESSION_REVOKED;
    if (/expired/i.test(text)) return ERROR_CODES.SESSION_EXPIRED;
    return ERROR_CODES.AUTH_INVALID;
  }
  if (status === 403) {
    if (/disabled in jellyglance/i.test(text)) return ERROR_CODES.ACCOUNT_DISABLED;
    if (/not linked|no linked|isn't linked/i.test(text)) return ERROR_CODES.NOT_LINKED;
    return ERROR_CODES.FORBIDDEN;
  }
  if (status === 404) return ERROR_CODES.NOT_FOUND;
  if (status >= 500) {
    if (/seerr|overseerr|jellyseerr/i.test(text)) return ERROR_CODES.SEERR_UNAVAILABLE;
    if (/jellyfin|emby|media server/i.test(text)) return ERROR_CODES.JELLYFIN_UNREACHABLE;
    return status === 500 ? ERROR_CODES.INTERNAL : ERROR_CODES.UNAVAILABLE;
  }
  return ERROR_CODES.BAD_REQUEST;
}

// Express middleware: adds code to JSON error bodies that don't already have one.
function attachErrorCodes(req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 400 && body && typeof body === "object" && !Array.isArray(body) && !body.code) {
      body = { ...body, code: errorCodeFor(res.statusCode, body) };
    }
    return json(body);
  };
  next();
}

module.exports = { ERROR_CODES, attachErrorCodes, errorCodeFor };
