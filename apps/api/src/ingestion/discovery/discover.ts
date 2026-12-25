import { createHash } from "node:crypto";
import type { DiscoveredFeedCandidate } from "@reader/core";
import { parseHTML } from "linkedom";
import {
  MAX_HTML_BYTES,
  type SsrfHttpClient,
  parseAndValidateUrl,
} from "../../http/ssrf-client.ts";
import {
  type ParsedFeed,
  type ParsedFeedItem,
  computeStoryClusterKey,
  parseFeedDocument,
} from "../../parser/feed-parser.ts";
import { sanitizeHtml } from "../../parser/html-sanitizer.ts";

interface DomElementLike {
  tagName?: string;
  textContent: string | null;
  innerHTML?: string;
  getAttribute(name: string): string | null;
  querySelector(selector: string): DomElementLike | null;
  querySelectorAll(selector: string): ArrayLike<DomElementLike>;
}

const FEED_MIME_TYPES = new Set([
  "application/rss+xml",
  "application/atom+xml",
  "application/feed+json",
  "application/rdf+xml",
  "text/rss+xml",
  "text/atom+xml",
]);

function inferKindFromMimeOrUrl(mimeType: string, feedUrl: string): string {
  const lowerMime = mimeType.toLowerCase();
  const lowerUrl = feedUrl.toLowerCase();
  if (lowerUrl.includes("youtube.com/feeds/videos.xml")) {
    return "youtube";
  }
  if (lowerMime.includes("json") || /\.json(\?|$)/i.test(lowerUrl)) {
    return "json_feed";
  }
  if (lowerMime.includes("atom") || lowerUrl.includes("atom")) {
    return "atom";
  }
  return "rss";
}

function resolveHttpUrl(href: string | null, baseUrl: string): string | null {
  if (!href) {
    return null;
  }
  const trimmed = href.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

function detectDirectPlatformCandidates(parsedUrl: URL): DiscoveredFeedCandidate[] {
  const host = parsedUrl.hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/^m\./, "");
  const path = parsedUrl.pathname;

  // 1. Subreddit URLs (reddit.com/r/<name>)
  if (host === "reddit.com" || host === "old.reddit.com") {
    const subMatch = /^\/r\/([a-zA-Z0-9_]{2,50})(?:\/(hot|new|top|rising))?\/?$/i.exec(path);
    if (subMatch?.[1]) {
      const subreddit = subMatch[1];
      const sortSuffix = subMatch[2] ? `/${subMatch[2].toLowerCase()}` : "";
      return [
        {
          feed_url: `https://www.reddit.com/r/${subreddit}${sortSuffix}/.rss`,
          title: `r/${subreddit}${sortSuffix ? ` (${subMatch[2]})` : ""}`,
          kind: "atom",
          site_url: `https://www.reddit.com/r/${subreddit}/`,
          poll_strategy: "feed",
          is_synthetic: false,
        },
      ];
    }
  }

  // 2. YouTube channel / playlist / native feed URLs
  if (host === "youtube.com" || host === "youtu.be") {
    if (path === "/feeds/videos.xml") {
      return [
        {
          feed_url: parsedUrl.toString(),
          title: "YouTube Feed",
          kind: "youtube",
          site_url: "https://www.youtube.com/",
          poll_strategy: "feed",
          is_synthetic: false,
        },
      ];
    }

    const playlistId = parsedUrl.searchParams.get("list");
    if (playlistId && /^[a-zA-Z0-9_-]{8,100}$/.test(playlistId)) {
      return [
        {
          feed_url: `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(playlistId)}`,
          title: `YouTube Playlist (${playlistId})`,
          kind: "youtube",
          site_url: parsedUrl.toString(),
          poll_strategy: "feed",
          is_synthetic: false,
        },
      ];
    }

    const channelMatch = /^\/channel\/(UC[a-zA-Z0-9_-]{10,60})/.exec(path);
    if (channelMatch?.[1]) {
      const channelId = channelMatch[1];
      return [
        {
          feed_url: `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
          title: `YouTube Channel (${channelId})`,
          kind: "youtube",
          site_url: `https://www.youtube.com/channel/${channelId}`,
          poll_strategy: "feed",
          is_synthetic: false,
        },
      ];
    }
  }

  return [];
}

