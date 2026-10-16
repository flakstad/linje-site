import { DatabaseSync } from "node:sqlite";
import { open, unlink } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export async function downloadAttachment({ token, inboundId, attachmentId, destination, fetcher = fetch }) {
  if (!token) throw new Error("Set LINJE_PROJECT_TOKEN");
  if (!/^[a-zA-Z0-9_-]{1,150}$/.test(inboundId) || !/^[a-f0-9]{64}$/.test(attachmentId)) {
    throw new Error("Invalid inbound or attachment ID");
  }
  // Construct an authenticated URL on Linje's origin; never send the token to a payload URL.
  const url = `https://api.linje.systems/v1/inbound/messages/${inboundId}/attachments/${attachmentId}`;
  const response = await fetcher(url, {
    headers: { authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(30_000)
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Download failed: HTTP ${response.status}`);
  }
  const maxBytes = 10 * 1024 * 1024;
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw new Error("Attachment exceeds demo's 10 MiB limit");
  }
  // The operator supplies the destination. Never use an email's filename as a filesystem path.
  let file;
  try {
    file = await open(destination, "wx", 0o600);
  } catch (error) {
    await response.body?.cancel();
    throw error;
  }
  let complete = false;
  try {
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw new Error("Attachment exceeds demo's 10 MiB limit");
      await file.writeFile(chunk);
    }
    complete = true;
    return bytes;
  } finally {
    await file.close();
    if (!complete) await unlink(destination);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [inboundId, attachmentId, destination] = process.argv.slice(2);
  if (!inboundId || !attachmentId || !destination) {
    throw new Error("Usage: node download.mjs INBOUND_ID ATTACHMENT_ID ./attachment.bin");
  }
  const db = new DatabaseSync(process.env.DB_PATH || "inbound.sqlite", { readOnly: true });
  const row = db.prepare("SELECT payload FROM inbound_events WHERE inbound_id = ?").get(inboundId);
  db.close();
  if (!row || !JSON.parse(row.payload).attachments.some(a => a.id === attachmentId)) {
    throw new Error("Attachment is not in a locally verified event");
  }
  const bytes = await downloadAttachment({ token: process.env.LINJE_PROJECT_TOKEN, inboundId, attachmentId, destination });
  console.log(`Saved ${bytes} bytes to ${destination}`);
}
