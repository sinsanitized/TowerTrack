import type { VisitStatus } from "@prisma/client";

export function visitStatusColor(status: VisitStatus) {
  switch (status) {
    case "COMPLETED":
      return "GREEN";
    case "MISSED":
      return "RED";
    case "PLANNED":
    case "CONFIRMED":
    case "IN_PROGRESS":
      return "BLUE";
    default:
      return "GRAY";
  }
}
