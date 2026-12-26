import dns from "node:dns/promises";
import crypto from "node:crypto";
import type { DmuDiscoveryLevel, EmailGateDecision } from "@fta/shared";
import type { ThreeTierCacheService } from "@fta/core";
import {
  EmailGateBlockedError,
  EmailVerifyRequestSchema,
  EmailVerifyResultSchema,
  type ConfidenceAuditBreakdown,
  type EmailVerifyRequest,
  type EmailVerifyResult,
  type ReleaseGateLabel,
  type RoleAccountKind,
  type SmtpVerificationStatus,
} from "./schemas.js";

// ============================================================================
// G1 · RFC 5322 Syntax, Disposable Domains & Role Account Classification
// ============================================================================

const STRICT_EMAIL_REGEX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

/**
 * Curated disposable / throwaway email domain blocklist (open-source parity).
 */
export const DISPOSABLE_EMAIL_DOMAINS = new Set<string>([
  "mailinator.com",
  "guerrillamail.com",
  "guerrillamail.de",
  "guerrillamail.net",
  "guerrillamail.org",
  "sharklasers.com",
  "grr.la",
  "10minutemail.com",
  "10minutemail.net",
  "tempmail.com",
  "temp-mail.org",
  "temp-mail.io",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
  "trashmail.com",
  "trashmail.de",
  "trashmail.net",
  "dispostable.com",
  "maildrop.cc",
  "getnada.com",
  "nada.email",
  "throwawaymail.com",
  "fakeinbox.com",
  "mintemail.com",
  "mytemp.email",
  "mohmal.com",
  "mailnesia.com",
  "getairmail.com",
  "burnermail.io",
  "emailondeck.com",
  "inboxkitten.com",
  "harakirimail.com",
  "spamgourmet.com",
  "example.com",
  "example.org",
  "example.net",
  "test.com",
  "invalid.local",
]);

const BLOCKED_LOCAL_PREFIXES = new Set<string>([
  "noreply",
  "no-reply",
  "no_reply",
  "donotreply",
  "do-not-reply",
  "do_not_reply",
  "mailer-daemon",
  "postmaster",
  "webmaster",
  "hostmaster",
  "abuse",
  "bounce",
  "bounces",
  "example",
  "test",
  "testing",
  "sample",
  "admin",
  "administrator",
  "root",
  "privacy",
  "datenschutz",
  "gdpr",
  "dsgvo",
  "newsletter",
  "unsubscribe",
]);

const PROCUREMENT_ROLE_PREFIXES = new Set<string>([
  "einkauf",
  "beschaffung",
  "purchasing",
  "procurement",
  "sourcing",
  "buying",
  "buyer",
  "buyers",
  "supplychain",
  "supply-chain",
  "supply_chain",
  "achats",
  "compras",
  "acquisti",
  "inkoop",
  "import",
  "imports",
  "vendor",
  "suppliers",
]);

const GENERIC_ROLE_PREFIXES = new Set<string>([
  "info",
  "sales",
  "kontakt",
  "contact",
  "office",
  "mail",
  "e-mail",
  "hello",
  "hi",
  "service",
  "support",
  "help",
  "enquiry",
  "enquiries",
  "inquiry",
  "inquiries",
  "vertrieb",
  "verkauf",
  "export",
  "post",
  "zentrale",
  "anfrage",
  "anfragen",
  "armaturen",
  "technik",
  "order",
  "orders",
  "bestellung",
  "personal",
  "empfang",
  "sekretariat",
  "marketing",
  "press",
  "media",
  "hr",
  "jobs",
  "karriere",
  "careers",
  "bewerbung",
  "buchhaltung",
  "accounting",
  "finance",
  "billing",
  "invoice",
  "rechnung",
  "reception",
  "zentrale",
  "accueil",
  "commercial",
  "ventas",
  "vendite",
]);

