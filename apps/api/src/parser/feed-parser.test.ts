import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { parseDurationSeconds, parseFeedDocument } from "./feed-parser.ts";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../../tests/fixtures/feeds");

describe("Multi-format feed parser (RSS 2.0, Atom 1.0, JSON Feed, Podcast, YouTube)", () => {
  it("parses RSS 2.0 fixture, sanitizes XSS, resolves relative URLs, and generates fallback dedupe hashes", () => {
    const xml = readFileSync(resolve(FIXTURES_DIR, "rss-sample.xml"), "utf8");
    const fixedNow = new Date("2026-12-20T00:00:00Z");
    const parsed = parseFeedDocument(xml, "https://example.com/rss.xml", { now: fixedNow });

    assert.equal(parsed.kind, "rss");
    assert.equal(parsed.title, "Example RSS Blog");
    assert.equal(parsed.siteUrl, "https://example.com/");
    assert.equal(parsed.items.length, 2);

    const first = parsed.items[0];
    assert.ok(first);
    assert.equal(first.guid, "example-guid-001");
    assert.equal(first.canonicalUrl, "https://example.com/posts/offline-sync");
    assert.equal(first.author, "Ada Lovelace");
    assert.equal(first.publishedAt.toISOString(), "2026-12-14T12:00:00.000Z");
    assert.equal(first.contentHtml?.includes("<script"), false);
    assert.ok(first.contentText?.includes("monotonic cursors"));

    const second = parsed.items[1];
    assert.ok(second);
    assert.equal(second.guid, null);
    assert.equal(second.canonicalUrl, "https://example.com/posts/relative-link");
    assert.equal(second.dedupeHash.length, 64);
    assert.equal(second.publishedAt.toISOString(), fixedNow.toISOString());
  });

  it("parses Atom 1.0 fixture", () => {
    const xml = readFileSync(resolve(FIXTURES_DIR, "atom-sample.xml"), "utf8");
    const parsed = parseFeedDocument(xml, "https://example.org/atom.xml");

    assert.equal(parsed.kind, "atom");
    assert.equal(parsed.title, "Example Atom Feed");
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0]?.guid, "urn:uuid:22222222-2222-2222-2222-222222222222");
    assert.equal(parsed.items[0]?.author, "Grace Hopper");
    assert.equal(parsed.items[0]?.canonicalUrl, "https://example.org/entries/atom-1");
  });

  it("parses Podcast RSS fixture with audio enclosures and itunes:duration", () => {
    const xml = readFileSync(resolve(FIXTURES_DIR, "podcast-sample.xml"), "utf8");
    const parsed = parseFeedDocument(xml, "https://example.com/podcast.xml");

    assert.equal(parsed.kind, "podcast");
    assert.equal(parsed.items.length, 1);
    const ep = parsed.items[0];
    assert.ok(ep);
    assert.equal(ep.mediaType, "podcast");
    assert.equal(ep.enclosureUrl, "https://example.com/audio/ep-42.mp3");
    assert.equal(ep.enclosureMime, "audio/mpeg");
    assert.equal(ep.durationSec, 4350);
    assert.equal(parseDurationSeconds("12:30"), 750);
    assert.equal(parseDurationSeconds("90"), 90);
  });

  it("parses YouTube Atom fixture and flags /shorts/ entries", () => {
    const xml = readFileSync(resolve(FIXTURES_DIR, "youtube-sample.xml"), "utf8");
    const parsed = parseFeedDocument(
      xml,
      "https://www.youtube.com/feeds/videos.xml?channel_id=UC_x5XG1OV2P6uZZ5FSM9Ttw",
    );

    assert.equal(parsed.kind, "youtube");
    assert.equal(parsed.items.length, 2);
    assert.equal(parsed.items[0]?.mediaType, "video");
    assert.equal(parsed.items[0]?.isShort, false);
    assert.equal(parsed.items[1]?.mediaType, "video");
    assert.equal(parsed.items[1]?.isShort, true);
  });

  it("parses JSON Feed 1.1 fixture and produces identical story cluster keys across feeds", () => {
    const json = readFileSync(resolve(FIXTURES_DIR, "jsonfeed-sample.json"), "utf8");
    const rssXml = readFileSync(resolve(FIXTURES_DIR, "rss-sample.xml"), "utf8");

    const parsedJson = parseFeedDocument(json, "https://json.example.com/feed.json");
    const parsedRss = parseFeedDocument(rssXml, "https://example.com/rss.xml");

    assert.equal(parsedJson.kind, "json_feed");
    assert.equal(parsedJson.items.length, 2);
    assert.equal(parsedJson.items[0]?.author, "Linus Torvalds");
    assert.equal(parsedJson.items[0]?.contentHtml?.includes("evil.example"), false);
    assert.equal(parsedJson.items[0]?.contentHtml?.includes("tracker.example.com"), false);

    // Cross-posted article in JSON Feed shares the same clusterKey as the RSS item
    assert.ok(parsedJson.items[1]?.clusterKey);
    assert.equal(parsedJson.items[1]?.clusterKey, parsedRss.items[0]?.clusterKey);
  });
});
