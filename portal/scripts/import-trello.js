// Usage:  node --disable-warning=ExperimentalWarning scripts/import-trello.js "<export.json>" [--dry-run]
import fs from "node:fs";
import path from "node:path";
import { db } from "../db.js";
import { importTrello } from "../trello-import.js";

const file = process.argv[2], dry = process.argv.includes("--dry-run");
if (!file) { console.error('Usage: node scripts/import-trello.js "<trello-export.json>" [--dry-run]'); process.exit(1); }
const board = JSON.parse(fs.readFileSync(file, "utf8"));
if (!dry) {                                                                                         // always keep a copy of the database first
  const backup = path.join(path.dirname(process.env.DB_PATH || path.join(import.meta.dirname, "..", "data", "portal.db")), `portal.backup-${new Date().toISOString().replace(/[:.]/g, "-")}.db`);
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`); console.log("Backup saved:", backup);
}
const s = importTrello(board, { dryRun: dry });
console.log(dry ? "DRY RUN (nothing written)" : "Done.", JSON.stringify(s, null, 2));
