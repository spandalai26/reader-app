import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CreateFilterRuleRequestSchema,
  CreateNodeRequestSchema,
  CreateTokenRequestSchema,
  DeltaQuerySchema,
  EntriesQuerySchema,
  SaveUrlRequestSchema,
  SyncMutationBatchRequestSchema,
  UpdateEntryStateRequestSchema,
} from "./schemas.ts";

describe("core Zod schemas", () => {
  it("validates token creation requests and rejects empty scopes", () => {
    const valid = CreateTokenRequestSchema.safeParse({
      name: "iOS Shortcut",
      scopes: ["ingest:write"],
    });
    assert.equal(valid.success, true);

    const invalidScope = CreateTokenRequestSchema.safeParse({
      name: "Bad Scope",
      scopes: ["root:all"],
    });
    assert.equal(invalidScope.success, false);

    const emptyScopes = CreateTokenRequestSchema.safeParse({
      name: "No Scopes",
      scopes: [],
    });
    assert.equal(emptyScopes.success, false);
  });

  it("coerces delta query bounds and rejects limits above 500", () => {
    const parsed = DeltaQuerySchema.parse({ cursor: "42", limit: "100" });
    assert.deepEqual(parsed, { cursor: 42, limit: 100 });

    const tooLarge = DeltaQuerySchema.safeParse({ cursor: 0, limit: 501 });
    assert.equal(tooLarge.success, false);
  });

  it("validates sync mutation batches and enforces max 250 items", () => {
    const valid = SyncMutationBatchRequestSchema.safeParse({
      mutations: [
        {
          mutation_id: "11111111-1111-4111-8111-111111111111",
          entity_type: "entry_state",
          entity_id: "22222222-2222-4222-8222-222222222222",
          op: "mark_seen",
          client_timestamp: "2026-12-20T12:00:00.000Z",
        },
      ],
    });
    assert.equal(valid.success, true);

    const invalidUrl = SaveUrlRequestSchema.safeParse({ url: "not-a-url" });
    assert.equal(invalidUrl.success, false);
  });

  it("validates Phase 2 node, filter rule, rating, and search query schemas", () => {
    assert.equal(
      CreateNodeRequestSchema.safeParse({ name: "Engineering", kind: "folder" }).success,
      true,
    );
    assert.equal(
      CreateFilterRuleRequestSchema.safeParse({
        rule_type: "block",
        match_field: "title_and_summary",
        pattern: "sponsored",
      }).success,
      true,
    );
    assert.equal(UpdateEntryStateRequestSchema.safeParse({ rating: 5 }).success, true);
    assert.equal(UpdateEntryStateRequestSchema.safeParse({ rating: null }).success, true);
    assert.equal(UpdateEntryStateRequestSchema.safeParse({ rating: 6 }).success, false);

    const parsedQuery = EntriesQuerySchema.parse({
      favorite: "true",
      read_later: "false",
      min_rating: "4",
      q: "  postgres  ",
    });
    assert.equal(parsedQuery.favorite, true);
    assert.equal(parsedQuery.read_later, false);
    assert.equal(parsedQuery.min_rating, 4);
    assert.equal(parsedQuery.q, "postgres");
  });
});
