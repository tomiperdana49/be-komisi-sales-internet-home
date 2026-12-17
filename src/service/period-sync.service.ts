import { join } from "node:path";
import type { AppDatabase } from "../lib/app-database";
import { BadRequestException, ConflictException } from "../exception/http.exception";
import { getDateRangeForPeriod, toSqlDate } from "../helper/period.helper";
import { isSdr } from "../helper/commission.helper";
import { joinedByPeriodEnd, statusForPeriod } from "../helper/employee-status.helper";
import { assertSafeDeactivation } from "../helper/employee-crawl-guard.helper";
import { NewCustomerService } from "./new-customer.service";
import { OldCustomerService } from "./old-customer.service";
import type { EmployeeService } from "./employee.service";
import type { NusaworkService } from "./nusawork.service";
import type { ChurnService } from "./churn.service";
import type { CommissionRuleService } from "./commission-rule.service";
import type { SdrCommissionRuleService } from "./sdr-commission-rule.service";
import type { CommissionService } from "./commission.service";
import type { SnapshotRepository } from "../repository/snapshot.repository";
import type { AdminAccessRepository } from "../repository/admin-access.repository";
import type { IPeriodClosingService } from "../interface/period-closing.interface";
import {
  DATA_SYNC_STEPS,
  type IPeriodSyncRepository,
  type PeriodSyncDiff,
  type PeriodSyncLog,
  type PeriodSyncRun,
  type PeriodSyncState,
  type SyncChurnRow,
  type SyncInvoiceChange,
  type SyncSnapshotRow,
  type SyncSource,
  type SyncStep,
} from "../interface/period-sync.interface";

/** MySQL named lock every writer of crawled data takes: the cron jobs, "Sync sekarang" and closing a period. */
const SYNC_LOCK = "salesboard-home-v2:sync";
/** A cron job waits this long for a running sync before skipping its run (the next hour picks it up). */
const JOB_LOCK_WAIT_SECONDS = 15 * 60;
/** Closing a period waits this long for a running sync to finish. */
const CLOSE_LOCK_WAIT_SECONDS = 5;
/** Longest change lists a diff returns. */
const DIFF_LIST_LIMIT = 100;

type Deps = {
  appDatabase: AppDatabase;
  repository: IPeriodSyncRepository;
  newCustomerService: NewCustomerService;
  oldCustomerService: OldCustomerService;
  churnService: ChurnService;
  employeeService: EmployeeService;
  nusaworkService: NusaworkService;
  adminAccessRepository: AdminAccessRepository;
  snapshotRepository: SnapshotRepository;
  commissionRuleService: CommissionRuleService;
  sdrCommissionRuleService: SdrCommissionRuleService;
  commissionService: CommissionService;
  periodClosingService: IPeriodClosingService;
  /** Where each period's last pull per step is kept (no DB table needed). */
  logPath?: string;
};

type Capture = {
  invoices: SyncSnapshotRow[];
  churn: SyncChurnRow[];
  commissions: Map<string, { name: string; role: "AM" | "SM"; total: number }>;
};

/**
 * Pulls a period's data from NIS/Nusawork. The hourly cron jobs call one step
 * each; "Sync sekarang" (Super Admin, before closing a period) runs them all for
 * one period in the background and reports what changed. Every writer holds the
 * same MySQL lock, so a manual sync, a cron job and closing a period never
 * overlap and a period can't be closed on half-written data.
 */
export class PeriodSyncService {
  private readonly logPath: string;
  /** Latest manual run per period, kept in memory (lost on BE restart, only "Terakhir sync" is persisted). */
  private readonly runs = new Map<string, PeriodSyncRun>();
  private running: PeriodSyncRun | null = null;

  constructor(private readonly deps: Deps) {
    this.logPath = deps.logPath ?? join(import.meta.dir, "../../data/period-sync.json");
  }

  // ---- Steps (shared by the cron jobs and the manual sync) ----

