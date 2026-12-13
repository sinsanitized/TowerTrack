import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it } from "vitest";
import {
  clearLoginFailures,
  loginAccountAttemptKey,
  loginBlocked,
  recordLoginFailure,
} from "@/lib/login-rate-limit";

it("normalizes the account key without retaining the email", () => {
  const key = loginAccountAttemptKey(" Admin@Example.com ");
  expect(key).toBe(loginAccountAttemptKey("admin@example.com"));
  expect(key).toMatch(/^[a-f0-9]{64}$/);
});

const url = process.env.E2E_DATABASE_URL;
describe.skipIf(!url)("PostgreSQL login rate limits", () => {
  const a = url ? new PrismaClient({ datasourceUrl: url }) : undefined;
  const b = url ? new PrismaClient({ datasourceUrl: url }) : undefined;
  afterAll(async () => {
    await Promise.all([a?.$disconnect(), b?.$disconnect()]);
  });

  it("shares the block across connections and expires or clears it", async () => {
    const key = loginAccountAttemptKey(`${randomUUID()}@example.test`);
    const now = new Date();
    const failures = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        recordLoginFailure(index % 2 ? a! : b!, key, now),
      ),
    );
    expect(failures.filter(Boolean)).toHaveLength(1);
    expect(await loginBlocked(a!, key, now)).toBe(true);
    expect(
      await loginBlocked(b!, key, new Date(now.getTime() + 15 * 60_000)),
    ).toBe(false);
    await clearLoginFailures(b!, key);
    expect(await loginBlocked(a!, key, now)).toBe(false);
  });
});

describe.skipIf(!url)("Login timestamps across PostgreSQL time zones", () => {
  const db = url ? new PrismaClient({ datasourceUrl: url }) : undefined;
  afterAll(() => db?.$disconnect());

  it.each(["UTC", "America/New_York"])(
    "stores UTC expiry under %s",
    async (zone) => {
      const key = loginAccountAttemptKey(`${randomUUID()}@example.test`);
      const now = new Date("2030-07-01T03:55:00.000Z");
      await db!.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('TimeZone', ${zone}, true)`;
        for (let index = 0; index < 5; index++)
          await recordLoginFailure(tx, key, now);
        const expiry = new Date("2030-07-01T04:10:00.000Z");
        expect(
          await tx.loginAttempt.findUnique({ where: { key } }),
        ).toMatchObject({ failures: 5, expiresAt: expiry });
        expect(
          await loginBlocked(tx, key, new Date(expiry.getTime() - 1)),
        ).toBe(true);
        expect(await loginBlocked(tx, key, expiry)).toBe(false);
        await clearLoginFailures(tx, key);
      });
    },
  );
});
