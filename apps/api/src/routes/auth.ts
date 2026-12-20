import { CreateTokenRequestSchema } from "@reader/core";
import { Hono } from "hono";
import type { Pool } from "pg";
import { type AppEnv, requireScope } from "../auth/middleware.ts";
import { generatePersonalAccessToken, hashToken } from "../auth/tokens.ts";

export function createAuthRoutes(pool: Pool): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.get("/auth/session", (c) => {
    const auth = c.get("auth");
    return c.json({
      user_id: auth.userId,
      display_name: auth.displayName,
      auth_mode: auth.authMode,
    });
  });

  routes.post("/auth/tokens", requireScope("admin"), async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = CreateTokenRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues.map((issue) => issue.message).join("; "),
        },
        400,
      );
    }

    const auth = c.get("auth");
    const uniqueScopes = [...new Set(parsed.data.scopes)];
    const rawToken = generatePersonalAccessToken();
    const tokenHash = hashToken(rawToken);

    const inserted = await pool.query<{ id: string; scopes: string[] }>(
      `INSERT INTO personal_access_tokens (user_id, name, token_hash, scopes)
       VALUES ($1, $2, $3, $4)
       RETURNING id, scopes`,
      [auth.userId, parsed.data.name, tokenHash, uniqueScopes],
    );

    const row = inserted.rows[0];
    if (!row) {
      return c.json({ code: "INTERNAL_ERROR", message: "Failed to issue access token" }, 500);
    }

    return c.json(
      {
        id: row.id,
        token: rawToken,
        scopes: row.scopes,
      },
      201,
    );
  });

  return routes;
}
