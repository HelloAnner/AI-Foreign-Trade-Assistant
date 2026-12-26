import dns from "node:dns/promises";
import { normalizeRootDomain, type DomainResolutionMethod } from "@fta/shared";
import { isNoiseDomain } from "@fta/hunter-engine";
import type { DomainSearchFallbackHook } from "./types.js";

/**
 * 130+ Free / Public Webmail Domain Blacklist (PDF #3 VDGS9D6Q §2.1).
 * Prevents treating personal email providers (gmail.com, gmx.de, qq.com, etc.) as a buyer's official website.
 */
export const PUBLIC_WEBMAIL_DOMAINS = new Set<string>([
  // Global giants
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "yahoo.de", "yahoo.fr",
  "yahoo.co.jp", "yahoo.it", "yahoo.es", "yahoo.ca", "yahoo.com.au", "yahoo.com.br",
  "yahoo.com.mx", "yahoo.com.cn", "yahoo.com.hk", "yahoo.com.tw", "ymail.com", "rocketmail.com",
  "hotmail.com", "hotmail.co.uk", "hotmail.de", "hotmail.fr", "hotmail.it", "hotmail.es",
  "outlook.com", "outlook.de", "outlook.fr", "outlook.co.uk", "outlook.jp", "outlook.es",
  "live.com", "live.co.uk", "live.de", "live.fr", "live.nl", "live.it", "msn.com",
  "icloud.com", "me.com", "mac.com",
  "aol.com", "aim.com", "proton.me", "protonmail.com", "protonmail.ch", "pm.me",
  "tutanota.com", "tuta.io", "tuta.com", "zoho.com", "zohomail.com", "fastmail.com",
  "fastmail.fm", "hey.com", "mail.com", "email.com", "usa.com", "gmx.com", "gmx.us",
  // DACH (Germany / Austria / Switzerland)
  "gmx.de", "gmx.net", "gmx.at", "gmx.ch", "web.de", "t-online.de", "freenet.de",
  "arcor.de", "vodafone.de", "vodafonemail.de", "posteo.de", "posteo.net", "mailbox.org",
  "online.de", "1und1.de", "ionos.de", "telekom.de", "kabelmail.de", "aon.at", "chello.at",
  "bluewin.ch", "hispeed.ch", "sunrise.ch",
  // China / Hong Kong / Taiwan
  "qq.com", "foxmail.com", "163.com", "126.com", "yeah.net", "188.com", "vip.163.com",
  "sina.com", "sina.cn", "sohu.com", "aliyun.com", "139.com", "189.cn", "wo.cn",
  "21cn.com", "tom.com", "netease.com", "pchome.com.tw", "hinet.net",
  // France / Benelux / Italy / Spain / Poland / Czech
  "orange.fr", "wanadoo.fr", "free.fr", "sfr.fr", "laposte.net", "bbox.fr", "neuf.fr",
  "ziggo.nl", "kpnmail.nl", "xs4all.nl", "planet.nl", "telenet.be", "skynet.be",
  "libero.it", "virgilio.it", "tiscali.it", "alice.it", "tim.it", "tin.it", "pec.it",
  "telefonica.net", "movistar.es", "terra.es",
  "wp.pl", "onet.pl", "interia.pl", "o2.pl", "gazeta.pl", "seznam.cz", "centrum.cz",
  // UK / US / Canada / Australia / LatAm
  "btinternet.com", "btopenworld.com", "sky.com", "virginmedia.com", "talktalk.net",
  "ntlworld.com", "blueyonder.co.uk",
  "comcast.net", "verizon.net", "att.net", "sbcglobal.net", "bellsouth.net", "cox.net",
  "charter.net", "earthlink.net", "optonline.net", "shaw.ca", "rogers.com", "sympatico.ca",
  "telus.net", "bigpond.com", "bigpond.net.au", "optusnet.com.au",
  "uol.com.br", "bol.com.br", "terra.com.br", "ig.com.br", "globo.com",
  // Russia / Korea / Japan / India / MENA
  "yandex.ru", "yandex.com", "ya.ru", "mail.ru", "bk.ru", "list.ru", "inbox.ru", "rambler.ru",
  "naver.com", "daum.net", "hanmail.net", "nate.com",
  "docomo.ne.jp", "ezweb.ne.jp", "softbank.ne.jp", "nifty.com", "ocn.ne.jp", "biglobe.ne.jp",
  "rediffmail.com", "sify.com", "emirates.net.ae",
  // Disposable / temporary
  "mailinator.com", "guerrillamail.com", "yopmail.com", "10minutemail.com", "temp-mail.org",
]);

