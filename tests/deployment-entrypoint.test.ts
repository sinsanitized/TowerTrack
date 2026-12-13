import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it.each([
  [
    { AUTH_SECRET: "replace-with-at-least-32-random-characters" },
    /AUTH_SECRET/,
  ],
  [{ E2E_TEST_MODE: "true" }, /test mode/],
  [{ TOWERTRACK_TEST_CLOCK: "enabled" }, /test clock/],
  [{ DEMO_MODE: "true" }, /demo mode/],
  [{ SEED_ON_EMPTY: "true" }, /demo seeding/],
  [{ DATABASE_URL: "" }, /DATABASE_URL/],
  [
    { DATABASE_URL: "postgresql://test:[PASSWORD]@localhost/test" },
    /example DATABASE_URL/,
  ],
])(
  "rejects unsafe startup settings before database commands",
  (override, error) => {
    const result = spawnSync("/bin/sh", ["docker-entrypoint.sh"], {
      env: {
        NODE_ENV: "production",
        PATH: "/nonexistent",
        AUTH_SECRET: "isolated-entrypoint-test-secret-value",
        DATABASE_URL: "postgresql://unreachable@localhost/entrypoint_test",
        ...override,
      },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(error);
  },
);
