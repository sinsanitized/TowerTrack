import { expect, it } from "vitest";
import { readRequestBody } from "@/lib/request-body";

it("rejects a streamed oversized connection body before multipart parsing", async () => {
  const encoder = new TextEncoder();
  const request = new Request("http://towertrack.test/import", {
    method: "POST",
    headers: { "content-type": "multipart/form-data; boundary=test" },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode("012345"));
        controller.enqueue(encoder.encode("6789"));
        controller.close();
      },
    }),
    ...{ duplex: "half" },
  });
  const result = await readRequestBody(request, 8, "formData");
  expect(result).toBeInstanceOf(Response);
  expect((result as Response).status).toBe(413);
});

it("distinguishes valid JSON, malformed JSON and an unsupported content type", async () => {
  const body = (value: string, type: string) =>
    new Request("http://towertrack.test/import", {
      method: "POST",
      headers: { "content-type": type },
      body: value,
    });
  expect(
    await readRequestBody(body('{"ok":true}', "application/json"), 32, "json"),
  ).toEqual({ value: { ok: true } });
  expect(
    await readRequestBody(body("{", "application/json"), 32, "json"),
  ).toMatchObject({ status: 400 });
  expect(
    await readRequestBody(body("{}", "text/plain"), 32, "json"),
  ).toMatchObject({ status: 415 });
});
