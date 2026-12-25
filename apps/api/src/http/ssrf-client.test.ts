import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type DnsResolver,
  type HttpTransport,
  MAX_FEED_BYTES,
  SsrfError,
  createSsrfHttpClient,
  isBlockedIp,
} from "./ssrf-client.ts";

describe("SSRF-safe HTTP client (SEC-01)", () => {
  it("blocks private, loopback, link-local, metadata, multicast, and mapped IPv6 ranges", () => {
    const blocked = [
      "0.0.0.0",
      "10.0.0.1",
      "10.255.255.254",
      "100.64.0.1",
      "127.0.0.1",
      "127.255.255.254",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.254",
      "192.0.2.1",
      "192.168.1.1",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.5",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "fe80::1%eth0",
      "ff02::1",
      "64:ff9b::127.0.0.1",
      "2002:7f00:0001::1",
      "2001:db8::1",
    ];
    for (const ip of blocked) {
      assert.equal(isBlockedIp(ip), true, `Expected IP ${ip} to be blocked`);
    }

    const allowed = [
      "1.1.1.1",
      "8.8.8.8",
      "93.184.216.34",
      "172.15.255.255",
      "172.32.0.1",
      "192.167.1.1",
      "2606:2800:220:1:248:1893:25c8:1946",
    ];
    for (const ip of allowed) {
      assert.equal(isBlockedIp(ip), false, `Expected public IP ${ip} to be allowed`);
    }
  });

  it("rejects non-HTTP(S) protocols, embedded credentials, localhost, and blocked literal IPs", async () => {
    const transport: HttpTransport = async () => {
      throw new Error("Transport should never be called for blocked URLs");
    };
    const resolver: DnsResolver = async () => [{ address: "93.184.216.34", family: 4 }];
    const client = createSsrfHttpClient({ resolver, transport });

    await assert.rejects(
      () => client.fetch("file:///etc/passwd"),
      (err: unknown) => err instanceof SsrfError && err.code === "DISALLOWED_PROTOCOL",
    );
    await assert.rejects(
      () => client.fetch("ftp://example.com/feed.xml"),
      (err: unknown) => err instanceof SsrfError && err.code === "DISALLOWED_PROTOCOL",
    );
    await assert.rejects(
      () => client.fetch("https://user:pass@example.com/feed.xml"),
      (err: unknown) => err instanceof SsrfError && err.code === "INVALID_URL",
    );
    await assert.rejects(
      () => client.fetch("http://localhost:3000/secret"),
      (err: unknown) => err instanceof SsrfError && err.code === "BLOCKED_IP",
    );
    await assert.rejects(
      () => client.fetch("http://127.0.0.1/admin"),
      (err: unknown) => err instanceof SsrfError && err.code === "BLOCKED_IP",
    );
    await assert.rejects(
      () => client.fetch("http://169.254.169.254/latest/meta-data/"),
      (err: unknown) => err instanceof SsrfError && err.code === "BLOCKED_IP",
    );
    await assert.rejects(
      () => client.fetch("http://[::1]/admin"),
      (err: unknown) => err instanceof SsrfError && err.code === "BLOCKED_IP",
    );
  });

  it("blocks hostnames whose DNS resolves to any private/internal IP (including dual-homed)", async () => {
    const resolver: DnsResolver = async (hostname) => {
      if (hostname === "rebind.example") {
        return [
          { address: "93.184.216.34", family: 4 },
          { address: "169.254.169.254", family: 4 },
        ];
      }
      return [{ address: "10.0.0.42", family: 4 }];
    };
    const transport: HttpTransport = async () => {
      throw new Error("Transport must not be reached");
    };
    const client = createSsrfHttpClient({ resolver, transport });

    await assert.rejects(
      () => client.fetch("https://rebind.example/feed.xml"),
      (err: unknown) => err instanceof SsrfError && err.code === "BLOCKED_IP",
    );
    await assert.rejects(
      () => client.fetch("https://internal.corp/feed.xml"),
      (err: unknown) => err instanceof SsrfError && err.code === "BLOCKED_IP",
    );
  });

  it("re-validates DNS on every redirect hop and enforces the 3-hop redirect cap", async () => {
    const dnsCalls: string[] = [];
    const resolver: DnsResolver = async (hostname) => {
      dnsCalls.push(hostname);
      if (hostname === "internal.evil") {
        return [{ address: "127.0.0.1", family: 4 }];
      }
      return [{ address: "93.184.216.34", family: 4 }];
    };

    // Redirect into internal host is blocked before contacting target
    const redirectToInternal: HttpTransport = async (req) => {
      if (req.url.hostname === "public.example") {
        return {
          status: 302,
          headers: { location: "http://internal.evil/secret" },
          body: Buffer.alloc(0),
        };
      }
      throw new Error("Should not reach internal.evil");
    };
    const client1 = createSsrfHttpClient({ resolver, transport: redirectToInternal });
    await assert.rejects(
      () => client1.fetch("https://public.example/feed"),
      (err: unknown) => err instanceof SsrfError && err.code === "BLOCKED_IP",
    );
    assert.deepEqual(dnsCalls, ["public.example", "internal.evil"]);

    // 3 valid redirects succeed; 4th fails with TOO_MANY_REDIRECTS
    const hopTransport: HttpTransport = async (req) => {
      const hop = Number(req.url.pathname.slice(1) || "0");
      if (hop < 3) {
        return {
          status: 301,
          headers: { location: `https://public.example/${hop + 1}` },
          body: Buffer.alloc(0),
        };
      }
      return {
        status: 200,
        headers: { "content-type": "application/xml", etag: '"v3"' },
        body: Buffer.from("<rss/>"),
      };
    };
    const client2 = createSsrfHttpClient({ resolver, transport: hopTransport });
    const okRes = await client2.fetch("https://public.example/0");
    assert.equal(okRes.status, 200);
    assert.equal(okRes.finalUrl, "https://public.example/3");
    assert.equal(okRes.etag, '"v3"');

    const tooManyTransport: HttpTransport = async (req) => {
      const hop = Number(req.url.pathname.slice(1) || "0");
      return {
        status: 302,
        headers: { location: `https://public.example/${hop + 1}` },
        body: Buffer.alloc(0),
      };
    };
    const client3 = createSsrfHttpClient({ resolver, transport: tooManyTransport });
    await assert.rejects(
      () => client3.fetch("https://public.example/0"),
      (err: unknown) => err instanceof SsrfError && err.code === "TOO_MANY_REDIRECTS",
    );
  });

  it("sends conditional HTTP headers, handles 304, enforces max payload size, and enforces timeout", async () => {
    const resolver: DnsResolver = async () => [{ address: "93.184.216.34", family: 4 }];
    let capturedHeaders: Record<string, string> = {};

    const conditionalTransport: HttpTransport = async (req) => {
      capturedHeaders = req.headers;
      return {
        status: 304,
        headers: { etag: '"abc-123"', "last-modified": "Mon, 14 Dec 2026 12:00:00 GMT" },
        body: Buffer.alloc(0),
      };
    };
    const client = createSsrfHttpClient({ resolver, transport: conditionalTransport });
    const res304 = await client.fetch("https://example.com/feed.xml", {
      etag: '"abc-123"',
      lastModified: "Mon, 14 Dec 2026 12:00:00 GMT",
    });
    assert.equal(res304.notModified, true);
    assert.equal(res304.status, 304);
    assert.equal(capturedHeaders["if-none-match"], '"abc-123"');
    assert.equal(capturedHeaders["if-modified-since"], "Mon, 14 Dec 2026 12:00:00 GMT");

    // Payload size limit check
    const hugeTransport: HttpTransport = async () => ({
      status: 200,
      headers: { "content-type": "application/xml" },
      body: Buffer.alloc(MAX_FEED_BYTES + 1, 65),
    });
    const hugeClient = createSsrfHttpClient({ resolver, transport: hugeTransport });
    await assert.rejects(
      () => hugeClient.fetch("https://example.com/huge.xml"),
      (err: unknown) => err instanceof SsrfError && err.code === "PAYLOAD_TOO_LARGE",
    );

    // Timeout check
    const slowTransport: HttpTransport = async (req) => {
      return new Promise((_resolve, reject) => {
        req.signal.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      });
    };
    const slowClient = createSsrfHttpClient({ resolver, transport: slowTransport });
    await assert.rejects(
      () => slowClient.fetch("https://example.com/slow.xml", { timeoutMs: 30 }),
      (err: unknown) => err instanceof SsrfError && err.code === "TIMEOUT",
    );
  });
});
