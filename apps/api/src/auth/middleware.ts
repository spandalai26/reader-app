import { type AuthMode, type TokenScope, TokenScopeSchema } from "@reader/core";
import type { MiddlewareHandler } from "hono";
import type { Pool } from "pg";
import { LOCAL_OWNER_ID } from "../db.ts";
import { SESSION_COOKIE_NAME, hashToken, parseCookieHeader } from "./tokens.ts";

export interface AuthContext {
  userId: string;
  displayName: string;
  email: string | null;
  isLocalOwner: boolean;
  authMode: AuthMode;
  authMethod: "local" | "cookie" | "bearer";
  scopes: TokenScope[];
}

export type AppEnv = {
  Variables: {
    auth: AuthContext;
  };
};

const FULL_SCOPES: TokenScope[] = ["sync:rw", "ingest:write", "admin"];

function parseScopes(rawScopes: unknown): TokenScope[] {
  if (!Array.isArray(rawScopes)) {
    return [];
  }
  const scopes: TokenScope[] = [];
  for (const item of rawScopes) {
    const parsed = TokenScopeSchema.safeParse(item);
    if (parsed.success) {
      scopes.push(parsed.data);
    }
  }
  return scopes;
}

export function createAuthMiddleware(pool: Pool, authMode: AuthMode): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const authHeader = c.req.header("authorization");

    if (authHeader !== undefined) {
      const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
      if (!match?.[1]) {
        return c.json(
          { code: "INVALID_TOKEN", message: "Malformed Authorization Bearer header" },
          401,
        );
      }

      const tokenHash = hashToken(match[1]);
      const result = await pool.query<{
        pat_id: string;
        scopes: string[];
        user_id: string;
        display_name: string;
        email: string | null;
        is_local_owner: boolean;
      }>(
        `SELECT pat.id AS pat_id,
                pat.scopes,
                u.id AS user_id,
                u.display_name,
                u.email,
                u.is_local_owner
           FROM personal_access_tokens pat
           JOIN users u ON u.id = pat.user_id
          WHERE pat.token_hash = $1
            AND pat.revoked_at IS NULL
            AND (pat.expires_at IS NULL OR pat.expires_at > NOW())
            AND u.deleted_at IS NULL
          LIMIT 1`,
        [tokenHash],
      );

      const row = result.rows[0];
      if (!row) {
        return c.json({ code: "INVALID_TOKEN", message: "Invalid or expired access token" }, 401);
      }

      await pool.query("UPDATE personal_access_tokens SET last_used_at = NOW() WHERE id = $1", [
        row.pat_id,
      ]);

      c.set("auth", {
        userId: row.user_id,
        displayName: row.display_name,
        email: row.email,
        isLocalOwner: row.is_local_owner,
        authMode,
        authMethod: "bearer",
        scopes: parseScopes(row.scopes),
      });
      await next();
      return;
    }

    const sessionToken = parseCookieHeader(c.req.header("cookie"), SESSION_COOKIE_NAME);
    if (sessionToken) {
      const sessionHash = hashToken(sessionToken);
      const result = await pool.query<{
        user_id: string;
        display_name: string;
        email: string | null;
        is_local_owner: boolean;
      }>(
        `SELECT u.id AS user_id,
                u.display_name,
                u.email,
                u.is_local_owner
           FROM web_sessions ws
           JOIN users u ON u.id = ws.user_id
          WHERE ws.token_hash = $1
            AND ws.expires_at > NOW()
            AND u.deleted_at IS NULL
          LIMIT 1`,
        [sessionHash],
      );

      const row = result.rows[0];
      if (row) {
        c.set("auth", {
          userId: row.user_id,
          displayName: row.display_name,
          email: row.email,
          isLocalOwner: row.is_local_owner,
          authMode,
          authMethod: "cookie",
          scopes: [...FULL_SCOPES],
        });
        await next();
        return;
      }

      if (authMode === "multi_user") {
        return c.json({ code: "INVALID_SESSION", message: "Invalid or expired session" }, 401);
      }
    }

    if (authMode === "local") {
      const result = await pool.query<{
        id: string;
        display_name: string;
        email: string | null;
        is_local_owner: boolean;
      }>(
        `SELECT id, display_name, email, is_local_owner
           FROM users
          WHERE id = $1
            AND deleted_at IS NULL
          LIMIT 1`,
        [LOCAL_OWNER_ID],
      );

      const owner = result.rows[0];
      if (!owner) {
        return c.json(
          { code: "LOCAL_OWNER_NOT_FOUND", message: "Local owner account is unavailable" },
          401,
        );
      }

      c.set("auth", {
        userId: owner.id,
        displayName: owner.display_name,
        email: owner.email,
        isLocalOwner: owner.is_local_owner,
        authMode,
        authMethod: "local",
        scopes: [...FULL_SCOPES],
      });
      await next();
      return;
    }

    return c.json({ code: "UNAUTHORIZED", message: "Authentication required" }, 401);
  };
}

export function requireScope(requiredScope: TokenScope): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get("auth");
    if (!auth.scopes.includes(requiredScope) && !auth.scopes.includes("admin")) {
      return c.json(
        { code: "FORBIDDEN", message: `Missing required scope: ${requiredScope}` },
        403,
      );
    }
    await next();
  };
}
