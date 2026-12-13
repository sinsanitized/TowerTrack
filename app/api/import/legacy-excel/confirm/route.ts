import { readRequestBody } from "@/lib/request-body";
import { UserRole } from "@prisma/client";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { confirmLegacyImport } from "@/lib/legacy-import/service";

export async function POST(request: Request) {
  const user = await requireUser();
  if (user.role !== UserRole.ADMIN)
    return Response.json({ error: "Access denied." }, { status: 403 });
  const body = await readRequestBody(request, 256_000, "json");
  if (body instanceof Response) return body;
  const parsed = z
    .object({
      batchId: z.string().min(1),
      selectedRowIds: z.array(z.string().min(1)).min(1),
    })
    .safeParse(body.value);
  if (!parsed.success)
    return Response.json(
      { error: "Select at least one eligible row." },
      { status: 400 },
    );
  try {
    return Response.json(await confirmLegacyImport({ ...parsed.data, user }));
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Import failed." },
      { status: 400 },
    );
  }
}
