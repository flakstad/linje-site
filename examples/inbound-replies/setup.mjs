import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

// Only creates local configuration. Never contacts Linje or overwrites an existing .env.
writeFileSync(".env", `LINJE_INBOX_SECRET=${randomBytes(32).toString("hex")}\nLINJE_INBOX_ID=demo-inbox\n`, {
  flag: "wx", mode: 0o600
});
console.log("Created .env with a random webhook secret and the local demo inbox ID.");
