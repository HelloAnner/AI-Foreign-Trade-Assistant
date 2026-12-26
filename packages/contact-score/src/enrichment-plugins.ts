import type { ProviderService } from "@fta/core";
import type { DiscoveredPersonCandidate } from "./schemas.js";

/**
 * Optional BYOK Contact Enricher Plugin Slot (Hunter.io / Apollo.io)
 *
 * Implements DoD #1 ("可选 Hunter/Apollo 插件位") & PDF #2 Sec 4.3:
 * - Zero-cost disabled by default; only invoked when explicitly configured via Page 10 BYOK
 *   settings (`verifier.byokEnricher`: "hunter" | "apollo") or explicit API key.
 * - Extensible plugin interface so additional commercial B2B enrichers can be registered cleanly.
 */

export interface ByokEnrichDomainInput {
  rootDomain: string;
  companyName?: string;
  targetTitles?: string[];
  limit?: number;
}

export interface ByokEmailVerifyOutput {
  email: string;
  provider: "hunter" | "apollo";
  status: "valid" | "accept_all" | "invalid" | "unknown";
  score?: number;
  rawStatus?: string;
}

export interface ContactEnricherPlugin {
  readonly kind: "hunter" | "apollo";
  readonly displayName: string;
  isConfigured(): boolean;
  enrichDomain(input: ByokEnrichDomainInput): Promise<{
    pattern?: string;
    candidates: DiscoveredPersonCandidate[];
  }>;
  verifyEmail?(email: string): Promise<ByokEmailVerifyOutput>;
}

// ============================================================================
// Hunter.io Plugin Adapter
// ============================================================================

export class HunterEnricherPlugin implements ContactEnricherPlugin {
  readonly kind = "hunter" as const;
  readonly displayName = "Hunter.io BYOK";

