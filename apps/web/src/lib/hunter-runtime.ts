import { getFtaRuntime } from "@fta/core";
import { ContactScoreEngine, type EnrichedDmuContact } from "@fta/contact-score";
import { HunterOrchestrator, type DmuEnrichedContactBrief } from "@fta/hunter-engine";

const globalForHunter = globalThis as typeof globalThis & {
  __ftaHunterOrchestrator?: HunterOrchestrator;
};

function mapContactToBrief(c: EnrichedDmuContact): DmuEnrichedContactBrief {
  const v = c.verification;
  const smtpStatus = !v
    ? "skipped"
    : v.isCatchAll
      ? "catch_all"
      : v.smtpDeliverable === "valid"
        ? "valid"
        : v.smtpDeliverable === "invalid"
          ? "invalid_550"
          : v.g3SmtpChecked
            ? "port25_blocked"
            : "skipped";

  const layerMap: Record<string, string> = {
    L1_official_website: "L1_website_statutory",
    L2_official_registry: "L2_open_registry",
    L3_public_search: "L3_public_dmu_search",
    L4_pattern_inferred: "L4_pattern_inferred",
    L5_byok_enricher: "L3_public_dmu_search",
  };

  return {
    id: c.id,
    fullName: c.fullName,
    title: c.title,
    email: c.email,
    isRoleAccount: v?.isRoleBased ?? false,
    roleWeight: c.roleWeight,
    linkedinUrl: c.linkedinUrl,
    phone: c.phone,
    discoveryLayer: layerMap[c.discoveryLevel] ?? "L1_website_statutory",
    confidence: v?.confidenceScore ?? Math.min(70, Math.round(c.dmuScore * 0.7)),
    releaseGate: v?.releaseGate ?? "yellow_review",
    evidence: {
      sourceUrl: c.evidence.sourceUrl,
      rawExcerpt: c.evidence.rawExcerpt,
      patternSampleEmail: c.evidence.patternSampleEmail,
    },
    verification: v
      ? {
          syntaxOk: v.g1SyntaxOk,
          disposable: v.isDisposable,
          mxValid: v.g2MxOk,
          mxHost: v.mxHosts[0],
          spfValid: v.hasSpf,
          dmarcValid: v.hasDmarc,
          smtpStatus,
          byokVerified: Boolean(c.byokSource),
          checkedAt: v.verifiedAt,
        }
      : undefined,
  };
}

export async function getHunterOrchestrator(): Promise<HunterOrchestrator> {
  const runtime = await getFtaRuntime();
  if (!globalForHunter.__ftaHunterOrchestrator) {
    const orchestrator = new HunterOrchestrator(runtime);
    const contactScoreEngine = new ContactScoreEngine({
      dataDir: runtime.dataDir,
      db: runtime.db,
      cache: runtime.cache,
      eventBus: runtime.eventBus,
      providerService: runtime.providers,
    });

    // Wire D2.2 (@fta/contact-score) into D2.1 (@fta/hunter-engine) A3 seam
    orchestrator.setA3DmuEnricher(async ({ runId, rootDomain, profile, qualification, crawl }) => {
      const pages = crawl.pages
        .filter((p) => p.markdown && p.markdown.trim().length > 0)
        .map((p) => ({
          url: p.finalUrl || p.url,
          slug: p.slug,
          content: p.markdown,
        }));

      const res = await contactScoreEngine.runContactAndScorePipeline({
        runId,
        rootDomain,
        companyName: qualification.companyName || profile.companyName,
        websiteUrl: crawl.websiteUrl,
        countryCode: qualification.countryCode || profile.countryCode,
        tradeBloc: profile.tradeBloc,
        channelTier: qualification.channelTier,
        vatNumber: qualification.vatNumber ?? undefined,
        pages,
        products: qualification.productCategories,
        certifications: qualification.certifications,
        evidenceClaims: qualification.evidenceClaims.map((ec) => ({
          field: ec.field,
          claim: ec.claim,
          sourceUrl: ec.sourceUrl,
          rawExcerpt: ec.rawExcerpt,
          verifiedInCache: ec.verifiedInCache,
        })),
        enableL2Registry: true,
        enableL3PublicSearch: false,
        icebreakerLanguage: "zh",
        useLlmIcebreaker: false,
        persistToDb: true,
      });

      const mappedContacts = res.discovery.contacts.map(mapContactToBrief);
      return {
        topDmu: mappedContacts[0],
        contacts: mappedContacts,
        totalContacts: mappedContacts.length,
        gateSummary: res.discovery.gateSummary,
        dmuReachability: res.scoring.breakdown.dmuReachability.raw,
        updatedIcebreaker: res.scoring.icebreaker.icebreakerLine,
        costUsd: 0,
      };
    });

    globalForHunter.__ftaHunterOrchestrator = orchestrator;
  }
  return globalForHunter.__ftaHunterOrchestrator;
}
