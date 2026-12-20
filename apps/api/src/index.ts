import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createPool, parseAuthMode } from "./db.ts";

const port = Number(process.env.PORT ?? 3000);
const authMode = parseAuthMode(process.env.AUTH_MODE);
const pool = createPool(process.env.DATABASE_URL);
const app = createApp({ pool, authMode });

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
  await pool.end();
};

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});

export { app, pool };
