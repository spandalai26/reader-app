import { CreateAnnotationRequestSchema, UpdateAnnotationRequestSchema } from "@reader/core";
import { Hono } from "hono";
import type { Pool } from "pg";
import { z } from "zod";
import { type AppEnv, requireScope } from "../auth/middleware.ts";

const UuidParamSchema = z.string().uuid();

interface AnnotationRow {
  id: string;
  entry_id: string;
  quote_text: string | null;
  note_markdown: string;
  version: number;
  sync_seq: string | number;
  created_at: Date;
  updated_at: Date;
}

function serializeAnnotation(row: AnnotationRow) {
  return {
    id: row.id,
    entry_id: row.entry_id,
    quote_text: row.quote_text,
    note_markdown: row.note_markdown,
    version: Number(row.version),
    sync_seq: Number(row.sync_seq ?? 0),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export function createAnnotationRoutes(pool: Pool): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.get("/entries/:entryId/annotations", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const entryIdParsed = UuidParamSchema.safeParse(c.req.param("entryId"));
    if (!entryIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid entryId UUID" }, 400);
    }

    const ownsEntry = await pool.query<{ id: string }>(
      "SELECT id FROM entries WHERE id = $1 AND user_id = $2 LIMIT 1",
      [entryIdParsed.data, auth.userId],
    );
    if (!ownsEntry.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "Entry not found" }, 404);
    }

    const res = await pool.query<AnnotationRow>(
      `SELECT id, entry_id, quote_text, note_markdown, version, sync_seq, created_at, updated_at
         FROM annotations
        WHERE user_id = $1 AND entry_id = $2 AND deleted_at IS NULL
        ORDER BY created_at ASC`,
      [auth.userId, entryIdParsed.data],
    );

    return c.json({ annotations: res.rows.map(serializeAnnotation) });
  });

  routes.post("/entries/:entryId/annotations", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const entryIdParsed = UuidParamSchema.safeParse(c.req.param("entryId"));
    if (!entryIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid entryId UUID" }, 400);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = CreateAnnotationRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    const ownsEntry = await pool.query<{ id: string }>(
      "SELECT id FROM entries WHERE id = $1 AND user_id = $2 LIMIT 1",
      [entryIdParsed.data, auth.userId],
    );
    if (!ownsEntry.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "Entry not found" }, 404);
    }

    const inserted = await pool.query<AnnotationRow>(
      `INSERT INTO annotations (user_id, entry_id, quote_text, note_markdown)
       VALUES ($1, $2, $3, $4)
       RETURNING id, entry_id, quote_text, note_markdown, version, sync_seq, created_at, updated_at`,
      [auth.userId, entryIdParsed.data, parsed.data.quote_text ?? null, parsed.data.note_markdown],
    );

    const row = inserted.rows[0];
    if (!row) {
      return c.json({ code: "INTERNAL_ERROR", message: "Failed to create annotation" }, 500);
    }

    return c.json(serializeAnnotation(row), 201);
  });

  routes.patch("/annotations/:annotationId", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const annotationIdParsed = UuidParamSchema.safeParse(c.req.param("annotationId"));
    if (!annotationIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid annotationId UUID" }, 400);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
    }

    const parsed = UpdateAnnotationRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid request" },
        400,
      );
    }

    const existingRes = await pool.query<AnnotationRow>(
      `SELECT id, entry_id, quote_text, note_markdown, version, sync_seq, created_at, updated_at
         FROM annotations
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
        LIMIT 1`,
      [annotationIdParsed.data, auth.userId],
    );

    const existing = existingRes.rows[0];
    if (!existing) {
      return c.json({ code: "NOT_FOUND", message: "Annotation not found" }, 404);
    }

    // Non-destructive conflict preservation (FR-402 / sync/AGENTS.md):
    // If client edits against a stale base_version, append conflict block instead of overwriting.
    let nextNote = parsed.data.note_markdown;
    if (
      parsed.data.base_version !== undefined &&
      parsed.data.base_version < Number(existing.version) &&
      existing.note_markdown.trim() !== parsed.data.note_markdown.trim()
    ) {
      nextNote = `${existing.note_markdown}\n\n---\n_Concurrent edit (base v${parsed.data.base_version}):_\n${parsed.data.note_markdown}`;
    }

    const updated = await pool.query<AnnotationRow>(
      `UPDATE annotations
          SET quote_text = CASE WHEN $3::boolean THEN $4 ELSE quote_text END,
              note_markdown = $5,
              version = version + 1,
              sync_seq = nextval('global_sync_seq'),
              updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
        RETURNING id, entry_id, quote_text, note_markdown, version, sync_seq, created_at, updated_at`,
      [
        annotationIdParsed.data,
        auth.userId,
        parsed.data.quote_text !== undefined,
        parsed.data.quote_text ?? null,
        nextNote,
      ],
    );

    const row = updated.rows[0];
    if (!row) {
      return c.json({ code: "NOT_FOUND", message: "Annotation not found" }, 404);
    }

    return c.json(serializeAnnotation(row));
  });

  routes.delete("/annotations/:annotationId", requireScope("sync:rw"), async (c) => {
    const auth = c.get("auth");
    const annotationIdParsed = UuidParamSchema.safeParse(c.req.param("annotationId"));
    if (!annotationIdParsed.success) {
      return c.json({ code: "VALIDATION_ERROR", message: "Invalid annotationId UUID" }, 400);
    }

    const deleted = await pool.query<{ id: string }>(
      `UPDATE annotations
          SET deleted_at = NOW(),
              sync_seq = nextval('global_sync_seq'),
              updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
        RETURNING id`,
      [annotationIdParsed.data, auth.userId],
    );

    if (!deleted.rows[0]) {
      return c.json({ code: "NOT_FOUND", message: "Annotation not found" }, 404);
    }

    return c.body(null, 204);
  });

  return routes;
}
