// /api/letterboxd: each person's own Letterboxd link, diary, friends and export (classes/letterboxd).
// Everything acts for the signed-in person only; needs the My Glance permission.
const express = require("express");
const letterboxd = require("../classes/letterboxd");

const router = express.Router();

function fail(res, error, fallback) {
  const status = error.statusCode || 500;
  if (status >= 500 && !(error instanceof letterboxd.LetterboxdError)) console.error(fallback, error);
  res.status(status).json({ error: status >= 500 && !(error instanceof letterboxd.LetterboxdError) ? fallback : error.message, code: error.code || null });
}

router.get("/letterboxd/me", async (req, res) => {
  try {
    // Export needs this person's Jellyfin history; local JellyGlance accounts have none.
    const canExport = Boolean(req.user?.jellyfinUser?.id || (req.user?.authMode === "quick-connect" && req.user?.id));
    res.json({ account: await letterboxd.getAccount(req.user), watchlist: await letterboxd.watchlistLog(req.user), canExport });
  } catch (error) {
    fail(res, error, "Unable to load your Letterboxd link");
  }
});

router.put("/letterboxd/me", async (req, res) => {
  try {
    const wantsRequests = Boolean(req.body?.autoRequest);
    // Watchlist requests file real requests, so only for people who may request.
    const autoRequest = wantsRequests && Boolean(req.permissions?.requests);
    const account = await letterboxd.linkAccount(req.user, { username: req.body?.username, friends: req.body?.friends !== false, autoRequest });
    // Friends and the watchlist come in the background; the person sees their own diary at once.
    letterboxd.syncAccount(letterboxd.personKey(req.user), { force: true }).catch(() => {});
    res.json({ account, requestsAllowed: Boolean(req.permissions?.requests) });
  } catch (error) {
    fail(res, error, "Unable to link Letterboxd");
  }
});

router.delete("/letterboxd/me", async (req, res) => {
  try {
    await letterboxd.unlinkAccount(req.user);
    res.json({ account: null });
  } catch (error) {
    fail(res, error, "Unable to unlink Letterboxd");
  }
});

router.post("/letterboxd/me/sync", async (req, res) => {
  try {
    req.setTimeout(0);
    const report = await letterboxd.syncAccount(letterboxd.personKey(req.user), { force: true });
    res.json({ report, account: await letterboxd.getAccount(req.user) });
  } catch (error) {
    fail(res, error, "Unable to sync Letterboxd");
  }
});

router.get("/letterboxd/me/diary", async (req, res) => {
  try {
    res.json(await letterboxd.myDiary(req.user, { limit: req.query?.limit }));
  } catch (error) {
    fail(res, error, "Unable to load your diary");
  }
});

router.get("/letterboxd/me/friends", async (req, res) => {
  try {
    res.json(await letterboxd.friendsActivity(req.user, { limit: req.query?.limit }));
  } catch (error) {
    fail(res, error, "Unable to load your friends' activity");
  }
});

router.get("/letterboxd/me/friends-watching", async (req, res) => {
  try {
    res.json(await letterboxd.friendsWatching(req.user, { days: req.query?.days, limit: req.query?.limit }));
  } catch (error) {
    fail(res, error, "Unable to load what your friends are watching");
  }
});

router.get("/letterboxd/film", async (req, res) => {
  try {
    res.json(await letterboxd.filmActivity(req.user, { title: req.query?.title, year: req.query?.year, tmdbId: req.query?.tmdbId }));
  } catch (error) {
    fail(res, error, "Unable to load Letterboxd activity for this film");
  }
});

router.get("/letterboxd/household", async (req, res) => {
  try {
    res.json(await letterboxd.householdActivity({ days: req.query?.days, limit: req.query?.limit }));
  } catch (error) {
    fail(res, error, "Unable to load household Letterboxd activity");
  }
});

router.get("/letterboxd/me/export.csv", async (req, res) => {
  try {
    const { csv } = await letterboxd.exportCsv(req.user);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="jellyglance-letterboxd-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(csv);
  } catch (error) {
    fail(res, error, "Unable to build the export");
  }
});

module.exports = router;
