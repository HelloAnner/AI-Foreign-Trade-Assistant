import {
  QueryPackSchema,
  type IcpProfile,
  type QueryPack,
  type QueryPackSlot,
  type TradeBloc,
} from "@fta/shared";
import type { CustomLlmCompleter, ResolvedLlmEndpoint } from "./types.js";
import { buildA1SystemPrompt } from "./prompts.js";

/**
 * Country & Trade Bloc Localization Profile
 * Directly honors user highlight on WDWNFAXK p.5:
 * 「用英语泛词去搜非英语工业强国，是外贸拓客召回率偏低的头号原因」
 */
export interface CountryLocalizationProfile {
  countryCode: string;
  countryNameEn: string;
  countryNameLocal: string;
  tradeBloc: TradeBloc;
  primaryLanguage: string;
  statutoryAnchor: string;
  legalEntityTags: string[];
  industrialClusters: string[];
  buyerChannels: {
    brandOem: string[];
    distributorWholesaler: string[];
    epcSystem: string[];
  };
  standardsHint: string[];
  localMarketExcludeSites: string[];
}

export const COUNTRY_LOCALIZATION_MAP: Record<string, CountryLocalizationProfile> = {
  DE: {
    countryCode: "DE",
    countryNameEn: "Germany",
    countryNameLocal: "Deutschland",
    tradeBloc: "DACH",
    primaryLanguage: "de",
    statutoryAnchor: '"Impressum"',
    legalEntityTags: ["GmbH", "AG", "KG"],
    industrialClusters: ["Nordrhein-Westfalen", "Baden-Württemberg", "Bayern"],
    buyerChannels: {
      brandOem: ["Hersteller", "Marken", "Eigenmarke", "OEM"],
      distributorWholesaler: ["Großhandel", "Fachhandel", "Händler", "Lagerhaltung"],
      epcSystem: ["Anlagenbau", "Systemlieferant", "Systemanbieter", "Industrietechnik"],
    },
    standardsHint: ["DIN", "EN", "ISO", "PED"],
    localMarketExcludeSites: ["amazon.de", "ebay.de", "wlw.de", "wer-liefert-was.de", "gelbeseiten.de"],
  },
  AT: {
    countryCode: "AT",
    countryNameEn: "Austria",
    countryNameLocal: "Österreich",
    tradeBloc: "DACH",
    primaryLanguage: "de",
    statutoryAnchor: '"Impressum"',
    legalEntityTags: ["GmbH", "AG"],
    industrialClusters: ["Oberösterreich", "Steiermark", "Wien"],
    buyerChannels: {
      brandOem: ["Hersteller", "Marken", "OEM"],
      distributorWholesaler: ["Großhandel", "Fachhandel", "Technischer Handel"],
      epcSystem: ["Anlagenbau", "Industrietechnik", "Systemanbieter"],
    },
    standardsHint: ["DIN", "EN", "ISO"],
    localMarketExcludeSites: ["amazon.de", "willhaben.at", "herold.at", "wlw.at"],
  },
  CH: {
    countryCode: "CH",
    countryNameEn: "Switzerland",
    countryNameLocal: "Schweiz",
    tradeBloc: "DACH",
    primaryLanguage: "de",
    statutoryAnchor: '"Impressum"',
    legalEntityTags: ["AG", "GmbH"],
    industrialClusters: ["Zürich", "Basel", "Aargau"],
    buyerChannels: {
      brandOem: ["Hersteller", "Marken", "OEM"],
      distributorWholesaler: ["Großhandel", "Fachhandel", "Handel"],
      epcSystem: ["Anlagenbau", "Systemanbieter", "Prozesstechnik"],
    },
    standardsHint: ["DIN", "EN", "ISO"],
    localMarketExcludeSites: ["galaxus.ch", "ricardo.ch", "wlw.ch"],
  },
  FR: {
    countryCode: "FR",
    countryNameEn: "France",
    countryNameLocal: "France",
    tradeBloc: "EU-27",
    primaryLanguage: "fr",
    statutoryAnchor: '"Mentions légales"',
    legalEntityTags: ["SAS", "SARL", "SA"],
    industrialClusters: ["Auvergne-Rhône-Alpes", "Île-de-France", "Grand Est"],
    buyerChannels: {
      brandOem: ["Fabricant", "Marque", "OEM"],
      distributorWholesaler: ["Grossiste", "Distributeur", "Négoce industriel"],
      epcSystem: ["Ingénierie", "Intégrateur", "Équipementier industriel"],
    },
    standardsHint: ["NF", "EN", "ISO", "CE"],
    localMarketExcludeSites: ["amazon.fr", "cdiscount.com", "leboncoin.fr", "europages.fr"],
  },
  NL: {
    countryCode: "NL",
    countryNameEn: "Netherlands",
    countryNameLocal: "Nederland",
    tradeBloc: "EU-27",
    primaryLanguage: "nl",
    statutoryAnchor: '"KvK"',
    legalEntityTags: ["B.V.", "N.V."],
    industrialClusters: ["Rotterdam", "Eindhoven", "Noord-Holland"],
    buyerChannels: {
      brandOem: ["Fabrikant", "Merk", "OEM"],
      distributorWholesaler: ["Groothandel", "Distributeur", "Technische groothandel"],
      epcSystem: ["Installatietechniek", "Apparatenbouw", "Procesindustrie"],
    },
    standardsHint: ["NEN", "EN", "ISO", "CE"],
    localMarketExcludeSites: ["bol.com", "amazon.nl", "marktplaats.nl"],
  },
  IT: {
    countryCode: "IT",
    countryNameEn: "Italy",
    countryNameLocal: "Italia",
    tradeBloc: "EU-27",
    primaryLanguage: "it",
    statutoryAnchor: '"P.IVA"',
    legalEntityTags: ["S.r.l.", "S.p.A."],
    industrialClusters: ["Lombardia", "Emilia-Romagna", "Veneto"],
    buyerChannels: {
      brandOem: ["Produttore", "Marchio", "OEM"],
      distributorWholesaler: ["Distributore", "Grossista", "Forniture industriali"],
      epcSystem: ["Impiantistica", "Ingegneria industriale"],
    },
    standardsHint: ["UNI", "EN", "ISO", "CE"],
    localMarketExcludeSites: ["amazon.it", "ebay.it", "paginegialle.it"],
  },
  ES: {
    countryCode: "ES",
    countryNameEn: "Spain",
    countryNameLocal: "España",
    tradeBloc: "EU-27",
    primaryLanguage: "es",
    statutoryAnchor: '"Aviso Legal"',
    legalEntityTags: ["S.L.", "S.A."],
    industrialClusters: ["Cataluña", "País Vasco", "Madrid"],
    buyerChannels: {
      brandOem: ["Fabricante", "Marca propia", "OEM"],
      distributorWholesaler: ["Distribuidor", "Mayorista", "Suministros industriales"],
      epcSystem: ["Ingeniería", "Instalaciones industriales"],
    },
    standardsHint: ["UNE", "EN", "ISO", "CE"],
    localMarketExcludeSites: ["amazon.es", "ebay.es", "paginasamarillas.es"],
  },
  JP: {
    countryCode: "JP",
    countryNameEn: "Japan",
    countryNameLocal: "日本",
    tradeBloc: "OTHER",
    primaryLanguage: "ja",
    statutoryAnchor: '"会社概要"',
    legalEntityTags: ["株式会社"],
    industrialClusters: ["大阪府", "愛知県", "東京都"],
    buyerChannels: {
      brandOem: ["メーカー", "自社ブランド", "OEM"],
      distributorWholesaler: ["専門商社", "卸売", "代理店", "販売代理"],
      epcSystem: ["プラント", "エンジニアリング", "設備工事"],
    },
    standardsHint: ["JIS", "ISO"],
    localMarketExcludeSites: ["amazon.co.jp", "rakuten.co.jp", "monotaro.com", "yahoo.co.jp"],
  },
  UK: {
    countryCode: "UK",
    countryNameEn: "United Kingdom",
    countryNameLocal: "United Kingdom",
    tradeBloc: "UK",
    primaryLanguage: "en",
    statutoryAnchor: '"Company Number"',
    legalEntityTags: ["Ltd", "Limited", "PLC"],
    industrialClusters: ["Midlands", "Yorkshire", "Manchester"],
    buyerChannels: {
      brandOem: ["OEM Brand", "Private Label", "Manufacturer"],
      distributorWholesaler: ["Distributor", "Stockist", "Wholesaler"],
      epcSystem: ["EPC Contractor", "Process Engineering", "System Integrator"],
    },
    standardsHint: ["BS", "EN", "ISO", "UKCA"],
    localMarketExcludeSites: ["amazon.co.uk", "ebay.co.uk", "yell.com"],
  },
  US: {
    countryCode: "US",
    countryNameEn: "United States",
    countryNameLocal: "USA",
    tradeBloc: "USMCA",
    primaryLanguage: "en",
    statutoryAnchor: '"About Us"',
    legalEntityTags: ["Inc", "LLC", "Corp"],
    industrialClusters: ["Houston Texas", "Chicago Illinois", "Ohio"],
    buyerChannels: {
      brandOem: ["OEM Brand", "Private Label", "Equipment Brand"],
      distributorWholesaler: ["Industrial Distributor", "Master Stockist", "Wholesale Supply"],
      epcSystem: ["EPC Contractor", "Process Systems", "Plant Engineering"],
    },
    standardsHint: ["ANSI", "ASME", "API", "UL"],
    localMarketExcludeSites: ["amazon.com", "ebay.com", "walmart.com", "thomasnet.com", "grainger.com"],
  },
  MX: {
    countryCode: "MX",
    countryNameEn: "Mexico",
    countryNameLocal: "México",
    tradeBloc: "USMCA",
    primaryLanguage: "es",
    statutoryAnchor: '"RFC"',
    legalEntityTags: ["S.A. de C.V."],
    industrialClusters: ["Monterrey", "Querétaro", "Ciudad de México"],
    buyerChannels: {
      brandOem: ["Fabricante", "Marca", "OEM"],
      distributorWholesaler: ["Distribuidor industrial", "Mayorista", "Importador"],
      epcSystem: ["Ingeniería", "Contratista EPC"],
    },
    standardsHint: ["NOM", "ANSI", "API", "ISO"],
    localMarketExcludeSites: ["mercadolibre.com.mx", "amazon.com.mx"],
  },
  AE: {
    countryCode: "AE",
    countryNameEn: "United Arab Emirates",
    countryNameLocal: "UAE",
    tradeBloc: "GCC",
    primaryLanguage: "en",
    statutoryAnchor: '"Dubai" OR "Abu Dhabi"',
    legalEntityTags: ["LLC", "FZE", "FZCO"],
    industrialClusters: ["Jebel Ali Dubai", "Abu Dhabi Musaffah", "Sharjah"],
    buyerChannels: {
      brandOem: ["Brand", "OEM Supplier"],
      distributorWholesaler: ["Stockist", "Authorized Distributor", "Trading LLC"],
      epcSystem: ["Oil & Gas EPC", "MEP Contractor"],
    },
    standardsHint: ["API", "ASME", "ISO"],
    localMarketExcludeSites: ["amazon.ae", "noon.com", "dubizzle.com"],
  },
};

