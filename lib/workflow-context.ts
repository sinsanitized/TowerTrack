const workflowOrigin = "https://towertrack.local";

export function safeReturnPath(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\")
  )
    return null;
  if (!URL.canParse(value, workflowOrigin)) return null;
  return new URL(value, workflowOrigin).origin === workflowOrigin
    ? value
    : null;
}

export function withWorkflowParams(
  path: string,
  params: Record<string, string | null>,
) {
  const url = new URL(path, workflowOrigin);
  for (const [key, value] of Object.entries(params)) {
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

export function withReturnPath(href: string, returnTo: string) {
  return withWorkflowParams(href, { returnTo });
}

export function withWorkflowNotice(path: string, notice: string) {
  return withWorkflowParams(path, { workflowNotice: notice });
}

export function workflowDestination(path?: string | null) {
  switch (path?.split(/[?#]/)[0]) {
    case "/":
      return "Today";
    case "/deadlines":
      return "Deadlines";
    case "/samples":
      return "Sample results";
    case "/calendar":
      return "Calendar";
    case "/history":
      return "All records";
    default:
      return null;
  }
}
