import { randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { afterAll, describe, expect, it, vi } from "vitest";
import { updateUserRoleAction } from "@/app/actions/users";
import { db } from "@/lib/db";
import { assertDestructiveSeedAllowed } from "@/lib/destructive-database-guard";

const request = vi.hoisted(() => ({
  token: "",
  secret: "isolated-authorization-test-secret",
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: request.token }) }),
}));

vi.mock("@/lib/db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  return {
    db: new PrismaClient({ datasourceUrl: process.env.E2E_DATABASE_URL }),
  };
});

const url = process.env.E2E_DATABASE_URL;
describe.skipIf(!url)("Server Action authorization on PostgreSQL", () => {
  afterAll(() => db.$disconnect());

  it("rejects a read-only caller and a foreign user ID without changing either role", async () => {
    assertDestructiveSeedAllowed({ DATABASE_URL: url });
    const previousSecret = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = request.secret;
    try {
      const local = await db.organization.create({
        data: { name: "Authorization test organization" },
      });
      const foreign = await db.organization.create({
        data: { name: "Foreign authorization test organization" },
      });
      const createUser = (
        organizationId: string,
        role: "ADMIN" | "READ_ONLY",
      ) =>
        db.user.create({
          data: {
            email: `${randomUUID()}@example.test`,
            name: "Authorization fixture",
            passwordHash: "Unused test hash",
            organizationId,
            role,
          },
        });
      const admin = await createUser(local.id, "ADMIN");
      const reader = await createUser(local.id, "READ_ONLY");
      const outsider = await createUser(foreign.id, "READ_ONLY");
      const call = async (actorId: string, targetId: string) => {
        request.token = await new SignJWT({ sessionVersion: 0 })
          .setProtectedHeader({ alg: "HS256" })
          .setSubject(actorId)
          .setExpirationTime("5m")
          .sign(new TextEncoder().encode(request.secret));
        const body = new FormData();
        body.set("userId", targetId);
        body.set("role", "ADMIN");
        return updateUserRoleAction(body);
      };

      await expect(call(reader.id, reader.id)).rejects.toThrow("permission");
      await expect(call(admin.id, outsider.id)).rejects.toMatchObject({
        code: "P2025",
      });
      expect(
        await db.user.findMany({
          where: { id: { in: [reader.id, outsider.id] } },
          select: { role: true },
        }),
      ).toEqual([{ role: "READ_ONLY" }, { role: "READ_ONLY" }]);
      expect(
        await db.auditLog.count({
          where: {
            entityType: "User",
            entityId: { in: [reader.id, outsider.id] },
          },
        }),
      ).toBe(0);
    } finally {
      if (previousSecret === undefined) delete process.env.AUTH_SECRET;
      else process.env.AUTH_SECRET = previousSecret;
    }
  });
});
