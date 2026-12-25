import { UpdateUserPreferencesRequestSchema } from "@reader/core";
import { Hono } from "hono";
import type { Pool } from "pg";
import { type AppEnv, requireScope } from "../auth/middleware.ts";

interface PreferenceRow {
  badge_mode: "unseen" | "unread";
  theme_mode: "light" | "dark" | "system";
  layout_mode: "list" | "card" | "magazine";
  custom_css: string;
}

export function createPreferencesRoutes(pool: Pool): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.get("/preferences", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const res = await pool.query<PreferenceRow>(
      `SELECT badge_mode, theme_mode, layout_mode, custom_css
         FROM users
        WHERE id = $1 AND deleted_at IS NULL
        LIMIT 1`,
      [auth.userId],
    );

    const row = res.rows[0];
    return c.json({
      badge_mode: row?.badge_mode ?? "unseen",
      theme_mode: row?.theme_mode ?? "system",
      layout_mode: row?.layout_mode ?? "list",
      custom_css: row?.custom_css ?? "",
    });
  });

  routes.patch("/preferences", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = UpdateUserPreferencesRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    // Strip any attempt to close a <style> tag in user custom CSS
    const safeCustomCss =
      parsed.data.custom_css !== undefined
        ? parsed.data.custom_css.replace(/<\/style/gi, "")
        : null;

    const updated = await pool.query<PreferenceRow>(
      `UPDATE users
          SET badge_mode = COALESCE($2, badge_mode),
              theme_mode = COALESCE($3, theme_mode),
              layout_mode = COALESCE($4, layout_mode),
              custom_css = COALESCE($5, custom_css),
              updated_at = NOW()
        WHERE id = $1 AND deleted_at IS NULL
        RETURNING badge_mode, theme_mode, layout_mode, custom_css`,
      [
        auth.userId,
        parsed.data.badge_mode ?? null,
        parsed.data.theme_mode ?? null,
        parsed.data.layout_mode ?? null,
        safeCustomCss,
      ],
    );

    const row = updated.rows[0];
    if (!row) {
      return c.json({ code: "NOT_FOUND", message: "User not found" }, 404);
    }

    return c.json(row);
  });

  return routes;
}
