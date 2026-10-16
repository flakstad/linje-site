import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore, makeReceiver, MAX_BODY_BYTES } from "./server.mjs";
import { downloadAttachment } from "./download.mjs";

const secret = "test-only-webhook-secret";
const fixture = (overrides = {}) => ({
  schema: "linje.inbound-email.v1", "event-id": randomUUID(), "inbound-id": randomUUID(),
  "inbox-id": "test-inbox", email: { subject: "Re: Order" }, content: { text: "A reply" },
  route: { id: "route_example", metadata: { "order-id": "order_82921" } },
  attachments: [{ id: "a".repeat(64), filename: "../../untrusted.txt" }], ...overrides
});

async function receiver(t, { filename = ":memory:", failFirst = false } = {}) {
  const db = openStore(filename);
  const server = makeReceiver({ secret, inboxId: "test-inbox", db, failFirst });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  return { db, url: `http://127.0.0.1:${server.address().port}/linje/inbound` };
}

function post(url, body, { timestamp = String(Date.now()), signature, signedBody = body } = {}) {
  const hex = signature ?? createHmac("sha256", secret).update(`${timestamp}.`).update(signedBody).digest("hex");
  return fetch(url, { method: "POST", body, headers: {
    "content-type": "application/json", "x-linje-timestamp": timestamp, "x-linje-signature": `sha256=${hex}`
  } });
}

test("503 before commit, successful retry, and repeated delivery produce one pending reply", async t => {
  const { db, url } = await receiver(t, { failFirst: true });
  const event = fixture();
  const body = JSON.stringify(event);
  assert.equal((await post(url, body)).status, 503);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM inbound_events").get().n, 0);
  assert.equal(await (await post(url, body)).text(), "stored");
  // A later attempt may have new signed download URLs. Dedupe by inbound ID, not body hash.
  const retry = JSON.stringify({ ...event, attachments: [{ ...event.attachments[0], download: { url: "https://example.net/refreshed" } }] });
  assert.equal(await (await post(url, retry)).text(), "duplicate");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM inbound_events").get().n, 1);
  const reply = db.prepare("SELECT order_id, text, status FROM order_replies").get();
  assert.deepEqual({ ...reply }, { order_id: "order_82921", text: "A reply", status: "pending_review" });
});

