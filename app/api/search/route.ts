import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { searchTowers } from "@/lib/tower-search";

const querySchema = z.string().trim().min(2).max(100);

export async function GET(request: Request) {
  const user = await requireUser();
  const query = querySchema.safeParse(
    new URL(request.url).searchParams.get("q"),
  );
  if (!query.success) return NextResponse.json({ items: [] });
  const terms = query.data.split(/\s+/).slice(0, 6);
  const systems = await searchTowers(user.organizationId, terms);
  return NextResponse.json({
    items: systems.map((system) => ({
      id: system.id,
      href: `/systems/${system.id}`,
      title: `${system.building.buildingName} — ${system.systemName}`,
      subtitle: `${system.building.customer.name} · ${system.building.streetAddress} · ${system.internalJobNumber}`,
      keywords: "",
    })),
  });
}
