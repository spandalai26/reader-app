import type { Pool } from "pg";
import { PgBoss } from "pg-boss";
import { type SsrfHttpClient, createSsrfHttpClient } from "../../http/ssrf-client.ts";
import { syncDueOpmlSubscriptions, syncLiveOpmlSubscription } from "./opml.ts";
import { pollDueSources, pollSourceById } from "./poller.ts";

export const QUEUE_POLL_DUE_FEEDS = "feeds-poll-due";
export const QUEUE_POLL_SINGLE_FEED = "feeds-poll-single";
export const QUEUE_SYNC_DUE_OPML = "opml-sync-due";
export const QUEUE_SYNC_SINGLE_OPML = "opml-sync-single";

export interface IngestionWorkerHandle {
  boss: PgBoss;
  enqueueSourcePoll(sourceId: string): Promise<string | null>;
  enqueueOpmlSync(subscriptionId: string): Promise<string | null>;
  stop(): Promise<void>;
}

export interface StartIngestionWorkerOptions {
  connectionString: string;
  pool: Pool;
  httpClient?: SsrfHttpClient;
}

export async function startIngestionWorker(
  options: StartIngestionWorkerOptions,
): Promise<IngestionWorkerHandle> {
  const httpClient = options.httpClient ?? createSsrfHttpClient();
  const boss = new PgBoss(options.connectionString);

  boss.on("error", (err) => {
    console.error("[pg-boss] worker error:", err);
  });

  await boss.start();

  await Promise.all([
    boss.createQueue(QUEUE_POLL_DUE_FEEDS),
    boss.createQueue(QUEUE_POLL_SINGLE_FEED),
    boss.createQueue(QUEUE_SYNC_DUE_OPML),
    boss.createQueue(QUEUE_SYNC_SINGLE_OPML),
  ]);

  await boss.schedule(QUEUE_POLL_DUE_FEEDS, "*/5 * * * *", {}, { tz: "UTC" });
  await boss.schedule(QUEUE_SYNC_DUE_OPML, "*/15 * * * *", {}, { tz: "UTC" });

  await boss.work(QUEUE_POLL_DUE_FEEDS, async () => {
    await pollDueSources(options.pool, httpClient);
  });

  await boss.work<{ sourceId: string }>(QUEUE_POLL_SINGLE_FEED, async (jobs) => {
    for (const job of jobs) {
      if (job.data?.sourceId) {
        await pollSourceById(options.pool, job.data.sourceId, httpClient);
      }
    }
  });

  await boss.work(QUEUE_SYNC_DUE_OPML, async () => {
    await syncDueOpmlSubscriptions(options.pool, httpClient);
  });

  await boss.work<{ subscriptionId: string }>(QUEUE_SYNC_SINGLE_OPML, async (jobs) => {
    for (const job of jobs) {
      if (job.data?.subscriptionId) {
        await syncLiveOpmlSubscription(options.pool, job.data.subscriptionId, httpClient);
      }
    }
  });

  return {
    boss,
    enqueueSourcePoll(sourceId: string) {
      return boss.send(QUEUE_POLL_SINGLE_FEED, { sourceId }, { singletonKey: sourceId });
    },
    enqueueOpmlSync(subscriptionId: string) {
      return boss.send(
        QUEUE_SYNC_SINGLE_OPML,
        { subscriptionId },
        { singletonKey: subscriptionId },
      );
    },
    async stop() {
      await boss.stop({ graceful: true });
    },
  };
}
