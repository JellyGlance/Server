// Where TMDB poster and backdrop images are loaded from. JG_TMDB_IMAGE_BASE replaces TMDB's image
// host (the demo server points it at its own fixture images, so screenshots work offline).
const DEFAULT_BASE = "https://image.tmdb.org/t/p";

function tmdbImageBase() {
  return String(process.env.JG_TMDB_IMAGE_BASE || DEFAULT_BASE).replace(/\/+$/, "");
}

module.exports = { DEFAULT_BASE, tmdbImageBase };
