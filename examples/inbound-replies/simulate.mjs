import { createHmac, randomUUID } from "node:crypto";

const secret = process.env.LINJE_INBOX_SECRET;
if (!secret) throw new Error("Set LINJE_INBOX_SECRET to the receiver's secret");
const event = {
  schema: "linje.inbound-email.v1",
  "event-id": randomUUID(),
  "inbound-id": randomUUID(),
  "inbox-id": process.env.LINJE_INBOX_ID || "demo-inbox",
  email: { from: [{ email: "customer@example.net" }], subject: "Re: Your order" },
  content: { text: "Here is the delivery note. Please check it before making any changes." },
  route: { id: "route_demo", metadata: { "order-id": "order_82921" } },
  // Metadata only. These fixture IDs do not identify a real downloadable attachment.
  attachments: [{ id: "a".repeat(64), filename: "delivery-note.txt", "size-bytes": 22 }]
};
const body = Buffer.from(JSON.stringify(event));
// Send the SAME event three times, signing each attempt with its current timestamp.
for (let attempt = 1; attempt <= 3; attempt++) {
  const timestamp = String(Date.now());
  const signature = createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex");
  const response = await fetch("http://127.0.0.1:3000/linje/inbound", {
    method: "POST",
    headers: { "content-type": "application/json", "x-linje-timestamp": timestamp, "x-linje-signature": `sha256=${signature}` },
    body,
    signal: AbortSignal.timeout(10_000)
  });
  console.log(`Attempt ${attempt}: ${response.status} ${await response.text()}`);
}
console.log(`Inbound ID: ${event["inbound-id"]}`);