export const GLOBAL_NEGATIVE_SITES = [
  "alibaba.com",
  "made-in-china.com",
  "globalsources.com",
  "indiamart.com",
  "amazon.com",
  "ebay.com",
  "wikipedia.org",
  "youtube.com",
  "facebook.com",
  "instagram.com",
  "tiktok.com",
  "pinterest.com",
  "kompass.com",
  "europages.com",
];

/**
 * Multi-Language Industrial Category Lexicon
 * Maps Chinese or English category inputs into high-precision native industrial search terms.
 */
interface CategoryTranslationEntry {
  matchPatterns: RegExp[];
  english: string[];
  de: string[];
  fr: string[];
  nl: string[];
  it: string[];
  es: string[];
  ja: string[];
  specHints: string[];
}

const INDUSTRIAL_CATEGORY_LEXICON: CategoryTranslationEntry[] = [
  {
    matchPatterns: [/阀门|球阀|蝶阀|闸阀|截止阀|valve|ball valve|butterfly valve|armaturen/i],
    english: [
      "industrial valve",
      "ball valve manufacturer",
      "butterfly valve",
      "process control valve",
      "safety relief valve",
      "valve distributor Germany",
      "solenoid valve actuator",
      "diaphragm pinch valve",
    ],
    de: [
      "Industriearmaturen",
      "Armaturen",
      "Kugelhahn",
      "Ventiltechnik",
      "Prozessventile",
      "Absperrklappe",
      "Sicherheitsventil",
      "Regelventil",
      "Armaturenbau",
      "Armaturenhandel",
      "Fluidtechnik",
      "Magnetventil",
      "Membranventil",
      "Stellantriebe",
      "Edelstahlarmaturen",
      "Absperrschieber",
    ],
    fr: ["robinetterie industrielle", "vanne à boisseau sphérique", "vanne papillon", "vannes industrielles"],
    nl: ["industriële afsluiters", "kogelkraan", "vlinderklep", "procesafsluiters"],
    it: ["valvole industriali", "valvola a sfera", "valvola a farfalla"],
    es: ["válvulas industriales", "válvula de bola", "válvula de mariposa"],
    ja: ["工業用バルブ", "ボールバルブ", "バタフライバルブ", "ステンレスバルブ"],
    specHints: ["316L", "Edelstahl", "PN16", "PN40", "DIN"],
  },
  {
    matchPatterns: [/泵|水泵|化工泵|隔膜泵|pump|centrifugal pump|pumpe/i],
    english: ["industrial pump", "centrifugal pump", "chemical process pump"],
    de: ["Industriepumpen", "Kreiselpumpen", "Prozesspumpen", "Förderpumpen"],
    fr: ["pompes industrielles", "pompe centrifuge", "pompe chimique"],
    nl: ["industriële pompen", "centrifugaalpomp", "procespompen"],
    it: ["pompe industriali", "pompa centrifuga"],
    es: ["bombas industriales", "bomba centrífuga"],
    ja: ["工業用ポンプ", "ケミカルポンプ", "遠心ポンプ"],
    specHints: ["ATEX", "316L", "ISO 2858"],
  },
  {
    matchPatterns: [/汽配|汽车零部|刹车|减震|悬挂|底盘|auto part|brake|suspension|chassis|kfz/i],
    english: [
      "automotive aftermarket parts",
      "brake components",
      "chassis suspension parts",
      "automotive supplier Germany",
      "powertrain drivetrain components",
    ],
    de: [
      "KFZ Ersatzteile",
      "Autoteile",
      "Bremsenteile",
      "Fahrwerksteile",
      "Automobilzulieferer",
      "Antriebstechnik",
      "Motorenteile",
      "Kupplungstechnik",
    ],
    fr: ["pièces détachées automobiles", "pièces auto", "freinage"],
    nl: ["auto-onderdelen", "remonderdelen"],
    it: ["ricambi auto", "componenti frenanti"],
    es: ["autopartes", "repuestos automotrices"],
    ja: ["自動車部品", "アフターマーケット部品"],
    specHints: ["IATF 16949", "ECE R90", "OEM"],
  },
  {
    matchPatterns: [/灯|照明|led|工矿灯|投光灯|路灯|lighting|luminaire|leuchten/i],
    english: [
      "commercial LED lighting",
      "industrial high bay luminaire",
      "architectural lighting",
      "LED luminaire manufacturer Germany",
      "outdoor street lighting luminaire",
    ],
    de: [
      "Industrieleuchten",
      "LED Hallenleuchten",
      "Objektbeleuchtung",
      "Lichttechnik",
      "Leuchtenhersteller",
      "Außenbeleuchtung",
      "Bürobeleuchtung",
      "Notbeleuchtung",
    ],
    fr: ["éclairage industriel LED", "luminaires professionnels", "projecteur LED"],
    nl: ["industriële LED verlichting", "lichttechniek"],
    it: ["illuminazione industriale LED", "apparecchi di illuminazione"],
    es: ["iluminación industrial LED", "luminarias LED"],
    ja: ["産業用LED照明", "高天井照明", "業務用照明"],
    specHints: ["ENEC", "IP66", "DALI", "CE"],
  },
  {
    matchPatterns: [/cnc|机加工|精密零件|压铸|铸件|锻件|machining|precision part|casting|forging/i],
    english: ["precision CNC machined components", "custom metal parts", "stainless steel castings"],
    de: ["CNC Drehteile", "Frästeile", "Präzisionsteile", "Zerspanungstechnik", "Gussteile"],
    fr: ["usinage CNC", "pièces mécaniques de précision", "décolletage"],
    nl: ["CNC draaiwerk", "precisie onderdelen", "verspaning"],
    it: ["lavorazioni CNC", "componenti meccanici di precisione"],
    es: ["mecanizado CNC", "piezas de precisión"],
    ja: ["CNC精密加工部品", "切削加工部品"],
    specHints: ["ISO 9001", "CAD", "STEP"],
  },
  {
    matchPatterns: [/紧固件|螺栓|螺母|螺丝|fastener|bolt|screw|nut|schrauben/i],
    english: ["industrial fasteners", "stainless steel bolts nuts", "DIN fasteners"],
    de: ["Verbindungselemente", "Industrieschrauben", "Normteile", "Edelstahlschrauben"],
    fr: ["visserie industrielle", "boulonnerie", "éléments de fixation"],
    nl: ["bevestigingsmaterialen", "bouten en moeren"],
    it: ["viteria industriale", "bulloneria"],
    es: ["tornillería industrial", "fijaciones metálicas"],
    ja: ["工業用ファスナー", "ステンレスボルト"],
    specHints: ["DIN 912", "DIN 933", "A4-80"],
  },
  {
    matchPatterns: [/液压|气动|油缸|接头|hydraulic|pneumatic|fitting|hydraulik/i],
    english: ["hydraulic components", "hydraulic fittings", "pneumatic cylinders"],
    de: ["Hydraulikkomponenten", "Hydraulikverschraubungen", "Pneumatikzylinder", "Fluidtechnik"],
    fr: ["composants hydrauliques", "raccords hydrauliques", "pneumatique"],
    nl: ["hydrauliek componenten", "hydraulische koppelingen"],
    it: ["componenti oleodinamici", "raccordi idraulici"],
    es: ["componentes hidráulicos", "racores hidráulicos"],
    ja: ["油圧機器", "空圧機器", "油圧継手"],
    specHints: ["DIN 2353", "ISO 8434"],
  },
  {
    matchPatterns: [/储能|光伏|太阳能|锂电|solar|pv|battery|energy storage|photovoltaik/i],
    english: ["commercial solar PV", "battery energy storage system", "BESS inverter"],
    de: ["Photovoltaik Großhandel", "Stromspeicher", "Solartechnik", "Energiespeicher"],
    fr: ["photovoltaïque", "stockage d'énergie", "panneaux solaires"],
    nl: ["zonne-energie groothandel", "energieopslag"],
    it: ["fotovoltaico", "sistemi di accumulo"],
    es: ["energía solar fotovoltaica", "almacenamiento energético"],
    ja: ["太陽光発電", "産業用蓄電池"],
    specHints: ["VDE", "CE", "IEC 62619"],
  },
  {
    matchPatterns: [/包装|纸箱|瓶|包装机|packaging|bottle|container|verpackung/i],
    english: ["industrial packaging supplier", "custom retail packaging", "rigid packaging"],
    de: ["Industrieverpackungen", "Verpackungsgroßhandel", "Verpackungslösungen"],
    fr: ["emballage industriel", "fournisseur emballage"],
    nl: ["industriële verpakkingen", "verpakkingsgroothandel"],
    it: ["imballaggi industriali", "packaging personalizzato"],
    es: ["embalaje industrial", "envases y embalajes"],
    ja: ["産業用包装資材", "パッケージ資材"],
    specHints: ["FSC", "ISO 22000", "BRC"],
  },
];

