import { sql } from "drizzle-orm";

import type { Database } from "../database/client.ts";

/**
 * Claims the right to send one kind of account email to one person: true at most once per
 * `seconds`, whatever address or IP asked for it. Better Auth limits these routes per IP only, so
 * someone with many IPs could otherwise fill a person's inbox. One atomic upsert on the rate-limit
 * table: concurrent requests cannot both win.
 */
export const claimEmailCooldown = async (
  database: Database,
  kind: "password-reset" | "verification" | "change-email",
  userId: string,
  seconds: number,
) => {
  const now = Date.now();
  const rows = await database.execute<{ id: string }>(sql`
    insert into rate_limit (id, key, count, last_request)
    values (${crypto.randomUUID()}, ${`email:${kind}:${userId}`}, 1, ${now})
    on conflict (key) do update set count = 1, last_request = excluded.last_request
      where rate_limit.last_request <= ${now - seconds * 1000}
    returning id`);
  return rows.length > 0;
};