  async syncNewCustomer(period: string, source: SyncSource, by: string | null = null) {
    const { newCustomerService, employeeService, snapshotRepository } = this.deps;
    const [inputs, employeeMap] = await Promise.all([
      newCustomerService.fetchSnapshotInputs(period),
      employeeService.getEmployeeIdByName(),
    ]);
    const values: any[][] = [];
    let skipped = 0;
    for (const input of inputs) {
      const built = newCustomerService.buildSnapshotValues(input, employeeMap);
      if (!built) {
        skipped++;
        continue;
      }
      values.push([period, ...built]);
    }
    await snapshotRepository.replaceForPeriod(period, values, NewCustomerService.TYPES);
    await this.record(period, "newCustomer", source, by);
    return { added: values.length, skipped };
  }

  async syncOldCustomer(period: string, source: SyncSource, by: string | null = null) {
    const { oldCustomerService, employeeService, commissionRuleService, snapshotRepository } = this.deps;
    const [{ recurring: inputs, event: eventInputs }, employeeMap, rules] = await Promise.all([
      oldCustomerService.fetchAllSnapshotInputs(period),
      employeeService.getEmployeeIdByName(),
      commissionRuleService.getForPeriod(period),
    ]);

    const values: any[][] = [];
    let skipped = 0;
    for (const input of inputs) {
      const built = oldCustomerService.buildRecurringSnapshotValues(input, employeeMap, rules.excludedRecurringCategories);
      if (!built) {
        skipped++;
        continue;
      }
      values.push([period, ...built]);
    }
    await snapshotRepository.replaceForPeriod(period, values, OldCustomerService.TYPES);

    // Event / BOD invoices (KOMISI.md 2.E).
    const eventValues: any[][] = [];
    for (const input of eventInputs) {
      const built = oldCustomerService.buildEventSnapshotValues(input, employeeMap);
      if (built) eventValues.push([period, ...built]);
    }
    await snapshotRepository.replaceForPeriod(period, eventValues, OldCustomerService.EVENT_TYPES);
    await this.record(period, "oldCustomer", source, by);
    return { added: values.length, skipped, events: eventValues.length, eventInputs: eventInputs.length };
  }

  async syncChurn(period: string, source: SyncSource, by: string | null = null) {
    const { commissionRuleService, churnService } = this.deps;
    const { start, end } = getDateRangeForPeriod(period);
    const startDate = toSqlDate(start);
    const endDate = toSqlDate(end);

    // Products flagged "churn" in that period's Aturan Komisi decide which services count,
    // and its close-reason table which closings do.
    const rules = await commissionRuleService.getForPeriod(period);
    const serviceIds = rules.products.filter((p) => p.churn).flatMap((p) => p.serviceIds);
    const synced = await churnService.syncFromBilling(serviceIds, startDate, endDate, rules.churnCloseReasons);
    // Conditional waivers (termination paid in installments) due this period.
    const settled = await churnService.settleConditionalWaivers(period, startDate);
    await this.record(period, "churn", source, by);
    return { startDate, endDate, serviceIds, ...synced, ...settled };
  }