export function resolveCountryProfile(countryCodeOrName: string): CountryLocalizationProfile {
  const norm = countryCodeOrName.trim().toUpperCase();
  if (COUNTRY_LOCALIZATION_MAP[norm]) {
    return COUNTRY_LOCALIZATION_MAP[norm];
  }
  const aliasMap: Record<string, string> = {
    GERMANY: "DE",
    DEUTSCHLAND: "DE",
    德国: "DE",
    AUSTRIA: "AT",
    奥地利: "AT",
    SWITZERLAND: "CH",
    瑞士: "CH",
    FRANCE: "FR",
    法国: "FR",
    NETHERLANDS: "NL",
    HOLLAND: "NL",
    荷兰: "NL",
    ITALY: "IT",
    意大利: "IT",
    SPAIN: "ES",
    西班牙: "ES",
    JAPAN: "JP",
    日本: "JP",
    "UNITED KINGDOM": "UK",
    BRITAIN: "UK",
    GB: "UK",
    英国: "UK",
    USA: "US",
    "UNITED STATES": "US",
    美国: "US",
    MEXICO: "MX",
    墨西哥: "MX",
    UAE: "AE",
    阿联酋: "AE",
    迪拜: "AE",
  };
  const mapped = aliasMap[norm] ?? aliasMap[countryCodeOrName.trim()];
  if (mapped && COUNTRY_LOCALIZATION_MAP[mapped]) {
    return COUNTRY_LOCALIZATION_MAP[mapped];
  }

  return {
    countryCode: norm.slice(0, 2) || "DE",
    countryNameEn: countryCodeOrName.trim() || "Germany",
    countryNameLocal: countryCodeOrName.trim() || "Germany",
    tradeBloc: "OTHER",
    primaryLanguage: "en",
    statutoryAnchor: '"Contact"',
    legalEntityTags: ["Ltd", "Inc", "GmbH"],
    industrialClusters: [countryCodeOrName.trim() || "Industrial Park"],
    buyerChannels: {
      brandOem: ["Brand", "OEM", "Private Label"],
      distributorWholesaler: ["Distributor", "Wholesaler", "Stockist", "Importer"],
      epcSystem: ["Engineering", "System Integrator"],
    },
    standardsHint: ["ISO", "CE"],
    localMarketExcludeSites: [],
  };
}

