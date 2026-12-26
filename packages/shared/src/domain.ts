import { getDomain } from "tldts";
import type { AccountGrade } from "./schemas/accounts.js";
import type { DmuPriority, DmuRole, EmailGateDecision } from "./schemas/dmu-contacts.js";

/**
 * Normalizes any URL, email, or hostname into a canonical safe root_domain folder name.
 * E.g. "https://www.Vortex-Valves.de/products?ref=1" -> "vortex-valves.de"
 */
export function normalizeRootDomain(input: string): string | null {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return null;

  let candidate = trimmed;
  if (candidate.includes("@") && !candidate.includes("://")) {
    candidate = candidate.split("@").pop() ?? "";
  }
  if (!candidate.includes("://")) {
    candidate = `https://${candidate}`;
  }

  let hostname: string;
  try {
    hostname = new URL(candidate).hostname.toLowerCase();
  } catch {
    return null;
  }

  const parsed = getDomain(hostname, { allowPrivateDomains: false });
  const root = (parsed ?? hostname).replace(/^www\./, "").trim();

  // Enforce strict filesystem-safe domain format (prevents path traversal)
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(root)) {
    return null;
  }
  return root;
}

const GRADE_RANK: Record<AccountGrade, number> = {
  D: 1,
  C: 2,
  B: 3,
  A: 4,
};

/**
 * Monotonic grade upgrade rule (PDF #1 Sec 5.2):
 * Cross-channel merge (e.g. cold outreach + expo card) NEVER downgrades an account grade.
 */
export function mergeGradeMonotonic(existing: AccountGrade, incoming: AccountGrade): AccountGrade {
  return GRADE_RANK[incoming] > GRADE_RANK[existing] ? incoming : existing;
}

/**
 * Cross-entry merge & monotonic grade upgrade formula (PDF #3 VDGS9D6Q §2.3):
 * Cold outreach B (65-79) + Expo face-to-face card => +15 score boost (capped at 100),
 * monotonic D < C < B < A (never auto-downgrades).
 */
export function computeMergedGrade(
  existingScore: number,
  existingGrade: AccountGrade,
  incomingScore: number,
  isExpoFaceToFace: boolean,
): { totalScore: number; grade: AccountGrade; upgraded: boolean } {
  const base = Math.max(existingScore, incomingScore);
  const boosted = Math.min(100, Math.max(0, Math.round(base + (isExpoFaceToFace ? 15 : 0))));
  const candidate: AccountGrade =
    boosted >= 80 ? "A" : boosted >= 65 ? "B" : boosted >= 50 ? "C" : "D";
  const grade = mergeGradeMonotonic(existingGrade, candidate);
  return { totalScore: boosted, grade, upgraded: GRADE_RANK[grade] > GRADE_RANK[existingGrade] };
}

/**
 * Maps DMU verification confidence (0..100) to the deterministic 85/55 release gate
 * (PDF #1 Sec 4.3: >=85 auto_send green, 55..84 manual_review yellow, <55 hard_blocked red).
 */
export function computeEmailGateDecision(confidenceScore: number, isDisposable = false): EmailGateDecision {
  if (isDisposable || confidenceScore < 55) return "hard_blocked";
  if (confidenceScore >= 85) return "auto_send";
  return "manual_review";
}

/**
 * Classifies a job title into canonical DMU role, priority tier, and base DMU score.
 * Directly prioritizes 采购决策人（DMU）over generic sales/info inboxes.
 */
export function classifyDmuTitle(title: string): {
  normalizedRole: DmuRole;
  dmuPriority: DmuPriority;
  dmuScore: number;
} {
  const t = title.toLowerCase();
  if (/(vp|vice president|chief).*(supply chain|procurement|purchasing|sourcing)/i.test(t)) {
    return { normalizedRole: "vp_supply_chain", dmuPriority: "primary_decision_maker", dmuScore: 98 };
  }
  if (/(head of|director|leiter|einkaufsleiter).*(procurement|purchasing|sourcing|einkauf|supply)/i.test(t)) {
    return { normalizedRole: "head_of_procurement", dmuPriority: "primary_decision_maker", dmuScore: 95 };
  }
  if (/(purchasing|procurement).*(director|manager|head)/i.test(t)) {
    return { normalizedRole: "purchasing_director", dmuPriority: "primary_decision_maker", dmuScore: 92 };
  }
  if (/(category manager|product manager|sortimentsmanager)/i.test(t)) {
    return { normalizedRole: "category_manager", dmuPriority: "primary_decision_maker", dmuScore: 90 };
  }
  if (/(global sourcing|sourcing specialist|strategic buyer|buyer|einkäufer|acheteur)/i.test(t)) {
    return { normalizedRole: "global_sourcing_specialist", dmuPriority: "primary_decision_maker", dmuScore: 86 };
  }
  if (/(r&d|engineer|technical|konstruktion|development)/i.test(t)) {
    return { normalizedRole: "rd_engineer", dmuPriority: "technical_evaluator", dmuScore: 76 };
  }
  if (/(qa|quality|compliance|certification)/i.test(t)) {
    return { normalizedRole: "qa_manager", dmuPriority: "technical_evaluator", dmuScore: 72 };
  }
  if (/(managing director|geschäftsführer|ceo|founder|owner|president|general manager)/i.test(t)) {
    return { normalizedRole: "managing_director", dmuPriority: "influencer", dmuScore: 80 };
  }
  if (/(sales|marketing|support|info|reception|customer service)/i.test(t)) {
    return { normalizedRole: "sales_generic", dmuPriority: "generic_inbox", dmuScore: 25 };
  }
  return { normalizedRole: "other", dmuPriority: "influencer", dmuScore: 50 };
}
