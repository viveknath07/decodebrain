import { mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Db } from "./db.ts";
import { runMigrations } from "./schema.ts";
import { seedCourseSections } from "./seed.ts";

const globalDb = globalThis as typeof globalThis & { decodeBrainDb?: DatabaseSync };
const filePath = () => process.env.DECODEBRAIN_DB_PATH || join(process.cwd(), "data", "decodebrain.sqlite");

export function appDb(): DatabaseSync & Db {
  if (!globalDb.decodeBrainDb) {
    const location = filePath();
    mkdirSync(dirname(location), { recursive: true });
    const db = new DatabaseSync(location);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");
    runMigrations(db as unknown as Db);
    seedCourseSections(db as unknown as Db);
    globalDb.decodeBrainDb = db;
  }
  return globalDb.decodeBrainDb as DatabaseSync & Db;
}

/** Build a complete replacement DB beside the active file and swap it in only after population succeeds. */
export function replaceAppDb(populate: (replacement: DatabaseSync & Db) => void): void {
  const location = filePath();
  mkdirSync(dirname(location), { recursive: true });
  const stagedPath = `${location}.restore-${process.pid}-${Date.now()}`;
  const replacement = new DatabaseSync(stagedPath);
  let stage = "create replacement";
  try {
    replacement.exec("PRAGMA foreign_keys = ON");
    runMigrations(replacement as unknown as Db);
    seedCourseSections(replacement as unknown as Db);
    stage = "populate replacement";
    populate(replacement as unknown as DatabaseSync & Db);
    stage = "validate replacement";
    const violations = replacement.prepare("PRAGMA foreign_key_check").all();
    if (violations.length) throw new Error("Backup contains broken references and cannot be restored.");
    replacement.exec("PRAGMA integrity_check");
    stage = "close replacement";
    replacement.close();
    stage = "close current database";
    globalDb.decodeBrainDb?.close();
    stage = "swap database file";
    renameSync(stagedPath, location);
    rmSync(`${location}-wal`, { force: true });
    rmSync(`${location}-shm`, { force: true });
    stage = "reopen database";
    const active = new DatabaseSync(location);
    active.exec("PRAGMA journal_mode = WAL");
    active.exec("PRAGMA foreign_keys = ON");
    globalDb.decodeBrainDb = active;
  } catch (error) {
    try { replacement.close(); } catch { /* already closed */ }
    rmSync(stagedPath, { force: true });
    rmSync(`${stagedPath}-wal`, { force: true });
    rmSync(`${stagedPath}-shm`, { force: true });
    if (!globalDb.decodeBrainDb || !globalDb.decodeBrainDb.isOpen) {
      const active = new DatabaseSync(location);
      active.exec("PRAGMA journal_mode = WAL");
      active.exec("PRAGMA foreign_keys = ON");
      globalDb.decodeBrainDb = active;
    }
    throw new Error(`Database restore failed during ${stage}: ${(error as Error).message}`);
  }
}
