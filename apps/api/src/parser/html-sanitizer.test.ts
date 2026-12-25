import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sanitizeHtml } from "./html-sanitizer.ts";

describe("Strict HTML sanitizer (SEC-02)", () => {
  it("strips scripts, forms, event handlers, javascript URIs, tracking pixels, and untrusted iframes", () => {
    const dirty = `
      <div onclick="alert(1)" style="width:9999px">
        <p>Safe <a href="javascript:alert(2)">Bad Link</a> and <a href="/posts/ok">Good Link</a></p>
        <script>window.__xss = 1</script>
        <style>body { background: red !important; }</style>
        <form action="https://evil.test"><input type="password" /></form>
        <img src="https://tracker.test/pixel.gif" width="1" height="1" />
        <img src="https://cdn.example.com/hero.jpg" alt="Hero" onerror="alert(3)" />
        <iframe src="https://evil.example/frame"></iframe>
        <iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>
      </div>
    `;

    const result = sanitizeHtml(dirty, "https://example.com/");

    assert.equal(result.html.includes("<script"), false);
    assert.equal(result.html.includes("__xss"), false);
    assert.equal(result.html.includes("<style"), false);
    assert.equal(result.html.includes("<form"), false);
    assert.equal(result.html.includes("<input"), false);
    assert.equal(result.html.includes("onclick"), false);
    assert.equal(result.html.includes("onerror"), false);
    assert.equal(result.html.includes("style="), false);
    assert.equal(result.html.includes("javascript:"), false);
    assert.equal(result.html.includes("pixel.gif"), false);
    assert.equal(result.html.includes("evil.example"), false);

    assert.ok(result.html.includes('href="https://example.com/posts/ok"'));
    assert.ok(result.html.includes('rel="noopener noreferrer"'));
    assert.ok(result.html.includes('src="https://cdn.example.com/hero.jpg"'));
    assert.ok(result.html.includes('src="https://www.youtube.com/embed/dQw4w9WgXcQ"'));
    assert.ok(result.text.includes("Good Link"));
  });
});