test("dedupe survives reopening the database", async t => {
  const directory = await mkdtemp(join(tmpdir(), "linje-example-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, "events.sqlite");
  const { saveEvent } = await import("./server.mjs");
  const event = fixture();
  const db = openStore(filename);
  assert.equal(saveEvent(db, event), "stored");
  db.close();
  const reopened = openStore(filename);
  assert.equal(saveEvent(reopened, event), "duplicate");
  assert.equal(reopened.prepare("SELECT COUNT(*) AS n FROM order_replies").get().n, 1);
  reopened.close();
});

test("raw body changes, bad signatures, and timestamps outside either side of the window are rejected", async t => {
  const { db, url } = await receiver(t);
  const event = fixture();
  const body = JSON.stringify(event);
  const cases = [
    { body: JSON.stringify(event, null, 2), options: { signedBody: body } },
    { body, options: { signature: "bad" } },
    { body, options: { signature: "0".repeat(64) } },
    { body, options: { timestamp: String(Date.now() - 6 * 60_000) } },
    { body, options: { timestamp: String(Date.now() + 6 * 60_000) } },
    { body, options: { timestamp: "not-a-timestamp" } }
  ];
  for (const c of cases) assert.equal((await post(url, c.body, c.options)).status, 401);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM inbound_events").get().n, 0);
});

test("signed invalid JSON and wrong inbox or envelope are rejected before storage", async t => {
  const { db, url } = await receiver(t);
  for (const body of ["{broken", "null", JSON.stringify(fixture({ "inbox-id": "other" })),
    JSON.stringify(fixture({ schema: "unexpected.v2" })), JSON.stringify(fixture({ "event-id": "" }))]) {
    assert.equal((await post(url, body)).status, 400);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM inbound_events").get().n, 0);
});

test("unknown objects and ordinary unrouted emails are retained without creating orders or replies", async t => {
  const { db, url } = await receiver(t);
  const unknown = fixture({ route: { metadata: { "order-id": "order_unknown" } } });
  for (const event of [unknown, fixture({ route: undefined })]) {
    assert.equal((await post(url, JSON.stringify(event))).status, 200);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM inbound_events").get().n, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM order_replies").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM orders").get().n, 1);
});

test("failure while inserting the reply rolls back the event so a retry can succeed", async t => {
  const { db, url } = await receiver(t);
  db.exec("CREATE TRIGGER fail_reply BEFORE INSERT ON order_replies BEGIN SELECT RAISE(ABORT, 'test failure'); END");
  const body = JSON.stringify(fixture());
  assert.equal((await post(url, body)).status, 503);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM inbound_events").get().n, 0);
  db.exec("DROP TRIGGER fail_reply");
  assert.equal(await (await post(url, body)).text(), "stored");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM order_replies").get().n, 1);
});

test("concurrent deliveries create one durable event", async t => {
  const { db, url } = await receiver(t);
  const body = JSON.stringify(fixture());
  const results = await Promise.all(Array.from({ length: 5 }, () => post(url, body).then(r => r.text())));
  assert.equal(results.filter(r => r === "stored").length, 1);
  assert.equal(results.filter(r => r === "duplicate").length, 4);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM order_replies").get().n, 1);
});

test("body limit returns 413 and leaves storage empty", async t => {
  const { db, url } = await receiver(t);
  assert.equal((await post(url, "x".repeat(MAX_BODY_BYTES + 1))).status, 413);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM inbound_events").get().n, 0);
});

test("attachment download uses Linje's authenticated endpoint and preserves streamed bytes", async t => {
  const directory = await mkdtemp(join(tmpdir(), "linje-attachment-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const destination = join(directory, "chosen.bin");
  const bytes = await downloadAttachment({ token: "test-token", inboundId: "message_123", attachmentId: "a".repeat(64), destination,
    fetcher: async (url, options) => {
      assert.equal(url, `https://api.linje.systems/v1/inbound/messages/message_123/attachments/${"a".repeat(64)}`);
      assert.equal(options.headers.authorization, "Bearer test-token");
      assert.equal(options.redirect, "error");
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(Uint8Array.of(0, 1)); controller.enqueue(Uint8Array.of(2, 255)); controller.close();
      } }));
    }
  });
  assert.equal(bytes, 4);
  assert.deepEqual(await readFile(destination), Buffer.from([0, 1, 2, 255]));
  await assert.rejects(downloadAttachment({ token: "test-token", inboundId: "message_123", attachmentId: "a".repeat(64), destination,
    fetcher: async () => new Response("replacement") }), /EEXIST/);
  assert.deepEqual(await readFile(destination), Buffer.from([0, 1, 2, 255]));
  await assert.rejects(downloadAttachment({ token: "test-token", inboundId: "../other", attachmentId: "a".repeat(64), destination }), /Invalid/);
});

test("failed or oversized attachment downloads leave no partial file", async t => {
  const directory = await mkdtemp(join(tmpdir(), "linje-attachment-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const destination = join(directory, "chosen.bin");
  const input = { token: "test-token", inboundId: "message_123", attachmentId: "a".repeat(64), destination };
  await assert.rejects(downloadAttachment({ ...input, fetcher: async () => new Response(null, { status: 401 }) }), /401/);
  await assert.rejects(access(destination));
  await assert.rejects(downloadAttachment({ ...input, fetcher: async () => new Response(new Uint8Array(10 * 1024 * 1024 + 1)) }), /10 MiB/);
  await assert.rejects(access(destination));
});
