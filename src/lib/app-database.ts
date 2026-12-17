import mysql from "mysql2/promise";
import { appDbConfig } from "../config/database.config";

export type TxQuery = <T = any>(sql: string, values?: any[]) => Promise<T>;

/** Connection pool for our own app database (snapshots, employee, ...). */
export class AppDatabase {
  private readonly pool: mysql.Pool;

  constructor() {
    this.pool = mysql.createPool(appDbConfig);
  }

  async query<T = any>(sql: string, values?: any[]): Promise<T> {
    const [results] = await this.pool.query(sql, values);
    return results as T;
  }

  /**
   * Runs `fn` inside a single transaction, committing on success and
   * rolling back on failure.
   */
  async withTransaction<T>(fn: (txQuery: TxQuery) => Promise<T>): Promise<T> {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();

      const txQuery: TxQuery = async (sql, values) => {
        const [results] = await connection.query(sql, values);
        return results as any;
      };

      const result = await fn(txQuery);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * Runs `fn` while holding MySQL named lock `name` (GET_LOCK), which is shared
   * across processes: the hourly cron jobs and the BE's "Sync sekarang" use it so
   * they never write the same period at once. Waits up to `timeoutSeconds`
   * (0 = don't wait); returns `{ acquired: false }` without running `fn` when the
   * lock stays taken. The lock lives on one dedicated connection and is released
   * when `fn` settles (or the connection dies).
   */
  async withNamedLock<T>(
    name: string,
    timeoutSeconds: number,
    fn: () => Promise<T>,
  ): Promise<{ acquired: true; result: T } | { acquired: false }> {
    const connection = await this.pool.getConnection();
    try {
      const [rows] = await connection.query("SELECT GET_LOCK(?, ?) AS ok", [name, timeoutSeconds]);
      if ((rows as { ok: number | null }[])[0]?.ok !== 1) return { acquired: false };
      try {
        return { acquired: true, result: await fn() };
      } finally {
        await connection.query("SELECT RELEASE_LOCK(?)", [name]).catch(() => {});
      }
    } finally {
      connection.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
