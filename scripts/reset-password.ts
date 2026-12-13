import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { text } from "node:stream/consumers";

async function main() {
  const [actorEmail, targetEmail, ...extra] = process.argv.slice(2);
  if (!actorEmail || !targetEmail || extra.length || process.stdin.isTTY)
    throw new Error(
      "Pipe the new password on stdin to npm run admin:reset-password -- admin-email target-email",
    );

  const password = (await text(process.stdin)).replace(/\r?\n$/, "");
  if (password.length < 12 || bcrypt.truncates(password))
    throw new Error("Use at least 12 characters and at most 72 UTF-8 bytes.");

  const passwordHash = await bcrypt.hash(password, 12);
  const db = new PrismaClient();
  try {
    await db.$transaction(async (tx) => {
      const actor = await tx.user.findFirstOrThrow({
        where: {
          email: actorEmail.trim().toLowerCase(),
          active: true,
          role: "ADMIN",
        },
        select: { id: true, organizationId: true },
      });
      const account = await tx.user.update({
        where: {
          email: targetEmail.trim().toLowerCase(),
          organizationId: actor.organizationId,
        },
        data: { passwordHash, sessionVersion: { increment: 1 } },
        select: { id: true },
      });
      await tx.auditLog.create({
        data: {
          entityType: "User",
          entityId: account.id,
          action: "PASSWORD_RESET",
          reason: "Password reset by deployment operator",
          changedById: actor.id,
        },
      });
    });
  } finally {
    await db.$disconnect();
  }
  console.log("Password reset. Previous sessions revoked.");
}

main().catch(() => {
  console.error(
    "Password reset failed. Check the operator instructions and verify the administrator and target account.",
  );
  process.exitCode = 1;
});
