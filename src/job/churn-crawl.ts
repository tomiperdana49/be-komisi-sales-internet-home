import { container } from "../container";
import { resolveJobPeriods } from "./job-periods";

async function run() {
  await container.periodSyncService.runJob("churn-crawl", async () => {
    // Periods are resolved under the lock: one closed while waiting is skipped.
    for (const period of await resolveJobPeriods()) {
      const r = await container.periodSyncService.syncChurn(period, "cron");
      console.log(
        `Periode ${r.startDate} s.d. ${r.endDate} (ServiceId: ${r.serviceIds.join(", ") || "-"}). ` +
          `Selesai. Disinkronkan: ${r.synced}, dihapus (orphan): ${r.deleted}, dibebaskan via Log Call: ${r.waived}, ` +
          `dibatalkan: ${r.reinstated}, bersyarat jatuh tempo: ${r.deducted} dipotong, ${r.settled} lunas.`,
      );
    }
  });
  await container.closeConnections();
}

run().catch(async (error) => {
  console.error("Job gagal:", error);
  await container.closeConnections().catch(() => {});
  process.exit(1);
});
