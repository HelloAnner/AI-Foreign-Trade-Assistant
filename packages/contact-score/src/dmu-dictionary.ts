import type { ChannelTier, DmuPriority, DmuRole } from "@fta/shared";

/**
 * Multilingual DMU Role Dictionary & Channel-Tier Priority Matrix
 *
 * Strictly implements:
 * 1. PDF #2 (WDWNFAXK) Table 5 (Sec 4.1): Buyer Channel Tier -> DMU Titles & Weight [0.25..1.00]
 * 2. User Highlight (p.5): "用英语泛词去搜非英语工业强国，是外贸拓客召回率偏低的头号原因"
 *    -> Never rely solely on English generic titles for non-English industrial markets;
 *       always lead with localized native-language procurement/executive titles.
 */

export interface ChannelDmuProfile {
  channelTier: ChannelTier | "executive_fallback" | "role_fallback";
  weight: number;
  englishTitles: string[];
  localizedTitles: Record<string, string[]>;
  outreachAngleZh: string;
}

export const CHANNEL_DMU_PROFILES: Record<string, ChannelDmuProfile> = {
  brand_owner: {
    channelTier: "brand_owner",
    weight: 1.0,
    englishTitles: [
      "Head of Procurement",
      "Category Manager",
      "Global Sourcing Manager",
      "VP of Supply Chain",
      "Sourcing Director",
    ],
    localizedTitles: {
      de: ["Einkaufsleiter", "Leiter Einkauf", "Category Manager", "Global Sourcing Manager"],
      fr: ["Directeur des Achats", "Responsable Achats", "Chef de Produit"],
      es: ["Director de Compras", "Responsable de Compras", "Jefe de Compras"],
      it: ["Direttore Acquisti", "Responsabile Acquisti", "Category Manager"],
      nl: ["Inkoopdirecteur", "Hoofd Inkoop", "Category Manager"],
      ja: ["購買部長", "調達部長", "商品企画部長"],
    },
    outreachAngleZh: "直接负责新供应商导入、二供替代（China+1）与年度框架降本",
  },
  private_label_oem: {
    channelTier: "private_label_oem",
    weight: 1.0,
    englishTitles: [
      "Head of Procurement",
      "Category Manager",
      "Global Sourcing Manager",
      "Private Label Manager",
    ],
    localizedTitles: {
      de: ["Einkaufsleiter", "Leiter Beschaffung", "Produktmanager Eigenmarke", "Global Sourcing"],
      fr: ["Directeur des Achats", "Responsable Sourcing", "Chef de Produit MDD"],
      es: ["Director de Compras", "Gerente de Compras", "Sourcing Manager"],
      it: ["Responsabile Acquisti", "Ufficio Acquisti", "Product Manager"],
      nl: ["Hoofd Inkoop", "Inkoopmanager", "Product Manager"],
      ja: ["購買部長", "OEM調達担当", "商品開発部長"],
    },
    outreachAngleZh: "直接决定自有品牌/贴牌代工厂准入、材质合规与交期替代",
  },
  regional_distributor: {
    channelTier: "regional_distributor",
    weight: 0.95,
    englishTitles: [
      "Purchasing Director",
      "Product Manager",
      "Managing Director",
      "Head of Purchasing",
    ],
    localizedTitles: {
      de: ["Geschäftsführer", "Leiter Einkauf", "Einkaufsleiter", "Produktmanager"],
      fr: ["Directeur des Achats", "Directeur Général", "Chef de Produit", "Gérant"],
      es: ["Director de Compras", "Director General", "Product Manager"],
      it: ["Direttore Acquisti", "Amministratore Delegato", "Product Manager"],
      nl: ["Inkoopdirecteur", "Algemeen Directeur", "Product Manager"],
      ja: ["購買部長", "代表取締役", "輸入担当部長"],
    },
    outreachAngleZh: "欧洲中小总代常由总经理或产品总监直接决定扩 SKU 与现货毛利",
  },
  wholesaler_stockist: {
    channelTier: "wholesaler_stockist",
    weight: 0.95,
    englishTitles: [
      "Purchasing Director",
      "Product Manager",
      "Managing Director",
      "Inventory & Purchasing Manager",
    ],
    localizedTitles: {
      de: ["Leiter Einkauf", "Einkaufsleiter", "Geschäftsführer", "Sortimentsmanager"],
      fr: ["Responsable Achats", "Directeur Général", "Gérant"],
      es: ["Jefe de Compras", "Director Comercial", "Gerente"],
      it: ["Responsabile Acquisti", "Direttore Generale"],
      nl: ["Hoofd Inkoop", "Directeur", "Inkoper"],
      ja: ["仕入部長", "購買部長", "代表取締役"],
    },
    outreachAngleZh: "关注常备现货交期、规格齐套率与补货稳定性",
  },
  importer: {
    channelTier: "importer",
    weight: 0.95,
    englishTitles: [
      "Import Manager",
      "Purchasing Director",
      "Managing Director",
      "Head of Sourcing",
    ],
    localizedTitles: {
      de: ["Importleiter", "Einkaufsleiter", "Geschäftsführer", "Leiter Beschaffung"],
      fr: ["Responsable Import", "Directeur des Achats", "Directeur Général"],
      es: ["Director de Importaciones", "Director de Compras"],
      it: ["Responsabile Import", "Direttore Acquisti"],
      nl: ["Import Manager", "Inkoopdirecteur"],
      ja: ["輸入部長", "調達部長", "代表取締役"],
    },
    outreachAngleZh: "把控核心海外货源导入、关务认证包与整柜/拼箱节奏",
  },
  tier1_2_oem: {
    channelTier: "tier1_2_oem",
    weight: 0.9,
    englishTitles: [
      "Strategic Buyer",
      "Commodity Manager",
      "R&D Design Engineer",
      "Supplier Quality Engineer",
    ],
    localizedTitles: {
      de: ["Strategischer Einkäufer", "Commodity Manager", "Leiter Konstruktion", "Lieferantenqualität"],
      fr: ["Acheteur Stratégique", "Ingénieur Bureau d'Études", "Responsable Qualité Fournisseurs"],
      es: ["Comprador Estratégico", "Ingeniero de Diseño", "Calidad Proveedores"],
      it: ["Buyer Strategico", "Responsabile Ufficio Tecnico", "SQE"],
      nl: ["Strategisch Inkoper", "Lead Engineer", "Supplier Quality"],
      ja: ["戦略購買", "設計開発部長", "品質保証部長"],
    },
    outreachAngleZh: "选型工程师卡规格图与认证，策略采购卡 PPAP 与交期账期",
  },
  epc_contractor: {
    channelTier: "epc_contractor",
    weight: 0.85,
    englishTitles: [
      "Project Procurement Lead",
      "Vendor Qualification Manager",
      "Supply Chain Director",
      "Procurement Manager",
    ],
    localizedTitles: {
      de: ["Projekteinkäufer", "Leiter Projekteinkauf", "Lieferantenmanagement", "Supply Chain Leiter"],
      fr: ["Responsable Achats Projets", "Directeur Supply Chain"],
      es: ["Jefe de Compras de Proyectos", "Director de Cadena de Suministro"],
      it: ["Project Procurement Manager", "Responsabile Qualifica Fornitori"],
      nl: ["Project Inkoper", "Supply Chain Manager"],
      ja: ["プロジェクト調達部長", "ベンダー管理部長"],
    },
    outreachAngleZh: "盯紧在建项目招标清单与认证准入包（API / PED / ISO）",
  },
  executive_fallback: {
    channelTier: "executive_fallback",
    weight: 0.75,
    englishTitles: ["CEO", "Founder", "Co-Owner", "Managing Partner", "President"],
    localizedTitles: {
      de: ["Geschäftsführer", "Inhaber", "Vorstand", "Geschäftsführender Gesellschafter"],
      fr: ["Président", "Fondateur", "Gérant", "PDG"],
      es: ["Director General", "Fundador", "Propietario"],
      it: ["Amministratore Unico", "Fondatore", "Titolare"],
      nl: ["Eigenaar", "Oprichter", "Directeur"],
      ja: ["代表取締役", "社長"],
    },
    outreachAngleZh: "50 人以下隐形冠军老板往往亲自看核心零件供应商开发信",
  },
  role_fallback: {
    channelTier: "role_fallback",
    weight: 0.25,
    englishTitles: ["einkauf@", "purchasing@", "procurement@", "info@", "sales@"],
    localizedTitles: {
      de: ["einkauf@", "beschaffung@", "kontakt@", "info@"],
      fr: ["achats@", "contact@", "info@"],
      es: ["compras@", "contacto@", "info@"],
      it: ["acquisti@", "contatti@", "info@"],
      nl: ["inkoop@", "contact@", "info@"],
      ja: ["info@", "sales@"],
    },
    outreachAngleZh: "仅作无实名联系人时的最后降级参考，绝不计入高置信实名 DMU",
  },
};

