import type { ThreeTierCacheService } from "@fta/core";
import {
  RegistryLookupBundleSchema,
  type RegistryLookupBundle,
  type RegistryOfficer,
} from "./schemas.js";

/**
 * L2 · Free Open Corporate Registry Lookup Adapters (PDF #2 Sec 4.2)
 *
 * Supported zero-cost official registries (all 30-day cached in data/cache/registry/):
 * 1. EU VIES (REST API) — validates EU VAT number & returns official legal name/address
 * 2. GLEIF Global LEI Index — free global corporate entity status & legal entity name
 * 3. France INPI / Recherche Entreprises API — zero-key official French Sirene + dirigeants/officers
 * 4. UK Companies House — official UK company officers when optional free API key is provided
 */

export interface RegistryLookupInput {
  rootDomain: string;
  companyName: string;
  countryCode: string;
  vatNumber?: string;
  registrationId?: string;
  ukCompaniesHouseApiKey?: string;
  skipCache?: boolean;
}

export interface RegistryAdapterOptions {
  cache?: ThreeTierCacheService;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

async function fetchJsonSafe<T>(
  url: string,
  options: { headers?: Record<string, string>; timeoutMs: number; fetchImpl: typeof fetch },
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const res = await options.fetchImpl(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        "user-agent": "FTA-ContactScore/1.0 (+https://local.fta)",
        ...(options.headers ?? {}),
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export class OpenRegistryLookupService {
  private readonly cache?: ThreeTierCacheService;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: RegistryAdapterOptions = {}) {
    this.cache = options.cache;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 6000;
  }

  async lookup(input: RegistryLookupInput): Promise<RegistryLookupBundle> {
    const cacheKey = `${input.rootDomain}|${input.vatNumber ?? ""}|${input.companyName}`;
    if (this.cache && !input.skipCache) {
      const cached = await this.cache.getRegistry("open_registry_bundle", cacheKey);
      if (cached?.data) {
        const parsed = RegistryLookupBundleSchema.safeParse(cached.data);
        if (parsed.success) {
          return { ...parsed.data, cacheHit: true };
        }
      }
    }

    const sourcesQueried: string[] = [];
    const officers: RegistryOfficer[] = [];
    let verified = false;
    let primarySource: RegistryLookupBundle["verification"]["source"] = "none";
    let legalName: string | undefined;
    let address: string | undefined;
    let entityStatus: RegistryLookupBundle["verification"]["entityStatus"] = "unknown";
    let registrationId = input.registrationId;
    let vatNumber = input.vatNumber;

    const cc = input.countryCode.trim().toUpperCase();

    // 1. EU VIES VAT Check (for EU member states when VAT is available)
    if (vatNumber && /^[A-Z]{2}[A-Z0-9]{7,12}$/.test(vatNumber.replace(/\s+/g, ""))) {
      const cleanVat = vatNumber.replace(/\s+/g, "").toUpperCase();
      const memberState = cleanVat.slice(0, 2);
      const vatNumOnly = cleanVat.slice(2);
      sourcesQueried.push("eu_vies");
      const viesUrl = `https://ec.europa.eu/taxation_customs/vies/rest-api/ms/${encodeURIComponent(memberState)}/vat/${encodeURIComponent(vatNumOnly)}`;
      const viesData = await fetchJsonSafe<{
        isValid?: boolean;
        name?: string;
        address?: string;
      }>(viesUrl, { timeoutMs: this.timeoutMs, fetchImpl: this.fetchImpl });

      if (viesData?.isValid) {
        verified = true;
        primarySource = "eu_vies";
        entityStatus = "active";
        if (viesData.name && viesData.name !== "---") legalName = viesData.name.trim();
        if (viesData.address && viesData.address !== "---") address = viesData.address.replace(/\s+/g, " ").trim();
      }
    }

    // 2. France INPI / Recherche Entreprises (free, zero key, returns official officers!)
    if (cc === "FR") {
      sourcesQueried.push("fr_inpi_sirene");
      const q = encodeURIComponent(input.companyName);
      const frUrl = `https://recherche-entreprises.api.gouv.fr/search?q=${q}&per_page=3`;
      const frData = await fetchJsonSafe<{
        results?: Array<{
          siren?: string;
          nom_complet?: string;
          etat_administratif?: string;
          siege?: { adresse?: string };
          dirigeants?: Array<{
            nom?: string;
            prenoms?: string;
            qualite?: string;
            type_dirigeant?: string;
          }>;
        }>;
      }>(frUrl, { timeoutMs: this.timeoutMs, fetchImpl: this.fetchImpl });

      const top = frData?.results?.[0];
      if (top?.nom_complet) {
        verified = true;
        if (primarySource === "none") primarySource = "fr_inpi_sirene";
        legalName = legalName ?? top.nom_complet;
        registrationId = registrationId ?? top.siren;
        address = address ?? top.siege?.adresse;
        entityStatus = top.etat_administratif === "A" ? "active" : "inactive";

        for (const d of top.dirigeants ?? []) {
          if (d.type_dirigeant === "personne physique" && d.nom && d.prenoms) {
            const first = d.prenoms.split(/\s+/)[0] ?? d.prenoms;
            const fullName = `${first} ${d.nom}`.trim();
            const title = d.qualite || "Dirigeant";
            officers.push({
              fullName,
              title,
              source: "fr_inpi_sirene",
              sourceUrl: frUrl,
              rawExcerpt: `INPI Sirene (${top.siren ?? top.nom_complet}): ${fullName} - ${title}`.slice(0, 240),
            });
          }
        }
      }
    }

    // 3. UK Companies House (when country is UK/GB and optional free API key is provided)
    if ((cc === "UK" || cc === "GB") && input.ukCompaniesHouseApiKey) {
      sourcesQueried.push("uk_companies_house");
      const auth = `Basic ${Buffer.from(`${input.ukCompaniesHouseApiKey}:`).toString("base64")}`;
      const searchUrl = `https://api.company-information.service.gov.uk/search/companies?q=${encodeURIComponent(input.companyName)}&items_per_page=2`;
      const ukSearch = await fetchJsonSafe<{
        items?: Array<{
          company_number?: string;
          title?: string;
          company_status?: string;
          address_snippet?: string;
        }>;
      }>(searchUrl, {
        headers: { authorization: auth },
        timeoutMs: this.timeoutMs,
        fetchImpl: this.fetchImpl,
      });
      const hit = ukSearch?.items?.[0];
      if (hit?.company_number) {
        verified = true;
        if (primarySource === "none") primarySource = "uk_companies_house";
        legalName = legalName ?? hit.title;
        registrationId = registrationId ?? hit.company_number;
        address = address ?? hit.address_snippet;
        entityStatus =
          hit.company_status === "active"
            ? "active"
            : hit.company_status === "dissolved"
              ? "dissolved"
              : "inactive";

        const offUrl = `https://api.company-information.service.gov.uk/company/${encodeURIComponent(hit.company_number)}/officers?items_per_page=10`;
        const ukOff = await fetchJsonSafe<{
          items?: Array<{
            name?: string;
            officer_role?: string;
            resigned_on?: string;
          }>;
        }>(offUrl, {
          headers: { authorization: auth },
          timeoutMs: this.timeoutMs,
          fetchImpl: this.fetchImpl,
        });
        for (const o of ukOff?.items ?? []) {
          if (o.resigned_on || !o.name) continue;
          // Companies House formats names as "SURNAME, Forename"
          const formattedName = o.name.includes(",")
            ? o.name
                .split(",")
                .reverse()
                .map((s) => s.trim())
                .join(" ")
            : o.name.trim();
          const title = o.officer_role || "Director";
          officers.push({
            fullName: formattedName,
            title,
            source: "uk_companies_house",
            sourceUrl: offUrl,
            rawExcerpt: `UK Companies House #${hit.company_number}: ${formattedName} (${title})`.slice(0, 240),
          });
        }
      }
    }

    // 4. GLEIF Global LEI Index (free, no key — global entity verification fallback)
    if (!verified && input.companyName.trim().length >= 3) {
      sourcesQueried.push("gleif");
      const gleifUrl = `https://api.gleif.org/api/v1/lei-records?filter[entity.legalName]=${encodeURIComponent(input.companyName)}&page[size]=2`;
      const gleifData = await fetchJsonSafe<{
        data?: Array<{
          id?: string;
          attributes?: {
            entity?: {
              legalName?: { name?: string };
              status?: string;
              legalAddress?: { country?: string; city?: string };
            };
          };
        }>;
      }>(gleifUrl, { timeoutMs: this.timeoutMs, fetchImpl: this.fetchImpl });

      const topLei = gleifData?.data?.[0];
      if (topLei?.attributes?.entity?.legalName?.name) {
        verified = true;
        primarySource = "gleif";
        legalName = legalName ?? topLei.attributes.entity.legalName.name;
        registrationId = registrationId ?? topLei.id;
        entityStatus =
          topLei.attributes.entity.status?.toUpperCase() === "ACTIVE" ? "active" : "inactive";
      }
    }

    const bundle = RegistryLookupBundleSchema.parse({
      rootDomain: input.rootDomain,
      verification: {
        verified,
        source: primarySource,
        registrationId,
        vatNumber,
        entityStatus,
        legalOfficers: officers.map((o) => `${o.fullName} (${o.title})`),
        verifiedAt: new Date().toISOString(),
      },
      legalName,
      address,
      officers,
      cacheHit: false,
      sourcesQueried,
    });

    if (this.cache) {
      try {
        await this.cache.setRegistry("open_registry_bundle", cacheKey, bundle, 30);
      } catch {
        // non-fatal
      }
    }

    return bundle;
  }
}
