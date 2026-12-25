import { createHash } from "node:crypto";
import type { MediaType } from "@reader/core";
import { XMLParser } from "fast-xml-parser";
import { extractPlainText, sanitizeHtml } from "./html-sanitizer.ts";

export type ParsedFeedKind = "rss" | "atom" | "json_feed" | "youtube" | "podcast";

export interface ParsedFeedItem {
  guid: string | null;
  dedupeHash: string;
  clusterKey: string | null;
  canonicalUrl: string | null;
  title: string;
  author: string | null;
  summary: string | null;
  contentHtml: string | null;
  contentText: string | null;
  mediaType: MediaType;
  enclosureUrl: string | null;
  enclosureMime: string | null;
  durationSec: number | null;
  isShort: boolean;
  publishedAt: Date;
  metadata: Record<string, unknown>;
}

export interface ParsedFeed {
  kind: ParsedFeedKind;
  title: string;
  siteUrl: string | null;
  description: string | null;
  items: ParsedFeedItem[];
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: true,
  htmlEntities: true,
});

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function textOf(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if ("#text" in obj) {
      return textOf(obj["#text"]);
    }
    if ("__cdata" in obj) {
      return textOf(obj.__cdata);
    }
  }
  return null;
}

export function resolveUrl(
  rawUrl: string | null | undefined,
  baseUrl: string | null,
): string | null {
  if (!rawUrl) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const resolved = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

export function normalizeCanonicalUrl(rawUrl: string | null): string | null {
  if (!rawUrl) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    const trackingParams = [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "fbclid",
      "gclid",
      "mc_cid",
      "mc_eid",
    ];
    for (const key of trackingParams) {
      parsed.searchParams.delete(key);
    }
    parsed.hostname = parsed.hostname.toLowerCase();
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function computeDedupeHash(
  sourceKey: string,
  canonicalUrl: string | null,
  title: string,
): string {
  const normalized = `${sourceKey}|${(canonicalUrl ?? "").trim().toLowerCase()}|${title.trim().toLowerCase()}`;
  return createHash("sha256").update(normalized).digest("hex");
}

export function computeStoryClusterKey(canonicalUrl: string | null, title: string): string | null {
  const normalizedUrl = normalizeCanonicalUrl(canonicalUrl);
  if (normalizedUrl) {
    return createHash("sha256").update(`url:${normalizedUrl}`).digest("hex").slice(0, 24);
  }
  const normalizedTitle = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (normalizedTitle.length >= 16) {
    return createHash("sha256").update(`title:${normalizedTitle}`).digest("hex").slice(0, 24);
  }
  return null;
}

export function parseDurationSeconds(raw: string | number | null | undefined): number | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return Math.round(raw);
  }
  const str = String(raw).trim();
  if (!str) {
    return null;
  }
  if (/^\d+$/.test(str)) {
    return Number(str);
  }
  const parts = str.split(":").map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part) || part < 0)) {
    return null;
  }
  if (parts.length === 3) {
    const [hours = 0, minutes = 0, seconds = 0] = parts;
    return Math.round(hours * 3600 + minutes * 60 + seconds);
  }
  if (parts.length === 2) {
    const [minutes = 0, seconds = 0] = parts;
    return Math.round(minutes * 60 + seconds);
  }
  return null;
}

function parseDate(raw: string | null | undefined, fallback: Date): Date {
  if (!raw) {
    return fallback;
  }
  const timestamp = Date.parse(raw);
  if (Number.isNaN(timestamp)) {
    return fallback;
  }
  return new Date(timestamp);
}

function isYoutubeUrl(url: string | null): boolean {
  if (!url) {
    return false;
  }
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "youtube.com" || host === "www.youtube.com" || host === "youtu.be";
  } catch {
    return false;
  }
}

function isYoutubeShort(url: string | null, title: string): boolean {
  if (url && /youtube\.com\/shorts\//i.test(url)) {
    return true;
  }
  if (/\B#shorts\b/i.test(title)) {
    return true;
  }
  return false;
}