function lookupNativeTerms(
  categoryInput: string,
  lang: string,
): { nativeTerms: string[]; englishTerms: string[]; specHints: string[] } {
  const matched = INDUSTRIAL_CATEGORY_LEXICON.find((entry) =>
    entry.matchPatterns.some((re) => re.test(categoryInput)),
  );
  if (matched) {
    const langKey = lang as keyof Pick<
      CategoryTranslationEntry,
      "de" | "fr" | "nl" | "it" | "es" | "ja"
    >;
    const nativeTerms =
      lang === "en"
        ? matched.english
        : (matched[langKey] as string[] | undefined) ?? matched.english;
    return {
      nativeTerms,
      englishTerms: matched.english,
      specHints: matched.specHints,
    };
  }

  // Fallback for unknown categories: preserve clean tokens & remove country prefix if user typed "德国工业xx"
  const stripped = categoryInput
    .replace(/^(德国|法国|日本|英国|美国|意大利|西班牙|荷兰|欧洲|北美)/, "")
    .trim();
  const baseTerm = stripped || categoryInput.trim();
  return {
    nativeTerms: [baseTerm],
    englishTerms: [baseTerm],
    specHints: ["ISO", "CE"],
  };
}

function buildNegativeOperators(
  countryProfile: CountryLocalizationProfile,
  icp: IcpProfile,
): string[] {
  const siteSet = new Set<string>([
    ...GLOBAL_NEGATIVE_SITES.slice(0, 7),
    ...countryProfile.localMarketExcludeSites.slice(0, 3),
  ]);
  for (const kw of icp.scoringAndRules.excludeKeywords) {
    const cleaned = kw.trim().toLowerCase();
    if (!cleaned) continue;
    if (cleaned.includes(".")) {
      siteSet.add(cleaned);
    } else if (["alibaba", "made-in-china", "amazon", "ebay", "wikipedia"].includes(cleaned)) {
      siteSet.add(`${cleaned}.com`);
    }
  }
  return Array.from(siteSet)
    .slice(0, 10)
    .map((site) => `-site:${site}`);
}

