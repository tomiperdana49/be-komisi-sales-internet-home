import { container } from "../container";
import { resolveJobPeriods } from "./job-periods";

async function run() {
  await container.periodSyncService.runJob("old-customer-db", async () => {
    // Periods are resolved under the lock: one closed while waiting is skipped.
    for (const period of await resolveJobPeriods()) {
      console.log(`Mengambil data billing (old customer) untuk periode "${period}"...`);
      const r = await container.periodSyncService.syncOldCustomer(period, "cron");
      console.log(
        `Selesai. Ditambahkan: ${r.added}, dilewati: ${r.skipped}. ` + `Event: ${r.events} dari ${r.eventInputs} invoice.`,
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
