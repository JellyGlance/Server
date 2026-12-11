const { parentPort } = require("worker_threads");
const Logging = require("../classes/logging");
const backup = require("../classes/backup");
const { randomUUID } = require("crypto");
const taskstate = require("../logging/taskstate");
const taskName = require("../logging/taskName");
const triggertype = require("../logging/triggertype");
const { sendUpdate } = require("../ws");

async function runBackupTask(triggerType = triggertype.Automatic, options = {}) {
  try {
    console.log = (...args) => {
      const formattedArgs = args.map((arg) => {
        if (typeof arg === "object" && arg !== null) {
          try {
            return JSON.stringify(arg, null, 2);
          } catch (e) {
            return "[Circular]";
          }
        }
        return arg;
      });
      parentPort.postMessage({ type: "log", message: formattedArgs.join(" ") });
    };
    const uuid = randomUUID();
    const refLog = { logData: [], uuid: uuid };

    console.log("Running Scheduled Backup");

    await Logging.insertLog(uuid, triggerType, taskName.backup);

    const result = await backup(refLog, options);
    if (result && result.ok === false) {
      sendUpdate("BackupTask", { type: "Error", message: `Backup failed: ${result.error || "see the task log"}` });
      parentPort.postMessage({ status: "error", message: result.error || "Backup failed", backup: result });
      return;
    }
    await Logging.updateLog(uuid, refLog.logData, taskstate.SUCCESS);
    sendUpdate("BackupTask", { type: "Success", message: `${triggerType} Backup Completed` });
    console.log("Scheduled Backup Complete");
    parentPort.postMessage({ status: "complete", backup: result });
  } catch (error) {
    const backupInfo = { ok: false, error: error.message, type: options.type, trigger: options.trigger || null, scheduleId: options.scheduleId || null, scheduleName: options.scheduleName || null, files: [] };
    parentPort.postMessage({ status: "error", message: error.message, backup: backupInfo });

    console.log(error);
    return [];
  }
}

parentPort.on("message", async (message) => {
  if (message.command === "start") {
    await runBackupTask(message.triggertype, message.options || {});
    process.exit(0); // Exit the worker after the task is done
  }
});
