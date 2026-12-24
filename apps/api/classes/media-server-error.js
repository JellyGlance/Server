// A media server (Jellyfin or Emby) request that failed. The sync tasks ask for strict results and
// get this thrown instead of an empty list, so "couldn't reach the server" is never mistaken for
// "the server has no users / libraries / items" (which used to delete users and archive libraries).
class MediaServerError extends Error {
  constructor(message, { what = "", status = null, code = "" } = {}) {
    super(message);
    this.name = "MediaServerError";
    this.what = what;
    this.status = status;
    this.code = code;
  }
}

// What went wrong, in words. The original axios error is never kept: its config carries the request
// headers, including the media server API key, and errors get logged.
function describeRequestFailure(error) {
  if (error?.response?.status) return `HTTP ${error.response.status}${error.response.statusText ? ` ${error.response.statusText}` : ""}`;
  return error?.code || error?.message || "request failed";
}

function toMediaServerError(error, what) {
  if (error instanceof MediaServerError) return error;
  return new MediaServerError(`Couldn't load ${what} from the media server (${describeRequestFailure(error)})`, {
    what,
    status: error?.response?.status || null,
    code: error?.code || "",
  });
}

module.exports = { MediaServerError, describeRequestFailure, toMediaServerError };
