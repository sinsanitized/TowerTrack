import { readRequestBody } from "@/lib/request-body";
import { UserRole } from "@prisma/client";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { rollbackLegacyImport } from "@/lib/legacy-import/service";

export async function POST(request: Request) {
  const user = await requireUser();
  if (user.role !== UserRole.ADMIN)
    return Response.json({ error: "Access denied." }, { status: 403 });
  const body = await readRequestBody(request, 4_096, "json");
  if (body instanceof Response) return body;
  const parsed = z.object({ batchId: z.string().min(1) }).safeParse(body.value);
  if (!parsed.success)
    return Response.json({ error: "Batch ID is required." }, { status: 400 });
  try {
    return Response.json(await rollbackLegacyImport({ ...parsed.data, user }));
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Rollback failed." },
      { status: 400 },
    );
  }
}
