// Opt-in list format. Routes answer lists in several shapes (bare arrays, { results }), which
// existing clients rely on, so they stay. A client that sends "X-List-Format: envelope" (or
// ?listFormat=envelope) gets every bare-array or { results } list as
//   { items, total, page, pageSize, pages }
// and can page with ?page=1&pageSize=50 (page from 1; pageSize up to 500). Other shapes are untouched.
const MAX_PAGE_SIZE = 500;

function wantsEnvelope(req) {
  return String(req.headers["x-list-format"] || req.query?.listFormat || "").toLowerCase() === "envelope";
}

function positiveInt(value) {
  const number = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function toEnvelope(list, query = {}) {
  const total = list.length;
  const pageSize = Math.min(positiveInt(query.pageSize) || total || 1, MAX_PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(positiveInt(query.page) || 1, pages);
  const start = (page - 1) * pageSize;
  return { items: list.slice(start, start + pageSize), total, page, pageSize, pages };
}

function listEnvelope(req, res, next) {
  if (!wantsEnvelope(req)) return next();
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode < 400) {
      if (Array.isArray(body)) body = toEnvelope(body, req.query);
      else if (body && typeof body === "object" && Array.isArray(body.results) && !("items" in body)) {
        const { results, ...rest } = body;
        body = { ...rest, ...toEnvelope(results, req.query) };
      }
    }
    return json(body);
  };
  next();
}

module.exports = { MAX_PAGE_SIZE, listEnvelope, toEnvelope, wantsEnvelope };
