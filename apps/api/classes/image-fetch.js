// Fetches poster, backdrop and avatar images from the media server for the /proxy image routes.
// - Identical requests already in flight share one upstream fetch: a screen of posters often asks
//   for the same resize several times at once, which Jellyfin can fail under load.
// - A failure with no response or a 5xx is retried once after a short pause.
// - Failures are reported as 502 (media server error or not an image) or 404 (no such image), so
//   clients can tell "retry later" from "there is no picture", instead of a blanket 500.
const { axios } = require("./axios");

const RETRY_DELAY_MS = 250;
const inFlight = new Map();

class ImageFetchError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function isRetryable(error) {
  const status = error?.response?.status;
  return !status || status >= 500;
}

async function fetchOnce(url, headers) {
  const response = await axios.get(url, { responseType: "arraybuffer", headers });
  const contentType = String(response.headers?.["content-type"] || "");
  if (!contentType.startsWith("image/")) throw new ImageFetchError(502, "The media server did not return an image");
  return { data: response.data, contentType };
}

async function fetchWithRetry(url, headers) {
  try {
    return await fetchOnce(url, headers);
  } catch (error) {
    if (error instanceof ImageFetchError || !isRetryable(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    return fetchOnce(url, headers);
  }
}

function fetchImage(url, headers) {
  const existing = inFlight.get(url);
  if (existing) return existing;
  const pending = fetchWithRetry(url, headers).finally(() => inFlight.delete(url));
  inFlight.set(url, pending);
  return pending;
}

function failureStatus(error) {
  if (error instanceof ImageFetchError) return error.status;
  const status = error?.response?.status;
  if (status === 404) return 404;
  if (status === 401 || status === 403) return 502;
  return 502;
}

// Sends the image, or an error status; useServerType keeps the media server's image type
// (otherwise image/jpeg, as the routes always answered).
async function sendImage(res, url, headers, { useServerType = false } = {}) {
  try {
    const { data, contentType } = await fetchImage(url, headers);
    res.set("Content-Type", useServerType ? contentType : "image/jpeg");
    res.set("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
    res.status(200).send(data);
  } catch (error) {
    const status = failureStatus(error);
    if (!res.headersSent) res.status(status).send(status === 404 ? "Image not found" : "Error fetching image");
  }
}

module.exports = { fetchImage, sendImage, ImageFetchError, inFlightCount: () => inFlight.size };
