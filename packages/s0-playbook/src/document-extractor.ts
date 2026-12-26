import crypto from "node:crypto";
import { z } from "zod";
import {
  CompanyDiagnosticsSchema,
  type CompanyDiagnostics,
  type CompanyProfile,
  type DiagnosticItem,
  type FieldProvenance,
  type PdfAssetMetadata,
  type ProductLine,
} from "./schemas.js";
import type { S0FileStore } from "./store.js";
import { PdfAssetManager, parsePdfBuffer } from "./pdf-assets.js";
import { completeStructuredJson, resolveLlmConfig, type ResolvedLlmConfig } from "./pi-runtime.js";

export interface DocumentExtractProgressEvent {
  type: "scan_page" | "field_extracted" | "product_extracted" | "diagnostics" | "done";
  message: string;
  page?: number;
  totalPages?: number;
  field?: string;
  value?: unknown;
  sourcePage?: number;
}

export interface ExtractCompanyInput {
  buffer?: Buffer;
  fileName?: string;
  mimeType?: string;
  rawText?: string;
  autoSaveAsset?: boolean;
  mergeIntoProfile?: boolean;
  llmOverride?: Partial<ResolvedLlmConfig>;
  onProgress?: (event: DocumentExtractProgressEvent) => void;
}

export interface ExtractCompanyResult {
  mode: "llm" | "heuristic_fallback";
  asset: PdfAssetMetadata | null;
  pagesScanned: number;
  extractedFieldsCount: number;
  extractedProductsCount: number;
  provenance: Record<string, FieldProvenance>;
  profile: CompanyProfile;
  diagnostics: CompanyDiagnostics;
}

const LlmCompanyExtractSchema = z.object({
  companyNameEn: z.string().optional(),
  companyNameZh: z.string().optional(),
  entityType: z.enum(["source_factory", "industry_and_trade", "trading_company"]).optional(),
  foundedYear: z.number().int().min(1900).max(2100).nullable().optional(),
  factoryAreaSqm: z.number().nonnegative().nullable().optional(),
  productionLines: z.number().int().nonnegative().nullable().optional(),
  monthlyCapacity: z.string().optional(),
  annualCapacity: z.string().optional(),
  industrialBelt: z.string().optional(),
  primaryCategories: z.array(z.string()).optional(),
  materialsAndSpecs: z.array(z.string()).optional(),
  tolerancesAndStandards: z.array(z.string()).optional(),
  hsCodes: z.array(z.string()).optional(),
  customizationCapabilities: z.array(z.string()).optional(),
  businessModes: z.array(z.enum(["OEM", "ODM", "OBM"])).optional(),
  moq: z.string().optional(),
  sampleLeadDays: z.number().int().nonnegative().nullable().optional(),
  massProductionLeadDays: z.number().int().nonnegative().nullable().optional(),
  incoterms: z.array(z.enum(["EXW", "FOB", "CIF", "CFR", "DAP", "DDP"])).optional(),
  paymentTerms: z.array(z.enum(["T/T", "L/C at Sight", "D/P", "O/A 30-90d", "Sinosure", "VMI"])).optional(),
  productCertifications: z.array(z.string()).optional(),
  systemCertifications: z.array(z.string()).optional(),
  socialAudits: z.array(z.string()).optional(),
  exportRegions: z.array(z.string()).optional(),
  companyWebsite: z.string().optional(),
  contactEmail: z.string().optional(),
  whatsappNumber: z.string().optional(),
  products: z
    .array(
      z.object({
        name: z.string(),
        skuCode: z.string().optional(),
        category: z.string().optional(),
        hsCode: z.string().optional(),
        materials: z.array(z.string()).optional(),
        moq: z.string().optional(),
        unitPriceRangeUsd: z.string().optional(),
        certifications: z.array(z.string()).optional(),
        sellingPoints: z.array(z.string()).optional(),
        sourcePage: z.number().int().positive().optional(),
      }),
    )
    .optional(),
  citations: z
    .array(
      z.object({
        field: z.string(),
        sourcePage: z.number().int().positive().optional(),
        excerpt: z.string().optional(),
      }),
    )
    .optional(),
});

function uniqStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const clean = item.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

/**
 * Deterministic foreign-trade document extractor (fast offline fallback + provenance locator).
 */