export const COUNTRY_PRIMARY_LANGUAGE: Record<string, string> = {
  DE: "de",
  AT: "de",
  CH: "de",
  FR: "fr",
  BE: "fr",
  ES: "es",
  MX: "es",
  IT: "it",
  NL: "nl",
  JP: "ja",
  US: "en",
  UK: "en",
  GB: "en",
  CA: "en",
  AU: "en",
  IE: "en",
  SG: "en",
  AE: "en",
};

export function resolveCountryLanguage(countryCode: string): string {
  return COUNTRY_PRIMARY_LANGUAGE[countryCode.trim().toUpperCase()] ?? "en";
}

export function resolveCountryTimezone(countryCode: string): string {
  const cc = countryCode.trim().toUpperCase();
  const tzMap: Record<string, string> = {
    DE: "Europe/Berlin",
    AT: "Europe/Vienna",
    CH: "Europe/Zurich",
    FR: "Europe/Paris",
    BE: "Europe/Brussels",
    NL: "Europe/Amsterdam",
    IT: "Europe/Rome",
    ES: "Europe/Madrid",
    UK: "Europe/London",
    GB: "Europe/London",
    IE: "Europe/Dublin",
    US: "America/New_York",
    CA: "America/Toronto",
    MX: "America/Mexico_City",
    JP: "Asia/Tokyo",
    AE: "Asia/Dubai",
    SG: "Asia/Singapore",
    AU: "Australia/Sydney",
  };
  return tzMap[cc] ?? "UTC";
}

