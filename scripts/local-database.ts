import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';

import type { Database, Statement } from '../src/database.ts';

interface LocalStatement extends Statement {
  execute(): number;
}

// D1 answers over the network. The delay lets simultaneous requests overlap here, too.
const delay = () => setTimeout(1);

/** Stands in for Cloudflare D1: an SQLite database in memory. */
export function createLocalDatabase(): Database {
  const sqlite = new DatabaseSync(':memory:');

  const prepare = (sql: string, values: SQLInputValue[] = []): LocalStatement => {
    const execute = () => Number(sqlite.prepare(sql).run(...values).changes);
    return {
      execute,
      bind: (...bound) => prepare(sql, bound),
      first: async <T>() => {
        await delay();
        return (sqlite.prepare(sql).get(...values) as T | undefined) ?? null;
      },
      run: async () => {
        await delay();
        return { meta: { changes: execute() } };
      }
    };
  };

  return {
    prepare: sql => prepare(sql),
    async batch(statements) {
      await delay();
      // synchronous from here on, so that no other request gets in between
      sqlite.exec('BEGIN');
      try {
        statements.forEach(statement => (statement as LocalStatement).execute());
        sqlite.exec('COMMIT');
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    }
  };
}
