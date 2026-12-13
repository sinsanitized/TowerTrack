import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { assertDestructiveSeedAllowed } from "../lib/destructive-database-guard";

const databaseUrl = process.env.E2E_DATABASE_URL;
assertDestructiveSeedAllowed({ DATABASE_URL: databaseUrl });
const db = new PrismaClient({ datasourceUrl: databaseUrl });
const adminEmail = process.env.INITIAL_ADMIN_EMAIL ?? "admin@towertrack.local";
const adminPassword = process.env.INITIAL_ADMIN_PASSWORD ?? "ChangeMe123!";

test.afterAll(() => db.$disconnect());

function login(request: APIRequestContext, email: string, password: string) {
  return request.post("/api/login", {
    form: { email, password },
    maxRedirects: 0,
  });
}

async function sessionHeaders(
  request: APIRequestContext,
  email: string,
  password: string,
) {
  const response = await login(request, email, password);
  expect(response.headers().location).toBe("/");
  const cookie = response.headers()["set-cookie"]?.split(";")[0];
  if (!cookie) throw new Error("The test login did not issue a session.");
  return { cookie };
}

test("direct import requests enforce role and tenant boundaries", async ({
  page,
  playwright,
  baseURL,
}) => {
  const other = await db.organization.create({
    data: {
      name: "Isolated authorization fixture",
      users: {
        create: {
          name: "Other organization user",
          email: `foreign-${randomUUID()}@example.test`,
          passwordHash: await bcrypt.hash("ForeignFixture2026!", 4),
          role: "READ_ONLY",
        },
      },
    },
    include: { users: true },
  });
  const batch = await db.legacyImportBatch.create({
    data: {
      organizationId: other.id,
      importedById: other.users[0].id,
      filename: "fixture.xlsx",
      previewCounts: {},
      mapping: {},
      fileHash: randomUUID(),
    },
  });
  const readOnly = await playwright.request.newContext({ baseURL });
  try {
    // Send the secure cookie explicitly because the disposable server uses HTTP.
    const readOnlyHeaders = await sessionHeaders(
      readOnly,
      "demo@towertrack.local",
      "DemoOnly123!",
    );
    expect(
      (
        await readOnly.post("/api/import/legacy-excel/confirm", {
          data: { batchId: batch.id, selectedRowIds: ["fixture"] },
          headers: readOnlyHeaders,
          maxRedirects: 0,
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await readOnly.post("/api/import/systems", {
          headers: readOnlyHeaders,
          maxRedirects: 0,
        })
      ).status(),
    ).toBe(403);

    const adminHeaders = await sessionHeaders(
      page.request,
      adminEmail,
      adminPassword,
    );
    expect(
      (
        await page.request.post("/api/import/legacy-excel/rollback", {
          data: { batchId: batch.id },
          headers: adminHeaders,
          maxRedirects: 0,
        })
      ).status(),
    ).toBe(400);
    expect(
      await db.legacyImportBatch.findUniqueOrThrow({ where: { id: batch.id } }),
    ).toMatchObject({ status: "PREVIEWED", rolledBackAt: null });
  } finally {
    await readOnly.dispose();
  }
});

test("login throttles direct requests and rejects oversized bodies", async ({
  request,
}) => {
  const email = `failed-${randomUUID()}@example.test`;
  for (let attempt = 1; attempt <= 6; attempt++) {
    const response = await login(request, email, "wrong");
    expect(response.headers().location).toBe(
      attempt < 5 ? "/login?error=1" : "/login?error=rate-limited",
    );
  }
  const oversized = await login(request, email, "x".repeat(9_000));
  expect(oversized.status()).toBe(413);
});

test("password reset is audited and revokes a previously issued session", async ({
  request,
}) => {
  const actor = await db.user.findUniqueOrThrow({
    where: { email: adminEmail },
  });
  const email = `reset-${randomUUID()}@example.test`;
  const account = await db.user.create({
    data: {
      organizationId: actor.organizationId,
      name: "Password reset fixture",
      email,
      passwordHash: await bcrypt.hash("PreviousPassword2026!", 4),
      role: "READ_ONLY",
    },
  });
  const previousSession = await sessionHeaders(
    request,
    email,
    "PreviousPassword2026!",
  );
  expect(
    (
      await request.get("/api/search?q=park", {
        headers: previousSession,
        maxRedirects: 0,
      })
    ).status(),
  ).toBe(200);
  const reset = spawnSync(
    "npx",
    ["--no-install", "tsx", "scripts/reset-password.ts", actor.email, email],
    {
      input: "ReplacementPassword2026!\n",
      env: { ...process.env, DATABASE_URL: databaseUrl },
      encoding: "utf8",
    },
  );
  expect(reset.status, reset.stderr).toBe(0);
  expect(
    (
      await request.get("/api/search?q=park", {
        headers: previousSession,
        maxRedirects: 0,
      })
    ).status(),
  ).toBe(307);
  expect(
    (await login(request, email, "PreviousPassword2026!")).headers().location,
  ).toBe("/login?error=1");
  expect(
    (await login(request, email, "ReplacementPassword2026!")).headers()
      .location,
  ).toBe("/");
  expect(
    await db.auditLog.findFirst({
      where: {
        entityType: "User",
        entityId: account.id,
        action: "PASSWORD_RESET",
        changedById: actor.id,
      },
    }),
  ).not.toBeNull();
});