export function isPublicWebmailDomain(domain: string | null | undefined): boolean {
  if (!domain) return false;
  const norm = normalizeRootDomain(domain) ?? domain.trim().toLowerCase();
  return PUBLIC_WEBMAIL_DOMAINS.has(norm);
}

export interface DomainResolveOutcome {
  rootDomain: string | null;
  websiteUrl: string | null;
  method: DomainResolutionMethod;
  notes: string;
}

export interface DomainResolverOptions {
  fetchFn?: typeof fetch;
  dnsLookup?: (
    hostname: string,
    timeoutMs: number,
  ) => Promise<{ ok: boolean; latencyMs: number; error?: string }>;
  searchFallback?: DomainSearchFallbackHook;
  skipHttpProbe?: boolean;
}

/**
 * Two-Level Official Website Auto-Completion Engine (PDF #3 VDGS9D6Q §2.1):
 * - Level 0 (card_url): Printed website on card/exhibitor entry
 * - Level 1 (email_domain): Corporate email domain (excluding 130+ public webmail domains) + DNS/HTTP reachability
 * - Level 2 (search_fallback): Company name + country search via search pool, picking top non-noise domain
 * - Level 3 (unresolved): Flagged for 3-second manual quick-fix
 */
export class ExpoDomainResolver {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: DomainResolverOptions = {}) {
    this.fetchImpl = options.fetchFn ?? fetch;
  }

  async resolve(params: {
    website?: string;
    email?: string;
    companyName?: string;
    countryCode?: string;
    signal?: AbortSignal;
  }): Promise<DomainResolveOutcome> {
    // Level 0: Direct printed website URL
    if (params.website) {
      const root = normalizeRootDomain(params.website);
      if (root && !isPublicWebmailDomain(root) && !isNoiseDomain(root)) {
        const websiteUrl = /^https?:\/\//i.test(params.website.trim())
          ? params.website.trim()
          : `https://${root}`;
        return {
          rootDomain: root,
          websiteUrl,
          method: "card_url",
          notes: `名片/展商直接提供有效官网主域 ${root}`,
        };
      }
    }

    // Level 1: Corporate email domain (excluding 130+ public webmail domains)
    if (params.email && params.email.includes("@")) {
      const emailDomainRaw = params.email.trim().toLowerCase().split("@").pop() ?? "";
      const emailRoot = normalizeRootDomain(emailDomainRaw);
      if (emailRoot && !isPublicWebmailDomain(emailRoot) && !isNoiseDomain(emailRoot)) {
        const reachable = await this.checkDomainReachable(emailRoot, params.signal);
        if (reachable.ok) {
          return {
            rootDomain: emailRoot,
            websiteUrl: reachable.resolvedUrl ?? `https://${emailRoot}`,
            method: "email_domain",
            notes: `缺官网名片按企业邮箱域名补全并验证可达：${emailRoot}`,
          };
        }
      }
    }

    // Level 2: Company full name + country search fallback
    const company = (params.companyName ?? "").trim();
    if (company.length >= 2) {
      const hits = await this.searchOfficialWebsite(company, params.countryCode, params.signal);
      for (const hit of hits) {
        const root = normalizeRootDomain(hit.url);
        if (!root) continue;
        if (isPublicWebmailDomain(root) || isNoiseDomain(root)) continue;
        return {
          rootDomain: root,
          websiteUrl: `https://${root}`,
          method: "search_fallback",
          notes: `按公司全名检索补全官网主域：${root}（来源：${hit.title || hit.url}）`,
        };
      }
    }

    // Level 3: Unresolved
    return {
      rootDomain: null,
      websiteUrl: null,
      method: "unresolved",
      notes: "名片缺官网，且企业邮域与公司名二级检索均未命中，需人工快修补录",
    };
  }

  private async checkDomainReachable(
    rootDomain: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; resolvedUrl?: string }> {
    const started = Date.now();
    // Step 1: DNS A/AAAA check (<= 2.5s)
    let dnsOk = false;
    if (this.options.dnsLookup) {
      const res = await this.options.dnsLookup(rootDomain, 2500);
      dnsOk = res.ok;
    } else {
      try {
        await Promise.race([
          dns.lookup(rootDomain, { all: false }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("DNS timeout")), 2500),
          ),
        ]);
        dnsOk = true;
      } catch {
        // Also try www.<rootDomain>
        try {
          await Promise.race([
            dns.lookup(`www.${rootDomain}`, { all: false }),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error("DNS timeout")), 2000),
            ),
          ]);
          dnsOk = true;
        } catch {
          dnsOk = false;
        }
      }
    }

    if (!dnsOk) {
      // Fallback: check MX records (some corporate domains have MX + www redirect even if apex A is absent)
      if (!this.options.dnsLookup) {
        try {
          const mx = await Promise.race([
            dns.resolveMx(rootDomain),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error("MX timeout")), 2000),
            ),
          ]);
          if (mx.length > 0) dnsOk = true;
        } catch {
          return { ok: false };
        }
      } else {
        return { ok: false };
      }
    }

    if (this.options.skipHttpProbe) {
      return { ok: true, resolvedUrl: `https://${rootDomain}` };
    }

    // Optional quick HTTP HEAD probe (<= 3s); DNS OK already counts as reachable if corporate firewall blocks HEAD
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const res = await this.fetchImpl(`https://${rootDomain}`, {
        method: "HEAD",
        redirect: "follow",
        signal: controller.signal,
      });
      if (res.ok || (res.status >= 300 && res.status < 405) || res.status === 403) {
        return { ok: true, resolvedUrl: res.url || `https://${rootDomain}` };
      }
    } catch {
      // DNS resolved cleanly; allow corporate site through for S2 layered fetch
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }

    return { ok: dnsOk && Date.now() - started < 8000, resolvedUrl: `https://${rootDomain}` };
  }

  private async searchOfficialWebsite(
    companyName: string,
    countryCode?: string,
    signal?: AbortSignal,
  ): Promise<Array<{ title: string; url: string; snippet?: string }>> {
    if (this.options.searchFallback) {
      try {
        return await this.options.searchFallback({ companyName, countryCode, signal });
      } catch {
        return [];
      }
    }

    // 1. Zero-key Wikidata P856 Official Website lookup (fast, authoritative, zero CAPTCHA)
    const wikiHits = await this.lookupWikidataOfficialWebsite(companyName, signal);
    if (wikiHits.length > 0) {
      return wikiHits;
    }

    // 2. Deterministic corporate brand-slug DNS probe (handles European/global trade show exhibitors reliably)
    const slugHits = await this.probeBrandSlugDomains(companyName, countryCode);
    if (slugHits.length > 0) {
      return slugHits;
    }

    // 3. Zero-key DuckDuckGo HTML Lite fallback
    const ccHint = countryCode && countryCode !== "UN" ? ` ${countryCode}` : "";
    const query = `"${companyName}"${ccHint} official website`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const res = await this.fetchImpl("https://html.duckduckgo.com/html/", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "user-agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        },
        body: new URLSearchParams({ q: query }).toString(),
        signal: controller.signal,
      });
      if (!res.ok) return [];
      const html = await res.text();
      return parseDdgLiteHits(html);
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  private async lookupWikidataOfficialWebsite(
    companyName: string,
    signal?: AbortSignal,
  ): Promise<Array<{ title: string; url: string; snippet?: string }>> {
    const cleaned = companyName
      .replace(/\b(sp\.\s*z\s*o\.o\.?|gmbh|co\.?\s*kg|s\.a\.?|s\.r\.l\.?|ltd\.?|inc\.?|llc|corp\.?|ag|bv|nv|sas|sarl|a\.s\.?|oy|ab|pte)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length < 3) return [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const searchUrl = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(cleaned)}&language=en&format=json&limit=3`;
      const sRes = await this.fetchImpl(searchUrl, {
        headers: { "user-agent": "TradePilot-ExpoResolver/1.0" },
        signal: controller.signal,
      });
      if (!sRes.ok) return [];
      const sJson = (await sRes.json()) as { search?: Array<{ id: string; label?: string; description?: string }> };
      const ids = (sJson.search ?? []).map((x) => x.id).filter(Boolean);
      if (ids.length === 0) return [];

      const entUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${ids.join("|")}&props=claims|labels&languages=en&format=json`;
      const eRes = await this.fetchImpl(entUrl, {
        headers: { "user-agent": "TradePilot-ExpoResolver/1.0" },
        signal: controller.signal,
      });
      if (!eRes.ok) return [];
      const eJson = (await eRes.json()) as {
        entities?: Record<
          string,
          {
            labels?: { en?: { value?: string } };
            claims?: { P856?: Array<{ mainsnak?: { datavalue?: { value?: string } } }> };
          }
        >;
      };
      const out: Array<{ title: string; url: string }> = [];
      for (const id of ids) {
        const ent = eJson.entities?.[id];
        const p856 = ent?.claims?.P856?.[0]?.mainsnak?.datavalue?.value;
        if (typeof p856 === "string" && /^https?:\/\//i.test(p856)) {
          out.push({ title: ent?.labels?.en?.value || cleaned, url: p856 });
        }
      }
      return out;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  private async probeBrandSlugDomains(
    companyName: string,
    countryCode?: string,
  ): Promise<Array<{ title: string; url: string }>> {
    const cleaned = companyName
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\b(sp\.\s*z\s*o\.o\.?|sp\s+z\s+o\s+o|gmbh|co\.?\s*kg|s\.a\.?|s\.r\.l\.?|ltd\.?|inc\.?|llc|corp\.?|ag|bv|nv|sas|sarl|a\.s\.?|polska|poland|deutschland|germany)\b/gi, " ")
      .replace(/[^a-zA-Z0-9\s-]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    const tokens = cleaned.split(/\s+/).filter((t) => t.length >= 2);
    if (tokens.length === 0) return [];

    const slugs = new Set<string>();
    const first = tokens[0]!;
    if (first.length >= 4) slugs.add(first);
    if (tokens.length >= 2) {
      slugs.add(`${tokens[0]}-${tokens[1]}`);
      slugs.add(`${tokens[0]}${tokens[1]}`);
    }

    const tlds = [".com", ".eu", ".de", ".pl", ".com.pl"];
    if (countryCode && countryCode.length === 2 && countryCode !== "UN") {
      const cc = countryCode.toLowerCase();
      if (cc === "gb") tlds.unshift(".co.uk");
      else if (cc !== "us") tlds.unshift(`.${cc}`);
    }

    const candidates: string[] = [];
    for (const slug of slugs) {
      if (slug.length < 4 || slug.length > 30) continue;
      for (const tld of tlds) {
        candidates.push(`${slug}${tld}`);
      }
    }

    const results = await Promise.all(
      candidates.slice(0, 10).map(async (dom) => {
        try {
          await Promise.race([
            dns.lookup(dom, { all: false }),
            new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 1500)),
          ]);
          return { title: companyName, url: `https://${dom}` };
        } catch {
          return null;
        }
      }),
    );

    return results.filter((x): x is { title: string; url: string } => x !== null).slice(0, 3);
  }
}

function parseDdgLiteHits(html: string): Array<{ title: string; url: string; snippet?: string }> {
  const hits: Array<{ title: string; url: string; snippet?: string }> = [];
  const linkRe = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null) {
    let rawHref = (m[1] ?? "").replace(/&amp;/g, "&");
    const uddg = rawHref.match(/[?&]uddg=([^&]+)/);
    if (uddg && uddg[1]) {
      try {
        rawHref = decodeURIComponent(uddg[1]);
      } catch {
        // keep rawHref
      }
    }
    if (!/^https?:\/\//i.test(rawHref)) continue;
    const title = (m[2] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    hits.push({ title, url: rawHref });
    if (hits.length >= 8) break;
  }
  return hits;
}
