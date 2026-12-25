import { lookup as dnsLookup } from "node:dns/promises";
import * as http from "node:http";
import * as https from "node:https";
import { isIP } from "node:net";
import { Transform } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

export const MAX_FEED_BYTES = 5 * 1024 * 1024; // 5 MB XML / JSON / OPML
export const MAX_HTML_BYTES = 10 * 1024 * 1024; // 10 MB HTML
export const DEFAULT_TIMEOUT_MS = 10_000; // 10s strict timeout
export const DEFAULT_MAX_REDIRECTS = 3; // Max 3 redirect hops
export const DEFAULT_USER_AGENT = "ReaderBot/0.1 (+https://github.com/spandalai26/reader-app)";

export type SsrfErrorCode =
  | "INVALID_URL"
  | "DISALLOWED_PROTOCOL"
  | "DNS_RESOLUTION_FAILED"
  | "BLOCKED_IP"
  | "TOO_MANY_REDIRECTS"
  | "MISSING_REDIRECT_LOCATION"
  | "TIMEOUT"
  | "PAYLOAD_TOO_LARGE"
  | "NETWORK_ERROR";

export class SsrfError extends Error {
  readonly code: SsrfErrorCode;

  constructor(code: SsrfErrorCode, message: string) {
    super(message);
    this.name = "SsrfError";
    this.code = code;
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type DnsResolver = (hostname: string) => Promise<ResolvedAddress[]>;

export interface TransportRequest {
  url: URL;
  resolvedAddress: ResolvedAddress;
  headers: Record<string, string>;
  timeoutMs: number;
  maxBytes: number;
  signal: AbortSignal;
}

export interface TransportResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export type HttpTransport = (request: TransportRequest) => Promise<TransportResponse>;

export interface SsrfFetchOptions {
  etag?: string | null;
  lastModified?: string | null;
  accept?: string;
  userAgent?: string;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
  headers?: Record<string, string>;
}

export interface SsrfFetchResult {
  status: number;
  finalUrl: string;
  headers: Record<string, string>;
  body: Buffer;
  notModified: boolean;
  etag: string | null;
  lastModified: string | null;
  contentType: string | null;
}

export interface SsrfHttpClient {
  fetch(url: string, options?: SsrfFetchOptions): Promise<SsrfFetchResult>;
}

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const octet = Number(part);
    if (octet < 0 || octet > 255) {
      return null;
    }
    result = result * 256 + octet;
  }
  return result >>> 0;
}

const BLOCKED_IPV4_CIDRS: Array<{ network: number; mask: number }> = [
  ["0.0.0.0", 8], // Current network
  ["10.0.0.0", 8], // Private RFC 1918
  ["100.64.0.0", 10], // Shared / CGNAT RFC 6598
  ["127.0.0.0", 8], // Loopback
  ["169.254.0.0", 16], // Link-local & cloud metadata
  ["172.16.0.0", 12], // Private RFC 1918
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.168.0.0", 16], // Private RFC 1918
  ["198.18.0.0", 15], // Benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // Multicast
  ["240.0.0.0", 4], // Reserved & broadcast
].map(([addr, prefix]) => {
  const parsed = parseIpv4ToUint32(addr as string);
  if (parsed === null) {
    throw new Error(`Invalid CIDR ${addr}`);
  }
  const bits = prefix as number;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return { network: (parsed & mask) >>> 0, mask };
});

function isBlockedIpv4(ip: string): boolean {
  const value = parseIpv4ToUint32(ip);
  if (value === null) {
    return true;
  }
  for (const cidr of BLOCKED_IPV4_CIDRS) {
    if ((value & cidr.mask) >>> 0 === cidr.network) {
      return true;
    }
  }
  return false;
}

function expandIpv6ToWords(rawIp: string): number[] | null {
  const ip = rawIp.toLowerCase().split("%")[0] ?? "";
  if (ip.length === 0) {
    return null;
  }

  let normalized = ip;
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.includes(".")) {
    const ipv4Tail = normalized.slice(lastColon + 1);
    const ipv4 = parseIpv4ToUint32(ipv4Tail);
    if (ipv4 === null) {
      return null;
    }
    const hi = (ipv4 >>> 16).toString(16);
    const lo = (ipv4 & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) {
    return null;
  }

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(":").filter(Boolean) : [];

  if (halves.length === 1 && left.length !== 8) {
    return null;
  }

  const missing = 8 - (left.length + right.length);
  if (missing < 0) {
    return null;
  }

  const parts = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (parts.length !== 8) {
    return null;
  }

  const words: number[] = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) {
      return null;
    }
    words.push(Number.parseInt(part, 16));
  }
  return words;
}

