import { AppShell } from "@/components/app-shell";
import { requireUser } from "@/lib/auth";
import { todayDateOnly } from "@/lib/date";
export default async function ProtectedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await requireUser();
  const fixedToday =
    process.env.TOWERTRACK_TEST_CLOCK === "enabled" &&
    process.env.TOWERTRACK_TEST_DATE
      ? todayDateOnly()
      : undefined;
  return (
    <AppShell user={user} fixedToday={fixedToday}>
      {children}
    </AppShell>
  );
}
