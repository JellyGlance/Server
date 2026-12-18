const timers = require("./timers");
const TaskManager = require("./task-manager-singleton");
const db = require("../db");
const TaskList = require("../global/task-list");
const { sendUpdate } = require("../ws");
const triggertype = require("../logging/triggertype");
const taskstate = require("../logging/taskstate");
const configClass = require("../classes/config");

class TaskScheduler {
  constructor() {
    this.taskManager = new TaskManager().getInstance();
    this.scheduledTasks = {};
    this.taskHistory = [];

    // Predefined tasks and default intervals (in minutes)
    this.defaultIntervals = {
      PartialJellyfinSync: {
        Interval: 60,
        ...TaskList.PartialJellyfinSync,
      },
      JellyfinSync: {
        Interval: 1440,
        ...TaskList.JellyfinSync,
      },
      Backup: {
        Interval: 1440,
        ...TaskList.Backup,
      },
      JellyfinPlaybackReportingPluginSync: {
        Interval: 1440,
        ...TaskList.JellyfinPlaybackReportingPluginSync,
      },
      RefreshDashboardStats: {
        Interval: 720,
        ...TaskList.RefreshDashboardStats,
      },
      ClearStaleTasks: {
        Interval: 10080,
        ...TaskList.ClearStaleTasks,
      },
      WebhookHealthCheck: {
        Interval: 10080,
        ...TaskList.WebhookHealthCheck,
      },
      IntegrationSync: {
        Interval: 60,
        ...TaskList.IntegrationSync,
      },
      ArrCalendarSync: {
        Interval: 60,
        ...TaskList.ArrCalendarSync,
      },
      DownloadQueueSync: {
        Interval: 5,
        ...TaskList.DownloadQueueSync,
      },
      InviteSync: {
        Interval: 30,
        ...TaskList.InviteSync,
      },
      IntegrationHealthCheck: {
        Interval: 60,
        ...TaskList.IntegrationHealthCheck,
      },
      NewsletterCampaigns: {
        Interval: 5,
        ...TaskList.NewsletterCampaigns,
      },
      WrappedRecaps: {
        Interval: 60,
        ...TaskList.WrappedRecaps,
      },
    };

    // Initialize tasks with default intervals
    this.initializeTasks();
  }

  delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async initializeTasks() {
    if (process.env.JG_DISABLE_SCHEDULED_TASKS === "1") {
      console.log("[TASK-SCHEDULER] Scheduled tasks are disabled (JG_DISABLE_SCHEDULED_TASKS=1)");
      return;
    }
    let canTaskSchedulerRun = false;
    const _config = new configClass();

    while (!canTaskSchedulerRun) {
      const config = await _config.getConfig();
      if (config.error || config.state != 2) {
        await this.delay(10000);
      } else {
        canTaskSchedulerRun = true;
      }
    }
    await this.updateIntervalsFromDB();
    await this.getTaskHistory();
    await this.clearRunningTasks();
    this.mainSchedulerUpdateLoop();
  }

  async clearRunningTasks() {
    try {
      await db.query(`UPDATE jf_logging SET "Result"='${taskstate.FAILED}' WHERE "Result"='${taskstate.RUNNING}'`);
    } catch (error) {
      console.log("Clear Running Tasks Error: " + error);
    }
  }

  async getTaskHistory() {
    try {
      const historyjson = await db
        .query(
          `
        with latest_tasks as
          (SELECT DISTINCT ON ("Name")
            "Id",
            "Name",
            "Type",
            "ExecutionType",
            "Duration",
            "TimeRun",
            "Log",
            "Result"
          FROM public.jf_logging
          ORDER BY  "Name", "TimeRun" DESC
          )

        select * from latest_tasks
        ORDER BY  "TimeRun" DESC;`
        )
        .then((res) =>
          res.rows.map((row) => {
            return {
              Name: row.Name,
              Type: row.Type,
              ExecutionType: row.ExecutionType,
              Duration: row.Duration,
              TimeRun: row.TimeRun,
              Result: row.Result,
            };
          })
        );

      this.taskHistory = historyjson;
      this.getTimeTillNextRun();
    } catch (error) {
      console.log("Get Task History Error: " + error);
    }
  }

  async updateIntervalsFromDB() {
    try {
      const settingsjson = await db.query('SELECT settings FROM app_config where "ID"=1').then((res) => res.rows);

      if (settingsjson.length > 0) {
        const settings = settingsjson[0].settings || {};

        for (const taskEnumKey in this.defaultIntervals) {
          const taskSettings = settings.Tasks?.[taskEnumKey] || {};
          if (taskSettings.Interval) {
            this.defaultIntervals[taskEnumKey].Interval = taskSettings.Interval;
          } else {
            taskSettings.Interval = this.defaultIntervals[taskEnumKey].Interval;
          }

          // Newsletter campaigns used to run hourly. The due check is now a
          // cron match with last-sent dedupe, so the inherited 60-minute
          // default becomes a check every five minutes.
          if (taskEnumKey === "NewsletterCampaigns" && Number(this.defaultIntervals[taskEnumKey].Interval) === 60) {
            this.defaultIntervals[taskEnumKey].Interval = 5;
            taskSettings.Interval = 5;
          }

          if (!settings.Tasks) {
            settings.Tasks = {};
          }
          settings.Tasks[taskEnumKey] = taskSettings;
        }

        let query = 'UPDATE app_config SET settings=$1 where "ID"=1';
        await db.query(query, [settings]);
      }
    } catch (error) {
      console.log("Sync Task Settings Error: " + error);
    }
  }

