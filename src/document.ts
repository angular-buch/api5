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
 */
export class StoredDocument<T> {

  private db: Database;
  private name: string;
  private initial: () => T;

  constructor(db: Database, name: string, initial: () => T) {
    this.db = db;
    this.name = name;
    this.initial = initial;
  }

  async get(): Promise<T> {
    return JSON.parse((await this.load()).value);
  }

  /** Applies the change to the current value. A change that returns null leaves the value as it is (result: false). */
  async change(apply: (value: T) => T | null): Promise<boolean> {
    for (let i = 0; i < MAX_TRIES; i++) {
      const { version, value } = await this.load();
      const changed = apply(JSON.parse(value));
      if (changed === null) {
        return false;
      }
      const { meta } = await this.db
        .prepare('UPDATE documents SET version = version + 1, value = ? WHERE name = ? AND version = ?')
        .bind(JSON.stringify(changed), this.name, version)
        .run();
      if (meta.changes > 0) {
        return true;
      }
    }
    throw new Error('Too many simultaneous changes');
  }

  async reset(): Promise<void> {
    await this.write('ON CONFLICT (name) DO UPDATE SET version = version + 1, value = excluded.value');
  }

  /** A new database is empty: the first access creates the table and the initial value. */
  private async load(): Promise<Row> {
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