function wordsToIpv4(hi: number, lo: number): string {
  return `${(hi >>> 8) & 0xff}.${hi & 0xff}.${(lo >>> 8) & 0xff}.${lo & 0xff}`;
}

function isBlockedIpv6(ip: string): boolean {
  const words = expandIpv6ToWords(ip);
  if (!words) {
    return true;
  }

  const [w0 = 0, w1 = 0, w2 = 0, w3 = 0, w4 = 0, w5 = 0, w6 = 0, w7 = 0] = words;

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    if (w6 === 0 && (w7 === 0 || w7 === 1)) {
      return true;
    }
    // IPv4-compatible (::a.b.c.d)
    if (isBlockedIpv4(wordsToIpv4(w6, w7))) {
      return true;
    }
  }

  // IPv4-mapped (::ffff:0:0/96)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
    return isBlockedIpv4(wordsToIpv4(w6, w7));
  }

  // NAT64 well-known prefix (64:ff9b::/96) and local-use (64:ff9b:1::/48)
  if (w0 === 0x0064 && w1 === 0xff9b) {
    if (w2 === 0x0001) {
      return true;
    }
    if (w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
      return isBlockedIpv4(wordsToIpv4(w6, w7));
    }
  }

  // 6to4 (2002::/16) — inspect embedded IPv4 in w1:w2
  if (w0 === 0x2002) {
    return isBlockedIpv4(wordsToIpv4(w1, w2));
  }

  // Teredo (2001:0000::/32)
  if (w0 === 0x2001 && w1 === 0x0000) {
    return true;
  }

  // Discard prefix (100::/64)
  if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) {
    return true;
  }

  // Documentation (2001:db8::/32) & Benchmarking (2001:2::/48)
  if (w0 === 0x2001 && (w1 === 0x0db8 || (w1 === 0x0002 && w2 === 0))) {
    return true;
  }

  // Unique local addresses (fc00::/7)
  if ((w0 & 0xfe00) === 0xfc00) {
    return true;
  }

  // Link-local (fe80::/10) and deprecated site-local (fec0::/10)
  if ((w0 & 0xffc0) === 0xfe80 || (w0 & 0xffc0) === 0xfec0) {
    return true;
  }

  // Multicast (ff00::/8)
  if ((w0 & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

export function isBlockedIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, "");
  const ipVersion = isIP(cleaned);
  if (ipVersion === 4) {
    return isBlockedIpv4(cleaned);
  }
  if (ipVersion === 6) {
    return isBlockedIpv6(cleaned);
  }
  // Handle zone-scoped IPv6 like fe80::1%eth0
  if (cleaned.includes("%")) {
    const base = cleaned.split("%")[0] ?? "";
    if (isIP(base) === 6) {
      return isBlockedIpv6(base);
    }
  }
  return true;
}

