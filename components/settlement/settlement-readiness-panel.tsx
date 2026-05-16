import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  SearchCheck,
} from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { PlainBadge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type {
  ReadinessFlag,
  ReadinessLevel,
  ReadinessSeverity,
  SettlementReadinessResult,
} from "@/lib/settlementReadiness";

const LEVEL_META: Record<
  ReadinessLevel,
  {
    label: string;
    badge: "brand" | "amber" | "rose";
    accent: "brand" | "amber" | "rose";
    icon: React.ComponentType<{ className?: string }>;
    iconClass: string;
  }
> = {
  ready: {
    label: "Ready",
    badge: "brand",
    accent: "brand",
    icon: CheckCircle2,
    iconClass: "text-brand-700",
  },
  review: {
    label: "Needs review",
    badge: "amber",
    accent: "amber",
    icon: SearchCheck,
    iconClass: "text-amber-700",
  },
  blocked: {
    label: "Needs confirmation",
    badge: "rose",
    accent: "rose",
    icon: AlertTriangle,
    iconClass: "text-rose-700",
  },
};

const SEVERITY_META: Record<
  ReadinessSeverity,
  {
    label: string;
    badge: "default" | "amber" | "rose" | "sky";
    stripe: string;
  }
> = {
  critical: {
    label: "Confirm first",
    badge: "rose",
    stripe: "bg-rose-500",
  },
  warning: {
    label: "Call out",
    badge: "amber",
    stripe: "bg-amber-500",
  },
  info: {
    label: "Note",
    badge: "sky",
    stripe: "bg-sky-500",
  },
};

const CATEGORY_LABELS: Record<ReadinessFlag["category"], string> = {
  deal_terms: "Deal terms",
  recoups: "Recoups",
  expenses: "Expenses",
  status: "Status",
};

export function SettlementReadinessPanel({
  readiness,
}: {
  readiness: SettlementReadinessResult;
}) {
  const level = LEVEL_META[readiness.level];
  const Icon = level.icon;
  const visibleFlags = readiness.flags.slice(0, 3);
  const hiddenCount = readiness.flags.length - visibleFlags.length;

  return (
    <Card accent={level.accent}>
      <CardHeader className="items-center">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-canvas-soft ring-1 ring-ink-200/70">
            <Icon className={cn("h-4 w-4", level.iconClass)} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>Settlement readiness</CardTitle>
              <PlainBadge variant={level.badge}>{level.label}</PlainBadge>
            </div>
            <CardDescription>{readiness.headline}</CardDescription>
          </div>
        </div>
        <div className="shrink-0 text-right">
          <PlainBadge variant={readiness.level === "ready" ? "brand" : "default"}>
            {readiness.concernSummary}
          </PlainBadge>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="max-w-3xl space-y-2">
          <p className="text-[12.5px] leading-relaxed text-ink-600">
            {readiness.subhead}
          </p>
          <div className="text-[11.5px] leading-relaxed text-ink-400">
            <span className="font-medium text-ink-600">Checked:</span> deal
            notes, structured terms, recoups, hospitality cap, and signoff
            state.
          </div>
        </div>

        {visibleFlags.length === 0 ? (
          <ReadyState />
        ) : (
          <div className="space-y-3">
            {visibleFlags.map((flag) => (
              <ReadinessFlagRow key={flag.id} flag={flag} />
            ))}
            {hiddenCount > 0 && (
              <div className="rounded-lg border border-ink-200/60 bg-canvas-soft px-4 py-3 text-[12px] text-ink-500">
                {hiddenCount} more item{hiddenCount === 1 ? "" : "s"} kept out
                of the first view to keep the settlement check scannable.
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ReadyState() {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-brand-200/50 bg-brand-50/20 px-4 py-3">
      <ClipboardCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand-700" />
      <div>
        <div className="text-[13px] font-medium text-ink-900">
          Nothing needs special handling right now.
        </div>
        <p className="mt-1 text-[12px] leading-relaxed text-ink-500">
          Still review final expenses with the tour manager, but Greenroom did
          not find a notes, recoup, hospitality, or signoff mismatch.
        </p>
      </div>
    </div>
  );
}

function ReadinessFlagRow({ flag }: { flag: ReadinessFlag }) {
  const severity = SEVERITY_META[flag.severity];

  return (
    <div className="relative overflow-hidden rounded-lg border border-ink-200/70 bg-white">
      <div className={cn("absolute inset-y-0 left-0 w-[3px]", severity.stripe)} />
      <div className="px-4 py-3.5 pl-5">
        <div className="flex flex-wrap items-center gap-2">
          <PlainBadge variant={severity.badge}>{severity.label}</PlainBadge>
          <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-ink-400">
            {CATEGORY_LABELS[flag.category]}
          </span>
        </div>

        <div className="mt-2 text-[13px] font-semibold text-ink-900">
          {flag.title}
        </div>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-600">
          {flag.summary}
        </p>

        {flag.evidence.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {flag.evidence.slice(0, 3).map((item) => (
              <span
                key={`${flag.id}-${item.label}-${item.value}`}
                className={cn(
                  "inline-flex max-w-full items-baseline gap-1 rounded-md bg-canvas-soft px-2 py-1 text-[11px] ring-1 ring-ink-200/60",
                  item.tone === "note" && "basis-full sm:basis-auto",
                )}
              >
                <span className="shrink-0 font-medium text-ink-500">
                  {item.label}:
                </span>
                <span
                  className={cn(
                    "truncate text-ink-800",
                    item.tone === "note"
                      ? "font-sans text-[11px] italic leading-snug"
                      : "font-mono text-[10.5px]",
                  )}
                >
                  {item.value}
                </span>
              </span>
            ))}
          </div>
        )}

        <div className="mt-3 rounded-md bg-ink-50 px-3 py-2 text-[12px] leading-relaxed text-ink-700">
          <span className="font-medium text-ink-900">Next step:</span>{" "}
          {flag.suggestedAction}
        </div>
      </div>
    </div>
  );
}
