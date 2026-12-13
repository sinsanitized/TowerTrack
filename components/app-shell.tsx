"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef } from "react";
import {
  Building2,
  CalendarDays,
  CalendarRange,
  History,
  TestTube,
  LayoutDashboard,
  LogOut,
  Map,
  Menu,
  Settings,
} from "lucide-react";
import type { UserRole } from "@prisma/client";
import { logoutAction } from "@/app/actions/users";
import { GlobalSearch } from "@/components/global-search";
import { ThemeToggle } from "@/components/theme-toggle";
import { ComplianceTodayProvider } from "@/components/compliance-date";

const navigationGroups = [
  {
    label: "Daily work",
    links: [
      ["Today", "/", LayoutDashboard],
      ["Deadlines", "/deadlines", CalendarRange],
      ["Sample results", "/samples", TestTube],
      ["Calendar", "/calendar", CalendarDays],
    ],
  },
  {
    label: "Towers and records",
    links: [
      ["Towers", "/towers", Building2],
      ["All records", "/history", History],
    ],
  },
  {
    label: "Setup",
    links: [
      ["Customers", "/customers", Building2],
      ["Settings", "/admin", Settings],
    ],
  },
] as const;

function NavigationGroups({
  pathname,
  activeHref,
  canOpenSettings,
  onNavigate,
}: {
  pathname: string;
  activeHref: string;
  canOpenSettings: boolean;
  onNavigate?: () => void;
}) {
  return navigationGroups.map(({ label, links }) => (
    <div
      key={label}
      role="group"
      aria-label={label}
      className="space-y-1 border-t border-white/15 pt-2 first:border-t-0 first:pt-0"
    >
      <div className="px-3 py-1 text-xs font-bold text-white/80">{label}</div>
      {links
        .filter(([, href]) => href !== "/admin" || canOpenSettings)
        .map(([name, href, Icon]) => {
          const active = activeHref === href;
          return (
            <Link
              key={href}
              href={href}
              aria-current={
                active ? (pathname === href ? "page" : "location") : undefined
              }
              onNavigate={onNavigate}
              className={`flex min-h-11 items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-bold ${active ? "bg-white/15 text-white ring-1 ring-inset ring-white/35" : "text-white/80 hover:bg-white/10 hover:text-white"}`}
            >
              <Icon className="shrink-0" size={18} aria-hidden />
              {name}
            </Link>
          );
        })}
    </div>
  ));
}

export function AppShell({
  children,
  user,
  fixedToday,
}: {
  children: React.ReactNode;
  user: { name: string; role: UserRole };
  fixedToday?: string;
}) {
  const pathname = usePathname();
  const canOpenSettings = user.role === "ADMIN";
  const mobileMenu = useRef<HTMLDetailsElement>(null);
  const [, section, , detail] = pathname.split("/");
  const activeHref =
    section === "systems"
      ? "/towers"
      : section === "visits"
        ? "/calendar"
        : section === "work"
          ? "/"
          : `/${section}`;
  const breadcrumb =
    section === "systems"
      ? {
          label: "Towers",
          href: "/towers",
          current:
            detail === "edit"
              ? "Edit tower"
              : detail === "events"
                ? "Tower record"
                : "Tower workspace",
        }
      : section === "customers" && pathname !== "/customers"
        ? { label: "Customers", href: "/customers", current: "Customer setup" }
        : section === "admin" && pathname !== "/admin"
          ? {
              label: "Settings",
              href: "/admin",
              current: "Legacy Excel import",
            }
          : null;

  function closeMobileMenu() {
    if (mobileMenu.current) mobileMenu.current.open = false;
  }

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[238px_1fr]">
      <aside className="bg-[var(--nav)] text-white lg:sticky lg:top-0 lg:h-screen lg:overflow-y-auto">
        <div className="flex min-h-16 items-center justify-between gap-3 px-4 py-3 lg:block lg:p-5">
          <Link
            href="/"
            onNavigate={closeMobileMenu}
            className="flex items-center gap-3 text-xl font-black"
          >
            <span className="grid size-10 place-items-center rounded-xl bg-[#bae6fd] text-[#0c4a6e]">
              <Map size={22} />
            </span>
            TowerTrack
          </Link>
          <span className="hidden rounded bg-white/10 px-2 py-1 text-[10px] font-bold uppercase lg:mt-4 lg:inline-flex">
            Fictional demo
          </span>
          <details ref={mobileMenu} className="group relative lg:hidden">
            <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 rounded-lg border border-white/20 bg-white/10 px-3 font-bold hover:bg-white/15">
              <Menu size={21} aria-hidden />
              <span>Menu</span>
            </summary>
            <div className="absolute right-0 top-[calc(100%+.5rem)] z-50 max-h-[calc(100dvh-5rem)] w-[min(20rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-xl border border-white/15 bg-[var(--nav)] p-2 shadow-2xl">
              <nav aria-label="Mobile navigation" className="space-y-2">
                <NavigationGroups
                  pathname={pathname}
                  activeHref={activeHref}
                  canOpenSettings={canOpenSettings}
                  onNavigate={closeMobileMenu}
                />
              </nav>
              <div className="mt-2 border-t border-white/10 p-3">
                <div className="text-sm font-bold">{user.name}</div>
                <div className="text-xs text-white/80">
                  {user.role.replaceAll("_", " ")}
                </div>
                <form action={logoutAction}>
                  <button className="mt-3 flex min-h-10 items-center gap-2 text-xs font-bold text-white/80">
                    <LogOut size={15} aria-hidden />
                    Sign out
                  </button>
                </form>
              </div>
            </div>
          </details>
        </div>
        <nav
          aria-label="Primary navigation"
          className="hidden space-y-2 px-3 pb-3 lg:block"
        >
          <NavigationGroups
            pathname={pathname}
            activeHref={activeHref}
            canOpenSettings={canOpenSettings}
          />
        </nav>
        <div className="hidden border-t border-white/10 p-5 lg:block">
          <div className="text-sm font-bold">{user.name}</div>
          <div className="text-xs text-white/80">
            {user.role.replaceAll("_", " ")}
          </div>
          <form action={logoutAction}>
            <button className="mt-3 flex items-center gap-2 text-xs font-bold text-white/90">
              <LogOut size={15} />
              Sign out
            </button>
          </form>
        </div>
      </aside>
      <main className="min-w-0">
        <header className="flex min-h-16 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2 sm:px-5 lg:px-8">
          <div className="min-w-0 flex-1">
            <div className="mb-1 hidden text-xs font-black uppercase tracking-wide text-slate-600 sm:block">
              Find a tower
            </div>
            <GlobalSearch />
          </div>
          <ThemeToggle />
        </header>
        <ComplianceTodayProvider fixedToday={fixedToday}>
          {breadcrumb && (
            <nav
              aria-label="Breadcrumb"
              className="border-b border-slate-200 bg-slate-50 px-5 py-2 text-xs font-bold text-slate-600 lg:px-8"
            >
              <Link href={breadcrumb.href}>{breadcrumb.label}</Link>
              <span className="mx-2" aria-hidden>
                ›
              </span>
              <span aria-current="page">{breadcrumb.current}</span>
            </nav>
          )}
          <div className="mx-auto w-full max-w-[1440px] p-4 sm:p-5 lg:p-8">
            {children}
          </div>
        </ComplianceTodayProvider>
      </main>
    </div>
  );
}
