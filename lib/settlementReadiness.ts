import type { Agent, Comp, Deal, Expense, Recoup, Settlement } from "@/db/schema";

export type ReadinessLevel = "ready" | "review" | "blocked";

export type ReadinessSeverity = "info" | "warning" | "critical";

export type ReadinessCategory =
  | "deal_terms"
  | "recoups"
  | "expenses"
  | "status";

export type ReadinessEvidence = {
  label: string;
  value: string;
  tone?: "structured" | "note";
};

export type ReadinessFlag = {
  id: string;
  severity: ReadinessSeverity;
  category: ReadinessCategory;
  title: string;
  summary: string;
  evidence: ReadinessEvidence[];
  suggestedAction: string;
};

export type SettlementReadinessInput = {
  deal: Deal;
  settlement: Settlement | null;
  expenses: Expense[];
  comps?: Comp[];
  recoups: Recoup[];
  agent?: Agent | null;
};

export type SettlementReadinessResult = {
  level: ReadinessLevel;
  score: number;
  concernSummary: string;
  headline: string;
  subhead: string;
  flags: ReadinessFlag[];
};

const SEVERITY_WEIGHT: Record<ReadinessSeverity, number> = {
  critical: 35,
  warning: 20,
  info: 8,
};

const POSITIVE_SIGNOFF_RE =
  /\b(ok|okay|looks good|good to go|sign off|signed off|approved|wire|usual account)\b/i;

const RENEGOTIATION_RE =
  /\b(renegotiated|updated|confirm|ambiguous|structured field|was\s+\d{2,3}\s*\/\s*\d{1,3}|threshold dropped|deal email was ambiguous)\b/i;

const PERCENTAGE_CHANGE_RE =
  /\b(renegotiated|was\s+\d{2,3}\s*\/\s*\d{1,3}|split on net|split|percentage)\b/i;

const MONEY_RE = /\$\s?[\d,]+(?:\.\d{1,2})?/g;

const MIN_HOSPITALITY_OVERAGE_DOLLARS = 50;
const MIN_HOSPITALITY_OVERAGE_RATIO = 0.1;

/**
 * Produces a small, source-backed operating read on a settlement before the
 * human walkthrough. This is intentionally deterministic: the product value
 * is not "AI decides the truth," but "Greenroom shows Mariana the specific
 * places where the record may not hold up under a tired 2am review."
 */
export function analyzeSettlementReadiness(
  input: SettlementReadinessInput,
): SettlementReadinessResult {
  const dealTermFlags = detectDealTermConflicts(input.deal);
  const hasSpecificDealConflict = dealTermFlags.length > 0;
  const flags: ReadinessFlag[] = [
    ...dealTermFlags,
    ...detectSuspiciousRenegotiationLanguage(
      input.deal,
      hasSpecificDealConflict,
    ),
    ...detectRecoupIssues(input.settlement, input.recoups),
    ...detectHospitalityOverCap(input.deal, input.expenses),
    ...detectStatusSignoffConflict(input.settlement),
  ];

  const orderedFlags = flags.sort((a, b) => {
    const severityDelta =
      SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity];
    if (severityDelta !== 0) return severityDelta;
    return a.title.localeCompare(b.title);
  });

  const score = Math.min(
    100,
    orderedFlags.reduce((sum, flag) => sum + SEVERITY_WEIGHT[flag.severity], 0),
  );
  const level = score >= 50 ? "blocked" : score >= 20 ? "review" : "ready";

  return {
    level,
    score,
    concernSummary: readinessConcernSummary(orderedFlags),
    headline: readinessHeadline(level, orderedFlags.length),
    subhead: readinessSubhead(level, orderedFlags),
    flags: orderedFlags,
  };
}