  /**
   * Upserts every sales employee from Nusawork and their status row for each
   * period. Only Permanent staff are ever gated on target; everyone else starts
   * at the probation default. With `deactivate` (the cron job only) anyone
   * active who wasn't seen is deactivated, within the safety limit.
   */
  async syncEmployees(
    periods: string[],
    options: { deactivate: boolean; forceDeactivate?: boolean; source: SyncSource; by?: string | null },
  ) {
    const { employeeService, nusaworkService, adminAccessRepository, commissionRuleService, sdrCommissionRuleService } = this.deps;
    const crawledIds: string[] = [];
    const ranges = await Promise.all(
      periods.map(async (period) => {
        const { start, end } = getDateRangeForPeriod(period);
        const [{ targets }, sdrRules] = await Promise.all([
          commissionRuleService.getForPeriod(period),
          sdrCommissionRuleService.getForPeriod(period),
        ]);
        return { period, startDate: toSqlDate(start), endDate: toSqlDate(end), targets, sdrTargets: sdrRules.targets };
      }),
    );

    // Admin access comes only from the ACL (admin_access). Read it first: if the
    // table is missing this fails before anyone gets deactivated.
    const adminIds = new Set((await adminAccessRepository.findAll()).map((a) => a.employee_id));

    const sales = await nusaworkService.getSalesHome();
    for (const employee of sales) {
      await employeeService.upsertEmployee({ ...employee, isAdmin: adminIds.has(employee.employeeId) });
      for (const { startDate, endDate, targets: amTargets, sdrTargets } of ranges) {
        // Joined after this period ended: not part of it (no status, no team count).
        if (!joinedByPeriodEnd(employee.joinDate, endDate)) continue;
        const targets = isSdr(employee.jobPosition) ? sdrTargets : amTargets;
        const status = statusForPeriod(employee.status, employee.signDate, startDate);
        await employeeService.upsertStatusPeriod(
          employee.employeeId,
          startDate,
          endDate,
          status,
          status === "Permanent" ? targets.permanent : targets.probation,
        );
      }
      crawledIds.push(employee.employeeId);
      if (options.source === "cron") console.log("Employee inserted:", employee.employeeId);
    }

    // ACL admins outside the sales hierarchy (head office, a branch's sales admin, ...).
    // Someone removed from the ACL is no longer pulled in, so they get deactivated below.
    const outsideIds = [...adminIds].filter((id) => !crawledIds.includes(id));
    const admins = outsideIds.length > 0 ? await nusaworkService.getEmployeesByIds(outsideIds) : [];
    for (const employee of admins) {
      await employeeService.upsertEmployee({ ...employee, isAdmin: true });
      crawledIds.push(employee.employeeId);
      if (options.source === "cron") console.log("Employee inserted:", employee.employeeId);
    }

    let deactivated = 0;
    if (options.deactivate) {
      // Deactivate any active employee that this run didn't see.
      const activeIds = await employeeService.getActiveEmployeeIds();
      const deactivateIds = activeIds.filter((id) => !crawledIds.includes(id));
      assertSafeDeactivation(activeIds.length, deactivateIds.length, options.forceDeactivate ?? false);
      for (const id of deactivateIds) {
        await employeeService.deactivateEmployee(id);
        console.log("Employee deactivated:", id);
      }
      deactivated = deactivateIds.length;
    }

    for (const period of periods) await this.record(period, "employee", options.source, options.by ?? null);
    return { crawled: crawledIds.length, deactivated };
  }

  // ---- Locking ----

  /**
   * Runs a cron job's work under the sync lock. Waits for a running sync first;
   * if it's still busy after JOB_LOCK_WAIT_SECONDS the run is skipped.
   */
  async runJob(name: string, fn: () => Promise<void>): Promise<void> {
    const result = await this.deps.appDatabase.withNamedLock(SYNC_LOCK, JOB_LOCK_WAIT_SECONDS, fn);
    if (!result.acquired) {
      console.log(`${name}: sync lain masih berjalan setelah ${JOB_LOCK_WAIT_SECONDS} detik — dilewati, dicoba lagi di jadwal berikutnya.`);
    }
  }

  /** Closes a period once no sync is writing (so it never freezes half-pulled data). */
  async closeWhenIdle(period: string, closedBy: string): Promise<void> {
    const result = await this.deps.appDatabase.withNamedLock(SYNC_LOCK, CLOSE_LOCK_WAIT_SECONDS, () =>
      this.deps.periodClosingService.close(period, closedBy),
    );
    if (!result.acquired) {
      throw new ConflictException("Sync data sedang berjalan. Tunggu sampai selesai, lalu tutup periodenya lagi.");
    }
  }

  // ---- "Sync sekarang" ----

