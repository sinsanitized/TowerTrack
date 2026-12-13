import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
type LoginAttemptStore = Pick<PrismaClient, "loginAttempt" | "$queryRaw">;

export function loginAccountAttemptKey(email: string) {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

export async function loginBlocked(
  store: LoginAttemptStore,
  key: string,
  now = new Date(),
) {
  return Boolean(
    await store.loginAttempt.findFirst({
      where: { key, failures: { gte: MAX_FAILURES }, expiresAt: { gt: now } },
      select: { key: true },
    }),
  );
}

export async function recordLoginFailure(
  store: LoginAttemptStore,
  key: string,
  now = new Date(),
) {
  const expiresAt = new Date(now.getTime() + WINDOW_MS);
  await store.loginAttempt.deleteMany({ where: { expiresAt: { lte: now } } });
  const [attempt] = await store.$queryRaw<{ failures: number }[]>`
    INSERT INTO "LoginAttempt" ("key", "failures", "expiresAt")
    VALUES (${key}, 1, (${expiresAt}::timestamptz AT TIME ZONE 'UTC'))
    ON CONFLICT ("key") DO UPDATE SET
      "failures" = CASE
        WHEN "LoginAttempt"."expiresAt" <= (${now}::timestamptz AT TIME ZONE 'UTC') THEN 1
        ELSE LEAST("LoginAttempt"."failures" + 1, ${MAX_FAILURES})
      END,
      "expiresAt" = CASE WHEN "LoginAttempt"."expiresAt" <= (${now}::timestamptz AT TIME ZONE 'UTC')
        OR "LoginAttempt"."failures" = ${MAX_FAILURES - 1}
        THEN (${expiresAt}::timestamptz AT TIME ZONE 'UTC') ELSE "LoginAttempt"."expiresAt" END
    RETURNING "failures"
  `;
  return attempt.failures >= MAX_FAILURES;
}

export async function clearLoginFailures(
  store: LoginAttemptStore,
  key: string,
) {
  await store.loginAttempt.deleteMany({ where: { key } });
}