export function classifyEmailRole(emailNormalized: string): RoleAccountKind {
  const local = (emailNormalized.split("@")[0] ?? "").toLowerCase().trim();
  if (!local) return "blocked_prefix";
  if (BLOCKED_LOCAL_PREFIXES.has(local)) return "blocked_prefix";
  if (PROCUREMENT_ROLE_PREFIXES.has(local)) return "procurement_role";
  if (GENERIC_ROLE_PREFIXES.has(local)) return "generic_role";

  // Check dotted / hyphenated forms like info.de@, sales-eu@, no-reply-bot@
  const head = local.split(/[._-]/)[0] ?? local;
  if (BLOCKED_LOCAL_PREFIXES.has(head)) return "blocked_prefix";
  if (PROCUREMENT_ROLE_PREFIXES.has(head)) return "procurement_role";
  if (GENERIC_ROLE_PREFIXES.has(head)) return "generic_role";

  return "personal";
}

export function checkG1SyntaxAndRole(rawEmail: string): {
  emailNormalized: string;
  domain: string;
  g1SyntaxOk: boolean;
  isDisposable: boolean;
  roleKind: RoleAccountKind;
  isRoleBased: boolean;
  reasons: string[];
} {
  const emailNormalized = rawEmail.trim().toLowerCase();
  const reasons: string[] = [];

  if (!emailNormalized || emailNormalized.length > 254 || !STRICT_EMAIL_REGEX.test(emailNormalized)) {
    return {
      emailNormalized,
      domain: "",
      g1SyntaxOk: false,
      isDisposable: false,
      roleKind: "blocked_prefix",
      isRoleBased: false,
      reasons: ["Invalid RFC 5322 email syntax"],
    };
  }

  const parts = emailNormalized.split("@");
  const local = parts[0] ?? "";
  const domain = parts[1] ?? "";

  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    return {
      emailNormalized,
      domain,
      g1SyntaxOk: false,
      isDisposable: false,
      roleKind: "blocked_prefix",
      isRoleBased: false,
      reasons: ["Malformed local part (consecutive or edge dots)"],
    };
  }

  const isDisposable = DISPOSABLE_EMAIL_DOMAINS.has(domain);
  if (isDisposable) {
    reasons.push(`Disposable or placeholder email domain (${domain})`);
  }

  const roleKind = classifyEmailRole(emailNormalized);
  if (roleKind === "blocked_prefix") {
    reasons.push(`Blocked non-human/system email prefix (${local}@)`);
  }

  return {
    emailNormalized,
    domain,
    g1SyntaxOk: true,
    isDisposable,
    roleKind,
    isRoleBased: roleKind === "procurement_role" || roleKind === "generic_role",
    reasons,
  };
}

// ============================================================================
// G2 · DNS MX / SPF / DMARC Resolver (with 30d Cache & Timeout Guard)
// ============================================================================

export interface DnsMxProbeResult {
  mxOk: boolean;
  mxHosts: string[];
  hasSpf: boolean;
  hasDmarc: boolean;
  error?: string;
}

export type DnsResolverFn = (domain: string) => Promise<DnsMxProbeResult>;

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function defaultDnsMxResolver(domain: string, timeoutMs = 4000): Promise<DnsMxProbeResult> {
  const cleanDomain = domain.trim().toLowerCase();
  let mxHosts: string[] = [];
  let mxOk = false;
  let error: string | undefined;

  try {
    const records = await withTimeout(dns.resolveMx(cleanDomain), timeoutMs, `DNS MX ${cleanDomain}`);
    // Filter out RFC 7505 Null MX (exchange === "" or ".")
    const validRecords = records
      .filter((r) => r.exchange && r.exchange.trim() !== "" && r.exchange.trim() !== ".")
      .sort((a, b) => a.priority - b.priority);
    mxHosts = validRecords.map((r) => r.exchange.toLowerCase().replace(/\.$/, ""));
    mxOk = mxHosts.length > 0;
    if (!mxOk) {
      error = "Domain publishes RFC 7505 Null MX or empty MX record";
    }
  } catch (err) {
    error = (err as NodeJS.ErrnoException).code ?? (err as Error).message;
    mxOk = false;
  }

  let hasSpf = false;
  let hasDmarc = false;
  if (mxOk) {
    const [txtRes, dmarcRes] = await Promise.allSettled([
      withTimeout(dns.resolveTxt(cleanDomain), timeoutMs, `DNS TXT ${cleanDomain}`),
      withTimeout(dns.resolveTxt(`_dmarc.${cleanDomain}`), timeoutMs, `DNS DMARC ${cleanDomain}`),
    ]);
    if (txtRes.status === "fulfilled") {
      hasSpf = txtRes.value.some((chunks) => chunks.join("").toLowerCase().includes("v=spf1"));
    }
    if (dmarcRes.status === "fulfilled") {
      hasDmarc = dmarcRes.value.some((chunks) => chunks.join("").toLowerCase().includes("v=dmarc1"));
    }
  }

  return { mxOk, mxHosts, hasSpf, hasDmarc, error };
}

