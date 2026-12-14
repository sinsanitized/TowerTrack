import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  cancelCleaningJobAction,
  completeAddVisitAction,
  completeCleaningTowerAction,
  completeCleaningTowersAction,
  createCleaningJobAction,
} from "@/app/actions/scheduling";
import {
  correctServiceEventAction,
  voidServiceEventAction,
} from "@/app/actions/service-event-history";
import { recordServiceEventAction } from "@/app/actions/service-events";
import { db } from "@/lib/db";
import { asUtc } from "@/lib/date";
import { assertDestructiveSeedAllowed } from "@/lib/destructive-database-guard";
import {
  confirmLegacyImport,
  previewLegacyImport,
  rollbackLegacyImport,
} from "@/lib/legacy-import/service";
import { lockSystemCompliance } from "@/lib/obligation-projections";

const request = vi.hoisted(() => ({
  user: { id: "", organizationId: "", role: "ADMIN" },
}));
vi.mock("@/lib/auth", () => ({ requireRole: async () => request.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (href: string) => {
    throw new Error(`REDIRECT ${href}`);
  },
}));
vi.mock("@/lib/db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  return {
    db: new PrismaClient({ datasourceUrl: process.env.E2E_DATABASE_URL }),
  };
});

const url = process.env.E2E_DATABASE_URL;
const day = "2026-07-13";

function form(fields: Record<string, string | string[]>) {
  const data = new FormData();
  for (const [key, values] of Object.entries(fields))
    for (const value of typeof values === "string" ? [values] : values)
      data.append(key, value);
  return data;
}

async function fixture() {
  assertDestructiveSeedAllowed({ DATABASE_URL: url });
  const admin = await db.user.findFirstOrThrow({
    where: {
      email: process.env.INITIAL_ADMIN_EMAIL ?? "admin@towertrack.local",
      role: "ADMIN",
    },
  });
  request.user = {
    id: admin.id,
    organizationId: admin.organizationId,
    role: admin.role,
  };
  const building = await db.building.findFirstOrThrow({
    where: {
      customer: { organizationId: admin.organizationId },
      systems: { some: { active: true } },
    },
    orderBy: { id: "asc" },
    include: {
      systems: {
        where: { active: true, deletedAt: null },
        orderBy: { id: "asc" },
      },
    },
  });
  return building;
}

async function schedule(
  building: Awaited<ReturnType<typeof fixture>>,
  ids: string[],
) {
  const notes = randomUUID();
  await expect(
    createCleaningJobAction(
      form({
        buildingId: building.id,
        scopeMode: "SELECTED_TOWERS",
        towerIds: ids,
        addDate: "2026-07-11",
        cleaningDate: day,
        notes,
      }),
    ),
  ).rejects.toThrow("REDIRECT");
  return db.cleaningJob.findFirstOrThrow({
    where: { buildingId: building.id, notes },
    include: { towers: true },
  });
}

function recordedCleaning(jobId: string) {
  return db.serviceEvent.findMany({
    where: { details: { path: ["cleaningJobId"], equals: jobId } },
  });
}