export interface ExpandQueriesOptions {
  category: string;
  countryCode: string;
  icp: IcpProfile;
  llmCompleter?: CustomLlmCompleter;
  llmEndpoint?: ResolvedLlmEndpoint | null;
  signal?: AbortSignal;
}

/**
 * Multi-Language Query Pack Expander (A1 Step 1)
 * Builds 5 localized slots (Q1 Native Brand/OEM, Q2 Native Distributor/Wholesaler + Statutory,
 * Q3 Native EPC/System Integrator, Q4 Bilingual English Supplement, Q5 Map/Industrial Cluster)
 * with deterministic negative operators. Uses optional fast LLM enrichment when available,
 * and always guarantees high-precision native industrial terms even offline.
 */
export async function expandMultilingualQueryPack(
  options: ExpandQueriesOptions,
): Promise<QueryPack> {
  const country = resolveCountryProfile(options.countryCode);
  const { nativeTerms, englishTerms, specHints } = lookupNativeTerms(
    options.category,
    country.primaryLanguage,
  );
  const negativeOps = buildNegativeOperators(country, options.icp);
  const negStr = negativeOps.join(" ");

  const allSpecHints = Array.from(
    new Set([
      ...options.icp.hsAndTechSpecs.requiredMaterialsOrSpecs.slice(0, 2),
      ...specHints.slice(0, 2),
    ]),
  ).slice(0, 3);

  const primaryNative = nativeTerms[0] ?? options.category;
  const secondaryNative = nativeTerms[1] ?? primaryNative;
  const thirdNative = nativeTerms[2] ?? primaryNative;
  const primaryEnglish = englishTerms[0] ?? options.category;

  const specClause =
    allSpecHints.length >= 2
      ? `"${allSpecHints[0]}" OR "${allSpecHints[1]}"`
      : allSpecHints[0]
        ? `"${allSpecHints[0]}"`
        : "";

  const baseSlots: QueryPackSlot[] = [
    {
      slotId: "Q1_native_brand",
      buyerTarget: "本土品牌商 / OEM 贴牌商",
      language: country.primaryLanguage,
      channel: "web",
      query: [
        `"${primaryNative}"`,
        secondaryNative !== primaryNative ? `"${secondaryNative}"` : "",
        specClause,
        country.buyerChannels.brandOem.slice(0, 2).join(" "),
        country.countryNameLocal,
        negStr,
      ]
        .filter(Boolean)
        .join(" "),
      nativeTerms: nativeTerms.slice(0, 4),
      channelAnchors: country.buyerChannels.brandOem,
      negativeOperators: negativeOps,
    },
    {
      slotId: "Q2_native_distributor",
      buyerTarget: "区域总代 / 现货批发商",
      language: country.primaryLanguage,
      channel: "web",
      query: [
        `"${thirdNative}"`,
        `("${country.buyerChannels.distributorWholesaler[0]}" OR "${country.buyerChannels.distributorWholesaler[1] ?? country.buyerChannels.distributorWholesaler[0]}")`,
        country.countryNameLocal,
        country.statutoryAnchor,
        negStr,
      ]
        .filter(Boolean)
        .join(" "),
      nativeTerms: nativeTerms.length >= 8 ? nativeTerms.slice(4, 8) : nativeTerms.slice(0, 4),
      channelAnchors: country.buyerChannels.distributorWholesaler,
      negativeOperators: negativeOps,
    },
    {
      slotId: "Q3_native_epc",
      buyerTarget: "工程总包 / 系统集成商",
      language: country.primaryLanguage,
      channel: "web",
      query: [
        `"${nativeTerms[3] ?? primaryNative}"`,
        `("${country.buyerChannels.epcSystem[0]}" OR "${country.buyerChannels.epcSystem[1] ?? country.buyerChannels.epcSystem[0]}")`,
        country.legalEntityTags[0] ?? "",
        country.countryNameLocal,
        negStr,
      ]
        .filter(Boolean)
        .join(" "),
      nativeTerms: nativeTerms.length >= 12 ? nativeTerms.slice(8, 12) : nativeTerms.slice(0, 4),
      channelAnchors: country.buyerChannels.epcSystem,
      negativeOperators: negativeOps,
    },
    {
      slotId: "Q4_english_bilingual",
      buyerTarget: "双语外向型欧洲/目标国进口商",
      language: "en",
      channel: "web",
      query: [
        `"${primaryEnglish}"`,
        '("distributor" OR "stockist" OR "importer")',
        country.countryNameEn,
        country.standardsHint.slice(0, 3).join(" "),
        negStr,
      ]
        .filter(Boolean)
        .join(" "),
      nativeTerms: englishTerms.slice(0, 5),
      channelAnchors: ["distributor", "stockist", "importer"],
      negativeOperators: negativeOps,
    },
    {
      slotId: "Q5_map_cluster",
      buyerTarget: "工业区实体批发仓 / 地图目录",
      language: country.primaryLanguage,
      channel: "map",
      query: `${primaryNative} ${country.buyerChannels.distributorWholesaler[0] ?? "distributor"} ${country.industrialClusters[0] ?? country.countryNameLocal}`,
      nativeTerms: nativeTerms.length >= 13 ? nativeTerms.slice(12, 16) : nativeTerms.slice(0, 4),
      channelAnchors: country.buyerChannels.distributorWholesaler.slice(0, 2),
      negativeOperators: [],
      regionHint: country.industrialClusters.join(", "),
    },
  ];

  let generatedBy: "llm" | "lexicon" | "hybrid" = "lexicon";

  // Optional LLM refinement to discover niche native terms if custom/live LLM is configured
  if (options.llmCompleter || options.llmEndpoint) {
    try {
      const systemPrompt = buildA1SystemPrompt({
        countryCode: country.countryCode,
        countryName: country.countryNameEn,
        category: options.category,
        icp: options.icp,
      });
      const userPrompt = JSON.stringify({
        task: "Generate 1-2 extra native industrial search queries in the target country language to maximize B2B buyer recall (brand owners, distributors, wholesalers, EPCs). Do NOT use generic English alone for non-English countries.",
        category: options.category,
        countryCode: country.countryCode,
        primaryLanguage: country.primaryLanguage,
        existingQueries: baseSlots.map((s) => s.query),
        outputFormat: {
          extraNativeTerms: ["string"],
          extraQueries: [{ buyerTarget: "string", language: "string", query: "string" }],
        },
      });

      let rawText = "";
      if (options.llmCompleter) {
        const res = await options.llmCompleter({
          role: "fast",
          systemPrompt,
          userPrompt,
          signal: options.signal,
        });
        rawText = res.text;
      } else if (options.llmEndpoint) {
        rawText = await callFastLlmText(options.llmEndpoint, systemPrompt, userPrompt, options.signal);
      }

      const parsed = tryParseJsonObject(rawText);
      const extraQueries = Array.isArray(parsed?.extraQueries) ? parsed.extraQueries : [];
      if (extraQueries.length > 0) {
        const first = extraQueries[0] as Record<string, unknown>;
        if (typeof first?.query === "string" && first.query.trim().length > 6) {
          const cleanQ = ensureNegativeOperators(first.query.trim(), negativeOps);
          baseSlots.push({
            slotId: "Q6_llm_native_niche",
            buyerTarget:
              typeof first.buyerTarget === "string" && first.buyerTarget.trim()
                ? first.buyerTarget.trim()
                : "细分本土采购商",
            language:
              typeof first.language === "string" && first.language.trim()
                ? first.language.trim()
                : country.primaryLanguage,
            channel: "web",
            query: cleanQ,
            nativeTerms: Array.isArray(parsed?.extraNativeTerms)
              ? parsed.extraNativeTerms.filter((t): t is string => typeof t === "string").slice(0, 5)
              : nativeTerms.slice(0, 2),
            channelAnchors: country.buyerChannels.distributorWholesaler.slice(0, 2),
            negativeOperators: negativeOps,
          });
          generatedBy = "hybrid";
        }
      }
    } catch {
      // Fall back cleanly to deterministic native lexicon pack
    }
  }

  return QueryPackSchema.parse({
    categoryInput: options.category,
    countryCode: country.countryCode,
    tradeBloc: country.tradeBloc,
    primaryLanguage: country.primaryLanguage,
    slots: baseSlots,
    generatedBy,
    generatedAt: new Date().toISOString(),
  });
}