  constructor(
    private readonly apiKey: string | undefined,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 8000,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.apiKey && this.apiKey.trim().length > 0);
  }

  async enrichDomain(input: ByokEnrichDomainInput): Promise<{
    pattern?: string;
    candidates: DiscoveredPersonCandidate[];
  }> {
    if (!this.isConfigured()) return { candidates: [] };
    const limit = Math.min(10, Math.max(1, input.limit ?? 5));
    const url = `https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(input.rootDomain)}&limit=${limit}&api_key=${encodeURIComponent(this.apiKey!)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, { signal: controller.signal });
      if (!res.ok) return { candidates: [] };
      const json = (await res.json()) as {
        data?: {
          pattern?: string;
          emails?: Array<{
            value?: string;
            first_name?: string;
            last_name?: string;
            position?: string;
            department?: string;
            linkedin?: string;
            confidence?: number;
            verification?: { status?: string };
            sources?: Array<{ uri?: string }>;
          }>;
        };
      };

      const candidates: DiscoveredPersonCandidate[] = [];
      for (const e of json.data?.emails ?? []) {
        if (!e.value) continue;
        const fullName = [e.first_name, e.last_name].filter(Boolean).join(" ").trim();
        if (!fullName) continue;
        const sourceUri = e.sources?.[0]?.uri ?? `https://${input.rootDomain}`;
        const rawVerif = e.verification?.status?.toLowerCase();
        const byokStatus: "valid" | "accept_all" | "invalid" | "unknown" =
          rawVerif === "valid"
            ? "valid"
            : rawVerif === "accept_all"
              ? "accept_all"
              : rawVerif === "invalid"
                ? "invalid"
                : "unknown";

        candidates.push({
          fullName,
          title: e.position ?? "",
          department: e.department ?? undefined,
          email: e.value.toLowerCase(),
          linkedinUrl: e.linkedin && e.linkedin.startsWith("http") ? e.linkedin : undefined,
          discoveryLevel: "L3_public_search",
          evidence: {
            sourceUrl: sourceUri,
            rawExcerpt: `Hunter.io BYOK (${e.confidence ?? 0}%): ${fullName}${e.position ? ` - ${e.position}` : ""} <${e.value}>`.slice(
              0,
              240,
            ),
            verifiedInSource: true,
          },
          language: "en",
          byokSource: "hunter",
          byokEmailStatus: byokStatus,
        });
      }

      return {
        pattern: json.data?.pattern ?? undefined,
        candidates,
      };
    } catch {
      return { candidates: [] };
    } finally {
      clearTimeout(timer);
    }
  }

  async verifyEmail(email: string): Promise<ByokEmailVerifyOutput> {
    if (!this.isConfigured()) {
      return { email, provider: "hunter", status: "unknown", rawStatus: "not_configured" };
    }
    const url = `https://api.hunter.io/v2/email-verifier?email=${encodeURIComponent(email)}&api_key=${encodeURIComponent(this.apiKey!)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, { signal: controller.signal });
      if (!res.ok) {
        return { email, provider: "hunter", status: "unknown", rawStatus: `http_${res.status}` };
      }
      const json = (await res.json()) as {
        data?: { status?: string; score?: number };
      };
      const raw = json.data?.status?.toLowerCase() ?? "unknown";
      const status: ByokEmailVerifyOutput["status"] =
        raw === "valid"
          ? "valid"
          : raw === "accept_all"
            ? "accept_all"
            : raw === "invalid" || raw === "disposable"
              ? "invalid"
              : "unknown";
      return {
        email,
        provider: "hunter",
        status,
        score: json.data?.score,
        rawStatus: raw,
      };
    } catch (err) {
      return { email, provider: "hunter", status: "unknown", rawStatus: (err as Error).message };
    } finally {
      clearTimeout(timer);
    }
  }
}

// ============================================================================
// Apollo.io Plugin Adapter
// ============================================================================

export class ApolloEnricherPlugin implements ContactEnricherPlugin {
  readonly kind = "apollo" as const;
  readonly displayName = "Apollo.io BYOK";

  constructor(
    private readonly apiKey: string | undefined,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 8000,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.apiKey && this.apiKey.trim().length > 0);
  }

  async enrichDomain(input: ByokEnrichDomainInput): Promise<{
    pattern?: string;
    candidates: DiscoveredPersonCandidate[];
  }> {
    if (!this.isConfigured()) return { candidates: [] };
    const limit = Math.min(10, Math.max(1, input.limit ?? 5));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl("https://api.apollo.io/v1/mixed_people/search", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": this.apiKey!,
        },
        body: JSON.stringify({
          q_organization_domains: input.rootDomain,
          person_titles: input.targetTitles?.slice(0, 6),
          per_page: limit,
        }),
        signal: controller.signal,
      });
      if (!res.ok) return { candidates: [] };
      const json = (await res.json()) as {
        people?: Array<{
          name?: string;
          first_name?: string;
          last_name?: string;
          title?: string;
          email?: string;
          email_status?: string;
          linkedin_url?: string;
          departments?: string[];
        }>;
      };

      const candidates: DiscoveredPersonCandidate[] = [];
      for (const p of json.people ?? []) {
        const fullName = (p.name || [p.first_name, p.last_name].filter(Boolean).join(" ")).trim();
        if (!fullName) continue;
        const email = p.email && p.email.includes("@") ? p.email.toLowerCase() : undefined;
        const rawStatus = p.email_status?.toLowerCase();
        const byokStatus: "valid" | "accept_all" | "invalid" | "unknown" =
          rawStatus === "verified"
            ? "valid"
            : rawStatus === "likely to engage" || rawStatus === "guessed"
              ? "accept_all"
              : rawStatus === "unavailable" || rawStatus === "bounced"
                ? "invalid"
                : "unknown";

        candidates.push({
          fullName,
          title: p.title ?? "",
          department: p.departments?.[0],
          email,
          linkedinUrl: p.linkedin_url && p.linkedin_url.startsWith("http") ? p.linkedin_url : undefined,
          discoveryLevel: "L3_public_search",
          evidence: {
            sourceUrl: p.linkedin_url || `https://${input.rootDomain}`,
            rawExcerpt: `Apollo.io BYOK: ${fullName}${p.title ? ` - ${p.title}` : ""}${email ? ` <${email}>` : ""}`.slice(
              0,
              240,
            ),
            verifiedInSource: true,
          },
          language: "en",
          byokSource: "apollo",
          byokEmailStatus: byokStatus,
        });
      }

      return { candidates };
    } catch {
      return { candidates: [] };
    } finally {
      clearTimeout(timer);
    }
  }
}

// ============================================================================
// Plugin Resolver (from Page 10 ProviderService or explicit config)
// ============================================================================

export async function resolveByokEnricherPlugin(options: {
  providerService?: ProviderService;
  explicitKind?: "none" | "hunter" | "apollo";
  explicitApiKey?: string;
  fetchImpl?: typeof fetch;
}): Promise<ContactEnricherPlugin | null> {
  if (options.explicitKind === "none") return null;

  if (options.explicitKind && options.explicitApiKey) {
    return options.explicitKind === "hunter"
      ? new HunterEnricherPlugin(options.explicitApiKey, options.fetchImpl)
      : new ApolloEnricherPlugin(options.explicitApiKey, options.fetchImpl);
  }

  if (options.providerService) {
    const config = await options.providerService.getRawConfig();
    const kind = config.verifier.byokEnricher;
    const secretRef = config.verifier.byokSecretRef;
    if (kind !== "none" && secretRef) {
      const apiKey = await options.providerService.vault.getSecret(secretRef);
      if (apiKey) {
        return kind === "hunter"
          ? new HunterEnricherPlugin(apiKey, options.fetchImpl)
          : new ApolloEnricherPlugin(apiKey, options.fetchImpl);
      }
    }
  }

  return null;
}
