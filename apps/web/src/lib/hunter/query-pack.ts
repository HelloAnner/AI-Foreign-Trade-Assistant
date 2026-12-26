import type { CostRoutingMode, HunterRunConfig, QueryPackSlot } from "./types";

/* ==========================================================================
   Native-Language Industrial Query Pack Generator
   Directly implements WDWNFAXK Section 2.1 & User Highlight (p.5):
   "用英语泛词去搜非英语工业强国，是外贸拓客召回率偏低的头号原因"
   ========================================================================== */

export const DEFAULT_NEGATIVE_OPERATORS = [
  "-site:alibaba.com",
  "-site:made-in-china.com",
  "-site:amazon.de",
  "-site:ebay.de",
  "-site:wikipedia.org",
  "-site:youtube.com",
  "-site:facebook.com",
];

export interface CountryMarketOption {
  code: string;
  label: string;
  flag: string;
  bloc: string;
  nativeLang: string;
  nativeLangName: string;
  statutoryPath: string;
  channelWords: {
    brand: string[];
    distributor: string[];
    epc: string[];
  };
  amazonDomain: string;
}

export const TARGET_MARKETS: CountryMarketOption[] = [
  {
    code: "DE",
    label: "德国 · DACH 德语区",
    flag: "🇩🇪",
    bloc: "DACH",
    nativeLang: "DE",
    nativeLangName: "德语",
    statutoryPath: "/impressum",
    channelWords: {
      brand: ["Hersteller", "Marken", "Eigenmarke"],
      distributor: ["Großhandel", "Fachhandel", "Systemanbieter"],
      epc: ["Anlagenbau", "Systemlieferant", "Industrietechnik"],
    },
    amazonDomain: "amazon.de",
  },
  {
    code: "FR",
    label: "法国 · EU-27 法语区",
    flag: "🇫🇷",
    bloc: "EU-27",
    nativeLang: "FR",
    nativeLangName: "法语",
    statutoryPath: "/mentions-legales",
    channelWords: {
      brand: ["Fabricant", "Marque propre", "OEM"],
      distributor: ["Distributeur", "Grossiste", "Négoce industriel"],
      epc: ["Ingénierie", "Intégrateur", "Équipementier"],
    },
    amazonDomain: "amazon.fr",
  },
  {
    code: "US",
    label: "美国 · USMCA 北美区",
    flag: "🇺🇸",
    bloc: "USMCA",
    nativeLang: "EN",
    nativeLangName: "美式工业英语",
    statutoryPath: "/about /leadership",
    channelWords: {
      brand: ["OEM Brand", "Private Label", "Engineered"],
      distributor: ["Master Distributor", "Industrial Stockist", "Wholesale Supply"],
      epc: ["EPC Contractor", "Turnkey Systems", "Process Solutions"],
    },
    amazonDomain: "amazon.com",
  },
  {
    code: "ES",
    label: "西班牙 / 拉美 · 西语区",
    flag: "🇪🇸",
    bloc: "EU-27",
    nativeLang: "ES",
    nativeLangName: "西班牙语",
    statutoryPath: "/aviso-legal",
    channelWords: {
      brand: ["Marca propia", "Fabricante", "OEM"],
      distributor: ["Distribuidor mayorista", "Suministros industriales"],
      epc: ["Ingeniería industrial", "Instalaciones"],
    },
    amazonDomain: "amazon.es",
  },
  {
    code: "JP",
    label: "日本 · 亚太精密制造区",
    flag: "🇯🇵",
    bloc: "ASEAN",
    nativeLang: "JA",
    nativeLangName: "日语",
    statutoryPath: "/company /outline",
    channelWords: {
      brand: ["自社ブランド", "OEM供給", "メーカー"],
      distributor: ["専門商社", "卸売", "代理店"],
      epc: ["プラントエンジニアリング", "設備工事"],
    },
    amazonDomain: "amazon.co.jp",
  },
];

export interface HunterPresetScenario {
  id: string;
  badge: string;
  title: string;
  category: string;
  countryCode: string;
  englishGenericExample: string;
  nativeRecallBoostText: string;
  defaultCount: 50 | 100;
  routingMode: CostRoutingMode;
  queryPack: QueryPackSlot[];
}

