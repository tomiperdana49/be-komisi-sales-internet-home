import { container } from "../container";
import { resolveJobPeriods } from "./job-periods";

async function run() {
  await container.periodSyncService.runJob("new-customer-db", async () => {
    // Periods are resolved under the lock: one closed while waiting is skipped.
    for (const period of await resolveJobPeriods()) {
      console.log(`Mengambil data billing untuk periode "${period}"...`);
      const { added, skipped } = await container.periodSyncService.syncNewCustomer(period, "cron");
      console.log(`Selesai. Ditambahkan: ${added}, dilewati: ${skipped}.`);
    }
  });
  await container.closeConnections();
}

run().catch(async (error) => {
  console.error("Job gagal:", error);
  await container.closeConnections().catch(() => {});
  process.exit(1);
});