function truncateSummary(text: string | null, maxLen = 400): string | null {
  if (!text) {
    return null;
  }
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) {
    return null;
  }
  if (clean.length <= maxLen) {
    return clean;
  }
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function parseJsonFeed(rawText: string, feedUrl: string, fallbackDate: Date): ParsedFeed {
  const data = JSON.parse(rawText) as {
    title?: string;
    home_page_url?: string;
    description?: string;
    items?: Array<{
      id?: string;
      url?: string;
      external_url?: string;
      title?: string;
      summary?: string;
      content_html?: string;
      content_text?: string;
      date_published?: string;
      date_modified?: string;
      authors?: Array<{ name?: string }>;
      author?: { name?: string };
      attachments?: Array<{
        url?: string;
        mime_type?: string;
        duration_in_seconds?: number;
      }>;
    }>;
  };

  const siteUrl = resolveUrl(data.home_page_url, feedUrl) ?? feedUrl;
  const rawItems = Array.isArray(data.items) ? data.items : [];
  let hasPodcastAudio = false;

  const items: ParsedFeedItem[] = rawItems.map((item) => {
    const canonicalUrl = resolveUrl(item.url ?? item.external_url, siteUrl);
    const title = (item.title ?? "").trim() || canonicalUrl || "Untitled";
    const guid = item.id ? String(item.id).trim() : null;
    const author =
      item.authors
        ?.map((a) => a.name)
        .filter(Boolean)
        .join(", ") ||
      item.author?.name?.trim() ||
      null;

    const rawHtml = item.content_html ?? "";
    const sanitized = rawHtml
      ? sanitizeHtml(rawHtml, canonicalUrl ?? siteUrl)
      : { html: "", text: "" };
    const contentText =
      item.content_text?.trim() || sanitized.text || item.summary?.trim() || "" || null;
    const summary = truncateSummary(item.summary ? extractPlainText(item.summary) : contentText);

    const audioAttachment = item.attachments?.find((att) =>
      (att.mime_type ?? "").toLowerCase().startsWith("audio/"),
    );
    const enclosureUrl = resolveUrl(audioAttachment?.url, siteUrl);
    const enclosureMime = audioAttachment?.mime_type?.trim() ?? null;
    const durationSec = parseDurationSeconds(audioAttachment?.duration_in_seconds);

    if (enclosureUrl && enclosureMime?.toLowerCase().startsWith("audio/")) {
      hasPodcastAudio = true;
    }

    const mediaType: MediaType =
      enclosureUrl && enclosureMime?.toLowerCase().startsWith("audio/")
        ? "podcast"
        : isYoutubeUrl(canonicalUrl)
          ? "video"
          : "article";

    const publishedAt = parseDate(item.date_published ?? item.date_modified, fallbackDate);

    return {
      guid,
      dedupeHash: computeDedupeHash(feedUrl, canonicalUrl, title),
      clusterKey: computeStoryClusterKey(canonicalUrl, title),
      canonicalUrl,
      title,
      author,
      summary,
      contentHtml: sanitized.html || null,
      contentText,
      mediaType,
      enclosureUrl,
      enclosureMime,
      durationSec,
      isShort: mediaType === "video" && isYoutubeShort(canonicalUrl, title),
      publishedAt,
      metadata: {},
    };
  });

  return {
    kind: hasPodcastAudio ? "podcast" : "json_feed",
    title: data.title?.trim() || feedUrl,
    siteUrl,
    description: data.description?.trim() ?? null,
    items,
  };
}

function extractAtomLink(linksRaw: unknown, baseUrl: string | null): string | null {
  const links = asArray(linksRaw);
  let fallback: string | null = null;

  for (const link of links) {
    if (typeof link === "string") {
      fallback = fallback ?? resolveUrl(link, baseUrl);
      continue;
    }
    if (link && typeof link === "object") {
      const obj = link as Record<string, unknown>;
      const href = textOf(obj["@_href"]);
      const rel = (textOf(obj["@_rel"]) ?? "alternate").toLowerCase();
      if (!href) {
        continue;
      }
      if (rel === "alternate") {
        return resolveUrl(href, baseUrl);
      }
      if (rel !== "self" && !fallback) {
        fallback = resolveUrl(href, baseUrl);
      }
    }
  }
  return fallback;
}

