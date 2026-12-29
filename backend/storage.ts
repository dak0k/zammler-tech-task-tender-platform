import { Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Pool } from 'pg';

@Injectable()
export class Storage implements OnApplicationShutdown {
  private readonly pool = process.env.DATABASE_URL
    ? new Pool({ connectionString: process.env.DATABASE_URL })
    : undefined;
  private ready?: Promise<unknown>;
  readonly mode = this.pool ? 'postgresql' : 'file';

  private prepare() {
    return this.ready ??= this.pool!.query(
      'CREATE TABLE IF NOT EXISTS tender_state (name text PRIMARY KEY, data jsonb NOT NULL)',
    );
  }

  private readFile<T>(file: string, initial: T): T {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as T : initial;
  }

  async read<T>(name: string, file: string, initial: T): Promise<T> {
    if (!this.pool) return this.readFile(file, initial);
    await this.prepare();
    const result = await this.pool.query<{ data: T }>('SELECT data FROM tender_state WHERE name = $1', [name]);
    return result.rows[0]?.data ?? initial;
  }

  async update<T, R>(name: string, file: string, initial: T, change: (state: T) => { state: T; result: R }): Promise<R> {
    if (!this.pool) {
      const next = change(this.readFile(file, initial));
      writeFileSync(file + '.tmp', JSON.stringify(next.state, null, 2), 'utf8');
      renameSync(file + '.tmp', file);
      return next.result;
    }

    await this.prepare();
    const connection = await this.pool.connect();
    try {
      await connection.query('BEGIN');
      await connection.query('INSERT INTO tender_state (name, data) VALUES ($1, $2::jsonb) ON CONFLICT DO NOTHING',
        [name, JSON.stringify(initial)]);
      const current = await connection.query<{ data: T }>('SELECT data FROM tender_state WHERE name = $1 FOR UPDATE', [name]);
      const next = change(current.rows[0].data);
      await connection.query('UPDATE tender_state SET data = $2::jsonb WHERE name = $1', [name, JSON.stringify(next.state)]);
      await connection.query('COMMIT');
      return next.result;
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  async onApplicationShutdown() {
    await this.pool?.end();
  }
}

@Module({ providers: [Storage], exports: [Storage] })
export class StorageModule {}
