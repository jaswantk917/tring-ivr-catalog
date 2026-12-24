#!/usr/bin/env node
/**
 * Generates D1 SQL seed statements from catalog.json so deploying the Cloudflare Worker
 * starts with all verified helplines preloaded in the `helplines` table.
 *
 * Usage:
 *   node scripts/seed-sql.mjs > worker/seed.sql
 *   cd worker && npx wrangler d1 execute tring-ivr-catalog --remote --file=./seed.sql
 */
import fs from "node:fs";
import path from "node:path";

const data = JSON.parse(fs.readFileSync(path.resolve("catalog.json"), "utf8"));
const esc = (s) => String(s).replace(/'/g, "''");
const now = Date.now();

console.log("-- Generated from catalog.json");
for (const [number, entry] of Object.entries(data.helplines || {})) {
  const aliasesJson = JSON.stringify(entry.aliases || []);
  const pathsJson = JSON.stringify(entry.paths || {});
  console.log(
    `INSERT OR REPLACE INTO helplines (number, name, category, aliases_json, seed_paths_json, updated_at) VALUES ('${esc(number)}', '${esc(entry.name)}', '${esc(entry.category || "Helpline")}', '${esc(aliasesJson)}', '${esc(pathsJson)}', ${now});`,
  );
}
