const express = require("express");
const overview = require("../classes/arr-overview");

const router = express.Router();

router.get("/", async (_req, res) => {
  try {
    res.send(await overview.getInstances());
  } catch (error) {
    console.error("Arr instance check failed:", error);
    res.status(500).send({ error: "Unable to check Arr instances" });
  }
});

router.get("/overlap/:kind", async (req, res) => {
  try {
    res.send(await overview.getOverlap(String(req.params.kind || "").toLowerCase()));
  } catch (error) {
    if (error.statusCode !== 400) console.error("Arr overlap report failed:", error);
    res.status(error.statusCode || 500).send({ error: error.statusCode === 400 ? error.message : "Unable to compare instances" });
  }
});

router.get("/:instanceId", async (req, res) => {
  try {
    const instance = await overview.getInstance(String(req.params.instanceId || ""));
    if (!instance) return res.status(404).send({ error: "Instance not found" });
    res.send(instance);
  } catch (error) {
    console.error("Arr instance check failed:", error);
    res.status(500).send({ error: "Unable to check this instance" });
  }
});

module.exports = router;
