import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sitemap = readFileSync(join(root, "sitemap.xml"), "utf8");
const urls = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1]);
const fileFor = pathname => join(root, pathname.endsWith("/") ? `${pathname}index.html` : pathname);
const guidePaths = ["/guides/", "/guides/receive-email-nodejs/", "/guides/reply-to-email-object/"];

for (const url of urls) {
  const pathname = new URL(url).pathname;
  const html = readFileSync(fileFor(pathname), "utf8");
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size, `${pathname}: duplicate element IDs`);
  // Check all public page assets, downloads, relative links, and fragment targets.
  for (const match of html.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
    const target = new URL(match[1].replaceAll("&amp;", "&"), url);
    if (target.origin !== "https://linje.systems") continue;
    const filename = fileFor(decodeURIComponent(target.pathname));
    assert.ok(existsSync(filename), `${pathname}: missing ${match[1]}`);
    if (target.hash) {
      const linkedHtml = readFileSync(filename, "utf8");
      assert.ok(linkedHtml.includes(`id="${decodeURIComponent(target.hash.slice(1))}"`), `${pathname}: missing anchor ${match[1]}`);
    }
  }
}

for (const pathname of guidePaths) {
  const url = `https://linje.systems${pathname}`;
  assert.ok(urls.includes(url), `${pathname} missing from sitemap`);
  const html = readFileSync(fileFor(pathname), "utf8");
  assert.equal((html.match(/<h1>/g) || []).length, 1);
  assert.ok(html.includes(`<link rel="canonical" href="${url}"`));
  assert.match(html, /<meta name="description" content="[^"]+"/);
  const data = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(data.url, url);
  assert.equal(data["@type"], pathname === "/guides/" ? "CollectionPage" : "TechArticle");
  assert.match(html, /data-surface="guides/);
}

const source = readFileSync(join(root, "examples/inbound-replies/server.mjs"), "utf8");
const escape = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#x27;");
for (const [pathname, start, end] of [
  [guidePaths[1], "export function verifySignature", "export function openStore"],
  [guidePaths[2], "export function saveEvent", "export function makeReceiver"]
]) {
  const excerpt = source.slice(source.indexOf(start), source.indexOf(end)).trim();
  assert.ok(readFileSync(fileFor(pathname), "utf8").includes(escape(excerpt)), `${pathname}: stale source excerpt`);
}

console.log(`Checked links/assets/anchors on ${urls.length} public pages, guide metadata, and executable source excerpts.`);