  /**
   * Starts a sync of one open period in the background and returns once it holds
   * the lock. Unlike the cron employee crawl it never deactivates anyone.
   */
  async startManual(period: string, by: string): Promise<PeriodSyncRun> {
    if (this.running) {
      throw new ConflictException(`Sync periode ${this.running.period} sedang berjalan. Tunggu sampai selesai.`);
    }
    if (await this.deps.periodClosingService.isClosed(period)) {
      throw new BadRequestException(`Periode ${period} sudah ditutup. Buka kembali periodenya untuk sync ulang.`);
    }

    const run: PeriodSyncRun = {
      period,
      by,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      step: null,
      status: "running",
      error: null,
      warnings: [],
      diff: null,
    };
    this.running = run;

    let signalLocked!: (locked: boolean) => void;
    const locked = new Promise<boolean>((resolve) => (signalLocked = resolve));

    const work = this.deps.appDatabase
      .withNamedLock(SYNC_LOCK, 0, async () => {
        signalLocked(true);
        await this.runManual(run);
      })
      .then((result) => {
        if (!result.acquired) signalLocked(false);
      })
      .catch((error) => {
        // Failing before the lock was taken (e.g. no DB connection) reaches the caller too.
        signalLocked(true);
        run.status = "failed";
        run.error = error instanceof Error ? error.message : String(error);
        run.finishedAt = new Date().toISOString();
        console.error(`Sync periode ${period} gagal:`, error);
      })
      .finally(() => {
        run.step = null;
        if (this.running === run) this.running = null;
      });

    if (!(await locked)) {
      await work;
      throw new ConflictException("Job sync per jam sedang berjalan. Coba lagi beberapa menit lagi.");
    }
    this.runs.set(period, run);
    return run;
  }

  private async runManual(run: PeriodSyncRun): Promise<void> {
    const { period, by } = run;
    // Closed between the click and taking the lock.
    if (await this.deps.periodClosingService.isClosed(period)) {
      throw new Error(`Periode ${period} sudah ditutup.`);
    }
    run.step = "diff";
    const before = await this.capture(period);

    run.step = "employee";
    // Nusawork being down shouldn't block pulling the invoices: the status rows
    // already exist from the hourly crawl, so this step only warns.
    try {
      await this.syncEmployees([period], { deactivate: false, source: "manual", by });
    } catch (error) {
      console.error(`Sync periode ${period}: data karyawan gagal ditarik:`, error);
      run.warnings.push(
        `Data karyawan dari Nusawork gagal ditarik (${error instanceof Error ? error.message : String(error)}); status karyawan memakai hasil job per jam terakhir.`,
      );
    }
    run.step = "newCustomer";
    await this.syncNewCustomer(period, "manual", by);
    run.step = "oldCustomer";
    await this.syncOldCustomer(period, "manual", by);
    run.step = "churn";
    await this.syncChurn(period, "manual", by);

    run.step = "diff";
    const after = await this.capture(period);
    run.diff = this.compare(before, after);
    run.status = "success";
    run.finishedAt = new Date().toISOString();
  }

  async getState(period: string): Promise<PeriodSyncState> {
    const steps = (await this.readLog())[period] ?? {};
    const times = DATA_SYNC_STEPS.map((s) => steps[s]?.at ?? null);
    const lastSyncedAt = times.some((t) => t === null) ? null : (times as string[]).sort()[0]!;
    return {
      period,
      lastSyncedAt,
      steps,
      run: this.runs.get(period) ?? null,
      busy: this.running !== null,
    };
  }

  // ---- Diff ----

  private async capture(period: string): Promise<Capture> {
    const { start, end } = getDateRangeForPeriod(period);
    const [invoices, churn, sales, managers] = await Promise.all([
      this.deps.repository.findSnapshotRows(period),
      this.deps.repository.findChurnRows(toSqlDate(start), toSqlDate(end)),
      this.deps.commissionService.getSalesSummary(period),
      this.deps.commissionService.getManagerSummary(period),
    ]);
    const commissions = new Map<string, { name: string; role: "AM" | "SM"; total: number }>();
    for (const s of sales) commissions.set(`AM:${s.employeeId}`, { name: s.name, role: "AM", total: s.totalCommission });
    for (const m of managers) {
      commissions.set(`SM:${m.employeeId}`, { name: m.name, role: "SM", total: m.managerTotalCommission });
    }
    return { invoices, churn, commissions };
  }

