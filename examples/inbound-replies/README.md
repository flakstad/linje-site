# Inbound email and object replies in Node.js

Companion to the two Linje guides:

- https://linje.systems/guides/receive-email-nodejs/
- https://linje.systems/guides/reply-to-email-object/

Requires Node.js 24.x. No npm dependencies. The built-in `node:sqlite` API may print an experimental
warning on this Node release. All commands below run from this directory.

## Run locally

```sh
node setup.mjs
DEMO_FAIL_FIRST=1 node --env-file=.env server.mjs
```

In another terminal:

```sh
node --env-file=.env simulate.mjs
node inspect.mjs
node --test example.test.mjs
```

The simulator sends one synthetic, signed event three times. With `DEMO_FAIL_FIRST=1`, the receiver
responds `503`, then `200 stored`, then `200 duplicate`. SQLite holds one event and one pending
reply on the seeded demonstration order `order_82921`. Rerunning the simulator creates a NEW event
and therefore another row. Restart the receiver without `DEMO_FAIL_FIRST` for real delivery.

The attachment in the local fixture is metadata only and has no downloadable live bytes.
For a real email, provision a Linje inbox, put its generated ID in `.env`, activate its public HTTPS
webhook, and send an email with a small attachment. Follow the first guide for exact API calls.
The server binds to loopback; put a tunnel or HTTPS reverse proxy in front of it.

Inspect the received IDs, then download a real attachment:

```sh
export LINJE_PROJECT_TOKEN='your-project-token'
node download.mjs INBOUND_ID ATTACHMENT_ID ./attachment.bin
```

This uses the authenticated project API rather than an expiring signed URL. It only accepts an
attachment ID from a locally verified, stored event, never follows redirects, refuses to overwrite
a file, and caps the download at 10 MiB. The webhook body limit is 4 MiB. Adjust those limits to
match your application's attachment policy and Linje's actual payload size.

## Storage and application behavior

The receiver verifies HMAC over timestamp + `.` + raw body, checks a five-minute clock window in
both directions, and expects `linje.inbound-email.v1` for the configured inbox. Keep the clock
synchronized. A transaction stores the inbound event and its pending order reply together before
HTTP 200. Dedupe uses `inbound-id`, which survives retries, replay, and process restarts.

Only the seeded demonstration order can receive a pending reply. Unknown object IDs and ordinary
inbound messages stay in `inbound_events` for review. This is a single-project example: adapt the
lookup and uniqueness scope for your own project/tenant model. Email content is untrusted. Route
metadata identifies an object; the sender address and Linje signature do not authorize changing it.
The example does not strip quoted replies, render HTML, scan attachments, or change order state.

Use a durable local disk for SQLite, protect and back up the database, and define retention for
message content. A multi-instance deployment needs shared durable storage and an atomic unique
constraint at the application boundary. Use a transactional outbox if a reply starts work in
another system. Do not expose the database, `.env`, downloaded files, or inspection output as
public web assets. Keep credentials in the environment, never in browser code.

`DEMO_FAIL_FIRST=1` is a local exercise that fails the first valid request before committing it.
It resets on each process start. No live Linje call or real email is needed for the simulator/tests.

## Files

- `server.mjs`: signature verification, durable ingestion, pending order association
- `setup.mjs`: creates local `.env` without overwriting existing configuration
- `simulate.mjs`: synthetic signed delivery, retry, and duplicate
- `inspect.mjs`: prints stored event IDs, object association, and attachment metadata
- `download.mjs`: downloads one real attachment via the authenticated Linje API
- `example.test.mjs`: HTTP, restart, transaction rollback, dedupe, and download tests
