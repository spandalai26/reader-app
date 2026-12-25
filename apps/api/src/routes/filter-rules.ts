import { CreateFilterRuleRequestSchema, UpdateFilterRuleRequestSchema } from "@reader/core";
import { Hono } from "hono";
import type { Pool } from "pg";
import { z } from "zod";
import { type AppEnv, requireScope } from "../auth/middleware.ts";
import { validateFilterPattern } from "../graph/filter-rules.ts";

const UuidParamSchema = z.string().uuid();

interface FilterRuleRow {
  id: string;
  source_id: string | null;
  rule_type: "allow" | "block";
  match_field: string;
  pattern: string;
  is_regex: boolean;
  created_at: Date;
  updated_at: Date;
  sync_seq: string | number;
}

function serializeFilterRule(row: FilterRuleRow) {
  return {
    id: row.id,
    source_id: row.source_id,
    rule_type: row.rule_type,
    match_field: row.match_field,
    pattern: row.pattern,
    is_regex: Boolean(row.is_regex),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    sync_seq: Number(row.sync_seq ?? 0),
  };
}

export function createFilterRuleRoutes(pool: Pool): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.get("/filter-rules", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const res = await pool.query<FilterRuleRow>(
      `SELECT id, source_id, rule_type, match_field, pattern, is_regex,
              created_at, updated_at, sync_seq
         FROM filter_rules
        WHERE user_id = $1 AND deleted_at IS NULL
        ORDER BY created_at DESC`,
      [auth.userId],
    );
    return c.json({ rules: res.rows.map(serializeFilterRule) });
  });

  routes.post("/filter-rules", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = CreateFilterRuleRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    const patternCheck = validateFilterPattern(parsed.data.pattern, parsed.data.is_regex);
    if (!patternCheck.valid) {
      return c.json({ code: "INVALID_PATTERN", message: patternCheck.reason }, 400);
    }

    if (parsed.data.source_id) {
      const ownsSource = await pool.query<{ id: string }>(
        "SELECT id FROM sources WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL LIMIT 1",
        [parsed.data.source_id, auth.userId],
      );
      if (!ownsSource.rows[0]) {
        return c.json({ code: "NOT_FOUND", message: "Source not found" }, 404);
      }
    }

    const inserted = await pool.query<FilterRuleRow>(
      `INSERT INTO filter_rules (user_id, source_id, rule_type, match_field, pattern, is_regex)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, source_id, rule_type, match_field, pattern, is_regex,
                 created_at, updated_at, sync_seq`,
      [
        auth.userId,
        parsed.data.source_id ?? null,
        parsed.data.rule_type,
        parsed.data.match_field,
        parsed.data.pattern,
        parsed.data.is_regex,
      ],
    );

    const row = inserted.rows[0];
    if (!row) {
      return c.json({ code: "INTERNAL_ERROR", message: "Failed to create filter rule" }, 500);
    }

    return c.json(serializeFilterRule(row), 201);
  });

  routes.patch("/filter-rules/:ruleId", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const ruleIdParsed = UuidParamSchema.safeParse(c.req.param("ruleId"));
    if (!ruleIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid ruleId UUID" }, 400);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = UpdateFilterRuleRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    const existing = await pool.query<FilterRuleRow>(
      `SELECT id, source_id, rule_type, match_field, pattern, is_regex,
              created_at, updated_at, sync_seq
         FROM filter_rules
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
        LIMIT 1`,
      [ruleIdParsed.data, auth.userId],
    );
    const current = existing.rows[0];
    if (!current) {
      return c.json({ code: "NOT_FOUND", message: "Filter rule not found" }, 404);
    }

    const nextPattern = parsed.data.pattern ?? current.pattern;
    const nextIsRegex = parsed.data.is_regex ?? current.is_regex;
    const patternCheck = validateFilterPattern(nextPattern, nextIsRegex);
    if (!patternCheck.valid) {
      return c.json({ code: "INVALID_PATTERN", message: patternCheck.reason }, 400);
    }

    if (parsed.data.source_id) {
      const ownsSource = await pool.query<{ id: string }>(
        "SELECT id FROM sources WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL LIMIT 1",
        [parsed.data.source_id, auth.userId],
      );
      if (!ownsSource.rows[0]) {
        return c.json({ code: "NOT_FOUND", message: "Source not found" }, 404);
      }
    }

    const updated = await pool.query<FilterRuleRow>(
      `UPDATE filter_rules
          SET source_id = CASE WHEN $3::boolean THEN $4 ELSE source_id END,
              rule_type = COALESCE($5, rule_type),
              match_field = COALESCE($6, match_field),
              pattern = $7,
              is_regex = $8,
              sync_seq = nextval('global_sync_seq'),
              updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
        RETURNING id, source_id, rule_type, match_field, pattern, is_regex,
                  created_at, updated_at, sync_seq`,
      [
        ruleIdParsed.data,
        auth.userId,
        parsed.data.source_id !== undefined,
        parsed.data.source_id ?? null,
        parsed.data.rule_type ?? null,
        parsed.data.match_field ?? null,
        nextPattern,
        nextIsRegex,
      ],
    );

    const row = updated.rows[0];
    if (!row) {
      return c.json({ code: "NOT_FOUND", message: "Filter rule not found" }, 404);
    }

    return c.json(serializeFilterRule(row));
  });

  routes.delete("/filter-rules/:ruleId", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const ruleIdParsed = UuidParamSchema.safeParse(c.req.param("ruleId"));
    if (!ruleIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid ruleId UUID" }, 400);
    }

    const deleted = await pool.query<{ id: string }>(
      `UPDATE filter_rules
          SET deleted_at = NOW(),
              sync_seq = nextval('global_sync_seq'),
              updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
        RETURNING id`,
      [ruleIdParsed.data, auth.userId],
    );

    if (!deleted.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "Filter rule not found" }, 404);
    }

    return c.body(null, 204);
  });

  return routes;
}
