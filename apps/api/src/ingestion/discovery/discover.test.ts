import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import {
  type DnsResolver,
  type HttpTransport,
  SsrfError,
  createSsrfHttpClient,
} from "../../http/ssrf-client.ts";
import {
  discoverFeedCandidates,
  extractSingleArticleFromHtml,
  extractSyntheticFeedFromHtml,
} from "./discover.ts";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../../../tests/fixtures");

describe("Feed auto-discovery, synthetic HTML fallback & article extraction (FR-204)", () => {
  const publicResolver: DnsResolver = async () => [{ address: "93.184.216.34", family: 4 }];

  it("auto-detects native RSS from HTML <link rel=alternate>, YouTube handles/playlists, subreddits, and synthetic fallback", async () => {
    const articleHtml = readFileSync(resolve(FIXTURES_DIR, "html/article-sample.html"), "utf8");
    const noRssHtml = readFileSync(resolve(FIXTURES_DIR, "html/no-rss-blog.html"), "utf8");
    const ytHandleHtml = readFileSync(resolve(FIXTURES_DIR, "html/youtube-handle.html"), "utf8");
    const rssXml = readFileSync(resolve(FIXTURES_DIR, "feeds/rss-sample.xml"), "utf8");

    const transport: HttpTransport = async (req) => {
      const url = req.url.toString();
      if (url === "https://blog.example.com/post") {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          body: Buffer.from(articleHtml, "utf8"),
        };
      }
      if (url === "https://norss.example.com/") {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          body: Buffer.from(noRssHtml, "utf8"),
        };
      }
      if (url === "https://www.youtube.com/@systems") {
        return {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          body: Buffer.from(ytHandleHtml, "utf8"),
        };
      }
      if (url === "https://example.com/rss.xml") {
        return {
          status: 200,
          headers: { "content-type": "application/rss+xml" },
          body: Buffer.from(rssXml, "utf8"),
        };
      }
      return { status: 404, headers: {}, body: Buffer.from("not found") };
    };

    const httpClient = createSsrfHttpClient({ resolver: publicResolver, transport });

    // 1. Standard HTML webpage with <link rel="alternate">
    const htmlCandidates = await discoverFeedCandidates(
      "https://blog.example.com/post",
      httpClient,
    );
    assert.equal(htmlCandidates.length, 1);
    assert.equal(htmlCandidates[0]?.feed_url, "https://blog.example.com/rss.xml");
    assert.equal(htmlCandidates[0]?.kind, "rss");
    assert.equal(htmlCandidates[0]?.is_synthetic, false);

    // 2. Webpage without native RSS -> synthetic HTML fallback
    const synthCandidates = await discoverFeedCandidates("https://norss.example.com/", httpClient);
    assert.equal(synthCandidates.length, 1);
    assert.equal(synthCandidates[0]?.is_synthetic, true);
    assert.equal(synthCandidates[0]?.poll_strategy, "synthetic_html");
    assert.equal(synthCandidates[0]?.feed_url, "https://norss.example.com/");

    // 3. Subreddit URL -> .rss Atom feed
    const redditCandidates = await discoverFeedCandidates(
      "https://www.reddit.com/r/typescript",
      httpClient,
    );
    assert.equal(redditCandidates[0]?.feed_url, "https://www.reddit.com/r/typescript/.rss");
    assert.equal(redditCandidates[0]?.is_synthetic, false);

    // 4. YouTube channel & playlist URLs (direct detection without extra fetch)
    const ytChannel = await discoverFeedCandidates(
      "https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw",
      httpClient,
    );
    assert.equal(
      ytChannel[0]?.feed_url,
      "https://www.youtube.com/feeds/videos.xml?channel_id=UC_x5XG1OV2P6uZZ5FSM9Ttw",
    );

    const ytPlaylist = await discoverFeedCandidates(
      "https://www.youtube.com/playlist?list=PL1234567890abcdef",
      httpClient,
    );
    assert.equal(
      ytPlaylist[0]?.feed_url,
      "https://www.youtube.com/feeds/videos.xml?playlist_id=PL1234567890abcdef",
    );

    // 5. YouTube @handle HTML channelId resolution
    const ytHandle = await discoverFeedCandidates("https://www.youtube.com/@systems", httpClient);
    assert.equal(
      ytHandle[0]?.feed_url,
      "https://www.youtube.com/feeds/videos.xml?channel_id=UC_x5XG1OV2P6uZZ5FSM9Ttw",
    );
    assert.equal(ytHandle[0]?.kind, "youtube");

    // 6. Direct RSS feed URL
    const directFeed = await discoverFeedCandidates("https://example.com/rss.xml", httpClient);
    assert.equal(directFeed[0]?.feed_url, "https://example.com/rss.xml");
    assert.equal(directFeed[0]?.title, "Example RSS Blog");
  });

  it("blocks private/internal IPs during discovery (SEC-01)", async () => {
    const httpClient = createSsrfHttpClient({
      resolver: async () => [{ address: "127.0.0.1", family: 4 }],
      transport: async () => {
        throw new Error("transport must not be called for SSRF targets");
      },
    });

    await assert.rejects(
      () => discoverFeedCandidates("http://169.254.169.254/latest/meta-data", httpClient),
      (err) => err instanceof SsrfError,
    );

    await assert.rejects(
      () => discoverFeedCandidates("https://internal.corp.local/", httpClient),
      (err) => err instanceof SsrfError,
    );
  });

  it("extracts deterministic synthetic feed items and sanitizes saved single articles", () => {
    const noRssHtml = readFileSync(resolve(FIXTURES_DIR, "html/no-rss-blog.html"), "utf8");
    const fixedNow = new Date("2026-12-25T12:00:00.000Z");

    const feed1 = extractSyntheticFeedFromHtml(noRssHtml, "https://norss.example.com/", {
      now: fixedNow,
    });
    const feed2 = extractSyntheticFeedFromHtml(noRssHtml, "https://norss.example.com/", {
      now: fixedNow,
    });

    assert.equal(feed1.items.length, 2);
    assert.equal(
      feed1.items[0]?.canonicalUrl,
      "https://norss.example.com/posts/postgres-trigram-indexes",
    );
    assert.equal(feed1.items[0]?.dedupeHash, feed2.items[0]?.dedupeHash);

    const maliciousArticle = `<!doctype html><html><head><title>Saved Essay</title><meta name="author" content="Jane Doe" /></head><body><article><h1>Saved Essay</h1><p onclick="alert(1)">Hello reader</p><script>evil()</script><img src="https://track.example.com/pixel.gif" width="1" height="1" /></article></body></html>`;
    const extracted = extractSingleArticleFromHtml(maliciousArticle, "https://example.com/essay", {
      now: fixedNow,
    });
    assert.equal(extracted.title, "Saved Essay");
    assert.equal(extracted.author, "Jane Doe");
    assert.equal(extracted.contentHtml.includes("<script"), false);
    assert.equal(extracted.contentHtml.includes("onclick"), false);
    assert.equal(extracted.contentHtml.includes("pixel.gif"), false);
    assert.ok(extracted.contentText.includes("Hello reader"));
  });
});
