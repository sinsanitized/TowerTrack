import { Prisma } from "@prisma/client";

// JSON path comparisons on a missing key yield SQL NULL. Treat missing
// provenance fields as ordinary events, consistent with the replay predicate.
export const verifiedServiceEventWhere = {
  status: "ACTIVE",
  OR: [
    { details: { path: ["source"], equals: Prisma.AnyNull } },
    { details: { path: ["source"], not: "LEGACY_EXCEL" } },
    { details: { path: ["verificationStatus"], equals: Prisma.AnyNull } },
    { details: { path: ["verificationStatus"], not: "UNVERIFIED" } },
  ],
} satisfies Prisma.ServiceEventWhereInput;