/**
 * Adaptive round-2 native query generator (PDF #2 WDWNFAXK Table 2):
 * When round-1 net new domains < 30, extracts high-frequency native industry terms
 * from round-1 titles to issue a targeted 2nd-round expansion query.
 */
export function buildAdaptiveRound2Query(params: {
  queryPack: QueryPack;
  observedTitles: string[];
  icp: IcpProfile;
}): QueryPackSlot | null {
  const country = resolveCountryProfile(params.queryPack.countryCode);
  const existingTerms = new Set(
    params.queryPack.slots.flatMap((s) => s.nativeTerms.map((t) => t.toLowerCase())),
  );

  // Extract capitalized/domain-specific native industrial nouns (German/French/etc. >= 6 chars)
  const stopWords = new Set([
    "home", "about", "products", "contact", "impressum", "startseite", "deutschland",
    "germany", "france", "company", "group", "solutions", "industrial", "systems",
    "international", "quality", "service", "services", "online", "website",
  ]);
  const freq = new Map<string, number>();
  for (const title of params.observedTitles) {
    const words = title.match(/[A-Za-zÄÖÜäöüßÉÈÊÀÇÑéèêàçñ-]{6,}/g) ?? [];
    for (const raw of words) {
      const w = raw.replace(/^-+|-+$/g, "");
      const low = w.toLowerCase();
      if (w.length < 6 || stopWords.has(low) || existingTerms.has(low)) continue;
      freq.set(w, (freq.get(w) ?? 0) + 1);
    }
  }

  const discoveredTerms = Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([w]) => w);

  const negativeOps = buildNegativeOperators(country, params.icp);
  const anchor = country.buyerChannels.distributorWholesaler[0] ?? "distributor";
  const termClause =
    discoveredTerms.length > 0
      ? discoveredTerms.map((t) => `"${t}"`).join(" OR ")
      : `"${params.queryPack.slots[0]?.nativeTerms[0] ?? params.queryPack.categoryInput}"`;

  return {
    slotId: "Q_round2_adaptive",
    buyerTarget: "二轮自适应本土长尾买家",
    language: country.primaryLanguage,
    channel: "web",
    query: `(${termClause}) "${anchor}" ${country.countryNameLocal} ${country.statutoryAnchor} ${negativeOps.join(" ")}`,
    nativeTerms: discoveredTerms,
    channelAnchors: [anchor],
    negativeOperators: negativeOps,
  };
}