function extractYouTubeChannelIdFromHtml(html: string, doc: DomElementLike): string | null {
  const metaChannel = doc.querySelector('meta[itemprop="channelId"], meta[itemprop="identifier"]');
  const metaVal = metaChannel?.getAttribute("content")?.trim();
  if (metaVal && /^UC[a-zA-Z0-9_-]{10,60}$/.test(metaVal)) {
    return metaVal;
  }

  const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute("href");
  if (canonical) {
    const canonMatch = /\/channel\/(UC[a-zA-Z0-9_-]{10,60})/.exec(canonical);
    if (canonMatch?.[1]) {
      return canonMatch[1];
    }
  }

  const jsonMatch = /"(?:channelId|externalId|browseId)"\s*:\s*"(UC[a-zA-Z0-9_-]{10,60})"/.exec(
    html,
  );
  if (jsonMatch?.[1]) {
    return jsonMatch[1];
  }

  return null;
}

/**
 * Auto-detects RSS/Atom/JSON/YouTube/Subreddit feeds from a webpage or handle URL.
 * Falls back to a synthetic HTML feed candidate when no native feed is advertised.
 * All outbound requests route through the SSRF-safe HTTP client (SEC-01).
 */
export async function discoverFeedCandidates(
  inputUrl: string,
  httpClient: SsrfHttpClient,
): Promise<DiscoveredFeedCandidate[]> {
  const validatedUrl = parseAndValidateUrl(inputUrl);
  const directCandidates = detectDirectPlatformCandidates(validatedUrl);
  if (directCandidates.length > 0) {
    return directCandidates;
  }

  const response = await httpClient.fetch(validatedUrl.toString(), {
    maxBytes: MAX_HTML_BYTES,
    accept:
      "text/html, application/xhtml+xml, application/rss+xml, application/atom+xml, application/feed+json, application/xml;q=0.9, */*;q=0.5",
  });

  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Discovery target returned HTTP ${response.status}`);
  }

  const contentType = (response.contentType ?? "").toLowerCase();
  const bodyText = response.body.toString("utf8");

  // 1. Check if the target URL is already a valid RSS/Atom/JSON feed
  const looksLikeFeed =
    contentType.includes("xml") ||
    contentType.includes("rss") ||
    contentType.includes("atom") ||
    contentType.includes("feed+json") ||
    contentType.includes("application/json") ||
    /^\s*(?:<\?xml|<rss\b|<feed\b|\{\s*"version"\s*:\s*"https:\/\/jsonfeed\.org)/i.test(bodyText);

  if (looksLikeFeed) {
    try {
      const parsedFeed = parseFeedDocument(response.body, response.finalUrl);
      return [
        {
          feed_url: response.finalUrl,
          title: parsedFeed.title,
          kind: parsedFeed.kind,
          site_url: parsedFeed.siteUrl,
          poll_strategy: "feed",
          is_synthetic: false,
        },
      ];
    } catch {
      // Fall through to HTML parsing if XML/JSON wasn't a valid feed
    }
  }

  // 2. Parse HTML document for <link rel="alternate"> feeds and YouTube handles
  const { document } = parseHTML(bodyText);
  const doc = document as unknown as DomElementLike;
  const pageTitle =
    doc.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim() ||
    doc.querySelector("title")?.textContent?.trim() ||
    new URL(response.finalUrl).hostname;

  const candidatesByUrl = new Map<string, DiscoveredFeedCandidate>();

  const links = Array.from(doc.querySelectorAll("link[rel][href]"));
  for (const link of links) {
    const rel = (link.getAttribute("rel") ?? "").toLowerCase();
    const relTokens = rel.split(/\s+/);
    if (!relTokens.includes("alternate")) {
      continue;
    }

    const typeAttr = (link.getAttribute("type") ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
    const href = link.getAttribute("href");
    const resolvedUrl = resolveHttpUrl(href, response.finalUrl);
    if (!resolvedUrl) {
      continue;
    }

    const isFeedMime =
      FEED_MIME_TYPES.has(typeAttr) ||
      (typeAttr === "application/json" && /(?:feed|jsonfeed|rss)/i.test(resolvedUrl)) ||
      (typeAttr === "text/xml" && /(?:feed|rss|atom)/i.test(resolvedUrl));

    if (!isFeedMime) {
      continue;
    }

    if (!candidatesByUrl.has(resolvedUrl)) {
      const linkTitle = link.getAttribute("title")?.trim() || pageTitle;
      candidatesByUrl.set(resolvedUrl, {
        feed_url: resolvedUrl,
        title: linkTitle,
        kind: inferKindFromMimeOrUrl(typeAttr, resolvedUrl),
        site_url: response.finalUrl,
        poll_strategy: "feed",
        is_synthetic: false,
      });
    }
  }

  // 3. YouTube handle / custom URL channelId fallback from HTML
  const finalHost = new URL(response.finalUrl).hostname.toLowerCase().replace(/^www\./, "");
  if (finalHost === "youtube.com" && candidatesByUrl.size === 0) {
    const channelId = extractYouTubeChannelIdFromHtml(bodyText, doc);
    if (channelId) {
      const ytFeedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
      candidatesByUrl.set(ytFeedUrl, {
        feed_url: ytFeedUrl,
        title: pageTitle.replace(/\s*-\s*YouTube$/i, "").trim() || `YouTube (${channelId})`,
        kind: "youtube",
        site_url: `https://www.youtube.com/channel/${channelId}`,
        poll_strategy: "feed",
        is_synthetic: false,
      });
    }
  }

  if (candidatesByUrl.size > 0) {
    return Array.from(candidatesByUrl.values());
  }

  // 4. Fallback synthetic HTML feed tracking for sites without native RSS
  return [
    {
      feed_url: response.finalUrl,
      title: `${pageTitle} (Synthetic Feed)`,
      kind: "manual_url",
      site_url: response.finalUrl,
      poll_strategy: "synthetic_html",
      is_synthetic: true,
    },
  ];
}

