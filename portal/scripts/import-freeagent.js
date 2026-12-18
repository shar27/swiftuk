// Usage:  node --disable-warning=ExperimentalWarning scripts/import-freeagent.js "<company-export.xlsx>" [--dry-run]
import fs from "node:fs";
import path from "node:path";
import { db } from "../db.js";
import { readXlsx, importFreeAgent } from "../freeagent-import.js";

const file = process.argv[2], dry = process.argv.includes("--dry-run");
if (!file) { console.error('Usage: node scripts/import-freeagent.js "<company-export.xlsx>" [--dry-run]'); process.exit(1); }
const sheets = readXlsx(fs.readFileSync(file));
if (!dry) {
  const backup = path.join(path.dirname(process.env.DB_PATH || path.join(import.meta.dirname, "..", "data", "portal.db")), `portal.backup-${new Date().toISOString().replace(/[:.]/g, "-")}.db`);
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`); console.log("Backup saved:", backup);
}
console.log(dry ? "DRY RUN (nothing written)" : "Done.", JSON.stringify(importFreeAgent(sheets, { dryRun: dry }), null, 2));