export const HUNTER_PRESETS: HunterPresetScenario[] = [
  {
    id: "de-valves-316l",
    badge: "D2.5 实测基准",
    title: "德国工业阀门 · 316L 球阀/蝶阀",
    category: "工业阀门（316L 不锈钢球阀 / 蝶阀）",
    countryCode: "DE",
    englishGenericExample: "Germany industrial valve buyer",
    nativeRecallBoostText: "德语本土词召回率 +340% · 源头过滤 62% 黄页与同行厂",
    defaultCount: 50,
    routingMode: "free_opensource_first",
    queryPack: [
      {
        id: "q1-de-brand",
        slotLabel: "Q1 · 德语品牌",
        targetBuyerType: "欧洲工业品牌商 / 贴牌",
        language: "DE",
        isNative: true,
        query: '"Industriearmaturen" "Kugelhahn" ("316L" OR "Edelstahl") Hersteller Marken',
        channelAnchors: ["Hersteller", "Marken", "Eigenmarke"],
        negativeOperators: DEFAULT_NEGATIVE_OPERATORS,
        enabled: true,
      },
      {
        id: "q2-de-dist",
        slotLabel: "Q2 · 德语总代",
        targetBuyerType: "区域总代 / 现货批发",
        language: "DE",
        isNative: true,
        query: '"Armaturen" ("Großhandel" OR "Fachhandel") "Ventile" Deutschland "Impressum"',
        channelAnchors: ["Großhandel", "Fachhandel", "Impressum"],
        negativeOperators: DEFAULT_NEGATIVE_OPERATORS,
        enabled: true,
      },
      {
        id: "q3-de-epc",
        slotLabel: "Q3 · 工程总包",
        targetBuyerType: "化工 / 水处理 EPC",
        language: "DE",
        isNative: true,
        query: '"Prozessventile" ("Anlagenbau" OR "Systemlieferant") Chemie Wassertechnik GmbH',
        channelAnchors: ["Anlagenbau", "Systemlieferant", "GmbH"],
        negativeOperators: DEFAULT_NEGATIVE_OPERATORS,
        enabled: true,
      },
      {
        id: "q4-en-supp",
        slotLabel: "Q4 · 英文补充",
        targetBuyerType: "双语欧洲进口商",
        language: "EN",
        isNative: false,
        query: '"industrial ball valve" ("distributor" OR "stockist") Germany DIN EN ISO',
        channelAnchors: ["distributor", "stockist", "DIN EN ISO"],
        negativeOperators: DEFAULT_NEGATIVE_OPERATORS,
        enabled: true,
      },
      {
        id: "q5-de-maps",
        slotLabel: "Q5 · 工业带地图",
        targetBuyerType: "工业区实体批发仓（北威/巴符/巴伐利亚）",
        language: "DE",
        isNative: true,
        query: 'OSM/Places: "Industriearmaturen Großhandel" [NRW · BW · Bayern]',
        channelAnchors: ["NRW 鲁尔工业带", "巴符州", "巴伐利亚"],
        negativeOperators: [],
        enabled: true,
      },
    ],
  },
  {
    id: "fr-medical-cnc",
    badge: "高毛利精机",
    title: "法国精密医疗 CNC 部件 · ISO 13485",
    category: "精密医疗 CNC 钛合金/不锈钢部件",
    countryCode: "FR",
    englishGenericExample: "France medical CNC parts buyer",
    nativeRecallBoostText: "法语本土词召回率 +290% · 自动锚定 /mentions-legales 与 INPI 核验",
    defaultCount: 50,
    routingMode: "free_opensource_first",
    queryPack: [
      {
        id: "q1-fr-brand",
        slotLabel: "Q1 · 法语品牌",
        targetBuyerType: "医疗器械品牌商 / OEM",
        language: "FR",
        isNative: true,
        query: '"dispositifs médicaux" "usinage de précision" ("titane" OR "inox") "ISO 13485" SAS',
        channelAnchors: ["Fabricant", "ISO 13485", "SAS"],
        negativeOperators: DEFAULT_NEGATIVE_OPERATORS,
        enabled: true,
      },
      {
        id: "q2-fr-dist",
        slotLabel: "Q2 · 法语配套",
        targetBuyerType: "Tier-1 手术器械配套商",
        language: "FR",
        isNative: true,
        query: '"instrumentation chirurgicale" ("sous-traitance" OR "fournisseur") "mentions-legales"',
        channelAnchors: ["Fournisseur", "mentions-legales"],
        negativeOperators: DEFAULT_NEGATIVE_OPERATORS,
        enabled: true,
      },
      {
        id: "q3-en-supp",
        slotLabel: "Q3 · 英文补充",
        targetBuyerType: "泛欧双语医疗总代",
        language: "EN",
        isNative: false,
        query: '"orthopedic implants" "OEM supplier" France CE MDR ISO 13485',
        channelAnchors: ["OEM supplier", "CE MDR"],
        negativeOperators: DEFAULT_NEGATIVE_OPERATORS,
        enabled: true,
      },
    ],
  },
  {
    id: "us-solar-mounting",
    badge: "北美大单",
    title: "美国商用光伏支架 · UL 2703",
    category: "商用屋顶/地面光伏铝支架（UL 2703）",
    countryCode: "US",
    englishGenericExample: "USA solar mounting rack supplier",
    nativeRecallBoostText: "精准剔除 C 端零售与同行工厂 · 锁定北美 EPC 与区域大仓",
    defaultCount: 50,
    routingMode: "commercial_fast_hosted",
    queryPack: [
      {
        id: "q1-us-epc",
        slotLabel: "Q1 · 商用 EPC",
        targetBuyerType: "商用光伏 EPC 总包",
        language: "EN",
        isNative: true,
        query: '"commercial solar racking" ("EPC" OR "procurement") "UL 2703" USA',
        channelAnchors: ["EPC", "procurement", "UL 2703"],
        negativeOperators: DEFAULT_NEGATIVE_OPERATORS,
        enabled: true,
      },
      {
        id: "q2-us-dist",
        slotLabel: "Q2 · 区域分销大仓",
        targetBuyerType: "光伏批发分销商",
        language: "EN",
        isNative: true,
        query: '"solar mounting systems" ("wholesale distributor" OR "stockist") "MW" warehouse',
        channelAnchors: ["wholesale distributor", "stockist"],
        negativeOperators: DEFAULT_NEGATIVE_OPERATORS,
        enabled: true,
      },
      {
        id: "q3-us-oem",
        slotLabel: "Q3 · 品牌贴牌",
        targetBuyerType: "北美光伏品牌商",
        language: "EN",
        isNative: true,
        query: '"pv racking" "private label" OR "engineered solutions" "careers" sourcing',
        channelAnchors: ["private label", "sourcing"],
        negativeOperators: DEFAULT_NEGATIVE_OPERATORS,
        enabled: true,
      },
    ],
  },
];

