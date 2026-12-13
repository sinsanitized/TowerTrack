import { PrismaClient } from "@prisma/client";
import { dateOnly } from "../lib/date";
import {
  assertLocalProjectionRestore,
  compareProjectionOnRestore,
} from "../lib/projection-reconciliation";

async function main() {
  const [organizationId, asOf, ...extra] = process.argv.slice(2);
  const databaseUrl = process.env.PROJECTION_RESTORE_DATABASE_URL;
  if (!databaseUrl || !organizationId || !asOf || extra.length)
    throw new Error(
      "Set PROJECTION_RESTORE_DATABASE_URL and pass organization ID and YYYY-MM-DD.",
    );
  assertLocalProjectionRestore(databaseUrl);
  const today = dateOnly(asOf);
  const db = new PrismaClient({ datasourceUrl: databaseUrl });
  try {
    await db.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { id: true },
    });
    const towers = await db.coolingTowerSystem.findMany({
      where: { building: { customer: { organizationId } } },
      orderBy: { id: "asc" },
      select: { id: true },
    });
    let mismatches = 0;
    let failures = 0;
    for (const { id } of towers) {
      try {
        const differences = await compareProjectionOnRestore(db, id, today);
        if (differences.length) {
          mismatches++;
          console.log(JSON.stringify({ towerId: id, differences }));
        }
      } catch {
        failures++;
        console.log(JSON.stringify({ towerId: id, error: "Replay failed" }));
      }
    }
    console.log(
      JSON.stringify({
        asOf: today,
        checked: towers.length,
        mismatches,
        failures,
      }),
    );
    process.exitCode = failures ? 2 : mismatches ? 1 : 0;
  } finally {
    await db.$disconnect();
  }
}

main().catch(() => {
  console.error(
    "Projection comparison failed. Check the disposable database, organization ID, and as-of date.",
  );
  process.exitCode = 2;
});