function ensureNegativeOperators(query: string, negativeOps: string[]): string {
  const missing = negativeOps.filter((op) => !query.includes(op));
  return missing.length > 0 ? `${query} ${missing.join(" ")}` : query;
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function callFastLlmText(
  endpoint: ResolvedLlmEndpoint,
  systemPrompt: string,
  userPrompt: string,
  signal?: AbortSignal,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener("abort", onParentAbort, { once: true });
  try {
    if (endpoint.apiStyle === "anthropic") {
      const res = await fetch(`${endpoint.baseUrl.replace(/\/+$/, "")}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": endpoint.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: endpoint.model,
          max_tokens: 600,
          system: systemPrompt,
          messages: [{ role: "user", content: userPrompt }],
        }),
        signal: controller.signal,
      });
      if (!res.ok) return "";
      const data = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
      return (data.content ?? [])
        .filter((b) => b.type === "text" && b.text)
        .map((b) => b.text)
        .join("\n");
    }

    const url = endpoint.baseUrl.endsWith("/chat/completions")
      ? endpoint.baseUrl
      : `${endpoint.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${endpoint.apiKey}`,
      },
      body: JSON.stringify({
        model: endpoint.model,
        temperature: 0.2,
        max_tokens: 600,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) return "";
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content ?? "";
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onParentAbort);
  }
}