// ============================================================================
// G3 · Self-Hosted Reacher No-Send SMTP Probe & Catch-All Detection
// ============================================================================

export interface SmtpProbeResult {
  checked: boolean;
  smtpStatus: SmtpVerificationStatus;
  smtpDeliverable: "valid" | "invalid" | "catch_all" | "unknown" | "skipped";
  isCatchAll: boolean;
  reacherRawStatus?: string;
}

export type SmtpProbeFn = (email: string, domain: string, mxHosts: string[]) => Promise<SmtpProbeResult>;

export interface ReacherAdapterOptions {
  reacherUrl: string;
  reacherApiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Calls self-hosted Reacher (POST /v0/check_email) and runs a secondary random 16-char
 * catch-all probe when needed (PDF #2 Sec 4.3). Gracefully degrades to "port25_blocked"
 * when port 25 is blocked or the sidecar is unavailable.
 */
export function createReacherSmtpProbe(options: ReacherAdapterOptions): SmtpProbeFn {
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8000;
  const endpoint = `${options.reacherUrl.replace(/\/+$/, "")}/v0/check_email`;

  async function callReacher(toEmail: string): Promise<{
    ok: boolean;
    isReachable?: string;
    canConnectSmtp?: boolean;
    isDeliverable?: boolean;
    isCatchAll?: boolean;
    raw?: string;
    portBlocked?: boolean;
  }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (options.reacherApiKey) {
        headers.authorization = options.reacherApiKey;
      }
      const res = await fetchFn(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({ to_email: toEmail }),
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, raw: `http_${res.status}`, portBlocked: res.status >= 500 };
      }
      const data = (await res.json()) as {
        is_reachable?: string;
        smtp?: {
          can_connect_smtp?: boolean;
          is_deliverable?: boolean;
          is_catch_all?: boolean;
        };
      };
      return {
        ok: true,
        isReachable: data.is_reachable,
        canConnectSmtp: data.smtp?.can_connect_smtp,
        isDeliverable: data.smtp?.is_deliverable,
        isCatchAll: data.smtp?.is_catch_all,
        raw: data.is_reachable ?? "unknown",
        portBlocked: data.smtp?.can_connect_smtp === false,
      };
    } catch (err) {
      return {
        ok: false,
        raw: (err as Error).message,
        portBlocked: true,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return async (email: string, domain: string): Promise<SmtpProbeResult> => {
    const first = await callReacher(email);
    if (!first.ok || first.portBlocked) {
      return {
        checked: true,
        smtpStatus: "port25_blocked",
        smtpDeliverable: "unknown",
        isCatchAll: false,
        reacherRawStatus: first.raw ?? "port25_blocked",
      };
    }

    if (first.isReachable === "invalid" || first.isDeliverable === false) {
      return {
        checked: true,
        smtpStatus: "invalid_550",
        smtpDeliverable: "invalid",
        isCatchAll: false,
        reacherRawStatus: first.raw ?? "invalid",
      };
    }

    if (first.isCatchAll === true) {
      return {
        checked: true,
        smtpStatus: "catch_all",
        smtpDeliverable: "catch_all",
        isCatchAll: true,
        reacherRawStatus: first.raw ?? "risky_catch_all",
      };
    }

    // Secondary random 16-char probe (PDF #2 Sec 4.3) to catch unreported Catch-All domains
    if (first.isReachable === "safe" || first.isDeliverable === true) {
      const randomLocal = `zz${crypto.randomBytes(7).toString("hex")}`;
      const probeEmail = `${randomLocal}@${domain}`;
      const probe = await callReacher(probeEmail);
      if (probe.ok && (probe.isDeliverable === true || probe.isReachable === "safe")) {
        return {
          checked: true,
          smtpStatus: "catch_all",
          smtpDeliverable: "catch_all",
          isCatchAll: true,
          reacherRawStatus: "secondary_probe_catch_all",
        };
      }
      return {
        checked: true,
        smtpStatus: "valid",
        smtpDeliverable: "valid",
        isCatchAll: false,
        reacherRawStatus: first.raw ?? "safe",
      };
    }

    return {
      checked: true,
      smtpStatus: "port25_blocked",
      smtpDeliverable: "unknown",
      isCatchAll: false,
      reacherRawStatus: first.raw ?? "unknown",
    };
  };
}

// ============================================================================
// G4 · Deterministic Confidence Formula & 85/55 Hard Release Gate (PDF #2 Sec 4.3)
// ============================================================================

const BASE_LAYER_SCORE: Record<DmuDiscoveryLevel, number> = {
  L1_legal_page: 82,
  L2_official_registry: 76,
  L3_public_search: 76,
  L4_pattern_inferred: 58,
  expo_card: 82,
  manual: 80,
};

export function mapGateToReleaseLabel(gate: EmailGateDecision): ReleaseGateLabel {
  switch (gate) {
    case "auto_send":
      return "green_auto";
    case "manual_review":
      return "yellow_review";
    case "hard_blocked":
      return "red_blocked";
  }
}

export function computeG4Confidence(params: {
  discoveryLevel: DmuDiscoveryLevel;
  g1SyntaxOk: boolean;
  isDisposable: boolean;
  roleKind: RoleAccountKind;
  g2MxOk: boolean;
  smtpStatus: SmtpVerificationStatus;
  isCatchAll: boolean;
  hasVerifiedEvidence: boolean;
  isNamedPerson: boolean;
  byokVerified?: boolean;
  byokStatus?: "valid" | "accept_all" | "invalid" | "unknown";
}): {
  confidenceScore: number;
  gateDecision: EmailGateDecision;
  releaseGate: ReleaseGateLabel;
  breakdown: ConfidenceAuditBreakdown;
  blockReasons: string[];
} {
  const blockReasons: string[] = [];

  // Hard short-circuits -> 0 (red_blocked)
  if (!params.g1SyntaxOk) {
    return shortCircuit("Invalid email syntax", blockReasons);
  }
  if (params.isDisposable) {
    return shortCircuit("Disposable email domain blocked", blockReasons);
  }
  if (params.roleKind === "blocked_prefix") {
    return shortCircuit("Non-human/system email prefix blocked", blockReasons);
  }
  if (!params.g2MxOk) {
    return shortCircuit("No valid DNS MX record found", blockReasons);
  }
  if (params.smtpStatus === "invalid_550" || params.byokStatus === "invalid") {
    return shortCircuit("Mailbox rejected (550 User Unknown / invalid)", blockReasons);
  }

  const baseLayerScore = BASE_LAYER_SCORE[params.discoveryLevel] ?? 58;

  // SMTP delta per PDF #2 Sec 4.3
  let smtpDelta = 0;
  if (params.smtpStatus === "valid" && !params.isCatchAll) {
    smtpDelta = 16;
  } else if (params.smtpStatus === "port25_blocked" || params.smtpStatus === "skipped") {
    // Only verified L1/L2/expo_card named contacts get the +4 graceful fallback delta so L1 (82+4=86) can pass >=85
    const eligibleForFallbackDelta =
      params.hasVerifiedEvidence &&
      params.roleKind === "personal" &&
      (params.discoveryLevel === "L1_legal_page" ||
        params.discoveryLevel === "L2_official_registry" ||
        params.discoveryLevel === "expo_card");
    smtpDelta = eligibleForFallbackDelta ? 4 : 0;
  }

  // Catch-all penalty (PDF #2 Sec 4.3: -18; extra -6 if L4 inferred)
  const effectiveCatchAll = params.isCatchAll || params.smtpStatus === "catch_all" || params.byokStatus === "accept_all";
  let catchAllPenalty = 0;
  if (effectiveCatchAll) {
    catchAllPenalty = params.discoveryLevel === "L4_pattern_inferred" ? 24 : 18;
    blockReasons.push("Domain is Catch-All (accept-all); downgraded to prevent delayed bounce");
  }

  // Role penalty (PDF #2 Sec 4.3: generic role info@/sales@ = -28, procurement role einkauf@/purchasing@ = -10)
  let rolePenalty = 0;
  if (params.roleKind === "generic_role") {
    rolePenalty = 28;
    blockReasons.push("Generic front-desk inbox (info@/sales@/kontakt@); deprioritized in favor of named DMU");
  } else if (params.roleKind === "procurement_role") {
    rolePenalty = 10;
    blockReasons.push("Shared procurement role inbox (einkauf@/purchasing@); yellow-review recommended");
  }

  // Optional BYOK (Hunter/Apollo) verification boost when verified valid
  let byokBonus = 0;
  if (params.byokVerified && params.byokStatus === "valid" && !effectiveCatchAll) {
    byokBonus = params.smtpStatus === "valid" ? 4 : 14;
  }

  let rawScore = baseLayerScore + smtpDelta - catchAllPenalty - rolePenalty + byokBonus;

  // Guardrail 1: L4 pattern-inferred emails without explicit valid SMTP or BYOK verification can NEVER exceed 84
  if (
    params.discoveryLevel === "L4_pattern_inferred" &&
    !(params.byokVerified && params.byokStatus === "valid" && !effectiveCatchAll)
  ) {
    rawScore = Math.min(rawScore, 78);
  }

  // Guardrail 2: Pure generic front-desk role inboxes (info@/sales@) with no named person are hard-blocked (<55)
  // per PDF #2 Sec 4.3 ("红标代码硬拦截: ... 或纯前台 info@ 泛邮")
  if (params.roleKind === "generic_role" && !params.isNamedPerson) {
    rawScore = Math.min(rawScore, 54);
    blockReasons.push("Unnamed generic inbox blocked from automated outreach (<55 hard gate)");
  }

  // Guardrail 3: Catch-all domains never enter green_auto (>=85)
  if (effectiveCatchAll) {
    rawScore = Math.min(rawScore, 80);
  }

  const confidenceScore = Math.max(0, Math.min(100, Math.round(rawScore)));
  const gateDecision: EmailGateDecision =
    confidenceScore >= 85 ? "auto_send" : confidenceScore >= 55 ? "manual_review" : "hard_blocked";
  const releaseGate = mapGateToReleaseLabel(gateDecision);

  const formulaSummary = `clamp(0..100, base(${baseLayerScore}) + smtp(${smtpDelta >= 0 ? "+" : ""}${smtpDelta}) - catchAll(${catchAllPenalty}) - role(${rolePenalty}) + byok(${byokBonus})) = ${confidenceScore}`;

  return {
    confidenceScore,
    gateDecision,
    releaseGate,
    breakdown: {
      baseLayerScore,
      smtpDelta,
      catchAllPenalty,
      rolePenalty,
      byokBonus,
      shortCircuited: false,
      formulaSummary,
    },
    blockReasons,
  };
}

function shortCircuit(reason: string, existingReasons: string[]) {
  const reasons = [...existingReasons, reason];
  return {
    confidenceScore: 0,
    gateDecision: "hard_blocked" as const,
    releaseGate: "red_blocked" as const,
    breakdown: {
      baseLayerScore: 0,
      smtpDelta: 0,
      catchAllPenalty: 0,
      rolePenalty: 0,
      byokBonus: 0,
      shortCircuited: true,
      shortCircuitReason: reason,
      formulaSummary: `SHORT_CIRCUIT(0): ${reason}`,
    },
    blockReasons: reasons,
  };
}

/**
 * Deterministic S4 Send-Protection Guard (PDF #2 Sec 4.3):
 * Must be invoked by S4 outreach sender before SMTP dispatch. LLM cannot bypass this gate.
 */
export function assertEmailReleaseAllowed(
  verification: Pick<EmailVerifyResult, "emailNormalized" | "confidenceScore" | "gateDecision" | "blockReasons">,
  options: { manualApproved?: boolean } = {},
): void {
  if (verification.gateDecision === "hard_blocked" || verification.confidenceScore < 55) {
    throw new EmailGateBlockedError(
      verification.emailNormalized,
      verification.confidenceScore,
      "hard_blocked",
      verification.blockReasons.length > 0
        ? verification.blockReasons
        : ["Confidence score below 55 hard-block threshold"],
    );
  }
  if (verification.gateDecision === "manual_review" && !options.manualApproved) {
    throw new EmailGateBlockedError(
      verification.emailNormalized,
      verification.confidenceScore,
      "manual_review",
      [
        "Yellow-review contact (55-84 confidence) requires explicit manual approval before sending",
        ...verification.blockReasons,
      ],
    );
  }
}

// ============================================================================
// Unified G1-G4 EmailVerifierService
// ============================================================================

export interface EmailVerifierServiceOptions {
  cache?: ThreeTierCacheService;
  dnsResolver?: DnsResolverFn;
  smtpProbe?: SmtpProbeFn;
  reacherUrl?: string;
  reacherEnabled?: boolean;
  reacherApiKey?: string;
  dnsTimeoutMs?: number;
}

export class EmailVerifierService {
  private readonly cache?: ThreeTierCacheService;
  private readonly dnsResolver: DnsResolverFn;
  private readonly smtpProbe?: SmtpProbeFn;

  constructor(options: EmailVerifierServiceOptions = {}) {
    this.cache = options.cache;
    const timeoutMs = options.dnsTimeoutMs ?? 4000;
    this.dnsResolver = options.dnsResolver ?? ((domain) => defaultDnsMxResolver(domain, timeoutMs));
    if (options.smtpProbe) {
      this.smtpProbe = options.smtpProbe;
    } else if (options.reacherEnabled && options.reacherUrl) {
      this.smtpProbe = createReacherSmtpProbe({
        reacherUrl: options.reacherUrl,
        reacherApiKey: options.reacherApiKey,
      });
    }
  }

  async verify(input: EmailVerifyRequest): Promise<EmailVerifyResult> {
    const req = EmailVerifyRequestSchema.parse(input);
    const verifiedAt = new Date().toISOString();

    // G1: Syntax, disposable & role account check
    const g1 = checkG1SyntaxAndRole(req.email);
    if (!g1.g1SyntaxOk || g1.isDisposable || g1.roleKind === "blocked_prefix") {
      const g4 = computeG4Confidence({
        discoveryLevel: req.discoveryLevel,
        g1SyntaxOk: g1.g1SyntaxOk,
        isDisposable: g1.isDisposable,
        roleKind: g1.roleKind,
        g2MxOk: false,
        smtpStatus: "skipped",
        isCatchAll: false,
        hasVerifiedEvidence: req.hasVerifiedEvidence,
        isNamedPerson: req.isNamedPerson,
      });
      return EmailVerifyResultSchema.parse({
        email: req.email,
        emailNormalized: g1.emailNormalized,
        domain: g1.domain,
        discoveryLevel: req.discoveryLevel,
        g1SyntaxOk: g1.g1SyntaxOk,
        isDisposable: g1.isDisposable,
        roleKind: g1.roleKind,
        isRoleBased: g1.isRoleBased,
        g2MxOk: false,
        mxHosts: [],
        hasSpf: false,
        hasDmarc: false,
        mxCacheHit: false,
        g3SmtpChecked: false,
        smtpStatus: "skipped",
        smtpDeliverable: "skipped",
        isCatchAll: false,
        byokVerified: req.byokVerified,
        ...g4,
        blockReasons: Array.from(new Set([...g1.reasons, ...g4.blockReasons])),
        verifiedAt,
      });
    }

    // G2: DNS MX / SPF / DMARC check (with 30-day cache in data/cache/mx/<domain>.json)
    let mxOk = false;
    let mxHosts: string[] = [];
    let hasSpf = false;
    let hasDmarc = false;
    let cachedCatchAll: boolean | undefined;
    let mxCacheHit = false;

    if (this.cache && !req.skipCache) {
      const cached = await this.cache.getMx(g1.domain);
      if (cached) {
        mxOk = cached.mxOk;
        mxHosts = cached.mxHosts;
        hasSpf = cached.hasSpf;
        hasDmarc = cached.hasDmarc;
        cachedCatchAll = cached.isCatchAll;
        mxCacheHit = true;
      }
    }

    if (!mxCacheHit) {
      const dnsRes = await this.dnsResolver(g1.domain);
      mxOk = dnsRes.mxOk;
      mxHosts = dnsRes.mxHosts;
      hasSpf = dnsRes.hasSpf;
      hasDmarc = dnsRes.hasDmarc;
      if (this.cache) {
        try {
          await this.cache.setMx(g1.domain, {
            mxOk,
            mxHosts,
            hasSpf,
            hasDmarc,
          });
        } catch {
          // Non-fatal cache write failure (e.g. non-standard domain)
        }
      }
    }

    // G3: Reacher / SMTP No-Send Probe (gracefully skipped or degraded on port25_blocked)
    let g3SmtpChecked = false;
    let smtpStatus: SmtpVerificationStatus = "skipped";
    let smtpDeliverable: "valid" | "invalid" | "catch_all" | "unknown" | "skipped" = "skipped";
    let isCatchAll = cachedCatchAll === true;
    let reacherRawStatus: string | undefined;

    if (mxOk && !req.skipSmtp && this.smtpProbe) {
      const smtpRes = await this.smtpProbe(g1.emailNormalized, g1.domain, mxHosts);
      g3SmtpChecked = smtpRes.checked;
      smtpStatus = smtpRes.smtpStatus;
      smtpDeliverable = smtpRes.smtpDeliverable;
      isCatchAll = smtpRes.isCatchAll;
      reacherRawStatus = smtpRes.reacherRawStatus;

      // Update MX cache with catch-all finding so subsequent emails on same domain benefit
      if (this.cache && smtpRes.isCatchAll && cachedCatchAll !== true) {
        try {
          await this.cache.setMx(g1.domain, {
            mxOk,
            mxHosts,
            hasSpf,
            hasDmarc,
            isCatchAll: true,
          });
        } catch {
          // ignore
        }
      }
    } else if (mxOk && cachedCatchAll === true) {
      smtpStatus = "catch_all";
      smtpDeliverable = "catch_all";
      isCatchAll = true;
    }

    // G4: Deterministic Confidence & 85/55 Gate
    const g4 = computeG4Confidence({
      discoveryLevel: req.discoveryLevel,
      g1SyntaxOk: g1.g1SyntaxOk,
      isDisposable: g1.isDisposable,
      roleKind: g1.roleKind,
      g2MxOk: mxOk,
      smtpStatus,
      isCatchAll,
      hasVerifiedEvidence: req.hasVerifiedEvidence,
      isNamedPerson: req.isNamedPerson,
      byokVerified: req.byokVerified,
      byokStatus: req.byokStatus,
    });

    return EmailVerifyResultSchema.parse({
      email: req.email,
      emailNormalized: g1.emailNormalized,
      domain: g1.domain,
      discoveryLevel: req.discoveryLevel,
      g1SyntaxOk: g1.g1SyntaxOk,
      isDisposable: g1.isDisposable,
      roleKind: g1.roleKind,
      isRoleBased: g1.isRoleBased,
      g2MxOk: mxOk,
      mxHosts,
      hasSpf,
      hasDmarc,
      mxCacheHit,
      g3SmtpChecked,
      smtpStatus,
      smtpDeliverable,
      isCatchAll,
      reacherRawStatus,
      byokVerified: req.byokVerified,
      ...g4,
      blockReasons: Array.from(new Set([...g1.reasons, ...g4.blockReasons])),
      verifiedAt,
    });
  }

  async verifyBatch(inputs: EmailVerifyRequest[], concurrency = 6): Promise<EmailVerifyResult[]> {
    const results: EmailVerifyResult[] = new Array(inputs.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, inputs.length) }, async () => {
      while (cursor < inputs.length) {
        const idx = cursor++;
        results[idx] = await this.verify(inputs[idx]!);
      }
    });
    await Promise.all(workers);
    return results;
  }
}
