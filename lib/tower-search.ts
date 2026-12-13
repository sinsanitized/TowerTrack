import { db } from "@/lib/db";

export async function searchTowers(organizationId: string, terms: string[]) {
  return db.coolingTowerSystem.findMany({
    where: {
      active: true,
      deletedAt: null,
      building: {
        active: true,
        deletedAt: null,
        customer: {
          organizationId: organizationId,
          active: true,
          deletedAt: null,
        },
      },
      AND: terms.map((term) => ({
        OR: [
          { internalJobNumber: { contains: term, mode: "insensitive" } },
          { systemName: { contains: term, mode: "insensitive" } },
          { serialNumber: { contains: term, mode: "insensitive" } },
          { registrationNumber: { contains: term, mode: "insensitive" } },
          { NYCSystemId: { contains: term, mode: "insensitive" } },
          { NYSSystemId: { contains: term, mode: "insensitive" } },
          {
            building: {
              buildingName: { contains: term, mode: "insensitive" },
            },
          },
          {
            building: {
              streetAddress: { contains: term, mode: "insensitive" },
            },
          },
          {
            building: { city: { contains: term, mode: "insensitive" } },
          },
          {
            building: { postalCode: { contains: term, mode: "insensitive" } },
          },
          {
            building: {
              customer: { name: { contains: term, mode: "insensitive" } },
            },
          },
          {
            building: {
              customer: {
                accountNumber: { contains: term, mode: "insensitive" },
              },
            },
          },
        ],
      })),
    },
    select: {
      id: true,
      internalJobNumber: true,
      systemName: true,
      building: {
        select: {
          buildingName: true,
          streetAddress: true,
          customer: { select: { name: true } },
        },
      },
    },
    orderBy: [{ building: { buildingName: "asc" } }, { systemName: "asc" }],
    take: 8,
  });
}