export function getChannelDmuProfile(channelTier: ChannelTier): ChannelDmuProfile {
  return (
    CHANNEL_DMU_PROFILES[channelTier] ??
    CHANNEL_DMU_PROFILES.regional_distributor!
  );
}

/**
 * Classifies a job title (EN / DE / FR / ES / IT / NL / JA / ZH) into:
 * - normalizedRole
 * - dmuPriority
 * - roleWeight in [0.25, 1.00]
 * - dmuScore in [0, 100]
 */
export function classifyMultilingualDmuTitle(
  title: string,
  channelTier: ChannelTier = "regional_distributor",
  isGenericInbox = false,
): {
  normalizedRole: DmuRole;
  dmuPriority: DmuPriority;
  roleWeight: number;
  dmuScore: number;
} {
  if (isGenericInbox) {
    return {
      normalizedRole: "sales_generic",
      dmuPriority: "generic_inbox",
      roleWeight: 0.25,
      dmuScore: 25,
    };
  }

  const t = title.trim().toLowerCase();
  const channelBaseWeight = getChannelDmuProfile(channelTier).weight;

  // 1. VP / C-level Supply Chain & Procurement
  if (
    /(vp|vice president|chief|cpo|csco|vorstand).*(supply chain|procurement|purchasing|sourcing|einkauf|beschaffung|achats|compras|acquisti|inkoop)/i.test(
      t,
    ) ||
    /(供应链副总裁|采购副总裁|首席采购官)/.test(t)
  ) {
    return {
      normalizedRole: "vp_supply_chain",
      dmuPriority: "primary_decision_maker",
      roleWeight: Math.min(1.0, Math.max(0.95, channelBaseWeight)),
      dmuScore: 98,
    };
  }

  // 2. Head / Director of Procurement / Einkaufsleiter / Directeur des Achats
  if (
    /(einkaufsleiter|leiter\s+einkauf|leiter\s+beschaffung|beschaffungsleiter|directeur\s+des?\s+achats|responsable\s+achats|director\s+de\s+compras|jefe\s+de\s+compras|direttore\s+acquisti|responsabile\s+acquisti|inkoopdirecteur|hoofd\s+inkoop|購買部長|調達部長|采购总监|采购经理)/i.test(
      t,
    ) ||
    /(head\s+of|director|lead|manager).*(procurement|purchasing|sourcing|supply\s*chain|vendor\s+qualification)/i.test(
      t,
    )
  ) {
    return {
      normalizedRole: "head_of_procurement",
      dmuPriority: "primary_decision_maker",
      roleWeight: Math.min(1.0, Math.max(0.92, channelBaseWeight)),
      dmuScore: 95,
    };
  }

  // 3. Purchasing / Import Director
  if (/(purchasing|procurement|import).*(director|manager|head|leiter|responsable)/i.test(t)) {
    return {
      normalizedRole: "purchasing_director",
      dmuPriority: "primary_decision_maker",
      roleWeight: Math.min(1.0, Math.max(0.9, channelBaseWeight)),
      dmuScore: 92,
    };
  }

  // 4. Category / Product Manager (key DMU for brand owners & distributors)
  if (
    /(category\s+manager|product\s+manager|produktmanager|sortimentsmanager|chef\s+de\s+produit|商品企画|品类经理)/i.test(
      t,
    )
  ) {
    return {
      normalizedRole: "category_manager",
      dmuPriority: "primary_decision_maker",
      roleWeight: Math.min(1.0, Math.max(0.9, channelBaseWeight)),
      dmuScore: 90,
    };
  }

  // 5. Strategic Buyer / Sourcing Specialist / Einkäufer / Acheteur
  if (
    /(global\s+sourcing|sourcing\s+specialist|strategic\s+buyer|commodity\s+manager|project\s+procurement|strategischer\s+einkäufer|projekteinkäufer|einkäufer|acheteur|comprador|inkoper|buyer|采购专员|寻源)/i.test(
      t,
    )
  ) {
    return {
      normalizedRole: "global_sourcing_specialist",
      dmuPriority: "primary_decision_maker",
      roleWeight: 0.88,
      dmuScore: 86,
    };
  }

  // 6. R&D / Engineering / Technical Evaluator
  if (
    /(r&d|design\s+engineer|chief\s+engineer|technical\s+director|konstruktion|entwicklungsleiter|technischer\s+leiter|bureau\s+d'études|ufficio\s+tecnico|研发|技术总监|工程师)/i.test(
      t,
    )
  ) {
    return {
      normalizedRole: "rd_engineer",
      dmuPriority: "technical_evaluator",
      roleWeight: 0.82,
      dmuScore: 78,
    };
  }

  // 7. QA / SQE / Compliance Manager
  if (/(sqe|supplier\s+quality|qa\s+manager|quality\s+director|qualitätsmanagement|qualité|质量|品质)/i.test(t)) {
    return {
      normalizedRole: "qa_manager",
      dmuPriority: "technical_evaluator",
      roleWeight: 0.78,
      dmuScore: 74,
    };
  }

  // 8. Managing Director / Geschäftsführer / CEO / Owner / Inhaber / Gérant / Prokura
  if (
    /(geschäftsführer|geschäftsleitung|inhaber|vorstand|prokura|prokurist|managing\s+director|ceo|founder|co-founder|owner|president|general\s+manager|directeur\s+général|gérant|président|amministratore|algemeen\s+directeur|代表取締役|总经理|创始人)/i.test(
      t,
    )
  ) {
    // For European regional distributors / wholesalers / SMBs, MD is a high-weight decision maker (0.85..0.95)
    const isDistributorLike =
      channelTier === "regional_distributor" ||
      channelTier === "wholesaler_stockist" ||
      channelTier === "importer";
    return {
      normalizedRole: "managing_director",
      dmuPriority: isDistributorLike ? "primary_decision_maker" : "influencer",
      roleWeight: isDistributorLike ? 0.9 : 0.75,
      dmuScore: isDistributorLike ? 86 : 78,
    };
  }

  // 9. Sales / Marketing / Support / Reception (low DMU value)
  if (
    /(sales|vertrieb|marketing|support|reception|customer\s+service|kundendienst|info|front\s+desk)/i.test(
      t,
    )
  ) {
    return {
      normalizedRole: "sales_generic",
      dmuPriority: "gatekeeper",
      roleWeight: 0.3,
      dmuScore: 30,
    };
  }

  return {
    normalizedRole: "other",
    dmuPriority: "influencer",
    roleWeight: 0.5,
    dmuScore: 50,
  };
}

