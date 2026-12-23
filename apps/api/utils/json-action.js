// POST twins for the old action routes that are GETs answering plain text (startTask, stopTask,
// beginBackup, beginSync). The twin runs the same handler with the parameters from the JSON body
// (or the query) and always answers JSON: { ok, message } or { ok: false, error }, with the
// handler's status. A handler that only reports back when its long task finishes is answered at
// once with 202 { ok: true, started: true } instead of holding the request open.
function jsonActionTwin(handler) {
  return async (req, res) => {
    let status = 200;
    let replied = false;
    const reply = (body) => {
      if (replied || res.headersSent) return proxy;
      replied = true;
      const ok = status < 400;
      const text = typeof body === "string" ? body : null;
      res.status(status).json(text === null ? body : ok ? { ok, message: text } : { ok, error: text });
      return proxy;
    };
    const proxy = {
      status(code) {
        if (!replied) status = code;
        return proxy;
      },
      send: reply,
      json: reply,
      sendStatus(code) {
        status = code;
        return reply(String(code));
      },
      set() {
        return proxy;
      },
      setHeader() {
        return proxy;
      },
      get headersSent() {
        return replied || res.headersSent;
      },
    };
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const twinReq = Object.create(req, { query: { value: { ...req.query, ...body }, enumerable: true } });
    await handler(twinReq, proxy);
    if (!replied && !res.headersSent) {
      replied = true;
      res.status(202).json({ ok: true, started: true });
    }
  };
}

module.exports = { jsonActionTwin };
