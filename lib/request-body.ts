type BodyFormat = "formData" | "json";

export function readRequestBody(
  request: Request,
  maxBytes: number,
  format: "formData",
): Promise<FormData | Response>;
export function readRequestBody(
  request: Request,
  maxBytes: number,
  format: "json",
): Promise<{ value: unknown } | Response>;
export async function readRequestBody(
  request: Request,
  maxBytes: number,
  format: BodyFormat,
): Promise<FormData | { value: unknown } | Response> {
  const tooLarge = () =>
    Response.json({ error: "Request body is too large." }, { status: 413 });
  if (Number(request.headers.get("content-length")) > maxBytes)
    return tooLarge();

  const contentType = request.headers.get("content-type");
  if (
    format === "json" &&
    !/^application\/json(?:\s*;|$)/i.test(contentType ?? "")
  )
    return Response.json({ error: "Expected JSON." }, { status: 415 });

  let bytes = 0;
  let exceededLimit = false;
  const limited = request.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > maxBytes) {
          exceededLimit = true;
          controller.error(new Error("Request body limit exceeded."));
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
  try {
    const body = new Response(limited, {
      headers: contentType ? { "content-type": contentType } : {},
    });
    return format === "formData"
      ? await body.formData()
      : { value: await body.json() };
  } catch {
    return exceededLimit
      ? tooLarge()
      : Response.json({ error: "Invalid request body." }, { status: 400 });
  }
}