function makeHash(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Generates a synthetic feed from an HTML index/blog page without native RSS.
 * Extracts article links from semantic containers (<article>, <main>, headings)
 * and produces deterministic, idempotent ParsedFeedItem entries.
 */
export function extractSyntheticFeedFromHtml(
  html: string,
  pageUrl: string,
  options: { now?: Date } = {},
): ParsedFeed {
  const now = options.now ?? new Date();
  const { document } = parseHTML(html);
  const doc = document as unknown as DomElementLike;
  const parsedPageUrl = new URL(pageUrl);

  const pageTitle =
    doc.querySelector("title")?.textContent?.trim() ||
    doc.querySelector("h1")?.textContent?.trim() ||
    parsedPageUrl.hostname;

  const container =
    doc.querySelector("main") ?? doc.querySelector("article") ?? doc.querySelector("body") ?? doc;

  const anchorNodes = Array.from(
    container.querySelectorAll("article a[href], h1 a[href], h2 a[href], h3 a[href], a[href]"),
  );

  const itemsByUrl = new Map<string, ParsedFeedItem>();
  let orderIndex = 0;

  for (const anchor of anchorNodes) {
    const href = anchor.getAttribute("href");
    const resolved = resolveHttpUrl(href, pageUrl);
    if (!resolved) {
      continue;
    }

    const linkUrl = new URL(resolved);
    // Strip fragments for canonicalization
    linkUrl.hash = "";
    const canonical = linkUrl.toString();

    if (canonical === pageUrl || itemsByUrl.has(canonical)) {
      continue;
    }

    const label = (anchor.textContent ?? "").replace(/\s+/g, " ").trim();
    if (label.length < 10) {
      continue;
    }

    // Prefer same-origin links or substantial editorial headings
    const sameOrigin = linkUrl.hostname === parsedPageUrl.hostname;
    if (!sameOrigin && label.length < 24) {
      continue;
    }

    // Slight descending millisecond offset preserves top-to-bottom page order deterministically
    const publishedAt = new Date(now.getTime() - orderIndex * 1000);
    orderIndex += 1;

    const summary = label.slice(0, 360);
    const dedupeHash = makeHash(`synthetic|${canonical}`);

    itemsByUrl.set(canonical, {
      guid: canonical,
      dedupeHash,
      canonicalUrl: canonical,
      title: label.slice(0, 300),
      author: null,
      summary,
      contentHtml: `<p><a href="${canonical}" target="_blank" rel="noopener noreferrer">${label}</a></p>`,
      contentText: label,
      mediaType: "article",
      enclosureUrl: null,
      enclosureMime: null,
      durationSec: null,
      isShort: false,
      clusterKey: computeStoryClusterKey(label, canonical),
      publishedAt,
      metadata: { synthetic_source: pageUrl },
    });

    if (itemsByUrl.size >= 30) {
      break;
    }
  }

  return {
    kind: "rss",
    title: pageTitle,
    siteUrl: pageUrl,
    description: null,
    items: Array.from(itemsByUrl.values()),
  };
}

export interface ExtractedSingleArticle {
  title: string;
  canonicalUrl: string;
  author: string | null;
  summary: string | null;
  contentHtml: string;
  contentText: string;
  publishedAt: Date;
}

/**
 * Extracts and strictly sanitizes a single webpage for manual read-later saving (FR-204).
 */
export function extractSingleArticleFromHtml(
  html: string,
  pageUrl: string,
  options: { now?: Date; titleOverride?: string } = {},
): ExtractedSingleArticle {
  const now = options.now ?? new Date();
  const { document } = parseHTML(html);
  const doc = document as unknown as DomElementLike;

  const canonicalHref = doc.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? null;
  const canonicalUrl = resolveHttpUrl(canonicalHref, pageUrl) ?? pageUrl;

  const title =
    options.titleOverride?.trim() ||
    doc.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim() ||
    doc.querySelector("article h1")?.textContent?.trim() ||
    doc.querySelector("h1")?.textContent?.trim() ||
    doc.querySelector("title")?.textContent?.trim() ||
    canonicalUrl;

  const author =
    doc.querySelector('meta[name="author"]')?.getAttribute("content")?.trim() ||
    doc.querySelector('meta[property="article:author"]')?.getAttribute("content")?.trim() ||
    null;

  const metaDescription =
    doc.querySelector('meta[property="og:description"]')?.getAttribute("content")?.trim() ||
    doc.querySelector('meta[name="description"]')?.getAttribute("content")?.trim() ||
    null;

  const publishedRaw =
    doc.querySelector('meta[property="article:published_time"]')?.getAttribute("content")?.trim() ||
    doc.querySelector("time[datetime]")?.getAttribute("datetime")?.trim() ||
    null;

  let publishedAt = now;
  if (publishedRaw) {
    const parsedTs = Date.parse(publishedRaw);
    if (!Number.isNaN(parsedTs)) {
      publishedAt = new Date(parsedTs);
    }
  }

  const contentRoot =
    doc.querySelector("article") ?? doc.querySelector("main") ?? doc.querySelector("body");

  const rawBodyHtml = contentRoot?.innerHTML ?? html;
  const sanitized = sanitizeHtml(rawBodyHtml, canonicalUrl);
  const summarySource = metaDescription || sanitized.text;
  const summary = summarySource ? summarySource.slice(0, 360) : null;

  return {
    title: title.slice(0, 300),
    canonicalUrl,
    author,
    summary,
    contentHtml: sanitized.html,
    contentText: sanitized.text,
    publishedAt,
  };
}
