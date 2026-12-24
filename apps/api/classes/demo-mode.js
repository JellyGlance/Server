// Demo mode (demo/run.js sets these):
// - JG_DEMO=1 serves placeholder TMDB artwork at /demo-images/tmdb/..., so Seerr posters work offline
//   and inside the web app's image policy (point JG_TMDB_IMAGE_BASE at it).
// - JG_DEMO_READONLY=1 refuses every change: writes answer 403 { readOnly: true } (code READ_ONLY_DEMO),
//   and so do the GET routes that start or stop work. Sign-in, sign-out of the current session and
//   the POST routes that only read (statistics and item lookups) still work.
const express = require("express");

function isDemo() {
  return process.env.JG_DEMO === "1";
}

function isDemoReadOnly() {
  return process.env.JG_DEMO_READONLY === "1";
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// POSTs that only read.
const READ_POSTS = [
  /^\/auth\/(login|media-server-login|refresh|jellyfin-quick-connect\/(initiate|status|complete))$/i,
  /^\/stats\/get[A-Za-z]+$/,
  /^\/api\/get[A-Za-z]+$/,
  /^\/api\/integrations\/test-all$/i,
];

// GETs that change something or start work.
const WRITE_GETS = [
  /^\/api\/(startTask|stopTask)$/i,
  /^\/sync\/begin/i,
  /^\/backup\/(beginBackup|restore)/i,
  /\/purge/i,
];

function requestPath(req) {
  return String(req.originalUrl || req.url || "").split("?")[0];
}

function isAllowedInReadOnly(method, path) {
  if (READ_METHODS.has(method)) return !WRITE_GETS.some((pattern) => pattern.test(path));
  if (method === "DELETE" && path === "/api/login-sessions/current") return true;
  if (method === "POST") return READ_POSTS.some((pattern) => pattern.test(path));
  return false;
}

function demoReadOnlyGuard(req, res, next) {
  if (!isDemoReadOnly() || isAllowedInReadOnly(req.method, requestPath(req))) return next();
  res.status(403).json({ error: "Read-only demo: changes are blocked.", readOnly: true });
}

function demoImagesRouter() {
  const router = express.Router();
  router.get("/demo-images/tmdb/:size/:file", (req, res) => {
    const { placeholderPng } = require("../demo/placeholder-image");
    const file = String(req.params.file || "");
    res.set("Content-Type", "image/png");
    res.set("Cache-Control", "public, max-age=86400");
    res.send(placeholderPng(file, file.includes("backdrop") ? "backdrop" : file.includes("person") ? "square" : "poster"));
  });
  return router;
}

module.exports = { demoImagesRouter, demoReadOnlyGuard, isAllowedInReadOnly, isDemo, isDemoReadOnly };
