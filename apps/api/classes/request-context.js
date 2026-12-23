// Per-request state that deep code (the database layer) can reach without passing req around.
// db.query() answers [] instead of throwing when a query fails, so a route that sends its rows
// straight back would answer 200 with an empty body. The database layer marks the request instead,
// and guardEmptyAfterDbFailure turns that empty answer into a 503.
const { AsyncLocalStorage } = require("node:async_hooks");

const storage = new AsyncLocalStorage();

function requestContext(req, res, next) {
  storage.run({ dbFailed: false }, next);
}

function markDbFailure() {
  const store = storage.getStore();
  if (store) store.dbFailed = true;
}

function dbFailedInRequest() {
  return Boolean(storage.getStore()?.dbFailed);
}

function guardEmptyAfterDbFailure(req, res, next) {
  const send = res.send.bind(res);
  res.send = (body) => {
    if ((body === undefined || body === null) && res.statusCode < 400 && dbFailedInRequest()) {
      res.send = send;
      return res.status(503).json({ error: "A database query failed", code: "UNAVAILABLE" });
    }
    return send(body);
  };
  next();
}

module.exports = { dbFailedInRequest, guardEmptyAfterDbFailure, markDbFailure, requestContext };
