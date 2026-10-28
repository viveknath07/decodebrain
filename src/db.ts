/**
 * The smallest slice of a synchronous SQLite driver that DecodeBrain needs.
 * Both `better-sqlite3` (Database) and `node:sqlite` (DatabaseSync) satisfy it.
 */
export interface Statement {
  run(...params: any[]): unknown;
  get(...params: any[]): unknown;
  all(...params: any[]): unknown[];
}

export interface Db {
  exec(sql: string): void;
  prepare(sql: string): Statement;
}

/**
 * Runs fn inside a transaction: commits if it returns, rolls back if it throws.
 * BEGIN IMMEDIATE takes the write lock up front so read-then-write sequences
 * (e.g. "load reviews, decide, insert follow-up") cannot interleave.
 * Not re-entrant: do not call this from inside another withTransaction.
 */
export function withTransaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
