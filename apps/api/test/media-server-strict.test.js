// Strict media server requests (used by sync) throw a MediaServerError instead of answering [].
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const api = path.join(__dirname, "..");
function stub(relative, exports) {
  const file = require.resolve(path.join(api, relative));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
let respond = async () => ({ data: [] });
stub("classes/axios.js", { axios: { get: (...args) => respond(...args) } });
stub("classes/config-ready.js", { whenReady: () => () => {} });

const { MediaServerError } = require("../classes/media-server-error");
const clients = { Jellyfin: require("../classes/jellyfin-api"), Emby: require("../classes/emby-api") };

function ready(Client) {
  const client = new Client();
  client.config = { JF_HOST: "http://media.invalid", JF_API_KEY: "secret-key" };
  client.configReady = true;
  return client;
}

for (const [name, Client] of Object.entries(clients)) {
  test(`${name}: a refused connection throws in strict mode and answers [] otherwise`, async () => {
    respond = async () => {
      throw Object.assign(new Error("connect ECONNREFUSED 192.168.0.155:443"), { code: "ECONNREFUSED" });
    };
    const client = ready(Client);
    const originalLog = console.log;
    console.log = () => {};
    try {
      assert.deepEqual(await client.getUsers(), []);
      assert.deepEqual(await client.getLibraries(), []);
      await assert.rejects(client.getUsers(false, { strict: true }), (error) => error instanceof MediaServerError && error.code === "ECONNREFUSED" && !JSON.stringify({ ...error, message: error.message }).includes("secret-key") && error.cause === undefined);
      await assert.rejects(client.getLibraries({ strict: true }), MediaServerError);
      await assert.rejects(client.getItemsFromParentId({ id: "lib", strict: true, params: { startIndex: 0, increment: 200 } }), MediaServerError);
    } finally {
      console.log = originalLog;
    }
  });

  test(`${name}: a reply that isn't a list throws in strict mode`, async () => {
    respond = async () => ({ data: "<html>proxy error</html>" });
    const client = ready(Client);
    const originalLog = console.log;
    console.log = () => {};
    try {
      await assert.rejects(client.getUsers(false, { strict: true }), /isn't a list/);
      await assert.rejects(client.getLibraries({ strict: true }), /isn't a list/);
    } finally {
      console.log = originalLog;
    }
  });
}
