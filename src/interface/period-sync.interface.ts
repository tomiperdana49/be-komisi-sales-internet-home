/** One data pull a period goes through; the cron runs them as separate jobs, "Sync sekarang" runs them in a row. */
export type SyncStep = "employee" | "newCustomer" | "oldCustomer" | "churn";

/** The steps that fill the commission data itself; "Terakhir sync" is the oldest of these. */
export const DATA_SYNC_STEPS: SyncStep[] = ["newCustomer", "oldCustomer", "churn"];

export type SyncSource = "cron" | "manual";

export type SyncStepLog = { at: string; source: SyncSource; by: string | null };

/** Per period, when each step last finished (data/period-sync.json). */
export type PeriodSyncLog = Record<string, Partial<Record<SyncStep, SyncStepLog>>>;

/** A snapshot row as the sync diff compares it. */
export type SyncSnapshotRow = {
  ai_invoice: number;
  type: string | null;
  customer_service_id: number | null;
  customer_service_account: string | null;
  customer_name: string | null;
  sales: string | null;
  subscription: number | string | null;
};

/** A churn row (counted in the period) as the sync diff compares it. */
export type SyncChurnRow = {
  customer_service_id: number;
  customer_service_account: string | null;
  customer_name: string | null;
  sales_id: string | null;
  price: number | string | null;
};

export interface IPeriodSyncRepository {
  findSnapshotRows(period: string): Promise<SyncSnapshotRow[]>;
  findChurnRows(startDate: string, endDate: string): Promise<SyncChurnRow[]>;
}

export type SyncInvoiceChange = {
  aiInvoice: number;
  type: string | null;
  account: string | null;
  customerName: string | null;
  salesName: string | null;
  before: number | null;
  after: number | null;
};

export type SyncChurnChange = {
  customerServiceId: number;
  account: string | null;
  customerName: string | null;
  salesName: string | null;
  price: number;
};

export type SyncCommissionChange = {
  employeeId: string;
  name: string;
  role: "AM" | "SM";
  before: number;
  after: number;
};

/** What a "Sync sekarang" changed in the period. */
export type PeriodSyncDiff = {
  invoices: { before: number; after: number; added: SyncInvoiceChange[]; removed: SyncInvoiceChange[]; changed: SyncInvoiceChange[] };
  churn: { before: number; after: number; added: SyncChurnChange[]; removed: SyncChurnChange[] };
  /** Sum of every AM's and SM's total commission. */
  totalCommission: { before: number; after: number };
  commissions: SyncCommissionChange[];
};

export type PeriodSyncRun = {
  period: string;
  by: string;
  startedAt: string;
  finishedAt: string | null;
  /** The step running now (null once finished). */
  step: SyncStep | "diff" | null;
  status: "running" | "success" | "failed";
  error: string | null;
  /** Steps that failed without stopping the sync. */
  warnings: string[];
  diff: PeriodSyncDiff | null;
};

export type PeriodSyncState = {
  period: string;
  /** Oldest finish time of the data steps; null when one of them never ran for this period. */
  lastSyncedAt: string | null;
  steps: Partial<Record<SyncStep, SyncStepLog>>;
  /** The latest "Sync sekarang" for this period since the BE started (running or finished). */
  run: PeriodSyncRun | null;
  /** A sync of any period is running from this BE. */
  busy: boolean;
};
