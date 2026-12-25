import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { buildGroupedOpmlDocument, parseOpmlDocument } from "./opml.ts";
import {
  DEFAULT_POLL_INTERVAL_SEC,
  MAX_BACKOFF_INTERVAL_SEC,
  MEDIUM_HIGH_POLL_INTERVAL_SEC,
  MEDIUM_POLL_INTERVAL_SEC,
  MIN_POLL_INTERVAL_SEC,
  SLOW_POLL_INTERVAL_SEC,
  computeAdaptivePollIntervalSec,
  computeBackoffIntervalSec,
} from "./poller.ts";

const OPML_FIXTURE = resolve(
  import.meta.dirname,
  "../../../../../tests/fixtures/opml/subscriptions.opml",
);

describe("OPML parser/serializer & adaptive polling helpers", () => {
  it("parses golden OPML fixture preserving categories and round-trips cleanly", () => {
    const xml = readFileSync(OPML_FIXTURE, "utf8");
    const parsed = parseOpmlDocument(xml);

    assert.equal(parsed.title, "Reader Sample Subscriptions");
    assert.equal(parsed.feeds.length, 3);
    assert.deepEqual(parsed.feeds[0]?.categories, ["Engineering"]);
    assert.equal(parsed.feeds[0]?.feedUrl, "https://example.com/rss.xml");
    assert.deepEqual(parsed.feeds[1]?.categories, ["Engineering"]);
    assert.equal(parsed.feeds[1]?.feedUrl, "https://example.com/podcast.xml");
    assert.deepEqual(parsed.feeds[2]?.categories, ["Video"]);

    const exported = buildGroupedOpmlDocument(
      parsed.feeds.map((f, idx) => ({
        id: String(idx),
        title: f.title,
        feed_url: f.feedUrl,
        site_url: f.siteUrl,
        categories: f.categories,
      })),
    );

    const roundTripped = parseOpmlDocument(exported);
    assert.equal(roundTripped.feeds.length, 3);
    assert.deepEqual(
      roundTripped.feeds
        .map((f) => ({ url: f.feedUrl, categories: f.categories }))
        .sort((a, b) => a.url.localeCompare(b.url)),
      parsed.feeds
        .map((f) => ({ url: f.feedUrl, categories: f.categories }))
        .sort((a, b) => a.url.localeCompare(b.url)),
    );
  });

  it("computes adaptive poll intervals (5-15 min for high-frequency feeds) and exponential backoff", () => {
    const now = new Date("2026-12-20T12:00:00Z");
    const makeHoursAgo = (h: number) => new Date(now.getTime() - h * 3600 * 1000);

    // >= 6 posts in 24h -> 5 min
    assert.equal(
      computeAdaptivePollIntervalSec([1, 2, 3, 4, 5, 6].map(makeHoursAgo), now),
      MIN_POLL_INTERVAL_SEC,
    );
    // 2-5 posts in 24h -> 10 min
    assert.equal(
      computeAdaptivePollIntervalSec([2, 10].map(makeHoursAgo), now),
      MEDIUM_HIGH_POLL_INTERVAL_SEC,
    );
    // 1 post in 24h -> 15 min
    assert.equal(
      computeAdaptivePollIntervalSec([4].map(makeHoursAgo), now),
      MEDIUM_POLL_INTERVAL_SEC,
    );
    // 2 posts in 7d -> 30 min
    assert.equal(
      computeAdaptivePollIntervalSec([48, 96].map(makeHoursAgo), now),
      DEFAULT_POLL_INTERVAL_SEC,
    );
    // Stale feed -> 60 min
    assert.equal(
      computeAdaptivePollIntervalSec([24 * 30].map(makeHoursAgo), now),
      SLOW_POLL_INTERVAL_SEC,
    );

    // Backoff doubles and caps at 24h
    assert.equal(computeBackoffIntervalSec(1, 300), 300);
    assert.equal(computeBackoffIntervalSec(2, 300), 600);
    assert.equal(computeBackoffIntervalSec(3, 300), 1200);
    assert.equal(computeBackoffIntervalSec(10, 3600), MAX_BACKOFF_INTERVAL_SEC);
  });
});