describe.skipIf(!url)("Concurrent operational writes on PostgreSQL", () => {
  afterAll(() => db.$disconnect());

  it("records one chemical addition and one cleaning across concurrent retries", async () => {
    const building = await fixture();
    const systemId = building.systems[0].id;
    const job = await schedule(building, [systemId]);
    const add = () =>
      completeAddVisitAction(
        form({ jobId: job.id, completionDate: "2026-07-11" }),
      );
    const single = () =>
      completeCleaningTowerAction(
        form({ jobId: job.id, systemId, completionDate: day }),
      );
    const bulk = () =>
      completeCleaningTowersAction(
        form({ jobId: job.id, systemIds: [systemId], completionDate: day }),
      );
    await Promise.all([
      expect(add()).rejects.toThrow("REDIRECT"),
      expect(add()).rejects.toThrow("REDIRECT"),
    ]);
    await Promise.all([
      expect(single()).rejects.toThrow("REDIRECT"),
      expect(bulk()).rejects.toThrow("REDIRECT"),
    ]);
    await expect(
      completeAddVisitAction(
        form({ jobId: job.id, completionDate: "2026-07-10" }),
      ),
    ).rejects.toThrow("different completion date");
    await expect(
      completeCleaningTowersAction(
        form({
          jobId: job.id,
          systemIds: [systemId],
          completionDate: "2026-07-12",
        }),
      ),
    ).rejects.toThrow("different cleaning record");
    const records = await recordedCleaning(job.id);
    expect(records).toHaveLength(1);
    expect(
      await db.cleaningJobTower.findUniqueOrThrow({
        where: { id: job.towers[0].id },
      }),
    ).toMatchObject({ completedByServiceEventId: records[0].id });
    expect(
      await db.auditLog.count({
        where: { entityId: job.id, action: "ADD_VISIT_COMPLETED" },
      }),
    ).toBe(1);
    expect(
      await db.auditLog.count({
        where: { entityId: job.towers[0].id, action: "CLEANING_COMPLETED" },
      }),
    ).toBe(1);
  });

  it("leaves cancellation and completion consistent regardless of which transaction wins", async () => {
    const building = await fixture();
    const systemId = building.systems[0].id;
    const job = await schedule(building, [systemId]);
    const results = await Promise.allSettled([
      completeCleaningTowerAction(
        form({ jobId: job.id, systemId, completionDate: day }),
      ),
      cancelCleaningJobAction(
        form({
          jobId: job.id,
          cancel: "CLEAN_ONLY",
          reason: "Fixture cancellation",
        }),
      ),
    ]);
    expect(results[1]).toMatchObject({
      status: "rejected",
      reason: expect.objectContaining({
        message: expect.stringContaining("REDIRECT"),
      }),
    });
    const visit = await db.visit.findUniqueOrThrow({
      where: { id: job.cleaningVisitId },
      include: { activities: true },
    });
    const done = visit.status === "COMPLETED";
    expect(visit.status).toBe(done ? "COMPLETED" : "CANCELLED");
    expect(visit.activities[0].status).toBe(visit.status);
    expect(await recordedCleaning(job.id)).toHaveLength(done ? 1 : 0);
    expect(results[0]).toMatchObject({
      status: "rejected",
      reason: expect.objectContaining({
        message: expect.stringContaining(
          done ? "REDIRECT" : "cancelled cleaning visit",
        ),
      }),
    });
  });

  it("keeps Calendar evidence linked through a date correction and a void", async () => {
    const building = await fixture();
    const systemId = building.systems[0].id;
    const job = await schedule(building, [systemId]);
    await expect(
      completeCleaningTowerAction(
        form({
          jobId: job.id,
          systemId,
          completionDate: day,
        }),
      ),
    ).rejects.toThrow("REDIRECT");
    const [original] = await recordedCleaning(job.id);
    const correctedDate = "2026-07-12";
    await expect(
      correctServiceEventAction(
        form({
          eventId: original.id,
          eventType: "CLEANING_COMPLETED",
          eventDate: correctedDate,
          reason: "Corrected field service date",
        }),
      ),
    ).rejects.toThrow("REDIRECT");
    const replacement = await db.serviceEvent.findUniqueOrThrow({
      where: { correctedFromEventId: original.id },
    });
    const visit = () =>
      db.visit.findUniqueOrThrow({
        where: { id: job.cleaningVisitId },
        include: { activities: true },
      });
    const tower = () =>
      db.cleaningJobTower.findUniqueOrThrow({
        where: { id: job.towers[0].id },
      });
    expect(await tower()).toMatchObject({
      completedByServiceEventId: replacement.id,
    });
    const corrected = await visit();
    expect(corrected.performedDate?.toISOString().slice(0, 10)).toBe(
      correctedDate,
    );
    expect(
      corrected.activities[0].performedDate?.toISOString().slice(0, 10),
    ).toBe(correctedDate);

    await expect(
      voidServiceEventAction(
        form({
          eventId: replacement.id,
          confirmVoid: "yes",
          reason: "Invalid cleaning evidence",
        }),
      ),
    ).rejects.toThrow("REDIRECT");
    expect(await tower()).toMatchObject({ completedByServiceEventId: null });
    expect(await visit()).toMatchObject({
      status: "PLANNED",
      performedDate: null,
      activities: [{ status: "PLANNED", performedDate: null }],
    });
    expect(
      (await recordedCleaning(job.id)).map(({ status }) => status).sort(),
    ).toEqual(["CORRECTED", "VOIDED"]);
  });

  it("rolls back the entire bulk completion if a later tower cannot be recorded", async () => {
    const building = await fixture();
    const ids = building.systems.slice(0, 2).map(({ id }) => id);
    expect(ids).toHaveLength(2);
    const job = await schedule(building, ids);
    await db.visitActivity.updateMany({
      where: { visitId: job.cleaningVisitId, coolingTowerSystemId: ids[1] },
      data: { status: "CANCELLED" },
    });
    await expect(
      completeCleaningTowersAction(
        form({
          jobId: job.id,
          systemIds: ids,
          completionDate: day,
        }),
      ),
    ).rejects.toThrow("exactly one pending cleaning activity");
    expect(await recordedCleaning(job.id)).toHaveLength(0);
    expect(
      await db.cleaningJobTower.count({
        where: { cleaningJobId: job.id, completedByServiceEventId: null },
      }),
    ).toBe(2);
    expect(
      await db.visitActivity.count({
        where: { visitId: job.cleaningVisitId, status: "COMPLETED" },
      }),
    ).toBe(0);
    expect(
      await db.auditLog.count({
        where: {
          entityId: { in: job.towers.map(({ id }) => id) },
          action: "CLEANING_COMPLETED",
        },
      }),
    ).toBe(0);
  });

  it("preserves separate work while deduplicating retries of one recorder form", async () => {
    const building = await fixture();
    const systemId = building.systems[0].id;
    const submissionId = randomBytes(16).toString("hex");
    const secondId = randomBytes(16).toString("hex");
    const save = (id: string) =>
      recordServiceEventAction(
        form({
          systemId,
          submissionId: id,
          eventType: "CLEANING_COMPLETED",
          eventDate: day,
        }),
      );
    await Promise.all([
      expect(save(submissionId)).rejects.toThrow("REDIRECT"),
      expect(save(submissionId)).rejects.toThrow("REDIRECT"),
    ]);
    await expect(save(secondId)).rejects.toThrow("REDIRECT");
    const records = await db.serviceEvent.findMany({
      where: {
        coolingTowerSystemId: systemId,
        submissionId: { in: [submissionId, secondId] },
      },
    });
    expect(records).toHaveLength(2);
    expect(
      await db.auditLog.count({
        where: {
          entityId: { in: records.map(({ id }) => id) },
          action: "CREATED",
        },
      }),
    ).toBe(2);
  });

  it("rejects stale and changed recorder submissions without duplicating the event or audit", async () => {
    const building = await fixture();
    const systemId = building.systems[0].id;
    const submissionId = randomBytes(16).toString("hex");
    const fields = {
      systemId,
      submissionId,
      eventType: "CLEANING_COMPLETED",
      eventDate: day,
      notes: "Original completion notes",
    };
    const save = (changes: Record<string, string> = {}) =>
      recordServiceEventAction(form({ ...fields, ...changes }));
    await expect(save({ submissionId: "" })).rejects.toThrow(
      /submissionWarning=1.*out\+of\+date/,
    );
    const original = await Promise.allSettled([
      save(),
      save({ notes: "A competing edit" }),
    ]);
    const redirects = original.map((result) =>
      result.status === "rejected" ? String(result.reason) : "",
    );
    expect(
      redirects.filter((value) => value.includes("submissionWarning=1")),
    ).toHaveLength(1);
    expect(redirects.filter((value) => value.includes("?event="))).toHaveLength(
      1,
    );
    const where = { coolingTowerSystemId: systemId, submissionId };
    const saved = await db.serviceEvent.findFirstOrThrow({ where });
    await expect(save({ notes: saved.notes! })).rejects.toThrow(
      /already\+saved/,
    );
    await expect(
      save({ notes: saved.notes!, eventDate: "2026-07-12" }),
    ).rejects.toThrow(/submissionWarning=1.*different\+details/);
    await expect(
      voidServiceEventAction(
        form({
          eventId: saved.id,
          confirmVoid: "yes",
          reason: "Invalidate test completion",
        }),
      ),
    ).rejects.toThrow("REDIRECT");
    await expect(save({ notes: saved.notes! })).rejects.toThrow(
      /submissionWarning=1.*corrected\+or\+voided/,
    );
    expect(await db.serviceEvent.count({ where })).toBe(1);
    expect(
      await db.auditLog.count({
        where: { entityId: saved.id, action: "CREATED" },
      }),
    ).toBe(1);

    const legacyKey = randomBytes(16).toString("hex");
    const legacy = await db.serviceEvent.create({
      data: {
        coolingTowerSystemId: systemId,
        recordedById: request.user.id,
        submissionId: legacyKey,
        eventType: "CLEANING_COMPLETED",
        eventDate: asUtc(day),
        notes: fields.notes,
      },
    });
    await expect(save({ submissionId: legacyKey })).rejects.toThrow(
      /submissionWarning=1.*already\+used/,
    );
    expect(
      await db.serviceEvent.count({
        where: { ...where, submissionId: legacyKey },
      }),
    ).toBe(1);
    expect(await db.auditLog.count({ where: { entityId: legacy.id } })).toBe(0);
  });

  it("serializes import confirmations and retains a record committed before rollback", async () => {
    assertDestructiveSeedAllowed({ DATABASE_URL: url });
    const organization = await db.organization.create({
      data: { name: "Import concurrency fixture" },
    });
    const importer = await db.user.create({
      data: {
        organizationId: organization.id,
        name: "Fixture importer",
        email: `${randomUUID()}@example.test`,
        passwordHash: "Unused fixture hash",
        role: "ADMIN",
      },
    });
    request.user = {
      id: importer.id,
      organizationId: organization.id,
      role: importer.role,
    };

    const profile = await db.ruleProfile.findUniqueOrThrow({
      where: { id: "nyc-2026" },
    });
    const workbook = unzipSync(
      await readFile("tests/fixtures/legacy-import-sanitized.xlsx"),
    );
    const key = "docProps/core.xml";
    workbook[key] = strToU8(
      strFromU8(workbook[key]).replace(
        "</cp:coreProperties>",
        `<!-- ${randomUUID()} --></cp:coreProperties>`,
      ),
    );
    const preview = await previewLegacyImport({
      buffer: Buffer.from(zipSync(workbook)),
      filename: "concurrency-fixture.xlsx",
      user: request.user,
      defaults: {
        jurisdictionId: profile.jurisdictionId!,
        ruleProfileId: profile.id,
        city: "New York",
        state: "NY",
        postalCode: "",
        routeZone: "Fixture",
      },
    });
    const batchId = preview.id;
    const readyRows = await db.legacyImportRow.findMany({
      where: { batchId, status: { in: ["READY", "READY_WITH_WARNINGS"] } },
      orderBy: { sourceRow: "asc" },
    });
    expect(readyRows.length).toBeGreaterThanOrEqual(2);
    const batch = await db.legacyImportBatch.findUniqueOrThrow({
      where: { id: batchId },
    });
    await db.customer.create({
      data: {
        organizationId: request.user.organizationId,
        name: "Fixture account-number collision",
        accountNumber: `LEG-${batch.fileHash.slice(0, 8)}-${readyRows[1].sourceRow}`,
      },
    });
    const confirm = () =>
      confirmLegacyImport({
        batchId,
        selectedRowIds: readyRows.slice(0, 2).map(({ id }) => id),
        user: request.user,
      });
    const confirmations = await Promise.allSettled([confirm(), confirm()]);
    expect(confirmations.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(
      confirmations.find(({ status }) => status === "fulfilled"),
    ).toMatchObject({
      value: {
        status: "PARTIAL",
        systemsCreated: 1,
        errors: [expect.stringContaining(`Row ${readyRows[1].sourceRow}`)],
      },
    });
    expect(
      await db.legacyImportRow.findUniqueOrThrow({
        where: { id: readyRows[1].id },
      }),
    ).toMatchObject({ createdSystemId: null });
    const row = await db.legacyImportRow.findUniqueOrThrow({
      where: { id: readyRows[0].id },
    });
    expect(row.status).toBe("IMPORTED");

    let locked!: () => void;
    const lockAcquired = new Promise<void>((resolve) => {
      locked = resolve;
    });
    let write!: () => void;
    const continueWrite = new Promise<void>((resolve) => {
      write = resolve;
    });
    const writer = db.$transaction(async (tx) => {
      await lockSystemCompliance(tx, row.createdSystemId!);
      locked();
      await continueWrite;
      return tx.serviceEvent.create({
        data: {
          coolingTowerSystemId: row.createdSystemId!,
          recordedById: request.user.id,
          eventType: "CLEANING_COMPLETED",
          eventDate: asUtc(day),
        },
      });
    });
    await lockAcquired;
    const rollback = rollbackLegacyImport({ batchId, user: request.user });
    write();
    const [event, result] = await Promise.all([writer, rollback]);
    expect(result).toMatchObject({
      rolledBack: 0,
      blocked: [expect.stringContaining("edited or referenced")],
    });
    expect(await db.serviceEvent.count({ where: { id: event.id } })).toBe(1);
  });
});