function detectDealTermConflicts(deal: Deal): ReadinessFlag[] {
  const notes = deal.dealNotesFreetext?.trim();
  if (!notes) return [];

  const flags: ReadinessFlag[] = [];
  const lowerNotes = notes.toLowerCase();

  const percentagesInNotes = extractPrimaryPercentages(notes);
  const structuredPct =
    deal.percentage == null ? null : Math.round(deal.percentage * 100);
  const conflictingPct =
    structuredPct == null
      ? null
      : percentagesInNotes.find(
          (pct) => pct < 100 && Math.abs(pct - structuredPct) >= 3,
        );

  if (
    structuredPct != null &&
    conflictingPct != null &&
    PERCENTAGE_CHANGE_RE.test(notes)
  ) {
    flags.push({
      id: "deal-percentage-conflict",
      severity: "critical",
      category: "deal_terms",
      title: "Structured percentage conflicts with deal notes",
      summary:
        `The structured deal says ${structuredPct}%, but the notes mention ${conflictingPct}% in renegotiation language.`,
      evidence: [
        {
          label: "Structured percentage",
          value: `${structuredPct}%`,
          tone: "structured",
        },
        {
          label: "Deal notes",
          value: excerptAroundPercent(notes, conflictingPct),
          tone: "note",
        },
      ],
      suggestedAction:
        "Confirm which percentage governs before quoting payout or walking the tour manager through the math.",
    });
  }

  const notesDescribeVs =
    /\b(?:guarantee|g'tee)\s+vs\b/i.test(notes) ||
    /\bvs\s+\d{2,3}\s*%/i.test(notes);
  if (notesDescribeVs && deal.dealType !== "vs") {
    flags.push({
      id: "deal-type-conflict",
      severity: "critical",
      category: "deal_terms",
      title: "Structured deal type conflicts with deal notes",
      summary:
        "The structured deal type is not a vs deal, but the notes describe a guarantee-versus-percentage structure.",
      evidence: [
        {
          label: "Structured deal type",
          value: readableDealType(deal.dealType),
          tone: "structured",
        },
        {
          label: "Deal notes",
          value: excerpt(notes, /\b(?:guarantee|g'tee)\s+vs\b/i),
          tone: "note",
        },
      ],
      suggestedAction:
        "Confirm whether the guarantee floor applies before treating the structured deal type as final.",
    });
  }

  const grossInNotes = /\bof\s+gross\b|\bgross\b/i.test(notes);
  const netInNotes = /\bof\s+net\b|\bafter expenses\b|\bnet after\b/i.test(notes);
  if (
    deal.percentageBasis === "gross" &&
    netInNotes &&
    !lowerNotes.includes("no expense deductions")
  ) {
    flags.push({
      id: "percentage-basis-net-conflict",
      severity: "warning",
      category: "deal_terms",
      title: "Percentage basis may not match notes",
      summary:
        "The structured basis is gross, but the notes describe net or after-expense math.",
      evidence: [
        { label: "Structured basis", value: "gross", tone: "structured" },
        {
          label: "Deal notes",
          value: excerpt(notes, /\b(after expenses|net after|of net)\b/i),
          tone: "note",
        },
      ],
      suggestedAction:
        "Confirm whether expenses come out before applying the percentage.",
    });
  }

  const grossPercentageMatch = /\b(\d{2,3})\s*%\s+of\s+gross\b/i.exec(notes);
  const isWalkoutGrossLanguage =
    grossPercentageMatch?.[1] === "100" &&
    /\b(walkout|above breakeven|incremental gross)\b/i.test(notes);

  if (
    deal.percentageBasis === "net" &&
    grossInNotes &&
    grossPercentageMatch &&
    !isWalkoutGrossLanguage
  ) {
    flags.push({
      id: "percentage-basis-gross-conflict",
      severity: "warning",
      category: "deal_terms",
      title: "Percentage basis may not match notes",
      summary:
        "The structured basis is net, but the notes mention percentage of gross.",
      evidence: [
        { label: "Structured basis", value: "net", tone: "structured" },
        {
          label: "Deal notes",
          value: excerpt(notes, /\bof\s+gross\b/i),
          tone: "note",
        },
      ],
      suggestedAction:
        "Confirm whether this deal pays on gross or net before settlement.",
    });
  }

  return flags;
}

function detectSuspiciousRenegotiationLanguage(
  deal: Deal,
  suppressBecauseSpecificConflictExists: boolean,
): ReadinessFlag[] {
  const notes = deal.dealNotesFreetext?.trim();
  if (suppressBecauseSpecificConflictExists) return [];
  if (!notes || !RENEGOTIATION_RE.test(notes)) return [];

  return [
    {
      id: "deal-notes-renegotiation-language",
      severity: "warning",
      category: "deal_terms",
      title: "Deal notes mention a change or ambiguity",
      summary:
        "The free-text notes include language that usually means the structured fields may not be the full source of truth.",
      evidence: [
        {
          label: "Deal notes",
          value: excerpt(notes, RENEGOTIATION_RE),
          tone: "note" as const,
        },
        ...moneyEvidence(notes),
      ].slice(0, 3),
      suggestedAction:
        "Call out the note during settlement and confirm the assumption before relying on the structured fields.",
    },
  ];
}

function detectRecoupIssues(
  settlement: Settlement | null,
  recoups: Recoup[],
): ReadinessFlag[] {
  const disputed = recoups.filter((recoup) => recoup.status === "disputed");
  if (disputed.length === 0) return [];

  const unresolvedAfterClose =
    settlement?.status === "paid" || settlement?.status === "finalized";
  const total = disputed.reduce((sum, recoup) => sum + recoup.amount, 0);

  return [
    {
      id: unresolvedAfterClose
        ? "closed-settlement-disputed-recoup"
        : "disputed-recoup",
      severity: unresolvedAfterClose ? "critical" : "warning",
      category: "recoups",
      title: unresolvedAfterClose
        ? "Closed settlement still has a disputed recoup"
        : "Recoup is still disputed",
      summary: unresolvedAfterClose
        ? `This settlement is ${settlement?.status}, but ${formatCount(disputed.length, "recoup")} still ${disputed.length === 1 ? "is" : "are"} marked disputed.`
        : `${formatCount(disputed.length, "recoup")} totaling ${formatCurrency(total)} ${disputed.length === 1 ? "is" : "are"} marked disputed.`,
      evidence: [
        ...(settlement
          ? [
              {
                label: "Settlement status",
                value: settlement.status,
                tone: "structured" as const,
              },
            ]
          : []),
        ...disputed.slice(0, 2).map((recoup) => ({
          label: recoup.category.replace(/_/g, " "),
          value: `${recoup.label} · ${formatCurrency(recoup.amount)} · disputed`,
          tone: "structured" as const,
        })),
      ],
      suggestedAction: unresolvedAfterClose
        ? "Resolve or document the recoup before treating this settlement as cleanly closed."
        : "Confirm the recoup treatment before presenting the final payout as settled.",
    },
  ];
}

function detectHospitalityOverCap(
  deal: Deal,
  expenses: Expense[],
): ReadinessFlag[] {
  if (deal.hospitalityCap == null) return [];

  const passedThroughHospitality = expenses.filter(
    (expense) => expense.category === "hospitality" && !expense.absorbedByVenue,
  );
  const totalPassedThrough = passedThroughHospitality.reduce(
    (sum, expense) => sum + expense.amount,
    0,
  );

  if (totalPassedThrough <= deal.hospitalityCap) return [];

  const overage = totalPassedThrough - deal.hospitalityCap;
  if (
    overage < MIN_HOSPITALITY_OVERAGE_DOLLARS &&
    overage / deal.hospitalityCap < MIN_HOSPITALITY_OVERAGE_RATIO
  ) {
    return [];
  }

  const largestLine = [...passedThroughHospitality].sort(
    (a, b) => b.amount - a.amount,
  )[0];

  return [
    {
      id: "hospitality-over-cap-not-absorbed",
      severity: "warning",
      category: "expenses",
      title: "Hospitality is over cap and not absorbed",
      summary:
        `Passed-through hospitality is ${formatCurrency(overage)} over the deal cap.`,
      evidence: [
        {
          label: "Hospitality cap",
          value: formatCurrency(deal.hospitalityCap),
          tone: "structured",
        },
        {
          label: "Passed through",
          value: formatCurrency(totalPassedThrough),
          tone: "structured",
        },
        ...(largestLine
          ? [
              {
                label: "Largest line",
                value: `${largestLine.description ?? "Hospitality"} · ${formatCurrency(largestLine.amount)}`,
                tone: "structured" as const,
              },
            ]
          : []),
      ],
      suggestedAction:
        "Decide whether the venue is absorbing the overage before the tour manager reviews expenses.",
    },
  ];
}

function detectStatusSignoffConflict(
  settlement: Settlement | null,
): ReadinessFlag[] {
  if (!settlement?.signoffText) return [];
  if (settlement.status !== "disputed") return [];
  if (!POSITIVE_SIGNOFF_RE.test(settlement.signoffText)) return [];

  return [
    {
      id: "disputed-status-positive-signoff",
      severity: "warning",
      category: "status",
      title: "Disputed status conflicts with signoff text",
      summary:
        "The settlement is marked disputed, but the recorded signoff sounds approved.",
      evidence: [
        {
          label: "Settlement status",
          value: settlement.status,
          tone: "structured",
        },
        { label: "Signoff", value: settlement.signoffText, tone: "note" },
        ...(settlement.notes
          ? [
              {
                label: "Settlement notes",
                value: excerpt(settlement.notes, /disput|question|signed off/i),
                tone: "note" as const,
              },
            ]
          : []),
      ],
      suggestedAction:
        "Clarify whether the dispute is still open, resolved informally, or waiting on a revised settlement.",
    },
  ];
}

function readinessHeadline(level: ReadinessLevel, count: number): string {
  if (level === "ready") return "No obvious conflicts in tracked fields";
  if (level === "blocked") return `Confirm ${formatCount(count, "item")} before final signoff`;
  return `Review ${formatCount(count, "item")} before settlement`;
}

function readinessSubhead(
  level: ReadinessLevel,
  flags: ReadinessFlag[],
): string {
  if (level === "ready") {
    return "Greenroom did not find a notes, recoup, hospitality, or signoff mismatch. Still review final expenses before signoff.";
  }

  const criticalCount = flags.filter((flag) => flag.severity === "critical").length;
  if (criticalCount > 0) {
    return "These are the places most likely to create friction if Mariana has to explain the settlement cold.";
  }

  return "Nothing here decides the settlement, but these assumptions should be called out before anyone signs off.";
}

function readinessConcernSummary(flags: ReadinessFlag[]): string {
  if (flags.length === 0) return "Ready to walk through";

  const criticalCount = flags.filter((flag) => flag.severity === "critical").length;
  if (criticalCount > 0) {
    return `${formatCount(criticalCount, "confirm-first item")}`;
  }

  return `${formatCount(flags.length, "item")} to review`;
}

function extractPrimaryPercentages(text: string): number[] {
  const values = new Set<number>();

  for (const match of text.matchAll(/\b(\d{2,3})\s*\/\s*(\d{1,3})\b/g)) {
    const primary = Number(match[1]);
    if (primary >= 50 && primary <= 100) values.add(primary);
  }

  for (const match of text.matchAll(/\b(\d{2,3})\s*%/g)) {
    const value = Number(match[1]);
    if (value >= 50 && value <= 100) values.add(value);
  }

  return [...values];
}

function excerptAroundPercent(text: string, pct: number): string {
  return excerpt(text, new RegExp(`\\b${pct}\\s*(?:%|/)`, "i"));
}

function excerpt(text: string, pattern: RegExp): string {
  const match = pattern.exec(text);
  if (!match) return truncate(text, 160);

  const start = Math.max(0, match.index - 60);
  const end = Math.min(text.length, match.index + match[0].length + 90);
  const prefix = start > 0 ? "... " : "";
  const suffix = end < text.length ? " ..." : "";
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

function moneyEvidence(text: string): ReadinessEvidence[] {
  const amounts = [...new Set(text.match(MONEY_RE) ?? [])].slice(0, 2);
  return amounts.map((amount) => ({
    label: "Amount mentioned",
    value: amount,
    tone: "structured",
  }));
}

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(amount);
}

function formatCount(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function readableDealType(dealType: Deal["dealType"]): string {
  const labels: Record<Deal["dealType"], string> = {
    flat: "flat guarantee",
    percentage_of_gross: "percentage of gross",
    percentage_of_net: "percentage of net",
    vs: "vs deal",
    door: "door deal",
  };
  return labels[dealType];
}

function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 4).trim()} ...`;
}
