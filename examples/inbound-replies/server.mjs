import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

export const MAX_BODY_BYTES = 4 * 1024 * 1024;

export function verifySignature(secret, timestamp, signature, body, now = Date.now()) {
  if (typeof timestamp !== "string" || !/^\d{13}$/.test(timestamp)) return false;
  if (Math.abs(now - Number(timestamp)) > 5 * 60 * 1000) return false;
  if (typeof signature !== "string") return false;
  const hex = signature.replace(/^sha256=/, "");
  if (!/^[a-fA-F0-9]{64}$/.test(hex)) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(hex, "hex"));
}

export function openStore(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY);
    INSERT OR IGNORE INTO orders (id) VALUES ('order_82921');
    CREATE TABLE IF NOT EXISTS inbound_events (
      inbound_id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL UNIQUE,
      received_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS order_replies (
      inbound_id TEXT PRIMARY KEY REFERENCES inbound_events(inbound_id),
      order_id TEXT NOT NULL REFERENCES orders(id),
      text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_review'
    );
  `);
  return db;
}

export function saveEvent(db, event) {
  db.exec("BEGIN IMMEDIATE");
  try {
    // A timeout after COMMIT may cause another delivery. The durable key survives restarts.
    const result = db.prepare(`
      INSERT INTO inbound_events (inbound_id, event_id, received_at, payload)
      VALUES (?, ?, ?, ?) ON CONFLICT(inbound_id) DO NOTHING
    `).run(event["inbound-id"], event["event-id"], Date.now(), JSON.stringify(event));
    if (result.changes === 0) {
      db.exec("COMMIT");
      return "duplicate";
    }

    const orderId = event.route?.metadata?.["order-id"];
    if (typeof orderId === "string" && db.prepare("SELECT id FROM orders WHERE id = ?").get(orderId)) {
      // Correlation identifies the object. The email remains untrusted input for review.
      db.prepare("INSERT INTO order_replies (inbound_id, order_id, text) VALUES (?, ?, ?)")
        .run(event["inbound-id"], orderId, typeof event.content?.text === "string" ? event.content.text : "");
    }
    db.exec("COMMIT");
    return "stored";
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function makeReceiver({ secret, inboxId, db, failFirst = false, onError = () => {} }) {
  if (!secret || !inboxId) throw new Error("LINJE_INBOX_SECRET and LINJE_INBOX_ID are required");
  let shouldFail = failFirst;
  const server = createServer(async (req, res) => {
    const reply = (status, text) => {
      res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
      res.end(text);
    };
    if (req.method !== "POST" || req.url !== "/linje/inbound") {
      req.resume();
      return reply(404, "not found");
    }

    // Read the original bytes. Do not JSON.parse() before signature verification.
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          // Drain the remaining request without collecting more bytes.
          req.resume();
          reply(413, "payload too large");
          return;
        }
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      if (!verifySignature(secret, req.headers["x-linje-timestamp"], req.headers["x-linje-signature"], body)) {
        return reply(401, "invalid signature or timestamp");
      }
      let event;
      try {
        event = JSON.parse(body.toString("utf8"));
      } catch {
        return reply(400, "invalid JSON");
      }
      if (!event || event.schema !== "linje.inbound-email.v1"
          || event["inbox-id"] !== inboxId
          || typeof event["event-id"] !== "string" || !event["event-id"]
          || typeof event["inbound-id"] !== "string" || !event["inbound-id"]
          || !Array.isArray(event.attachments)) {
        return reply(400, "unexpected inbound envelope");
      }
      if (shouldFail) {
        shouldFail = false;
        return reply(503, "demo: fail before commit; retry this event");
      }
      // Both the event and any pending order reply are committed before returning 200.
      return reply(200, saveEvent(db, event));
    } catch (error) {
      onError(error);
      if (!res.headersSent) reply(503, "storage unavailable; retry this event");
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The database holds message content and temporary attachment links.
  process.umask(0o077);
  const secret = process.env.LINJE_INBOX_SECRET;
  const inboxId = process.env.LINJE_INBOX_ID;
  if (!secret || !inboxId) throw new Error("Set LINJE_INBOX_SECRET and LINJE_INBOX_ID first");
  const db = openStore(process.env.DB_PATH || "inbound.sqlite");
  const server = makeReceiver({
    secret, inboxId, db,
    failFirst: process.env.DEMO_FAIL_FIRST === "1",
    onError: () => console.error("Webhook storage failed; returning 503")
  });
  server.listen(Number(process.env.PORT || 3000), "127.0.0.1", () => {
    console.log(`Listening on http://127.0.0.1:${server.address().port}/linje/inbound`);
  });
  const shutdown = () => server.close(() => { db.close(); });
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
