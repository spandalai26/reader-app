import type { AuthMode } from "@reader/core";
import { Hono } from "hono";
import type { Pool } from "pg";
import { type AppEnv, createAuthMiddleware } from "./auth/middleware.ts";
import { type SsrfHttpClient, createSsrfHttpClient } from "./http/ssrf-client.ts";
import { createAccountRoutes } from "./routes/account.ts";
import { createAnnotationRoutes } from "./routes/annotations.ts";
import { createAuthRoutes } from "./routes/auth.ts";
import { createBadgeRoutes } from "./routes/badges.ts";
import { createEntryRoutes } from "./routes/entries.ts";
import { createFilterRuleRoutes } from "./routes/filter-rules.ts";
import { createNodeRoutes } from "./routes/nodes.ts";
import { createOpmlRoutes } from "./routes/opml.ts";
import { createPreferencesRoutes } from "./routes/preferences.ts";
import { createSourceRoutes } from "./routes/sources.ts";

export interface CreateAppOptions {
  pool: Pool;
  authMode: AuthMode;
  httpClient?: SsrfHttpClient;
}

export function createApp({ pool, authMode, httpClient }: CreateAppOptions): Hono<AppEnv> {
  const client = httpClient ?? createSsrfHttpClient();
  const app = new Hono<AppEnv>();

  app.get("/health", (c) => c.json({ status: "ok" }));

  const v1 = new Hono<AppEnv>();
  v1.use("*", createAuthMiddleware(pool, authMode));
  v1.route("/", createAuthRoutes(pool));
  v1.route("/", createAccountRoutes(pool));
  v1.route("/", createSourceRoutes(pool, client));
  v1.route("/", createEntryRoutes(pool, client));
  v1.route("/", createNodeRoutes(pool));
  v1.route("/", createFilterRuleRoutes(pool));
  v1.route("/", createAnnotationRoutes(pool));
  v1.route("/", createPreferencesRoutes(pool));
  v1.route("/", createBadgeRoutes(pool));
  v1.route("/", createOpmlRoutes(pool, client));

  app.route("/api/v1", v1);

  return app;
}