export interface LocalizedDmuSearchQuery {
  slot: "linkedin_native_procurement" | "linkedin_native_exec" | "web_press_trade_dmu";
  language: string;
  query: string;
  targetTitles: string[];
}

/**
 * Builds localized L3 public DMU search queries (LinkedIn public index + trade press).
 * Strictly honors user highlight: leads with native industrial-country titles (DE/FR/ES/IT/NL/JA)
 * combined with international English equivalents so recall never suffers on non-English Mittelstand firms.
 */
export function buildLocalizedDmuSearchQueries(params: {
  companyName: string;
  rootDomain: string;
  countryCode: string;
  channelTier: ChannelTier;
  extraDmuTitles?: string[];
}): LocalizedDmuSearchQuery[] {
  const lang = resolveCountryLanguage(params.countryCode);
  const profile = getChannelDmuProfile(params.channelTier);
  const execProfile = CHANNEL_DMU_PROFILES.executive_fallback!;

  const nativeProcTitles = profile.localizedTitles[lang] ?? [];
  const nativeExecTitles = execProfile.localizedTitles[lang] ?? [];
  const englishProcTitles = profile.englishTitles.slice(0, 3);

  const combinedProcTitles = Array.from(
    new Set([...nativeProcTitles.slice(0, 4), ...englishProcTitles, ...(params.extraDmuTitles ?? []).slice(0, 2)]),
  ).slice(0, 6);

  const combinedExecTitles = Array.from(
    new Set([...nativeExecTitles.slice(0, 3), "Managing Director", "CEO"]),
  ).slice(0, 5);

  const cleanCompany = params.companyName.replace(/["']/g, "").trim();
  const procOrExpr = combinedProcTitles.map((t) => `"${t}"`).join(" OR ");
  const execOrExpr = combinedExecTitles.map((t) => `"${t}"`).join(" OR ");

  const queries: LocalizedDmuSearchQuery[] = [
    {
      slot: "linkedin_native_procurement",
      language: lang,
      targetTitles: combinedProcTitles,
      query: `site:linkedin.com/in "${cleanCompany}" (${procOrExpr})`,
    },
    {
      slot: "linkedin_native_exec",
      language: lang,
      targetTitles: combinedExecTitles,
      query: `site:linkedin.com/in "${cleanCompany}" (${execOrExpr})`,
    },
    {
      slot: "web_press_trade_dmu",
      language: lang,
      targetTitles: combinedProcTitles.slice(0, 4),
      query: `"${cleanCompany}" (${combinedProcTitles
        .slice(0, 4)
        .map((t) => `"${t}"`)
        .join(" OR ")}) "${params.rootDomain}" -site:alibaba.com -site:made-in-china.com`,
    },
  ];

  return queries;
}
