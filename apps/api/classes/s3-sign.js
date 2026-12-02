const crypto = require("crypto");

// SigV4 for the handful of S3-compatible calls the backup destination makes (PUT and DELETE of one object).
// Pure: takes the destination, a file name and a clock and returns the URL and headers to send.

function hmacSha256(key, data) {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function buildS3Request(method, dest, filename, body = "", now = new Date()) {
  const endpoint = String(dest.url || dest.endpoint || "").trim().replace(/\/+$/, "");
  const bucket = String(dest.bucket || "").trim();
  const region = String(dest.region || "us-east-1").trim() || "us-east-1";
  const accessKey = String(dest.username || dest.accessKey || "").trim();
  const secretKey = String(dest.secret || dest.secretKey || "").trim();
  const prefix = String(dest.prefix || "").replace(/^\/+|\/+$/g, "");
  const objectKey = [prefix, filename].filter(Boolean).join("/");
  if (!endpoint || !bucket || !accessKey || !secretKey) {
    throw new Error("S3 destination needs endpoint, bucket, access key, and secret");
  }

  const parsed = new URL(/^[a-z]+:\/\//i.test(endpoint) ? endpoint : `https://${endpoint}`);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  // A large file is hashed by the caller while streaming it: pass { sha256 } instead of the bytes.
  const payloadHash = body && typeof body.sha256 === "string" ? body.sha256 : sha256Hex(body);
  const hostIsAws = /\.amazonaws\.com$/i.test(parsed.host);
  const usePathStyle = dest.pathStyle === true || dest.pathStyle === "true" || !hostIsAws;
  const host = usePathStyle ? parsed.host : `${bucket}.${parsed.host}`;
  const encodedKey = objectKey
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
  const basePath = parsed.pathname.replace(/\/+$/, "") || "";
  const canonicalUri = usePathStyle ? `${basePath}/${encodeURIComponent(bucket)}/${encodedKey}` : `${basePath}/${encodedKey}`;
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [method, canonicalUri || "/", "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");
  const kDate = hmacSha256(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, "s3");
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");
  return {
    url: `${parsed.protocol}//${host}${canonicalUri}`,
    headers: {
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

module.exports = { buildS3Request, sha256Hex };
