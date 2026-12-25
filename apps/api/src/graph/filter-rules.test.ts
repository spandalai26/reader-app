import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type EvaluableFilterRule,
  evaluateFilterRules,
  validateFilterPattern,
} from "./filter-rules.ts";

describe("Keyword/URL filter rules engine (FR-202)", () => {
  it("validates substring and regex patterns and rejects unsafe nested quantifiers", () => {
    assert.deepEqual(validateFilterPattern("sponsored", false), { valid: true });
    assert.deepEqual(validateFilterPattern("\\bsponsored\\b", true), { valid: true });

    const emptyCheck = validateFilterPattern("   ", false);
    assert.equal(emptyCheck.valid, false);

    const invalidSyntax = validateFilterPattern("[unclosed", true);
    assert.equal(invalidSyntax.valid, false);

    const redosCheck = validateFilterPattern("(a+)+$", true);
    assert.equal(redosCheck.valid, false);
  });

  it("blocks matching entries and allows allowlist rules to override blocklist and record highlights", () => {
    const rules: EvaluableFilterRule[] = [
      {
        id: "r1",
        source_id: null,
        rule_type: "block",
        match_field: "title_and_summary",
        pattern: "sponsored",
        is_regex: false,
      },
      {
        id: "r2",
        source_id: null,
        rule_type: "allow",
        match_field: "title",
        pattern: "postgres",
        is_regex: false,
      },
      {
        id: "r3",
        source_id: null,
        rule_type: "block",
        match_field: "url",
        pattern: "/promo/",
        is_regex: false,
      },
    ];

    const blockedItem = evaluateFilterRules(
      {
        title: "Sponsored: Buy Widgets Today",
        summary: "Great deals",
        contentText: "Buy now",
        canonicalUrl: "https://example.com/ad",
        author: "Ads",
      },
      rules,
    );
    assert.equal(blockedItem.blocked, true);
    assert.deepEqual(blockedItem.matchedBlockRules, ["sponsored"]);

    const allowOverridesBlock = evaluateFilterRules(
      {
        title: "Sponsored Deep Dive Into Postgres Indexes",
        summary: "Benchmarks included",
        contentText: "pg_trgm details",
        canonicalUrl: "https://example.com/postgres",
        author: "DB Team",
      },
      rules,
    );
    assert.equal(allowOverridesBlock.blocked, false);
    assert.deepEqual(allowOverridesBlock.matchedAllowRules, ["postgres"]);
    assert.deepEqual(allowOverridesBlock.matchedBlockRules, ["sponsored"]);

    const urlBlocked = evaluateFilterRules(
      {
        title: "Regular Headline",
        summary: "Looks normal",
        contentText: "Content",
        canonicalUrl: "https://example.com/promo/deal-123",
        author: "Editor",
      },
      rules,
    );
    assert.equal(urlBlocked.blocked, true);
    assert.deepEqual(urlBlocked.matchedBlockRules, ["/promo/"]);
  });

  it("supports regex matching across author and content fields", () => {
    const rules: EvaluableFilterRule[] = [
      {
        id: "r4",
        source_id: null,
        rule_type: "block",
        match_field: "author",
        pattern: "^spam-bot-\\d+$",
        is_regex: true,
      },
      {
        id: "r5",
        source_id: null,
        rule_type: "allow",
        match_field: "content",
        pattern: "distributed\\s+consensus",
        is_regex: true,
      },
    ];

    const spam = evaluateFilterRules(
      {
        title: "Hello",
        summary: null,
        contentText: "Nothing special",
        canonicalUrl: "https://example.com/1",
        author: "spam-bot-42",
      },
      rules,
    );
    assert.equal(spam.blocked, true);

    const good = evaluateFilterRules(
      {
        title: "Raft Overview",
        summary: null,
        contentText: "Notes on Distributed   Consensus protocols.",
        canonicalUrl: "https://example.com/2",
        author: "Alice",
      },
      rules,
    );
    assert.equal(good.blocked, false);
    assert.deepEqual(good.matchedAllowRules, ["distributed\\s+consensus"]);
  });
});
