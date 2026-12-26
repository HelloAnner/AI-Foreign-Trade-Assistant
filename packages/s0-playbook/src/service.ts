import crypto from "node:crypto";
import {
  CompanyProfilePatchSchema,
  CompanyProfileSchema,
  IcpProfileSchema,
  ProductLineInputSchema,
  ProductLineSchema,
  ReverseIcpRequestSchema,
  type CompanyDiagnostics,
  type CompanyProfile,
  type CompanyProfilePatch,
  type ConnectivityDiagnosticResult,
  type FeedbackRule,
  type FeedbackSubmission,
  type IcpProfile,
  type IcpScoringWeights,
  type IcpSimulateResult,
  type PdfAssetMetadata,
  type PdfAssetUpdate,
  type ProductLine,
  type ProductLineInput,
  type ProspectSimulationInput,
  type ReverseIcpRequest,
  type ReverseIcpResult,
  type SingleConnectivityTest,
} from "./schemas.js";
import { S0FileStore } from "./store.js";
import { INDUSTRY_TEMPLATES, getIndustryTemplateById, type IndustryTemplate } from "./templates.js";
import { PdfAssetManager, type UploadPdfAssetInput } from "./pdf-assets.js";
import {
  CompanyIntelligenceService,
  type ExtractCompanyInput,
  type ExtractCompanyResult,
} from "./document-extractor.js";
import {
  FeedbackRuleManager,
  generateMultiLangQueries,
  simulateProspectScore,
} from "./icp-engine.js";
import { ReverseIcpService, type ReverseIcpProgressEvent } from "./icp-reverse.js";
import { ConnectivityTester } from "./connectivity.js";
import type { ResolvedLlmConfig } from "./pi-runtime.js";

export class S0PlaybookService {
  public readonly store: S0FileStore;
  public readonly assets: PdfAssetManager;
  public readonly companyIntel: CompanyIntelligenceService;
  public readonly feedback: FeedbackRuleManager;
  public readonly reverseIcp: ReverseIcpService;
  public readonly connectivity: ConnectivityTester;

  constructor(dataDir?: string) {
    this.store = new S0FileStore(dataDir);
    this.assets = new PdfAssetManager(this.store);
    this.companyIntel = new CompanyIntelligenceService(this.store);
    this.feedback = new FeedbackRuleManager(this.store);
    this.reverseIcp = new ReverseIcpService(this.store);
    this.connectivity = new ConnectivityTester(this.store);
  }

  // ==========================================================================
  // S0-A: Company Profile & Multi-Product Lines
  // ==========================================================================

  async getCompanyProfile(): Promise<{
    profile: CompanyProfile;
    diagnostics: CompanyDiagnostics;
    assetsCount: number;
  }> {
    const [profile, assets] = await Promise.all([
      this.store.getCompanyProfile(),
      this.assets.listAssets(),
    ]);
    const diagnostics =
      (await this.store.getCompanyDiagnostics()) ??
      (await this.companyIntel.runDiagnostics({ useLlm: false }));
    return { profile, diagnostics, assetsCount: assets.length };
  }

  async replaceCompanyProfile(input: unknown): Promise<CompanyProfile> {
    const parsed = CompanyProfileSchema.parse({
      ...(typeof input === "object" && input ? input : {}),
      updatedAt: new Date().toISOString(),
    });
    const saved = await this.store.saveCompanyProfile(parsed);
    await this.companyIntel.runDiagnostics({ useLlm: false });
    return saved;
  }

  async patchCompanyProfile(patchInput: CompanyProfilePatch): Promise<CompanyProfile> {
    const patch = CompanyProfilePatchSchema.parse(patchInput);
    const current = await this.store.getCompanyProfile();
    const merged = CompanyProfileSchema.parse({
      ...current,
      templateId: patch.templateId !== undefined ? patch.templateId : current.templateId,
      factory: patch.factory ? { ...current.factory, ...patch.factory } : current.factory,
      process: patch.process ? { ...current.process, ...patch.process } : current.process,
      trade: patch.trade ? { ...current.trade, ...patch.trade } : current.trade,
      certifications: patch.certifications
        ? { ...current.certifications, ...patch.certifications }
        : current.certifications,
      persona: patch.persona ? { ...current.persona, ...patch.persona } : current.persona,
      products: patch.products ?? current.products,
      fieldProvenance: patch.fieldProvenance
        ? { ...current.fieldProvenance, ...patch.fieldProvenance }
        : current.fieldProvenance,
      updatedAt: new Date().toISOString(),
    });
    const saved = await this.store.saveCompanyProfile(merged);
    await this.companyIntel.runDiagnostics({ useLlm: false });
    return saved;
  }

