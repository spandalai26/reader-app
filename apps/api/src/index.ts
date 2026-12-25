import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { DEFAULT_DATABASE_URL, createPool, parseAuthMode } from "./db.ts";
import { type IngestionWorkerHandle, startIngestionWorker } from "./ingestion/feeds/worker.ts";

const port = Number(process.env.PORT ?? 3000);
const authMode = parseAuthMode(process.env.AUTH_MODE);
const databaseUrl = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;
const pool = createPool(databaseUrl);
const app = createApp({ pool, authMode });

let workerHandle: IngestionWorkerHandle | null = null;
if (process.env.DISABLE_WORKER !== "true") {
  startIngestionWorker({ connectionString: databaseUrl, pool })
    .then((handle) => {
      workerHandle = handle;
      console.log("pg-boss feed polling and live OPML worker started");
    })
    .catch((err) => {
      console.error("Failed to start pg-boss worker:", err);
    });
}

const server = serve(
  {
    fetch: app.fetch,
    port,
  },
  (info) => {
    console.log(`API listening on http://localhost:${info.port} (AUTH_MODE=${authMode})`);
  },
);

const shutdown = async () => {
  server.close();
  if (workerHandle) {
    await workerHandle.stop();
  }
  await pool.end();
};

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});

export { app, pool };
