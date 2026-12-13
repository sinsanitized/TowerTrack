import {
  AlertTriangle,
  Beaker,
  ClipboardCheck,
  Droplet,
  Droplets,
  FlaskConical,
  Play,
  Power,
  Send,
  ShieldAlert,
  Sparkles,
  TestTube,
  type LucideIcon,
} from "lucide-react";

const workIcons: Partial<Record<string, LucideIcon>> = {
  CHEMICAL_ADDITION: FlaskConical,
  CLEANING_COMPLETED: Droplet,
  STARTUP_CLEANING_DISINFECTION: Droplet,
  ROUTINE_LEGIONELLA_SAMPLE_COLLECTED: TestTube,
  BACTERIOLOGICAL_SAMPLE_COLLECTED: TestTube,
  LEGIONELLA_RESULT_RECEIVED: Beaker,
  QUARTERLY_INSPECTION_COMPLETED: ClipboardCheck,
  REPORT_SUBMITTED: Send,
  STARTUP: Play,
  SHUTDOWN: Power,
  SUMMERTIME_HYPERHALOGENATION: Sparkles,
  HIGH_LEGIONELLA_DISINFECTION: Droplets,
  POWER_FAILURE: AlertTriangle,
  WEEKLY_BIOLOGICAL_INDICATOR_RESULT: ShieldAlert,
};

export function WorkActionIcon({ action }: { action: string }) {
  const Icon = workIcons[action];
  return Icon ? <Icon aria-hidden="true" className="size-4 shrink-0" /> : null;
}
