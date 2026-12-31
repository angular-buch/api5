import type { Database } from './database.ts';

// Simultaneous changes: one wins, the others try again with the new value.
const MAX_TRIES = 100;

const CREATE_TABLE = 'CREATE TABLE IF NOT EXISTS documents (name TEXT PRIMARY KEY, version INTEGER NOT NULL, value TEXT NOT NULL)';

interface Row {
  version: number;
  value: string;
}

/**
 * A JSON document in a single database row, so every access reads and writes a single row (D1 limits it to 2 MB).
 * The version makes sure that simultaneous changes do not overwrite each other.
 * An outdated value is replaced by the initial one with the next access.
 */
export class StoredDocument<T> {

  private db: Database;
  private name: string;
  private initial: () => T;
  private isOutdated: (value: T) => boolean;

  constructor(db: Database, name: string, initial: () => T, isOutdated: (value: T) => boolean = () => false) {
    this.db = db;
    this.name = name;
    this.initial = initial;
    this.isOutdated = isOutdated;
  }

  async get(): Promise<T> {
    return (await this.load()).value;
  }

  /** Applies the change to the current value. A change that returns null leaves the value as it is (result: false). */
  async change(apply: (value: T) => T | null): Promise<boolean> {
    for (let i = 0; i < MAX_TRIES; i++) {
      const { version, value } = await this.load();
      const changed = apply(value);
      if (changed === null) {
        return false;
      }
      if (await this.replace(version, changed)) {
        return true;
      }
    }
    throw new Error('Too many simultaneous changes');
  }

  async reset(): Promise<void> {
    await this.write('ON CONFLICT (name) DO UPDATE SET version = version + 1, value = excluded.value');
  }

  private async load(): Promise<{ version: number; value: T }> {
    const { version, value } = await this.loadRow();
    const parsed: T = JSON.parse(value);
    if (!this.isOutdated(parsed)) {
      return { version, value: parsed };
    }
    // of simultaneous requests only one succeeds, so that it cannot undo a change made just now
    await this.replace(version, this.initial());
    const current = await this.loadRow();
    return { version: current.version, value: JSON.parse(current.value) };
  }

  /** Returns false when the value was changed in the meantime. */
  private async replace(version: number, value: T): Promise<boolean> {
    const { meta } = await this.db
      .prepare('UPDATE documents SET version = version + 1, value = ? WHERE name = ? AND version = ?')
      .bind(JSON.stringify(value), this.name, version)
      .run();
    return meta.changes > 0;
  }

  /** A new database is empty: the first access creates the table and the initial value. */
  private async loadRow(): Promise<Row> {
    let row = await this.select();
    if (!row) {
      await this.write('ON CONFLICT DO NOTHING');
      row = await this.select();
    }
    if (!row) {
      throw new Error(`The document "${this.name}" could not be created`);
    }
    return row;
  }

  private async select(): Promise<Row | null> {
    try {
      return await this.db.prepare('SELECT version, value FROM documents WHERE name = ?').bind(this.name).first<Row>();
    } catch (err) {
      if (err instanceof Error && err.message.includes('no such table')) {
        return null;
      }
      throw err;
    }
  }

  private async write(onConflict: string): Promise<void> {
    await this.db.batch([
      this.db.prepare(CREATE_TABLE),
      this.db
        .prepare(`INSERT INTO documents (name, version, value) VALUES (?, 1, ?) ${onConflict}`)
        .bind(this.name, JSON.stringify(this.initial()))
    ]);
  }
}
