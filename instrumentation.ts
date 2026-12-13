import type { Instrumentation } from "next";

export const onRequestError: Instrumentation.onRequestError = (
  error,
  request,
  context,
) => {
  const digest =
    typeof error === "object" && error !== null && "digest" in error
      ? error.digest
      : undefined;
  console.error(
    JSON.stringify({
      event: "towertrack.request_error",
      timestamp: new Date().toISOString(),
      reference:
        typeof digest === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(digest)
          ? digest
          : crypto.randomUUID(),
      method: /^[A-Z]{1,16}$/.test(request.method) ? request.method : "UNKNOWN",
      route: context.routePath,
      operation: context.routeType,
    }),
  );
};