const NATIVE_CATEGORY_GLOSSARY: Array<{
  match: RegExp;
  DE: string[];
  FR: string[];
  ES: string[];
  JA: string[];
  EN: string[];
}> = [
  {
    match: /阀|valve|球阀|蝶阀|armatur/i,
    DE: ["Industriearmaturen", "Kugelhahn", "Prozessventile"],
    FR: ["Robinetterie industrielle", "Vannes à boisseau", "Vannes papillon"],
    ES: ["Válvulas industriales", "Válvula de bola", "Válvulas de proceso"],
    JA: ["工業用バルブ", "ボールバルブ", "ステンレスバルブ"],
    EN: ["industrial ball valve", "butterfly valve", "process valves"],
  },
  {
    match: /光伏|solar|支架|racking|pv/i,
    DE: ["Photovoltaik Montagesysteme", "PV Unterkonstruktion", "Solargestelle"],
    FR: ["Systèmes de montage photovoltaïque", "Structures solaires"],
    ES: ["Estructuras solares fotovoltaicas", "Soportes paneles solares"],
    JA: ["太陽光架台", "PV架台システム"],
    EN: ["commercial solar racking", "pv mounting systems"],
  },
  {
    match: /cnc|精密|医疗|medical|机加工/i,
    DE: ["Präzisionsdrehteile", "Medizintechnik CNC", "Zerspanung ISO 13485"],
    FR: ["Usinage de précision", "Dispositifs médicaux CNC", "Décolletage"],
    ES: ["Mecanizado de precisión CNC", "Componentes médicos"],
    JA: ["精密CNC加工", "医療機器部品加工"],
    EN: ["precision CNC machining", "medical OEM components"],
  },
  {
    match: /泵|pump|液压|hydraulic/i,
    DE: ["Industriepumpen", "Hydraulikkomponenten", "Fluidtechnik"],
    FR: ["Pompes industrielles", "Composants hydrauliques"],
    ES: ["Bombas industriales", "Hidráulica industrial"],
    JA: ["産業用ポンプ", "油圧機器"],
    EN: ["industrial hydraulic pumps", "fluid power distributor"],
  },
];

