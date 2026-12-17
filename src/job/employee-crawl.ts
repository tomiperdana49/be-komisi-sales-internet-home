import { container } from "../container";
import { resolveJobPeriods } from "./job-periods";
import { FORCE_DEACTIVATE_ARG } from "../helper/employee-crawl-guard.helper";

async function run() {
  await container.periodSyncService.runJob("employee-crawl", async () => {
    // Closed periods keep their status rows untouched (resolveJobPeriods leaves them out),
    // but employees are still upserted and departures deactivated.
    const periods = await resolveJobPeriods();
    const { crawled, deactivated } = await container.periodSyncService.syncEmployees(periods, {
      deactivate: true,
      forceDeactivate: process.argv.includes(FORCE_DEACTIVATE_ARG),
      source: "cron",
    });
    console.log(`Selesai. Di-crawl: ${crawled}, dinonaktifkan: ${deactivated}.`);
  });
  await container.closeConnections();
}

run().catch(async (error) => {
  console.error("Job gagal:", error);
  await container.closeConnections().catch(() => {});
  process.exit(1);
});