  private compare(before: Capture, after: Capture): PeriodSyncDiff {
    const nameById = new Map<string, string>();
    for (const [key, c] of [...before.commissions, ...after.commissions]) nameById.set(key.slice(3), c.name);
    const salesName = (id: string | null) => (id ? (nameById.get(id) ?? id) : null);
    const num = (v: number | string | null) => (v === null ? 0 : Number(v));

    const invoiceKey = (r: SyncSnapshotRow) => `${r.ai_invoice}:${r.type}:${r.customer_service_id}`;
    const toInvoice = (r: SyncSnapshotRow, b: number | null, a: number | null): SyncInvoiceChange => ({
      aiInvoice: r.ai_invoice,
      type: r.type,
      account: r.customer_service_account,
      customerName: r.customer_name,
      salesName: salesName(r.sales),
      before: b,
      after: a,
    });
    const beforeInv = new Map(before.invoices.map((r) => [invoiceKey(r), r]));
    const afterInv = new Map(after.invoices.map((r) => [invoiceKey(r), r]));
    const added: SyncInvoiceChange[] = [];
    const removed: SyncInvoiceChange[] = [];
    const changed: SyncInvoiceChange[] = [];
    for (const [key, r] of afterInv) {
      const old = beforeInv.get(key);
      if (!old) added.push(toInvoice(r, null, num(r.subscription)));
      else if (Math.abs(num(old.subscription) - num(r.subscription)) >= 0.5 || old.sales !== r.sales) {
        changed.push(toInvoice(r, num(old.subscription), num(r.subscription)));
      }
    }
    for (const [key, r] of beforeInv) if (!afterInv.has(key)) removed.push(toInvoice(r, num(r.subscription), null));

    const toChurn = (r: SyncChurnRow) => ({
      customerServiceId: r.customer_service_id,
      account: r.customer_service_account,
      customerName: r.customer_name,
      salesName: salesName(r.sales_id),
      price: num(r.price),
    });
    const beforeChurn = new Set(before.churn.map((r) => r.customer_service_id));
    const afterChurn = new Set(after.churn.map((r) => r.customer_service_id));

    const sum = (c: Capture) => [...c.commissions.values()].reduce((s, x) => s + x.total, 0);
    const commissions = [];
    for (const key of new Set([...before.commissions.keys(), ...after.commissions.keys()])) {
      const b = before.commissions.get(key);
      const a = after.commissions.get(key);
      const bt = b?.total ?? 0;
      const at = a?.total ?? 0;
      if (Math.abs(bt - at) < 0.5) continue;
      commissions.push({ employeeId: key.slice(3), name: (a ?? b)!.name, role: (a ?? b)!.role, before: bt, after: at });
    }
    commissions.sort((x, y) => Math.abs(y.after - y.before) - Math.abs(x.after - x.before));

    return {
      invoices: {
        before: before.invoices.length,
        after: after.invoices.length,
        added: added.slice(0, DIFF_LIST_LIMIT),
        removed: removed.slice(0, DIFF_LIST_LIMIT),
        changed: changed.slice(0, DIFF_LIST_LIMIT),
      },
      churn: {
        before: before.churn.length,
        after: after.churn.length,
        added: after.churn.filter((r) => !beforeChurn.has(r.customer_service_id)).map(toChurn).slice(0, DIFF_LIST_LIMIT),
        removed: before.churn.filter((r) => !afterChurn.has(r.customer_service_id)).map(toChurn).slice(0, DIFF_LIST_LIMIT),
      },
      totalCommission: { before: sum(before), after: sum(after) },
      commissions: commissions.slice(0, DIFF_LIST_LIMIT),
    };
  }

  // ---- "Terakhir sync" log ----

  private async readLog(): Promise<PeriodSyncLog> {
    const file = Bun.file(this.logPath);
    if (!(await file.exists())) return {};
    try {
      return (await file.json()) as PeriodSyncLog;
    } catch {
      return {};
    }
  }

  /** Only ever called under the sync lock, so the read-modify-write can't race. */
  private async record(period: string, step: SyncStep, source: SyncSource, by: string | null): Promise<void> {
    try {
      const log = await this.readLog();
      log[period] = { ...log[period], [step]: { at: new Date().toISOString(), source, by } };
      // Bun.write creates the data/ directory when it's missing.
      await Bun.write(this.logPath, JSON.stringify(log, null, 2));
    } catch (error) {
      // The pull itself succeeded; a missing timestamp only hides "Terakhir sync".
      console.error("Gagal mencatat waktu sync:", error);
    }
  }
}
