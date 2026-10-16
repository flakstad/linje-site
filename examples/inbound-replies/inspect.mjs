import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(process.env.DB_PATH || "inbound.sqlite", { readOnly: true });
const rows = db.prepare(`
  SELECT e.inbound_id, e.event_id, e.payload, r.order_id, r.status
  FROM inbound_events e LEFT JOIN order_replies r USING (inbound_id)
  ORDER BY e.received_at
`).all();
for (const row of rows) {
  const event = JSON.parse(row.payload);
  console.log(JSON.stringify({
    "inbound-id": row.inbound_id,
    "event-id": row.event_id,
    "order-id": row.order_id,
    status: row.status || "unmatched",
    attachments: event.attachments.map(a => ({ id: a.id, filename: a.filename }))
  }, null, 2));
}
console.log(`${rows.length} stored event(s)`);
db.close();
