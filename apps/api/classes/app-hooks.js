// Functions owned by server.js and routes/api.js that background jobs need, registered at start-up
// instead of being moved, so there is one copy of each:
//   resolveAccess(identity)  -> { user, permissions } exactly as for a signed-in request
//   fileMediaRequest(user, body) -> the same path as POST /api/requests/media (quotas, routing, approval)
const hooks = {};

function register(name, fn) {
  hooks[name] = fn;
}

function get(name) {
  const fn = hooks[name];
  if (typeof fn !== "function") throw new Error(`${name} is not available yet`);
  return fn;
}

module.exports = { register, get };