  getTimeTillNextRun() {
    try {
      for (const taskEnumKey in this.defaultIntervals) {
        const task = this.defaultIntervals[taskEnumKey];
        const interval = task.Interval;
        const lastRun = this.taskHistory.find((history) => history.Name === task.name);
        const currentTime = new Date().getTime();
        if (!lastRun) {
          const nextRunTime = currentTime + interval * 60000;
          this.defaultIntervals[taskEnumKey].NextRunTime = taskEnumKey == "JellyfinSync" ? 10000 : nextRunTime;
        } else {
          const lastRunTime = new Date(lastRun.TimeRun).getTime();
          const nextRunTime = lastRunTime + interval * 60000;
          this.defaultIntervals[taskEnumKey].NextRunTime = nextRunTime;
        }
      }
    } catch (error) {
      console.log(error);
    }
  }

  mainSchedulerUpdateLoop() {
    timers.clear(this.loopTimer);
    this.loopTimer = timers.every(() => {
      // JG_DISABLE_SERVER_AUTOMATION=1 (previews, tests) stops every automatic run. Tasks can still be
      // started by hand from Settings > Tasks.
      if (process.env.JG_DISABLE_SERVER_AUTOMATION === "1") {
        if (!this.automationOffLogged) console.log("[TaskScheduler] Automatic task runs are switched off (JG_DISABLE_SERVER_AUTOMATION=1)");
        this.automationOffLogged = true;
        return;
      }
      const currentTime = new Date().getTime();

      for (const taskEnumKey in this.defaultIntervals) {
        const task = this.defaultIntervals[taskEnumKey];
        const nextRunTime = task.NextRunTime;
        if (currentTime >= nextRunTime && this.taskManager.isTaskRunning(task.name) === false) {
          console.log(`Running task ${task.name}...`);
          this.beginTask(taskEnumKey);
        }
      }
    }, 10000);
  }

  stop() {
    timers.clear(this.loopTimer);
    this.loopTimer = null;
  }
  beginTask(taskEnumKey) {
    switch (taskEnumKey) {
      case "PartialJellyfinSync":
        this.addPartialSyncTask();
        break;
      case "JellyfinSync":
        this.addFullSyncTask();
        break;
      case "Backup":
        // The old fixed-interval backup stands down once a schedule is set up, and never runs where automation is switched off.
        require("./backup-run")
          .legacyBackupAllowed()
          .then((allowed) => {
            if (allowed) this.addBackupTask();
            else this.defaultIntervals.Backup.NextRunTime = Date.now() + 10 * 60000;
          })
          .catch(() => this.addBackupTask());
        break;
      case "JellyfinPlaybackReportingPluginSync":
      case "RefreshDashboardStats":
      case "ClearStaleTasks":
      case "WebhookHealthCheck":
      case "IntegrationSync":
      case "ArrCalendarSync":
      case "DownloadQueueSync":
      case "InviteSync":
      case "IntegrationHealthCheck":
      case "WrappedRecaps":
        this.addGenericTask(taskEnumKey);
        break;
      default:
        console.log(`Unknown task: ${taskEnumKey}`);
    }
  }

  // Add tasks here

  addPartialSyncTask() {
    const success = this.taskManager.addTask({
      task: this.taskManager.taskList.PartialJellyfinSync,
      onComplete: async () => {
        await this.getTaskHistory();
      },
      onError: async (error) => {
        await this.getTaskHistory();
        console.error(error);
      },
      onExit: async () => {
        await this.getTaskHistory();
        sendUpdate("PartialSyncTask", { type: "Error", message: "Task Stopped" });
      },
    });
    if (success) {
      this.taskManager.startTask(this.taskManager.taskList.PartialJellyfinSync, triggertype.Automatic);
      return;
    }
  }

  addFullSyncTask() {
    const success = this.taskManager.addTask({
      task: this.taskManager.taskList.JellyfinSync,
      onComplete: async () => {
        await this.getTaskHistory();
      },
      onError: async (error) => {
        await this.getTaskHistory();
        console.error(error);
      },
      onExit: async () => {
        await this.getTaskHistory();
        sendUpdate("FullSyncTask", { type: "Error", message: "Task Stopped" });
      },
    });
    if (success) {
      this.taskManager.startTask(this.taskManager.taskList.JellyfinSync, triggertype.Automatic);
      return;
    }
  }

  addBackupTask() {
    const success = this.taskManager.addTask({
      task: this.taskManager.taskList.Backup,
      onComplete: async () => {
        await this.getTaskHistory();
        sendUpdate("BackupTask", { type: "Success", message: triggertype.Automatic + " Backup Completed" });
      },
      onError: async (error) => {
        console.error(error);
        await this.getTaskHistory();
        sendUpdate("BackupTask", { type: "Error", message: "Error: Backup failed" });
      },
      onExit: async () => {
        await this.getTaskHistory();
        sendUpdate("BackupTask", { type: "Error", message: "Backup Task Stopped" });
      },
    });
    if (success) {
      this.taskManager.startTask(this.taskManager.taskList.Backup, triggertype.Automatic);
      return;
    }
  }

  addGenericTask(taskEnumKey) {
    const task = this.taskManager.taskList[taskEnumKey];
    const success = this.taskManager.addTask({
      task,
      onComplete: async () => {
        await this.getTaskHistory();
        sendUpdate("GeneralAlert", { type: "Success", message: `${task.name} completed` });
      },
      onSkip: async () => {
        await this.getTaskHistory();
      },
      onError: async (error) => {
        console.error(error);
        await this.getTaskHistory();
        sendUpdate("TaskError", { type: "Error", message: `${task.name} failed` });
      },
      onExit: async () => {
        await this.getTaskHistory();
        sendUpdate("TaskError", { type: "Error", message: `${task.name} stopped` });
      },
    });
    if (success) {
      this.taskManager.startTask(task, triggertype.Automatic);
    }
  }
}

module.exports = TaskScheduler;
