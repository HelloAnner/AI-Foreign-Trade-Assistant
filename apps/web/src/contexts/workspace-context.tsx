"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/contexts/auth-context";
import type { IcpProfile, ProviderHubConfig, SupplierProfile } from "@/lib/ui/types";
import {
  DEFAULT_ICP_PROFILE,
  DEFAULT_PROVIDER_HUB,
  DEFAULT_SUPPLIER_PROFILE,
} from "@/lib/ui/defaults";
import {
  type ConnectionMode,
  fetchIcpProfile,
  fetchProviderHub,
  fetchSupplierProfile,
  saveIcpProfile,
  saveProviderHub,
  saveSupplierProfile,
  setLiveBackendEnabled,
} from "@/lib/ui/api-client";

export interface SupplierDiagnostics {
  score: number;
  items: Array<{
    id: string;
    section: string;
    severity: "good" | "warn";
    title: string;
    impact: string;
    anchorId: string;
  }>;
}

interface WorkspaceContextValue {
  supplier: SupplierProfile;
  icp: IcpProfile;
  providers: ProviderHubConfig;
  connectionMode: ConnectionMode;
  hydrating: boolean;
  saving: boolean;
  lastSavedMessage: string | null;
  supplierDiagnostics: SupplierDiagnostics;
  connectedChannelCount: number;
  totalEnabledChannels: number;
  updateSupplier: (next: SupplierProfile, persist?: boolean) => Promise<void>;
  updateIcp: (next: IcpProfile, persist?: boolean) => Promise<void>;
  updateProviders: (next: ProviderHubConfig, persist?: boolean) => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function computeSupplierDiagnostics(p: SupplierProfile): SupplierDiagnostics {
  let score = 0;
  const items: SupplierDiagnostics["items"] = [];

  // 1. Factory & Capacity (20 pts)
  const hasFactory = Boolean(p.companyName && p.monthlyCapacity && p.productionLines > 0);
  if (hasFactory) {
    score += 20;
    items.push({
      id: "diag-factory",
      section: "工厂与产能",
      severity: "good",
      title: `源头产能背书完备（${p.productionLines} 条产线）`,
      impact: "已自动注入开发信与 55s 展会定制 PDF 抬头",
      anchorId: "sec-factory",
    });
  } else {
    items.push({
      id: "diag-factory",
      section: "工厂与产能",
      severity: "warn",
      title: "补充厂房面积、产线数与月产能",
      impact: "欧洲大品牌采购审核首要关注供货稳定性",
      anchorId: "sec-factory",
    });
  }

  // 2. Categories & HS Codes (20 pts)
  const hasSpecs = p.coreCategories.length >= 2 && p.hsCodes.length >= 1 && p.materialsAndSpecs.length >= 2;
  if (hasSpecs) {
    score += 20;
  } else {
    items.push({
      id: "diag-specs",
      section: "品类与工艺",
      severity: "warn",
      title: "补齐 6–8 位 HS 编码与公差/工况参数",
      impact: "便于 A2 甄别 Agent 精准对撞买家官网规格表",
      anchorId: "sec-specs",
    });
  }

  // 3. Trade Flexibility (15 pts)
  const hasTrade = Boolean(p.moq && p.sampleLeadTimeDays > 0 && p.supportedIncoterms.length >= 2);
  if (hasTrade) {
    score += 15;
    if (!p.overseasWarehouse) {
      items.push({
        id: "diag-wh",
        section: "贸易与柔性",
        severity: "warn",
        title: "可补充海外仓或本地寄售/快样承诺",
        impact: "对德国/北美分销商首封回复率提升显著",
        anchorId: "sec-trade",
      });
    }
  }

  // 4. Certifications (20 pts)
  const verifiedCerts = p.certifications.filter((c) => c.verified);
  const certScore = Math.min(20, verifiedCerts.length * 4);
  score += certScore;
  const hasAudit = verifiedCerts.some((c) => c.category === "audit");
  if (!hasAudit) {
    items.push({
      id: "diag-audit",
      section: "认证与验厂",
      severity: "warn",
      title: "尚未勾选 BSCI / Sedex 社会责任验厂",
      impact: "若攻欧美连锁零售或头部品牌，补齐验厂报告可提升通过率 +18%",
      anchorId: "sec-certs",
    });
  } else {
    items.push({
      id: "diag-audit",
      section: "认证与验厂",
      severity: "good",
      title: `已点亮 ${verifiedCerts.length} 项出口认证与验厂背书`,
      impact: "高门槛工业准入匹配就绪",
      anchorId: "sec-certs",
    });
  }

  // 5. PDF Weaponry Shelf (15 pts)
  if (p.assets.length >= 2) {
    score += 15;
    items.push({
      id: "diag-pdf",
      section: "PDF 武器书架",
      severity: "good",
      title: `书架已就绪 ${p.assets.length} 份 PDF 武器（含默认 Pitch 目录）`,
      impact: "A4 展会 Agent 与 A6 触达 Agent 可按语言自动挂载",
      anchorId: "sec-assets",
    });
  } else {
    score += p.assets.length * 7;
    items.push({
      id: "diag-pdf",
      section: "PDF 武器书架",
      severity: "warn",
      title: "建议再上传 1 份德语/测试报告 PDF 至书架",
      impact: "D3/D7 多轮跟进切换附件价值点可拉升回复率",
      anchorId: "sec-assets",
    });
  }

  // 6. Sender Persona (10 pts)
  if (p.senderNameEn && p.senderEmail && p.senderWhatsapp) {
    score += 10;
  } else {
    items.push({
      id: "diag-persona",
      section: "外发人设",
      severity: "warn",
      title: "补齐发件人英文头衔与 WhatsApp 联系号",
      impact: "用于生成一对一 PDF 尾页名片与 WA 一键唤起",
      anchorId: "sec-persona",
    });
  }

  return { score: Math.min(100, score), items };
}

export function WorkspaceProvider({
  children,
  backendMounted = false,
}: {
  children: React.ReactNode;
  backendMounted?: boolean;
}) {
  setLiveBackendEnabled(backendMounted);
  const { authenticated } = useAuth();
  const [supplier, setSupplier] = useState<SupplierProfile>(DEFAULT_SUPPLIER_PROFILE);
  const [icp, setIcp] = useState<IcpProfile>(DEFAULT_ICP_PROFILE);
  const [providers, setProviders] = useState<ProviderHubConfig>(DEFAULT_PROVIDER_HUB);
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>("local_adapter");
  const [hydrating, setHydrating] = useState(true);
  const [saving, setSaving] = useState(false);
  const [lastSavedMessage, setLastSavedMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!authenticated) {
      setHydrating(false);
      return undefined;
    }
    let active = true;
    setHydrating(true);
    (async () => {
      const [sRes, iRes, pRes] = await Promise.all([
        fetchSupplierProfile(),
        fetchIcpProfile(),
        fetchProviderHub(),
      ]);
      if (!active) return;
      setSupplier(sRes.data);
      setIcp(iRes.data);
      setProviders(pRes.data);
      setConnectionMode(
        sRes.mode === "backend" || iRes.mode === "backend" || pRes.mode === "backend"
          ? "backend"
          : "local_adapter"
      );
      setHydrating(false);
    })();
    return () => {
      active = false;
    };
  }, [authenticated]);

  const flashSaved = useCallback((msg: string) => {
    setLastSavedMessage(msg);
    setTimeout(() => {
      setLastSavedMessage((cur) => (cur === msg ? null : cur));
    }, 2800);
  }, []);

  const updateSupplier = useCallback(
    async (next: SupplierProfile, persist = true) => {
      setSupplier(next);
      if (!persist) return;
      setSaving(true);
      try {
        const res = await saveSupplierProfile(next);
        setSupplier(res.data);
        setConnectionMode(res.mode);
        flashSaved("已同步落盘 data/company/profile.json");
      } finally {
        setSaving(false);
      }
    },
    [flashSaved]
  );

  const updateIcp = useCallback(
    async (next: IcpProfile, persist = true) => {
      setIcp(next);
      if (!persist) return;
      setSaving(true);
      try {
        const res = await saveIcpProfile(next);
        setIcp(res.data);
        setConnectionMode(res.mode);
        flashSaved("已同步落盘 data/icp/rules.json");
      } finally {
        setSaving(false);
      }
    },
    [flashSaved]
  );

  const updateProviders = useCallback(
    async (next: ProviderHubConfig, persist = true) => {
      setProviders(next);
      if (!persist) return;
      setSaving(true);
      try {
        const res = await saveProviderHub(next);
        setProviders(res.data);
        setConnectionMode(res.mode);
        flashSaved("已加密保存至 data/config/secrets.enc.json");
      } finally {
        setSaving(false);
      }
    },
    [flashSaved]
  );

  const supplierDiagnostics = useMemo(
    () => computeSupplierDiagnostics(supplier),
    [supplier]
  );

  const enabledList = useMemo(
    () => providers.providers.filter((p) => p.enabled),
    [providers.providers]
  );
  const connectedChannelCount = useMemo(
    () => enabledList.filter((p) => p.status === "connected").length,
    [enabledList]
  );

  return (
    <WorkspaceContext.Provider
      value={{
        supplier,
        icp,
        providers,
        connectionMode,
        hydrating,
        saving,
        lastSavedMessage,
        supplierDiagnostics,
        connectedChannelCount,
        totalEnabledChannels: enabledList.length,
        updateSupplier,
        updateIcp,
        updateProviders,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used inside WorkspaceProvider");
  return ctx;
}
