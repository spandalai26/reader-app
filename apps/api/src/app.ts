import type { AuthMode } from "@reader/core";
import { Hono } from "hono";
import type { Pool } from "pg";
import { type AppEnv, createAuthMiddleware } from "./auth/middleware.ts";
import { createAccountRoutes } from "./routes/account.ts";
import { createAuthRoutes } from "./routes/auth.ts";

export interface CreateAppOptions {
  pool: Pool;
  authMode: AuthMode;
}

export function createApp({ pool, authMode }: CreateAppOptions): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get("/health", (c) => c.json({ status: "ok" }));

  const v1 = new Hono<AppEnv>();
  v1.use("*", createAuthMiddleware(pool, authMode));
  v1.route("/", createAuthRoutes(pool));
  v1.route("/", createAccountRoutes(pool));

  app.route("/api/v1", v1);

  return app;
}
