import { Cron } from "croner";
import { logger, Sentry } from "../config/index.ts";
import { runStreakResetJob } from "./streak-reset.job.ts";
import { runSubscriptionExpiryJob } from "./subscription-expiry.job.ts";
import { runStaleSessionCleanupJob } from "./stale-session-cleanup.job.ts";
import { runFibReconcileJob } from "./fib-reconcile.job.ts";
import { runWeeklyDigestJob } from "./weekly-digest.job.ts";
import { runRenewalReminderJob } from "./renewal-reminder.job.ts";

const jobs: Cron[] = [];

// Wraps a cron job so any error that escapes its internal try/catch is captured
// in Sentry rather than silently disappearing. Each job still logs internally via Winston.
function safeRun(name: string, fn: () => Promise<void>): () => void {
  return () => {
    fn().catch((err) => {
      logger.error(`[cron:${name}] Unhandled error`, { error: err });
      Sentry.withScope((scope) => {
        scope.setTag("job", name);
        Sentry.captureException(err);
      });
    });
  };
}

export function startCronJobs(): void {
  // The hourly jobs run right after each other on purpose: Neon stays awake (and counts hours)
  // for 5 minutes after every query, so spreading them out kept it awake half the day.

  // Hourly — reset streaks of learners who missed a whole day of their own calendar
  jobs.push(new Cron("1 * * * *", { timezone: "UTC" }, safeRun("streak-reset", runStreakResetJob)));

  // 01:00 UTC — enforce subscription expiry (proactive, mirrors lazy-downgrade at session start)
  jobs.push(new Cron("0 1 * * *", { timezone: "UTC" }, safeRun("subscription-expiry", runSubscriptionExpiryJob)));

  // Hourly — close chats idle for 24h and write their summary (most learners never press End)
  jobs.push(new Cron("2 * * * *", { timezone: "UTC" }, safeRun("stale-session-cleanup", runStaleSessionCleanupJob)));

  // Every 15 min — reconcile pending FIB subscriptions against FIB API (safety net for missed webhooks);
  // it leaves the database alone between the hourly runs unless someone just started a payment
  jobs.push(new Cron("*/15 * * * *", { timezone: "UTC" }, safeRun("fib-reconcile", () => runFibReconcileJob())));

  // Hourly — fires digest per-user at their local Sunday 08:00 (timezone-aware)
  jobs.push(new Cron("0 * * * *", { timezone: "UTC" }, safeRun("weekly-digest", () => runWeeklyDigestJob())));

  // 09:00 UTC — warn users 3 days before a recurring FIB charge. Must stay DAILY:
  // the job dedups structurally on a 24h window, so a more frequent schedule would
  // email the same cohort repeatedly (see renewal-reminder.job.ts).
  jobs.push(new Cron("0 9 * * *", { timezone: "UTC" }, safeRun("renewal-reminder", runRenewalReminderJob)));

  logger.info("[cron] 6 jobs scheduled (streak-reset@hourly:01, subscription-expiry@01:00, idle-chat-close@hourly:02, fib-reconcile@*/15min, weekly-digest@hourly/local-Sun08:00, renewal-reminder@09:00 UTC)");
}

export function stopCronJobs(): void {
  for (const job of jobs) {
    job.stop();
  }
  jobs.length = 0;
  logger.info("[cron] All jobs stopped");
}