export function buildNativeQueryPack(category: string, countryCode: string): QueryPackSlot[] {
  const trimmed = category.trim();
  const preset = HUNTER_PRESETS.find(
    (p) =>
      p.countryCode === countryCode &&
      (trimmed === p.category ||
        (p.id === "de-valves-316l" && /阀|valve/i.test(trimmed)) ||
        (p.id === "fr-medical-cnc" && /医疗|cnc/i.test(trimmed)) ||
        (p.id === "us-solar-mounting" && /光伏|solar/i.test(trimmed)))
  );
  if (preset) {
    return preset.queryPack.map((q) => ({ ...q }));
  }

  const market = TARGET_MARKETS.find((m) => m.code === countryCode) ?? TARGET_MARKETS[0]!;
  const glossaryHit = NATIVE_CATEGORY_GLOSSARY.find((g) => g.match.test(trimmed));
  const langKey = market.nativeLang as "DE" | "FR" | "ES" | "JA" | "EN";
  const nativeTerms = glossaryHit ? glossaryHit[langKey] : [trimmed || "Industrial OEM"];
  const enTerms = glossaryHit ? glossaryHit.EN : [trimmed || "industrial OEM"];
  const negOps = DEFAULT_NEGATIVE_OPERATORS.map((op) =>
    op.includes("amazon.") ? `-site:${market.amazonDomain}` : op
  );

  return [
    {
      id: `q1-${countryCode.toLowerCase()}-brand`,
      slotLabel: `Q1 · ${market.nativeLangName}品牌`,
      targetBuyerType: "本土品牌商 / OEM 贴牌",
      language: market.nativeLang,
      isNative: market.nativeLang !== "EN",
      query: `"${nativeTerms[0]}" (${market.channelWords.brand.map((w) => `"${w}"`).join(" OR ")})`,
      channelAnchors: market.channelWords.brand,
      negativeOperators: negOps,
      enabled: true,
    },
    {
      id: `q2-${countryCode.toLowerCase()}-dist`,
      slotLabel: `Q2 · ${market.nativeLangName}总代`,
      targetBuyerType: "区域总代 / 现货批发商",
      language: market.nativeLang,
      isNative: market.nativeLang !== "EN",
      query: `"${nativeTerms[1] ?? nativeTerms[0]}" (${market.channelWords.distributor.map((w) => `"${w}"`).join(" OR ")}) "${market.statutoryPath.split(" ")[0]}"`,
      channelAnchors: market.channelWords.distributor,
      negativeOperators: negOps,
      enabled: true,
    },
    {
      id: `q3-${countryCode.toLowerCase()}-epc`,
      slotLabel: "Q3 · 工程/配套商",
      targetBuyerType: "Tier-1 配套厂 / EPC 总包",
      language: market.nativeLang,
      isNative: market.nativeLang !== "EN",
      query: `"${nativeTerms[2] ?? nativeTerms[0]}" (${market.channelWords.epc.map((w) => `"${w}"`).join(" OR ")})`,
      channelAnchors: market.channelWords.epc,
      negativeOperators: negOps,
      enabled: true,
    },
    {
      id: `q4-en-supp`,
      slotLabel: "Q4 · 英文补充",
      targetBuyerType: "双语跨国进口商",
      language: "EN",
      isNative: false,
      query: `"${enTerms[0]}" ("distributor" OR "stockist" OR "OEM") ${market.code} ISO`,
      channelAnchors: ["distributor", "stockist", "OEM"],
      negativeOperators: negOps,
      enabled: true,
    },
  ];
}

export function createDefaultHunterConfig(): HunterRunConfig {
  const defaultPreset = HUNTER_PRESETS[0]!;
  return {
    category: defaultPreset.category,
    targetCountry: defaultPreset.countryCode,
    targetBloc: "DACH",
    targetCount: defaultPreset.defaultCount,
    budgetUsd: 0.2,
    routingMode: defaultPreset.routingMode,
    queryPack: defaultPreset.queryPack.map((q) => ({ ...q })),
    negativeOperators: [...DEFAULT_NEGATIVE_OPERATORS],
    engineMode: "auto",
  };
}