export function parseAndValidateUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfError("INVALID_URL", `Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SsrfError(
      "DISALLOWED_PROTOCOL",
      `Protocol "${parsed.protocol}" is not permitted; only http and https are allowed.`,
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsrfError("INVALID_URL", "URLs containing embedded credentials are not permitted.");
  }

  if (!parsed.hostname) {
    throw new SsrfError("INVALID_URL", "URL must specify a hostname.");
  }

  return parsed;
}

export async function resolveAndValidateHost(
  url: URL,
  resolver: DnsResolver,
): Promise<ResolvedAddress> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");

  if (hostname.toLowerCase() === "localhost" || hostname.toLowerCase().endsWith(".localhost")) {
    throw new SsrfError("BLOCKED_IP", `Blocked localhost target: ${hostname}`);
  }

  const literalFamily = isIP(hostname);
  if (literalFamily === 4 || literalFamily === 6) {
    if (isBlockedIp(hostname)) {
      throw new SsrfError("BLOCKED_IP", `Blocked private or reserved IP address: ${hostname}`);
    }
    return { address: hostname, family: literalFamily };
  }

  let addresses: ResolvedAddress[];
  try {
    addresses = await resolver(hostname);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new SsrfError(
      "DNS_RESOLUTION_FAILED",
      `DNS resolution failed for ${hostname}: ${message}`,
    );
  }

  if (!addresses || addresses.length === 0) {
    throw new SsrfError("DNS_RESOLUTION_FAILED", `DNS returned no records for ${hostname}`);
  }

  for (const entry of addresses) {
    if (isBlockedIp(entry.address)) {
      throw new SsrfError(
        "BLOCKED_IP",
        `Hostname ${hostname} resolved to blocked IP address ${entry.address}`,
      );
    }
  }

  const primary = addresses[0];
  if (!primary) {
    throw new SsrfError("DNS_RESOLUTION_FAILED", `DNS returned no records for ${hostname}`);
  }
  return primary;
}

export async function defaultDnsResolver(hostname: string): Promise<ResolvedAddress[]> {
  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  return records
    .filter((record): record is { address: string; family: 4 | 6 } => {
      return record.family === 4 || record.family === 6;
    })
    .map((record) => ({ address: record.address, family: record.family }));
}

function normalizeHeaders(raw: http.IncomingHttpHeaders): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) {
      continue;
    }
    normalized[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  return normalized;
}

function createByteLimitTransform(maxBytes: number): Transform {
  let received = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.byteLength;
      if (received > maxBytes) {
        callback(
          new SsrfError(
            "PAYLOAD_TOO_LARGE",
            `Response exceeded maximum allowed payload size of ${maxBytes} bytes.`,
          ),
        );
        return;
      }
      callback(null, chunk);
    },
  });
}

export function createNodePinnedTransport(): HttpTransport {
  return (request: TransportRequest): Promise<TransportResponse> => {
    return new Promise((resolve, reject) => {
      const isHttps = request.url.protocol === "https:";
      const transportModule = isHttps ? https : http;
      const defaultPort = isHttps ? 443 : 80;
      const port = request.url.port ? Number(request.url.port) : defaultPort;

      let settled = false;
      const fail = (err: Error) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };
      const succeed = (res: TransportResponse) => {
        if (!settled) {
          settled = true;
          resolve(res);
        }
      };

      const pinnedLookup: http.ClientRequestArgs["lookup"] = (_hostname, options, callback) => {
        if (typeof options === "object" && options !== null && "all" in options && options.all) {
          callback(null, [
            {
              address: request.resolvedAddress.address,
              family: request.resolvedAddress.family,
            },
          ]);
          return;
        }
        callback(null, request.resolvedAddress.address, request.resolvedAddress.family);
      };

      const reqOptions: https.RequestOptions = {
        protocol: request.url.protocol,
        hostname: request.url.hostname.replace(/^\[|\]$/g, ""),
        port,
        path: `${request.url.pathname}${request.url.search}`,
        method: "GET",
        headers: request.headers,
        lookup: pinnedLookup,
        signal: request.signal,
        ...(isHttps ? { servername: request.url.hostname.replace(/^\[|\]$/g, "") } : {}),
      };

      const req = transportModule.request(reqOptions, (res) => {
        const headers = normalizeHeaders(res.headers);
        const status = res.statusCode ?? 0;

        const declaredLength = headers["content-length"];
        if (declaredLength !== undefined) {
          const parsedLength = Number(declaredLength);
          if (Number.isFinite(parsedLength) && parsedLength > request.maxBytes) {
            res.destroy();
            fail(
              new SsrfError(
                "PAYLOAD_TOO_LARGE",
                `Declared Content-Length ${parsedLength} exceeds limit of ${request.maxBytes} bytes.`,
              ),
            );
            return;
          }
        }

        const rawLimiter = createByteLimitTransform(request.maxBytes);
        const contentEncoding = (headers["content-encoding"] ?? "").toLowerCase().trim();
        const streams: NodeJS.ReadWriteStream[] = [rawLimiter];

        if (contentEncoding === "gzip" || contentEncoding === "x-gzip") {
          streams.push(createGunzip(), createByteLimitTransform(request.maxBytes));
        } else if (contentEncoding === "deflate") {
          streams.push(createInflate(), createByteLimitTransform(request.maxBytes));
        } else if (contentEncoding === "br") {
          streams.push(createBrotliDecompress(), createByteLimitTransform(request.maxBytes));
        }

        const chunks: Buffer[] = [];
        let current: NodeJS.ReadableStream = res;

        const onStreamError = (err: Error) => {
          res.destroy();
          if (err instanceof SsrfError) {
            fail(err);
          } else if (request.signal.aborted) {
            fail(new SsrfError("TIMEOUT", `Request timed out after ${request.timeoutMs}ms.`));
          } else {
            fail(new SsrfError("NETWORK_ERROR", `Failed reading response: ${err.message}`));
          }
        };

        res.on("error", onStreamError);
        for (const stream of streams) {
          stream.on("error", onStreamError);
          current = current.pipe(stream);
        }

        current.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
        });

        current.on("end", () => {
          succeed({
            status,
            headers,
            body: Buffer.concat(chunks),
          });
        });
      });

      req.on("error", (err: Error) => {
        if (request.signal.aborted) {
          fail(new SsrfError("TIMEOUT", `Request timed out after ${request.timeoutMs}ms.`));
          return;
        }
        fail(new SsrfError("NETWORK_ERROR", `HTTP request failed: ${err.message}`));
      });

      req.end();
    });
  };
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface CreateSsrfClientOptions {
  resolver?: DnsResolver;
  transport?: HttpTransport;
}

export function createSsrfHttpClient(options: CreateSsrfClientOptions = {}): SsrfHttpClient {
  const resolver = options.resolver ?? defaultDnsResolver;
  const transport = options.transport ?? createNodePinnedTransport();

  return {
    async fetch(rawUrl: string, fetchOptions: SsrfFetchOptions = {}): Promise<SsrfFetchResult> {
      const timeoutMs = fetchOptions.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const maxRedirects = fetchOptions.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
      const maxBytes = fetchOptions.maxBytes ?? MAX_FEED_BYTES;

      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort(new SsrfError("TIMEOUT", `Request timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      try {
        let currentUrl = parseAndValidateUrl(rawUrl);

        for (let hop = 0; hop <= maxRedirects; hop += 1) {
          if (controller.signal.aborted) {
            throw new SsrfError("TIMEOUT", `Request timed out after ${timeoutMs}ms.`);
          }

          const resolvedAddress = await resolveAndValidateHost(currentUrl, resolver);

          const headers: Record<string, string> = {
            "user-agent": fetchOptions.userAgent ?? DEFAULT_USER_AGENT,
            accept:
              fetchOptions.accept ??
              "application/rss+xml, application/atom+xml, application/feed+json, application/xml, text/xml;q=0.9, */*;q=0.5",
            "accept-encoding": "gzip, deflate, br",
            ...(fetchOptions.headers ?? {}),
          };

          if (hop === 0) {
            if (fetchOptions.etag) {
              headers["if-none-match"] = fetchOptions.etag;
            }
            if (fetchOptions.lastModified) {
              headers["if-modified-since"] = fetchOptions.lastModified;
            }
          }

          const response = await transport({
            url: currentUrl,
            resolvedAddress,
            headers,
            timeoutMs,
            maxBytes,
            signal: controller.signal,
          });

          if (response.body.byteLength > maxBytes) {
            throw new SsrfError(
              "PAYLOAD_TOO_LARGE",
              `Response body (${response.body.byteLength} bytes) exceeds limit of ${maxBytes} bytes.`,
            );
          }

          if (REDIRECT_STATUSES.has(response.status)) {
            if (hop >= maxRedirects) {
              throw new SsrfError(
                "TOO_MANY_REDIRECTS",
                `Exceeded maximum redirect hops (${maxRedirects}).`,
              );
            }
            const location = response.headers.location;
            if (!location) {
              throw new SsrfError(
                "MISSING_REDIRECT_LOCATION",
                `Received redirect status ${response.status} without Location header.`,
              );
            }
            let nextRaw: string;
            try {
              nextRaw = new URL(location, currentUrl).toString();
            } catch {
              throw new SsrfError("INVALID_URL", `Invalid redirect target: ${location}`);
            }
            currentUrl = parseAndValidateUrl(nextRaw);
            continue;
          }

          const normalizedHeaders: Record<string, string> = {};
          for (const [key, value] of Object.entries(response.headers)) {
            normalizedHeaders[key.toLowerCase()] = value;
          }

          return {
            status: response.status,
            finalUrl: currentUrl.toString(),
            headers: normalizedHeaders,
            body: response.body,
            notModified: response.status === 304,
            etag: normalizedHeaders.etag ?? null,
            lastModified: normalizedHeaders["last-modified"] ?? null,
            contentType: normalizedHeaders["content-type"] ?? null,
          };
        }

        throw new SsrfError(
          "TOO_MANY_REDIRECTS",
          `Exceeded maximum redirect hops (${maxRedirects}).`,
        );
      } catch (err) {
        if (err instanceof SsrfError) {
          throw err;
        }
        if (controller.signal.aborted) {
          throw new SsrfError("TIMEOUT", `Request timed out after ${timeoutMs}ms.`);
        }
        const message = err instanceof Error ? err.message : String(err);
        throw new SsrfError("NETWORK_ERROR", message);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