function parseAtomFeed(
  feedObj: Record<string, unknown>,
  feedUrl: string,
  fallbackDate: Date,
): ParsedFeed {
  const siteUrl = extractAtomLink(feedObj.link, feedUrl) ?? feedUrl;
  const title = textOf(feedObj.title) ?? feedUrl;
  const description = textOf(feedObj.subtitle);
  const ytChannelId = textOf(feedObj["yt:channelId"]);
  const isYoutubeFeed = Boolean(ytChannelId) || isYoutubeUrl(feedUrl) || isYoutubeUrl(siteUrl);

  const rawEntries = asArray(feedObj.entry);
  let hasPodcastAudio = false;

  const items: ParsedFeedItem[] = rawEntries
    .filter((entry): entry is Record<string, unknown> =>
      Boolean(entry && typeof entry === "object"),
    )
    .map((entry) => {
      const canonicalUrl = extractAtomLink(entry.link, siteUrl);
      const itemTitle = textOf(entry.title) ?? canonicalUrl ?? "Untitled";
      const guid = textOf(entry.id);

      let author: string | null = null;
      const authorRaw = entry.author;
      if (authorRaw && typeof authorRaw === "object") {
        const authors = asArray(authorRaw)
          .map((a) =>
            a && typeof a === "object" ? textOf((a as Record<string, unknown>).name) : textOf(a),
          )
          .filter((a): a is string => Boolean(a));
        author = authors.length > 0 ? authors.join(", ") : null;
      } else {
        author = textOf(authorRaw);
      }

      const contentRaw = textOf(entry.content);
      const summaryRaw =
        textOf(entry.summary) ??
        textOf(
          (entry["media:group"] as Record<string, unknown> | undefined)?.["media:description"],
        );
      const htmlSource = contentRaw ?? summaryRaw ?? "";
      const sanitized = htmlSource
        ? sanitizeHtml(htmlSource, canonicalUrl ?? siteUrl)
        : { html: "", text: "" };
      const summary = truncateSummary(summaryRaw ? extractPlainText(summaryRaw) : sanitized.text);

      // Check enclosure link
      let enclosureUrl: string | null = null;
      let enclosureMime: string | null = null;
      for (const link of asArray(entry.link)) {
        if (link && typeof link === "object") {
          const l = link as Record<string, unknown>;
          if ((textOf(l["@_rel"]) ?? "").toLowerCase() === "enclosure") {
            enclosureUrl = resolveUrl(textOf(l["@_href"]), siteUrl);
            enclosureMime = textOf(l["@_type"]);
            break;
          }
        }
      }

      const ytVideoId = textOf(entry["yt:videoId"]);
      const isVideo = isYoutubeFeed || Boolean(ytVideoId) || isYoutubeUrl(canonicalUrl);
      if (enclosureUrl && enclosureMime?.toLowerCase().startsWith("audio/")) {
        hasPodcastAudio = true;
      }

      const mediaType: MediaType = isVideo
        ? "video"
        : enclosureUrl && enclosureMime?.toLowerCase().startsWith("audio/")
          ? "podcast"
          : "article";

      const publishedAt = parseDate(textOf(entry.published) ?? textOf(entry.updated), fallbackDate);

      const metadata: Record<string, unknown> = {};
      if (ytChannelId) {
        metadata.youtube_channel_id = ytChannelId;
      }
      if (ytVideoId) {
        metadata.youtube_video_id = ytVideoId;
      }

      return {
        guid,
        dedupeHash: computeDedupeHash(feedUrl, canonicalUrl, itemTitle),
        clusterKey: computeStoryClusterKey(canonicalUrl, itemTitle),
        canonicalUrl,
        title: itemTitle,
        author,
        summary,
        contentHtml: sanitized.html || null,
        contentText: sanitized.text || null,
        mediaType,
        enclosureUrl,
        enclosureMime,
        durationSec: null,
        isShort: isVideo && isYoutubeShort(canonicalUrl, itemTitle),
        publishedAt,
        metadata,
      };
    });

  return {
    kind: isYoutubeFeed ? "youtube" : hasPodcastAudio ? "podcast" : "atom",
    title,
    siteUrl,
    description,
    items,
  };
}

