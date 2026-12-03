import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: {
    changes: number;
    last_row_id: number;
  };
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

function normalizeParam(value: unknown): string | number | bigint | Uint8Array | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'bigint' || value instanceof Uint8Array) {
    return value;
  }
  return String(value);
}

class LocalD1Statement implements D1PreparedStatement {
  private db: DatabaseSync;
  private query: string;
  private params: (string | number | bigint | Uint8Array | null)[] = [];

  constructor(db: DatabaseSync, query: string) {
    this.db = db;
    this.query = query;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    this.params = values.map(normalizeParam);
    return this;
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.query);
    const row = stmt.get(...this.params) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (colName !== undefined) {
      return (row[colName] as T) ?? null;
    }
    return { ...row } as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.db.prepare(this.query);
    const rows = (stmt.all(...this.params) as Record<string, unknown>[]).map((r) => ({ ...r }) as T);
    return {
      results: rows,
      success: true,
      meta: {
        changes: 0,
        last_row_id: 0,
      },
    };
  }

  async run(): Promise<D1Result> {
    const stmt = this.db.prepare(this.query);
    const res = stmt.run(...this.params);
    return {
      results: [],
      success: true,
      meta: {
        changes: Number(res.changes ?? 0),
        last_row_id: Number(res.lastInsertRowid ?? 0),
      },
    };
  }
}

export function createLocalD1Database(dbPath = './data/beauty-parlour.sqlite'): D1Database {
  let sqlite: DatabaseSync;
  try {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    sqlite = new DatabaseSync(dbPath);
  } catch {
    sqlite = new DatabaseSync(':memory:');
  }

  try {
    sqlite.exec('PRAGMA journal_mode = WAL;');
    sqlite.exec('PRAGMA foreign_keys = ON;');
  } catch {
    // Ignore pragma errors in restricted environments
  }

  return {
    prepare(query: string): D1PreparedStatement {
      return new LocalD1Statement(sqlite, query);
    },
  };
}