  async listProducts(): Promise<ProductLine[]> {
    const profile = await this.store.getCompanyProfile();
    return profile.products;
  }

  async createProduct(input: ProductLineInput): Promise<ProductLine> {
    const parsed = ProductLineInputSchema.parse(input);
    const profile = await this.store.getCompanyProfile();
    const now = new Date().toISOString();
    const product = ProductLineSchema.parse({
      ...parsed,
      id: `prod_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
      createdAt: now,
      updatedAt: now,
    });
    profile.products.push(product);
    await this.store.saveCompanyProfile(profile);

    if (product.boundAssetIds.length > 0) {
      for (const assetId of product.boundAssetIds) {
        await this.assets.bindToProducts(assetId, [product.id]);
      }
    }
    await this.companyIntel.runDiagnostics({ useLlm: false });
    return product;
  }

  async updateProduct(
    productId: string,
    patch: Partial<ProductLineInput>,
  ): Promise<ProductLine | null> {
    const profile = await this.store.getCompanyProfile();
    const idx = profile.products.findIndex((p) => p.id === productId);
    if (idx === -1) return null;

    const current = profile.products[idx]!;
    const updated = ProductLineSchema.parse({
      ...current,
      ...patch,
      id: current.id,
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString(),
    });
    profile.products[idx] = updated;
    await this.store.saveCompanyProfile(profile);

    if (patch.boundAssetIds) {
      const allAssets = await this.assets.listAssets();
      const targetSet = new Set(updated.boundAssetIds);
      for (const a of allAssets) {
        const has = a.boundProductIds.includes(productId);
        if (targetSet.has(a.id) && !has) {
          await this.assets.bindToProducts(a.id, [productId]);
        } else if (!targetSet.has(a.id) && has) {
          await this.assets.unbindFromProducts(a.id, [productId]);
        }
      }
    }
    await this.companyIntel.runDiagnostics({ useLlm: false });
    return updated;
  }

  async deleteProduct(productId: string): Promise<boolean> {
    const profile = await this.store.getCompanyProfile();
    const next = profile.products.filter((p) => p.id !== productId);
    if (next.length === profile.products.length) return false;

    profile.products = next;
    await this.store.saveCompanyProfile(profile);

    const assets = await this.assets.listAssets({ productId });
    for (const a of assets) {
      await this.assets.unbindFromProducts(a.id, [productId]);
    }
    await this.companyIntel.runDiagnostics({ useLlm: false });
    return true;
  }

  // ---- Extraction & Diagnostics ----

  async extractFromDocument(input: ExtractCompanyInput): Promise<ExtractCompanyResult> {
    return this.companyIntel.extractFromDocument(input);
  }

  async runDiagnostics(options?: {
    useLlm?: boolean;
    llmOverride?: Partial<ResolvedLlmConfig>;
  }): Promise<CompanyDiagnostics> {
    return this.companyIntel.runDiagnostics(options);
  }

  // ==========================================================================
  // PDF Weapon Bookshelf
  // ==========================================================================

  async listAssets(filter?: {
    productId?: string;
    category?: string;
    language?: string;
    tag?: string;
  }): Promise<PdfAssetMetadata[]> {
    return this.assets.listAssets(filter);
  }

  async getAsset(assetId: string): Promise<PdfAssetMetadata | null> {
    return this.assets.getAsset(assetId);
  }

  async uploadAsset(input: UploadPdfAssetInput): Promise<{
    asset: PdfAssetMetadata;
    pages: Array<{ page: number; text: string }>;
  }> {
    const res = await this.assets.uploadPdfAsset(input);
    await this.companyIntel.runDiagnostics({ useLlm: false });
    return res;
  }

  async readAssetBuffer(assetId: string): Promise<{ asset: PdfAssetMetadata; buffer: Buffer } | null> {
    return this.assets.readAssetBuffer(assetId);
  }

  async updateAsset(assetId: string, patch: PdfAssetUpdate): Promise<PdfAssetMetadata | null> {
    return this.assets.updateAsset(assetId, patch);
  }

  async bindAsset(assetId: string, productIds: string[]): Promise<PdfAssetMetadata | null> {
    const res = await this.assets.bindToProducts(assetId, productIds);
    if (res) await this.companyIntel.runDiagnostics({ useLlm: false });
    return res;
  }

  async unbindAsset(assetId: string, productIds: string[]): Promise<PdfAssetMetadata | null> {
    const res = await this.assets.unbindFromProducts(assetId, productIds);
    if (res) await this.companyIntel.runDiagnostics({ useLlm: false });
    return res;
  }

  async deleteAsset(assetId: string): Promise<boolean> {
    const ok = await this.assets.deleteAsset(assetId);
    if (ok) await this.companyIntel.runDiagnostics({ useLlm: false });
    return ok;
  }

  // ==========================================================================
  // S0-B: Industry Templates, 8-Dimension ICP, Reverse-ICP, Simulator & Feedback
  // ==========================================================================

  listTemplates(): IndustryTemplate[] {
    return INDUSTRY_TEMPLATES;
  }

  async applyTemplate(
    templateId: string,
    scope: "both" | "company" | "icp" = "both",
  ): Promise<{ template: IndustryTemplate; company?: CompanyProfile; icp?: IcpProfile } | null> {
    const template = getIndustryTemplateById(templateId);
    if (!template) return null;

    const result: { template: IndustryTemplate; company?: CompanyProfile; icp?: IcpProfile } = {
      template,
    };

    if (scope === "both" || scope === "company") {
      result.company = await this.patchCompanyProfile(template.companyDefaults);
    }

    if (scope === "both" || scope === "icp") {
      const now = new Date().toISOString();
      const icp = IcpProfileSchema.parse({
        version: 1,
        ...template.icpDefaults,
        updatedAt: now,
      });
      icp.multiLangSearchQueries = generateMultiLangQueries(icp);
      result.icp = await this.store.saveIcpProfile(icp);
    }

    return result;
  }

  async getIcpProfile(): Promise<{
    icp: IcpProfile;
    feedbackRules: FeedbackRule[];
  }> {
    const [icp, feedbackRules] = await Promise.all([
      this.store.getIcpProfile(),
      this.feedback.listRules(),
    ]);
    if (icp.multiLangSearchQueries.length === 0) {
      icp.multiLangSearchQueries = generateMultiLangQueries(icp);
    }
    return { icp, feedbackRules };
  }

  async saveIcpProfile(input: unknown): Promise<IcpProfile> {
    const current = await this.store.getIcpProfile();
    const raw = (typeof input === "object" && input ? input : {}) as Record<string, unknown>;
    const merged = IcpProfileSchema.parse({
      ...current,
      ...raw,
      channelTier: raw.channelTier
        ? { ...current.channelTier, ...(raw.channelTier as Record<string, unknown>) }
        : current.channelTier,
      geoBloc: raw.geoBloc
        ? { ...current.geoBloc, ...(raw.geoBloc as Record<string, unknown>) }
        : current.geoBloc,
      hsAndSpec: raw.hsAndSpec
        ? { ...current.hsAndSpec, ...(raw.hsAndSpec as Record<string, unknown>) }
        : current.hsAndSpec,
      volumeAndFcl: raw.volumeAndFcl
        ? { ...current.volumeAndFcl, ...(raw.volumeAndFcl as Record<string, unknown>) }
        : current.volumeAndFcl,
      incotermsAndPay: raw.incotermsAndPay
        ? { ...current.incotermsAndPay, ...(raw.incotermsAndPay as Record<string, unknown>) }
        : current.incotermsAndPay,
      complianceAndEsg: raw.complianceAndEsg
        ? { ...current.complianceAndEsg, ...(raw.complianceAndEsg as Record<string, unknown>) }
        : current.complianceAndEsg,
      dmuAndSignals: raw.dmuAndSignals
        ? { ...current.dmuAndSignals, ...(raw.dmuAndSignals as Record<string, unknown>) }
        : current.dmuAndSignals,
      scoring: raw.scoring
        ? { ...current.scoring, ...(raw.scoring as Record<string, unknown>) }
        : current.scoring,
      updatedAt: new Date().toISOString(),
    });
    merged.multiLangSearchQueries = generateMultiLangQueries(merged);
    return this.store.saveIcpProfile(merged);
  }

  async reverseEngineerIcp(
    input: ReverseIcpRequest,
    options?: {
      llmOverride?: Partial<ResolvedLlmConfig>;
      usePiAgentLoop?: boolean;
      onProgress?: (event: ReverseIcpProgressEvent) => void;
    },
  ): Promise<ReverseIcpResult> {
    const parsed = ReverseIcpRequestSchema.parse(input);
    return this.reverseIcp.reverseEngineerFromUrls(parsed, options);
  }

  async simulateIcp(options: {
    prospect?: ProspectSimulationInput;
    overrideWeights?: IcpScoringWeights;
    includeQueryPreview?: boolean;
  }): Promise<IcpSimulateResult> {
    const [icp, feedbackRules] = await Promise.all([
      this.store.getIcpProfile(),
      this.feedback.listRules(),
    ]);
    const prospect: ProspectSimulationInput = options.prospect || {
      domain: "sample-buyer.de",
      companyName: "Sample Industrial Distributor GmbH",
      country: icp.geoBloc.targetCountries[0] || "DE",
      channelTier: icp.channelTier.positiveTiers[0] || "regional_distributor",
      websiteText: [
        ...icp.hsAndSpec.productKeywords.slice(0, 3),
        ...icp.complianceAndEsg.mandatoryCertifications.slice(0, 2),
        "Impressum Geschäftsführer Großhandel",
      ].join(" "),
      products: icp.hsAndSpec.productKeywords.slice(0, 3),
      certifications: icp.complianceAndEsg.mandatoryCertifications.slice(0, 2),
      signals: ["impressum"],
      estimatedAnnualImportUsd: 500000,
      dmuContacts: [
        {
          name: "Klaus Weber",
          title: icp.dmuAndSignals.targetDmuRoles[0]?.titleEn || "Head of Procurement",
          email: "k.weber@sample-buyer.de",
          verifiedConfidence: 92,
        },
      ],
    };

    const result = simulateProspectScore(icp, prospect, feedbackRules, options.overrideWeights);
    if (options.includeQueryPreview !== false) {
      result.queryPreview = generateMultiLangQueries(icp);
    }
    return result;
  }

  async listFeedbackRules(): Promise<FeedbackRule[]> {
    return this.feedback.listRules();
  }

  async submitFeedback(submission: FeedbackSubmission): Promise<{
    rule: FeedbackRule;
    icpUpdated: boolean;
  }> {
    return this.feedback.submitFeedback(submission);
  }

  async updateFeedbackStatus(
    ruleId: string,
    status: "pending" | "accepted" | "rejected",
  ): Promise<{ rule: FeedbackRule; icpUpdated: boolean } | null> {
    return this.feedback.updateRuleStatus(ruleId, status);
  }

  async deleteFeedback(ruleId: string): Promise<boolean> {
    return this.feedback.deleteRule(ruleId);
  }

  // ==========================================================================
  // Multi-Channel Connectivity Testing & Subsystem Health
  // ==========================================================================

  async testConnectivity(input: SingleConnectivityTest): Promise<ConnectivityDiagnosticResult> {
    return this.connectivity.testOne(input);
  }

  async testConnectivityBatch(
    tests: SingleConnectivityTest[],
  ): Promise<ConnectivityDiagnosticResult[]> {
    return this.connectivity.testBatch(tests);
  }

  async getHealthSummary(): Promise<{
    status: "ok";
    dataDir: string;
    companyCompletenessScore: number;
    productCount: number;
    pdfAssetsCount: number;
    boundPdfAssetsCount: number;
    icpConfigured: boolean;
    targetDmuRolesCount: number;
    competitorExclusionCount: number;
    feedbackRulesCount: number;
    acceptedFeedbackRulesCount: number;
    cachedPagesCount: number;
  }> {
    const [{ profile, diagnostics }, assets, icp, feedbackRules, cachedPagesCount] =
      await Promise.all([
        this.getCompanyProfile(),
        this.assets.listAssets(),
        this.store.getIcpProfile(),
        this.feedback.listRules(),
        this.store.countCachedPages(),
      ]);

    return {
      status: "ok",
      dataDir: this.store.dataDir,
      companyCompletenessScore: diagnostics.completenessScore,
      productCount: profile.products.length,
      pdfAssetsCount: assets.length,
      boundPdfAssetsCount: assets.filter((a) => a.boundProductIds.length > 0).length,
      icpConfigured:
        icp.hsAndSpec.productKeywords.length > 0 ||
        icp.channelTier.positiveBuyerKeywords.length > 0 ||
        icp.benchmarkUrls.length > 0,
      targetDmuRolesCount: icp.dmuAndSignals.targetDmuRoles.length,
      competitorExclusionCount: icp.channelTier.competitorExclusionKeywords.length,
      feedbackRulesCount: feedbackRules.length,
      acceptedFeedbackRulesCount: feedbackRules.filter((r) => r.status === "accepted").length,
      cachedPagesCount,
    };
  }
}
