import { expect, it, vi } from "vitest";
import { onRequestError } from "@/instrumentation";

it("logs a reference and route template without exposing request or error contents", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    await onRequestError(
      Object.assign(new Error("sensitive diagnostic"), { digest: "ref-123" }),
      {
        path: "/api/private?search=customer-name",
        method: "POST",
        headers: { cookie: "secret-cookie" },
      },
      {
        routerKind: "App Router",
        routePath: "/api/private",
        routeType: "action",
        revalidateReason: undefined,
      },
    );
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(log.mock.calls[0][0])).toEqual({
      event: "towertrack.request_error",
      timestamp: expect.any(String),
      reference: "ref-123",
      method: "POST",
      route: "/api/private",
      operation: "action",
    });
  } finally {
    log.mockRestore();
  }
});