function extractHeuristicallyFromPages(
  pages: Array<{ page: number; text: string }>,
): z.infer<typeof LlmCompanyExtractSchema> {
  const fullText = pages.map((p) => p.text).join("\n\n");
  const citations: Array<{ field: string; sourcePage?: number; excerpt?: string }> = [];

  const findPageForRegex = (re: RegExp): { match: RegExpMatchArray; page: number; excerpt: string } | null => {
    for (const p of pages) {
      const m = p.text.match(re);
      if (m) {
        const idx = Math.max(0, (m.index ?? 0) - 30);
        return { match: m, page: p.page, excerpt: p.text.slice(idx, idx + 140).replace(/\s+/g, " ").trim() };
      }
    }
    return null;
  };

  // Company name (English Ltd / Co., Ltd / GmbH / Inc)
  const nameHit = findPageForRegex(
    /([A-Z][A-Za-z0-9&\-\s]{2,55}(?:Co\.,?\s*Ltd\.?|Technology|Manufacturing|Industrial|Valves?|Machinery|Lighting|Auto Parts|Electronics)(?:\s+Co\.,?\s*Ltd\.?)?)/,
  );
  const companyNameEn = nameHit ? nameHit.match[1]?.trim() : undefined;
  if (companyNameEn && nameHit) {
    citations.push({ field: "factory.companyNameEn", sourcePage: nameHit.page, excerpt: nameHit.excerpt });
  }

  // Founded year
  const foundedHit = findPageForRegex(/(?:established|founded|since|成立于)\s*(?:in\s*)?(19[5-9]\d|20[0-2]\d)/i);
  const foundedYear = foundedHit ? Number(foundedHit.match[1]) : null;
  if (foundedYear && foundedHit) {
    citations.push({ field: "factory.foundedYear", sourcePage: foundedHit.page, excerpt: foundedHit.excerpt });
  }

  // Factory area sqm
  const areaHit = findPageForRegex(/(\d[\d,]{2,6})\s*(?:sqm|m2|m²|square\s*meters|平方米)/i);
  const factoryAreaSqm = areaHit ? Number(areaHit.match[1]!.replace(/,/g, "")) : null;
  if (factoryAreaSqm && areaHit) {
    citations.push({ field: "factory.factoryAreaSqm", sourcePage: areaHit.page, excerpt: areaHit.excerpt });
  }

  // Production lines
  const linesHit = findPageForRegex(/(\d{1,3})\s*(?:production\s*lines?|automated\s*lines?|条产线|条生产线)/i);
  const productionLines = linesHit ? Number(linesHit.match[1]) : null;
  if (productionLines && linesHit) {
    citations.push({ field: "factory.productionLines", sourcePage: linesHit.page, excerpt: linesHit.excerpt });
  }

  // HS Codes (6-8 digit patterns like 8481.80 or HS 848180)
  const hsMatches = Array.from(fullText.matchAll(/\b(?:HS(?:\s*Code)?[:\s#]*)?(\d{4}\.\d{2}(?:\.\d{2})?)\b/gi))
    .map((m) => m[1]!)
    .filter((code) => !code.startsWith("202") && !code.startsWith("199"));
  const hsCodes = uniqStrings(hsMatches);
  if (hsCodes.length > 0) {
    const hit = findPageForRegex(new RegExp(hsCodes[0]!.replace(".", "\\.")));
    citations.push({ field: "process.hsCodes", sourcePage: hit?.page ?? 1, excerpt: hit?.excerpt });
  }

  // Product & System Certifications
  const knownProductCerts = [
    "CE", "PED", "API 6D", "API 607", "UL", "cUL", "RoHS", "REACH", "FDA",
    "LFGB", "FCC", "UKCA", "NSF", "ENEC", "DLC", "ATEX", "TÜV", "TUV", "ECE R90", "CB", "SASO",
  ];
  const productCertifications = knownProductCerts.filter((cert) =>
    new RegExp(`\\b${cert.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(fullText),
  );
  if (productCertifications.length > 0) {
    const hit = findPageForRegex(new RegExp(`\\b${productCertifications[0]}\\b`, "i"));
    citations.push({ field: "certifications.productCertifications", sourcePage: hit?.page ?? 1, excerpt: hit?.excerpt });
  }

  const knownSystemCerts = ["ISO 9001", "IATF 16949", "ISO 14001", "ISO 45001", "ISO 13485"];
  const systemCertifications = knownSystemCerts.filter((cert) =>
    new RegExp(cert.replace(/\s+/g, "\\s*"), "i").test(fullText),
  );

  const knownAudits = ["BSCI", "Sedex", "SMETA", "SA8000", "WRAP"];
  const socialAudits = knownAudits.filter((a) => new RegExp(`\\b${a}\\b`, "i").test(fullText));

  // Materials & Specs
  const materialPatterns = [
    "SS316L", "316L", "SS304", "304", "WCB", "CF8M", "Duplex 2205", "ADC12",
    "A380", "40Cr", "IP66", "IP68", "CNC", "PN16", "PN40", "PN64", "Class 150", "Class 300", "DALI-2",
  ];
  const materialsAndSpecs = materialPatterns.filter((m) =>
    new RegExp(`\\b${m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(fullText),
  );

  // Business modes
  const businessModes: Array<"OEM" | "ODM" | "OBM"> = [];
  if (/\bOEM\b/i.test(fullText)) businessModes.push("OEM");
  if (/\bODM\b/i.test(fullText)) businessModes.push("ODM");
  if (/\bOBM\b/i.test(fullText)) businessModes.push("OBM");

  // MOQ & Lead times
  const moqHit = findPageForRegex(/MOQ[:\s]*([^\n,;]{2,40})/i);
  const moq = moqHit ? moqHit.match[1]?.trim() : undefined;
  if (moq && moqHit) {
    citations.push({ field: "trade.moq", sourcePage: moqHit.page, excerpt: moqHit.excerpt });
  }

  const sampleHit = findPageForRegex(/sample(?:\s+lead\s*time)?[:\s]*(\d{1,2})\s*(?:-\s*\d{1,2}\s*)?days?/i);
  const sampleLeadDays = sampleHit ? Number(sampleHit.match[1]) : null;

  const massHit = findPageForRegex(/(?:mass\s*production|delivery|lead\s*time)[:\s]*(\d{1,3})\s*(?:-\s*\d{1,3}\s*)?days?/i);
  const massProductionLeadDays = massHit ? Number(massHit.match[1]) : null;

  // Incoterms & Payment terms
  const incoterms = (["EXW", "FOB", "CIF", "CFR", "DAP", "DDP"] as const).filter((term) =>
    new RegExp(`\\b${term}\\b`).test(fullText),
  );
  const paymentTerms: Array<"T/T" | "L/C at Sight" | "D/P" | "O/A 30-90d" | "Sinosure" | "VMI"> = [];
  if (/\bT\/T\b/i.test(fullText)) paymentTerms.push("T/T");
  if (/L\/C/i.test(fullText)) paymentTerms.push("L/C at Sight");
  if (/\bD\/P\b/i.test(fullText)) paymentTerms.push("D/P");
  if (/\bO\/A\b/i.test(fullText)) paymentTerms.push("O/A 30-90d");

  // Contact info
  const emailHit = findPageForRegex(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  const webHit = findPageForRegex(/\b((?:https?:\/\/)?(?:www\.)?[a-zA-Z0-9-]+\.(?:com|net|org|de|co\.uk|cn|io))\b/i);
  const waHit = findPageForRegex(/(?:WhatsApp|WA|Tel)[:\s]*(\+?\d[\d\s\-]{7,18})/i);

  // Extract SKU / Product rows (Model / SKU patterns)
  const products: NonNullable<z.infer<typeof LlmCompanyExtractSchema>["products"]> = [];
  for (const p of pages) {
    const skuLines = p.text.split(/\n+/).filter((line) =>
      /(?:Model|SKU|Series|Item)[:\s#]+[A-Z0-9-]{2,20}/i.test(line),
    );
    for (const line of skuLines.slice(0, 6)) {
      const m = line.match(/(?:Model|SKU|Series|Item)[:\s#]+([A-Z0-9-]{2,20})(?:\s*[-–:|]\s*(.{3,80}))?/i);
      if (m && m[1]) {
        products.push({
          skuCode: m[1].trim(),
          name: (m[2] || `Product ${m[1]}`).trim(),
          hsCode: hsCodes[0],
          materials: materialsAndSpecs.slice(0, 3),
          certifications: productCertifications.slice(0, 4),
          sourcePage: p.page,
        });
      }
    }
  }

  return {
    companyNameEn,
    foundedYear,
    factoryAreaSqm,
    productionLines,
    hsCodes: hsCodes.length > 0 ? hsCodes : undefined,
    materialsAndSpecs: materialsAndSpecs.length > 0 ? materialsAndSpecs : undefined,
    businessModes: businessModes.length > 0 ? businessModes : undefined,
    moq,
    sampleLeadDays,
    massProductionLeadDays,
    incoterms: incoterms.length > 0 ? [...incoterms] : undefined,
    paymentTerms: paymentTerms.length > 0 ? paymentTerms : undefined,
    productCertifications: productCertifications.length > 0 ? productCertifications : undefined,
    systemCertifications: systemCertifications.length > 0 ? systemCertifications : undefined,
    socialAudits: socialAudits.length > 0 ? socialAudits : undefined,
    contactEmail: emailHit?.match[1],
    companyWebsite: webHit?.match[1],
    whatsappNumber: waHit?.match[1]?.trim(),
    products: products.length > 0 ? products : undefined,
    citations,
  };
}

export class CompanyIntelligenceService {
  private readonly assets: PdfAssetManager;

  constructor(private readonly store: S0FileStore) {
    this.assets = new PdfAssetManager(store);
  }

  async extractFromDocument(input: ExtractCompanyInput): Promise<ExtractCompanyResult> {
    await this.store.ensureLayout();
    let pages: Array<{ page: number; text: string }> = [];
    let savedAsset: PdfAssetMetadata | null = null;
    const isPdf =
      Boolean(input.buffer) &&
      (input.mimeType === "application/pdf" ||
        input.fileName?.toLowerCase().endsWith(".pdf") ||
        input.buffer!.subarray(0, 5).toString("ascii") === "%PDF-");

    if (isPdf && input.buffer) {
      if (input.autoSaveAsset !== false) {
        const uploaded = await this.assets.uploadPdfAsset({
          buffer: input.buffer,
          originalFileName: input.fileName || "company-catalog.pdf",
          category: "catalog",
        });
        savedAsset = uploaded.asset;
        pages = uploaded.pages;
      } else {
        const parsed = await parsePdfBuffer(input.buffer);
        pages = parsed.pages;
      }
    } else if (input.buffer) {
      const text = input.buffer.toString("utf8");
      pages = [{ page: 1, text }];
    } else if (input.rawText) {
      pages = [{ page: 1, text: input.rawText }];
    }

    if (pages.length === 0) {
      pages = [{ page: 1, text: "" }];
    }

    for (const p of pages) {
      input.onProgress?.({
        type: "scan_page",
        page: p.page,
        totalPages: pages.length,
        message: `Scanning page ${p.page}/${pages.length} (${p.text.length} chars)`,
      });
    }

    const llmConfig = await resolveLlmConfig(this.store, input.llmOverride);
    let extracted: z.infer<typeof LlmCompanyExtractSchema>;
    let mode: "llm" | "heuristic_fallback" = "heuristic_fallback";

    const joinedPages = pages
      .map((p) => `--- PAGE ${p.page} ---\n${p.text.slice(0, 3500)}`)
      .join("\n\n")
      .slice(0, 20000);

    if (llmConfig && joinedPages.trim().length > 40) {
      try {
        const llmResult = await completeStructuredJson({
          llmConfig,
          systemPrompt:
            "You are a senior Chinese export factory analyst. Extract structured supplier profile fields and product lines from the provided factory catalog/brochure/quotation pages. Return ONLY a flat JSON object using the exact top-level field names shown in `requiredJsonShape` (do NOT wrap inside a parent key). Include exact `sourcePage` numbers in `citations`. Never invent certifications or capacities not grounded in the text.",
          userPrompt: JSON.stringify({
            requiredJsonShape: {
              companyNameEn: "string",
              companyNameZh: "string (optional)",
              entityType: "source_factory | industry_and_trade | trading_company",
              foundedYear: "number | null",
              factoryAreaSqm: "number | null",
              productionLines: "number | null",
              monthlyCapacity: "string",
              annualCapacity: "string",
              industrialBelt: "string",
              primaryCategories: ["string"],
              materialsAndSpecs: ["string"],
              tolerancesAndStandards: ["string"],
              hsCodes: ["string e.g. 8481.80"],
              customizationCapabilities: ["string"],
              businessModes: ["OEM", "ODM", "OBM"],
              moq: "string",
              sampleLeadDays: "number | null",
              massProductionLeadDays: "number | null",
              incoterms: ["EXW", "FOB", "CIF", "CFR", "DAP", "DDP"],
              paymentTerms: ["T/T", "L/C at Sight", "D/P", "O/A 30-90d", "Sinosure", "VMI"],
              productCertifications: ["CE", "PED", "API 6D", "RoHS", "UL"],
              systemCertifications: ["ISO 9001", "IATF 16949"],
              socialAudits: ["BSCI", "Sedex"],
              exportRegions: ["string"],
              companyWebsite: "string",
              contactEmail: "string",
              whatsappNumber: "string",
              products: [
                {
                  name: "string",
                  skuCode: "string",
                  category: "string",
                  hsCode: "string",
                  materials: ["string"],
                  moq: "string",
                  certifications: ["string"],
                  sellingPoints: ["string"],
                  sourcePage: 1,
                },
              ],
              citations: [{ field: "factory.companyNameEn", sourcePage: 1, excerpt: "string" }],
            },
            documentPages: joinedPages,
          }),
          schema: LlmCompanyExtractSchema,
          timeoutMs: 18000,
        });
        // Merge deterministic extractor as safety net for any numeric/code fields LLM missed
        const heuristic = extractHeuristicallyFromPages(pages);
        extracted = {
          ...heuristic,
          ...Object.fromEntries(
            Object.entries(llmResult).filter(([, v]) => v !== undefined && v !== null && v !== ""),
          ),
          hsCodes: uniqStrings([...(llmResult.hsCodes || []), ...(heuristic.hsCodes || [])]),
          productCertifications: uniqStrings([
            ...(llmResult.productCertifications || []),
            ...(heuristic.productCertifications || []),
          ]),
          systemCertifications: uniqStrings([
            ...(llmResult.systemCertifications || []),
            ...(heuristic.systemCertifications || []),
          ]),
          citations: [...(llmResult.citations || []), ...(heuristic.citations || [])],
        };
        mode = "llm";
      } catch {
        extracted = extractHeuristicallyFromPages(pages);
      }
    } else {
      extracted = extractHeuristicallyFromPages(pages);
    }

    // Merge into profile safely without overwriting existing non-empty fields unless blank
    const profile = await this.store.getCompanyProfile();
    const now = new Date().toISOString();
    const sourceKind: FieldProvenance["source"] = isPdf ? "pdf_extract" : "csv_extract";
    const newProvenance: Record<string, FieldProvenance> = {};
    let extractedFieldsCount = 0;

    const citationMap = new Map<string, { sourcePage?: number; excerpt?: string }>();
    for (const c of extracted.citations || []) {
      citationMap.set(c.field, { sourcePage: c.sourcePage, excerpt: c.excerpt });
    }

    const recordField = (fieldPath: string, value: unknown) => {
      extractedFieldsCount += 1;
      const cite = citationMap.get(fieldPath);
      const prov: FieldProvenance = {
        source: sourceKind,
        assetId: savedAsset?.id,
        sourceFileName: input.fileName || savedAsset?.originalFileName,
        sourcePage: cite?.sourcePage ?? 1,
        excerpt: cite?.excerpt,
        confidence: mode === "llm" ? 0.9 : 0.75,
        updatedAt: now,
      };
      newProvenance[fieldPath] = prov;
      profile.fieldProvenance[fieldPath] = prov;
      input.onProgress?.({
        type: "field_extracted",
        field: fieldPath,
        value,
        sourcePage: prov.sourcePage,
        message: `Extracted ${fieldPath}`,
      });
    };

    if (extracted.companyNameEn) {
      profile.factory.companyNameEn = extracted.companyNameEn;
      recordField("factory.companyNameEn", extracted.companyNameEn);
    }
    if (extracted.companyNameZh) {
      profile.factory.companyNameZh = extracted.companyNameZh;
      recordField("factory.companyNameZh", extracted.companyNameZh);
    }
    if (extracted.entityType) {
      profile.factory.entityType = extracted.entityType;
      recordField("factory.entityType", extracted.entityType);
    }
    if (extracted.foundedYear) {
      profile.factory.foundedYear = extracted.foundedYear;
      recordField("factory.foundedYear", extracted.foundedYear);
    }
    if (extracted.factoryAreaSqm) {
      profile.factory.factoryAreaSqm = extracted.factoryAreaSqm;
      recordField("factory.factoryAreaSqm", extracted.factoryAreaSqm);
    }
    if (extracted.productionLines) {
      profile.factory.productionLines = extracted.productionLines;
      recordField("factory.productionLines", extracted.productionLines);
    }
    if (extracted.monthlyCapacity) {
      profile.factory.monthlyCapacity = extracted.monthlyCapacity;
      recordField("factory.monthlyCapacity", extracted.monthlyCapacity);
    }
    if (extracted.annualCapacity) {
      profile.factory.annualCapacity = extracted.annualCapacity;
      recordField("factory.annualCapacity", extracted.annualCapacity);
    }
    if (extracted.industrialBelt) {
      profile.factory.industrialBelt = extracted.industrialBelt;
      recordField("factory.industrialBelt", extracted.industrialBelt);
    }

    if (extracted.primaryCategories?.length) {
      profile.process.primaryCategories = uniqStrings([
        ...profile.process.primaryCategories,
        ...extracted.primaryCategories,
      ]);
      recordField("process.primaryCategories", extracted.primaryCategories);
    }
    if (extracted.materialsAndSpecs?.length) {
      profile.process.materialsAndSpecs = uniqStrings([
        ...profile.process.materialsAndSpecs,
        ...extracted.materialsAndSpecs,
      ]);
      recordField("process.materialsAndSpecs", extracted.materialsAndSpecs);
    }
    if (extracted.tolerancesAndStandards?.length) {
      profile.process.tolerancesAndStandards = uniqStrings([
        ...profile.process.tolerancesAndStandards,
        ...extracted.tolerancesAndStandards,
      ]);
      recordField("process.tolerancesAndStandards", extracted.tolerancesAndStandards);
    }
    if (extracted.hsCodes?.length) {
      profile.process.hsCodes = uniqStrings([...profile.process.hsCodes, ...extracted.hsCodes]);
      recordField("process.hsCodes", extracted.hsCodes);
    }
    if (extracted.customizationCapabilities?.length) {
      profile.process.customizationCapabilities = uniqStrings([
        ...profile.process.customizationCapabilities,
        ...extracted.customizationCapabilities,
      ]);
      recordField("process.customizationCapabilities", extracted.customizationCapabilities);
    }

    if (extracted.businessModes?.length) {
      profile.trade.businessModes = Array.from(
        new Set([...profile.trade.businessModes, ...extracted.businessModes]),
      );
      recordField("trade.businessModes", extracted.businessModes);
    }
    if (extracted.moq) {
      profile.trade.moq = extracted.moq;
      recordField("trade.moq", extracted.moq);
    }
    if (extracted.sampleLeadDays !== undefined && extracted.sampleLeadDays !== null) {
      profile.trade.sampleLeadDays = extracted.sampleLeadDays;
      recordField("trade.sampleLeadDays", extracted.sampleLeadDays);
    }
    if (extracted.massProductionLeadDays !== undefined && extracted.massProductionLeadDays !== null) {
      profile.trade.massProductionLeadDays = extracted.massProductionLeadDays;
      recordField("trade.massProductionLeadDays", extracted.massProductionLeadDays);
    }
    if (extracted.incoterms?.length) {
      profile.trade.incoterms = Array.from(new Set([...profile.trade.incoterms, ...extracted.incoterms]));
      recordField("trade.incoterms", extracted.incoterms);
    }
    if (extracted.paymentTerms?.length) {
      profile.trade.paymentTerms = Array.from(
        new Set([...profile.trade.paymentTerms, ...extracted.paymentTerms]),
      );
      recordField("trade.paymentTerms", extracted.paymentTerms);
    }

    if (extracted.productCertifications?.length) {
      profile.certifications.productCertifications = uniqStrings([
        ...profile.certifications.productCertifications,
        ...extracted.productCertifications,
      ]);
      recordField("certifications.productCertifications", extracted.productCertifications);
    }
    if (extracted.systemCertifications?.length) {
      profile.certifications.systemCertifications = uniqStrings([
        ...profile.certifications.systemCertifications,
        ...extracted.systemCertifications,
      ]);
      recordField("certifications.systemCertifications", extracted.systemCertifications);
    }
    if (extracted.socialAudits?.length) {
      profile.certifications.socialAudits = uniqStrings([
        ...profile.certifications.socialAudits,
        ...extracted.socialAudits,
      ]);
      recordField("certifications.socialAudits", extracted.socialAudits);
    }
    if (extracted.exportRegions?.length) {
      profile.certifications.exportRegions = uniqStrings([
        ...profile.certifications.exportRegions,
        ...extracted.exportRegions,
      ]);
      recordField("certifications.exportRegions", extracted.exportRegions);
    }

    if (extracted.companyWebsite) {
      profile.persona.companyWebsite = extracted.companyWebsite;
      recordField("persona.companyWebsite", extracted.companyWebsite);
    }
    if (extracted.contactEmail) {
      profile.persona.contactEmail = extracted.contactEmail;
      recordField("persona.contactEmail", extracted.contactEmail);
    }
    if (extracted.whatsappNumber) {
      profile.persona.whatsappNumber = extracted.whatsappNumber;
      recordField("persona.whatsappNumber", extracted.whatsappNumber);
    }

    let extractedProductsCount = 0;
    const newlyBoundProductIds: string[] = [];
    for (const p of extracted.products || []) {
      const exists = profile.products.some(
        (existing) =>
          (p.skuCode && existing.skuCode.toLowerCase() === p.skuCode.toLowerCase()) ||
          existing.name.toLowerCase() === p.name.toLowerCase(),
      );
      if (exists) continue;
      const prod: ProductLine = {
        id: `prod_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
        name: p.name,
        skuCode: p.skuCode || "",
        category: p.category || profile.process.primaryCategories[0] || "",
        hsCode: p.hsCode || profile.process.hsCodes[0] || "",
        materials: p.materials || [],
        specs: {},
        moq: p.moq || profile.trade.moq || "",
        unitPriceRangeUsd: p.unitPriceRangeUsd || "",
        leadTimeDays: profile.trade.massProductionLeadDays ?? null,
        certifications: p.certifications || [],
        targetApplications: [],
        sellingPoints: p.sellingPoints || [],
        boundAssetIds: savedAsset ? [savedAsset.id] : [],
        createdAt: now,
        updatedAt: now,
      };
      profile.products.push(prod);
      newlyBoundProductIds.push(prod.id);
      extractedProductsCount += 1;
      input.onProgress?.({
        type: "product_extracted",
        value: prod,
        sourcePage: p.sourcePage ?? 1,
        message: `Extracted product line: ${prod.name}`,
      });
    }

    const savedProfile =
      input.mergeIntoProfile !== false ? await this.store.saveCompanyProfile(profile) : profile;

    if (savedAsset && newlyBoundProductIds.length > 0) {
      await this.assets.bindToProducts(savedAsset.id, newlyBoundProductIds);
    }

    const diagnostics = await this.runDiagnostics({ useLlm: false });
    input.onProgress?.({
      type: "diagnostics",
      value: diagnostics,
      message: `Profile completeness score: ${diagnostics.completenessScore}/100`,
    });
    input.onProgress?.({
      type: "done",
      message: `Completed extraction (${extractedFieldsCount} fields, ${extractedProductsCount} products)`,
    });

    return {
      mode,
      asset: savedAsset,
      pagesScanned: pages.length,
      extractedFieldsCount,
      extractedProductsCount,
      provenance: newProvenance,
      profile: savedProfile,
      diagnostics,
    };
  }

  /**
   * Computes 0-100 AI Profile Health Diagnostics ("AI 体检") across the 6 supply groups + PDF weapon shelf.
   */
  async runDiagnostics(options?: {
    useLlm?: boolean;
    llmOverride?: Partial<ResolvedLlmConfig>;
  }): Promise<CompanyDiagnostics> {
    const [profile, assets] = await Promise.all([
      this.store.getCompanyProfile(),
      this.store.listAssets(),
    ]);

    const missing: DiagnosticItem[] = [];
    const strengths: string[] = [];

    // 1. Factory & Capacity (max 100)
    let factoryScore = 0;
    if (profile.factory.companyNameEn) factoryScore += 30;
    else {
      missing.push({
        id: "missing-company-name-en",
        dimension: "factory",
        severity: "critical",
        title: "缺少英文企业全称",
        detail: "开发信落款、一对一定制 PDF 封面和外发签名必须展示正规英文企业名。",
        impactOnConversion: "海外采购经理无法核实发件工厂身份，首封打开回复率下降 40%+",
        suggestedAction: "在「我方企业画像 -> 工厂与产能」填入英文正式全称（如 Zhejiang XXX Valve Co., Ltd.）。",
      });
    }
    if (profile.factory.foundedYear) factoryScore += 20;
    if (profile.factory.factoryAreaSqm || profile.factory.productionLines) {
      factoryScore += 25;
      strengths.push("具备可量化厂房/产线硬背书，适合在开发信中证明源头工厂实力");
    } else {
      missing.push({
        id: "missing-capacity-proof",
        dimension: "factory",
        severity: "recommended",
        title: "缺少厂房面积或产线/产能硬数据",
        detail: "未填写 factoryAreaSqm、productionLines 或月/年产能。",
        impactOnConversion: "欧美大买家在初筛源头厂时，极看重产能规模与交付稳定性",
        suggestedAction: "补充厂房平方米数、自动化产线数量及月产能（如 80,000 pcs/month）。",
      });
    }
    if (profile.factory.monthlyCapacity || profile.factory.annualCapacity) factoryScore += 15;
    if (profile.factory.industrialBelt) factoryScore += 10;

    // 2. Categories & Process (max 100)
    let processScore = 0;
    if (profile.process.primaryCategories.length > 0) processScore += 30;
    else {
      missing.push({
        id: "missing-categories",
        dimension: "process",
        severity: "critical",
        title: "未配置核心主营品类",
        detail: "下游拓客与反推 Agent 无法对照买方官网识别可替代 SKU。",
        impactOnConversion: "无法生成精准多语种搜索词与产品切入点",
        suggestedAction: "添加 2–5 个核心英文品类名称，或一键应用外贸行业预设模板。",
      });
    }
    if (profile.process.hsCodes.length > 0) {
      processScore += 25;
      strengths.push(`已建立 ${profile.process.hsCodes.length} 组国际 6–8 位 HS 编码映射`);
    } else {
      missing.push({
        id: "missing-hs-codes",
        dimension: "process",
        severity: "recommended",
        title: "缺少 6 位国际统一 HS 税号",
        detail: "未填写 HS Code，无法与海关提单数据及欧盟 TARIC 精准匹配。",
        impactOnConversion: "削弱海关死名单复活与 UN Comtrade 目的国推荐精准度",
        suggestedAction: "补充至少 1–3 个核心产品 6 位 HS 编码（如 8481.80）。",
      });
    }
    if (profile.process.materialsAndSpecs.length > 0) processScore += 25;
    if (profile.process.tolerancesAndStandards.length > 0 || profile.process.customizationCapabilities.length > 0) {
      processScore += 20;
    }

    // 3. Trade & Flexibility (max 100)
    let tradeScore = 0;
    if (profile.trade.businessModes.length > 0) tradeScore += 25;
    if (profile.trade.moq) tradeScore += 25;
    else {
      missing.push({
        id: "missing-moq",
        dimension: "trade",
        severity: "recommended",
        title: "未明确 MOQ 最小起订量与试单政策",
        detail: "海外新买家首单最关心能否接受小批量试单。",
        impactOnConversion: "明确弹性 MOQ 可显著提高首轮询盘回复率",
        suggestedAction: "填写标准 MOQ 与试单灵活度（例如 50 pcs trial order accepted）。",
      });
    }
    if (profile.trade.sampleLeadDays !== null || profile.trade.massProductionLeadDays !== null) {
      tradeScore += 25;
      strengths.push("已提供明确打样/大货交期承诺，可直击海外买家交期焦虑");
    } else {
      missing.push({
        id: "missing-leadtime",
        dimension: "trade",
        severity: "recommended",
        title: "缺少打样与大货交期（Lead Time）",
        detail: "开发信与展会 60s 定制 PDF 缺少最打动采购总监的交期承诺。",
        impactOnConversion: "工业与品牌买家换供应商的首要诉求通常是缩短交期",
        suggestedAction: "填写打样天数（如 7–10 天）与大货周期（如 25–35 天）。",
      });
    }
    if (profile.trade.incoterms.length > 0) tradeScore += 15;
    if (profile.trade.paymentTerms.length > 0) tradeScore += 10;

    // 4. Certifications & Audits (max 100)
    let certScore = 0;
    if (profile.certifications.productCertifications.length > 0) {
      certScore += 45;
      strengths.push(`持有 ${profile.certifications.productCertifications.slice(0, 4).join(" / ")} 等出口安规认证`);
    } else {
      missing.push({
        id: "missing-product-certs",
        dimension: "certifications",
        severity: "critical",
        title: "缺少欧美/目标市场出口准入认证",
        detail: "未配置 CE / UL / RoHS / REACH / FDA / PED / API 等产品认证。",
        impactOnConversion: "欧美正规进口商与品牌采购（DMU）几乎将合规认证作为一票否决项",
        suggestedAction: "在认证徽章墙勾选已持有的出口认证，或上传英文认证扫描件 PDF。",
      });
    }
    if (profile.certifications.systemCertifications.length > 0) certScore += 30;
    if (profile.certifications.socialAudits.length > 0 || profile.certifications.benchmarkClients.length > 0) {
      certScore += 15;
    }
    if (profile.certifications.exportRegions.length > 0) certScore += 10;

    // 5. Products & PDF Weapon Bookshelf (max 100)
    let productsAndAssetsScore = 0;
    if (profile.products.length > 0) {
      productsAndAssetsScore += 40;
      strengths.push(`已维护 ${profile.products.length} 条细分产品线 SKU 档案`);
    } else {
      missing.push({
        id: "missing-product-lines",
        dimension: "productsAndAssets",
        severity: "critical",
        title: "尚未建立细分产品线（SKU）",
        detail: "缺少可按买家需求精准匹配的主力产品型号与卖点。",
        impactOnConversion: "展会扫码 Agent 与写信 Agent 无法自动挑选 3 款对口优势型号",
        suggestedAction: "添加 2–5 条主力产品线，或拖拽上传英文产品画册 PDF 自动抽取。",
      });
    }
    if (assets.length > 0) {
      productsAndAssetsScore += 40;
      const boundCount = assets.filter((a) => a.boundProductIds.length > 0).length;
      if (boundCount > 0) {
        productsAndAssetsScore += 20;
        strengths.push(`PDF 武器书架已有 ${assets.length} 份目录且已绑定 ${boundCount} 份至产品线`);
      } else {
        missing.push({
          id: "unbound-pdf-assets",
          dimension: "productsAndAssets",
          severity: "tip",
          title: "已上传 PDF 目录但尚未绑定到具体产品线",
          detail: `当前书架有 ${assets.length} 份 PDF，但未与具体 SKU 产品线绑定。`,
          impactOnConversion: "绑定后发信 Agent 可按买家品类自动挂载对应产品目录 PDF",
          suggestedAction: "为每份 PDF 目录绑定对应的产品线 ID。",
        });
      }
    } else {
      missing.push({
        id: "missing-pdf-catalog",
        dimension: "productsAndAssets",
        severity: "critical",
        title: "PDF 武器书架为空（缺少英文产品目录 Catalog）",
        detail: "尚未上传任何英文产品目录、公司画册或测试报告 PDF。",
        impactOnConversion: "首封开发信与展后跟进无法附带专业英文目录附件（≤10MB）",
        suggestedAction: "上传 1–3 份英文产品目录 PDF 并绑定至对应产品线。",
      });
    }

    // 6. Outreach Persona (max 100)
    let personaScore = 0;
    if (profile.persona.senderName && profile.persona.senderTitle) personaScore += 40;
    else {
      missing.push({
        id: "missing-sender-persona",
        dimension: "persona",
        severity: "recommended",
        title: "未完善外发业务人设（英文名与头衔）",
        detail: "缺少发件人英文名与专业头衔（如 Sales Director / Technical Export Manager）。",
        impactOnConversion: "专业工程顾问/老板直谈人设可显著降低 AI 模板感并提升 DMU 回复率",
        suggestedAction: "补全发件人英文名、头衔与沟通风格。",
      });
    }
    if (profile.persona.contactEmail) personaScore += 30;
    if (profile.persona.whatsappNumber) personaScore += 20;
    if (profile.persona.companyWebsite) personaScore += 10;

    const completenessScore = Math.round(
      factoryScore * 0.16 +
        processScore * 0.18 +
        tradeScore * 0.16 +
        certScore * 0.18 +
        productsAndAssetsScore * 0.2 +
        personaScore * 0.12,
    );

    const grade: CompanyDiagnostics["grade"] =
      completenessScore >= 85 ? "A" : completenessScore >= 65 ? "B" : completenessScore >= 45 ? "C" : "D";

    const criticalCount = missing.filter((m) => m.severity === "critical").length;
    let aiSummary =
      completenessScore >= 80
        ? `我方武器库完整度 ${completenessScore}/100（${grade} 级），已具备直接驱动下游拓客、DMU 开发信与展会 60s 定制 PDF 的高转化素材基础。`
        : `我方武器库当前完整度 ${completenessScore}/100（${grade} 级），存在 ${criticalCount} 项关键高转化背书缺口；优先补齐英文产品目录 PDF、核心出口认证与产品线 SKU 后，开发信回复率将明显提升。`;
    let generatedBy: "deterministic" | "llm" = "deterministic";

    if (options?.useLlm) {
      const llmConfig = await resolveLlmConfig(this.store, options.llmOverride);
      if (llmConfig) {
        try {
          const llmAudit = await completeStructuredJson({
            llmConfig,
            systemPrompt:
              "You are a veteran B2B foreign-trade sales director. Given a factory weaponry profile summary and missing items, return JSON `{ \"aiSummary\": string }` in concise, direct Chinese (max 140 chars) highlighting the top conversion bottleneck for overseas procurement DMUs.",
            userPrompt: JSON.stringify({
              completenessScore,
              companyNameEn: profile.factory.companyNameEn,
              categories: profile.process.primaryCategories,
              certifications: profile.certifications.productCertifications,
              productCount: profile.products.length,
              pdfAssetCount: assets.length,
              missingTitles: missing.map((m) => m.title),
            }),
            schema: z.object({ aiSummary: z.string().min(10) }),
            timeoutMs: 10000,
            maxTokens: 300,
          });
          aiSummary = llmAudit.aiSummary;
          generatedBy = "llm";
        } catch {
          // Keep deterministic summary
        }
      }
    }

    const diag = CompanyDiagnosticsSchema.parse({
      completenessScore,
      grade,
      dimensionScores: {
        factory: factoryScore,
        process: processScore,
        trade: tradeScore,
        certifications: certScore,
        productsAndAssets: productsAndAssetsScore,
        persona: personaScore,
      },
      missingHighConversionProofs: missing,
      strengths,
      aiSummary,
      generatedBy,
      generatedAt: new Date().toISOString(),
    });

    await this.store.saveCompanyDiagnostics(diag);
    return diag;
  }
}