function parseRssFeed(
  channel: Record<string, unknown>,
  feedUrl: string,
  fallbackDate: Date,
): ParsedFeed {
  const siteUrl = resolveUrl(textOf(channel.link), feedUrl) ?? feedUrl;
  const title = textOf(channel.title) ?? feedUrl;
  const description = textOf(channel.description);
  const rawItems = asArray(channel.item);
  let hasPodcastAudio = false;

  const items: ParsedFeedItem[] = rawItems
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => {
      const canonicalUrl = resolveUrl(textOf(item.link), siteUrl);
      const itemTitle = textOf(item.title) ?? canonicalUrl ?? "Untitled";
      const guid = textOf(item.guid);
      const author =
        textOf(item["dc:creator"]) ?? textOf(item.author) ?? textOf(item["itunes:author"]);

      const contentEncoded = textOf(item["content:encoded"]);
      const descriptionRaw = textOf(item.description) ?? textOf(item["itunes:summary"]);
      const htmlSource = contentEncoded ?? descriptionRaw ?? "";
      const sanitized = htmlSource
        ? sanitizeHtml(htmlSource, canonicalUrl ?? siteUrl)
        : { html: "", text: "" };
      const summary = truncateSummary(
        descriptionRaw ? extractPlainText(descriptionRaw) : sanitized.text,
      );

      let enclosureUrl: string | null = null;
      let enclosureMime: string | null = null;
      const rawEnclosure = asArray(item.enclosure)[0];
      if (rawEnclosure && typeof rawEnclosure === "object") {
        const enc = rawEnclosure as Record<string, unknown>;
        enclosureUrl = resolveUrl(textOf(enc["@_url"]), siteUrl);
        enclosureMime = textOf(enc["@_type"]);
      }

      const durationSec = parseDurationSeconds(textOf(item["itunes:duration"]));
      const isPodcastItem = Boolean(
        enclosureUrl && enclosureMime?.toLowerCase().startsWith("audio/"),
      );
      if (isPodcastItem) {
        hasPodcastAudio = true;
      }

      const mediaType: MediaType = isPodcastItem
        ? "podcast"
        : isYoutubeUrl(canonicalUrl)
          ? "video"
          : "article";

      const publishedAt = parseDate(textOf(item.pubDate) ?? textOf(item["dc:date"]), fallbackDate);

      return {
        guid,
        dedupeHash: computeDedupeHash(feedUrl, canonicalUrl, itemTitle),
        clusterKey: computeStoryClusterKey(canonicalUrl, itemTitle),
        canonicalUrl,
        title: itemTitle,
        author,
        summary,
        contentHtml: sanitized.html || null,
        contentText: sanitized.text || null,
        mediaType,
        enclosureUrl,
        enclosureMime,
        durationSec,
        isShort: mediaType === "video" && isYoutubeShort(canonicalUrl, itemTitle),
        publishedAt,
        metadata: {},
      };
    });

  return {
    kind: hasPodcastAudio ? "podcast" : "rss",
    title,
    siteUrl,
    description,
    items,
  };
}

export function parseFeedDocument(
  rawBody: string | Buffer,
  feedUrl: string,
  options: { now?: Date } = {},
): ParsedFeed {
  const text = (typeof rawBody === "string" ? rawBody : rawBody.toString("utf8")).trim();
  const fallbackDate = options.now ?? new Date();

  if (!text) {
    throw new Error("Feed payload is empty.");
  }

  // Detect JSON Feed 1.0 / 1.1
  if (text.startsWith("{")) {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (typeof parsed.version === "string" && parsed.version.includes("jsonfeed.org")) {
      return parseJsonFeed(text, feedUrl, fallbackDate);
    }
    throw new Error("Unsupported JSON document: missing JSON Feed version.");
  }

  const doc = xmlParser.parse(text) as Record<string, unknown>;

  // RSS 2.0
  if (doc.rss && typeof doc.rss === "object") {
    const rss = doc.rss as Record<string, unknown>;
    if (rss.channel && typeof rss.channel === "object") {
      return parseRssFeed(rss.channel as Record<string, unknown>, feedUrl, fallbackDate);
    }
  }

  // RSS 1.0 / RDF
  if (doc["rdf:RDF"] && typeof doc["rdf:RDF"] === "object") {
    const rdf = doc["rdf:RDF"] as Record<string, unknown>;
    const channel = (rdf.channel ?? {}) as Record<string, unknown>;
    return parseRssFeed({ ...channel, item: rdf.item }, feedUrl, fallbackDate);
  }

  // Atom 1.0 (including YouTube Atom feeds)
  if (doc.feed && typeof doc.feed === "object") {
    return parseAtomFeed(doc.feed as Record<string, unknown>, feedUrl, fallbackDate);
  }

  throw new Error("Unrecognized feed format: expected RSS, Atom, or JSON Feed.");
}
