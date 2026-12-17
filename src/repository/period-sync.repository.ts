import type { AppDatabase } from "../lib/app-database";
import type { IPeriodSyncRepository, SyncChurnRow, SyncSnapshotRow } from "../interface/period-sync.interface";

/** Reads a period's rows before and after "Sync sekarang", to show what changed. */
export class PeriodSyncRepository implements IPeriodSyncRepository {
  constructor(private readonly db: AppDatabase) {}

  findSnapshotRows(period: string): Promise<SyncSnapshotRow[]> {
    return this.db.query<SyncSnapshotRow[]>(
      `SELECT ai_invoice, type, customer_service_id, customer_service_account, customer_name, sales, subscription
       FROM snapshots WHERE period = ?`,
      [period],
    );
  }

  /** Same placement as the churn summary: a deferred deduction counts in its deduct_date's period. */
  findChurnRows(startDate: string, endDate: string): Promise<SyncChurnRow[]> {
    return this.db.query<SyncChurnRow[]>(
      `SELECT customer_service_id, customer_service_account, customer_name, sales_id, price
       FROM churn WHERE IFNULL(deduct_date, unregistration_date) BETWEEN ? AND ?`,
      [startDate, endDate],
    );
  }
}
