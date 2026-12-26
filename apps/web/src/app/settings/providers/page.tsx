"use client";

import { useEffect, useState } from "react";
import { useDemoMask } from "@/contexts/demo-mask-context";
import { MaskedText } from "@/components/ui/primitives";

interface MaskedSecretEntry {
  secretRef: string;
  hasSecret: boolean;
  maskedValue: string;
}

interface ProviderPayload {
  config: {
    llmSlots: Array<{
      id: string;
      name: string;
      kind: string;
      defaultModel: string;
      enabled: boolean;
      priority: number;
      dailyBudgetUsd: number;
      secretRef: string;
    }>;
    searchSlots: Array<{
      id: string;
      name: string;
      kind: string;
      enabled: boolean;
      priority: number;
      dailyBudgetUsd: number;
      secretRef: string;
    }>;
    fetchSlots: Array<{
      id: string;
      name: string;
      kind: string;
      enabled: boolean;
      priority: number;
      dailyBudgetUsd: number;
      secretRef: string;
    }>;
    mailAccounts: Array<{
      id: string;
      label: string;
      fromEmail: string;
      smtpHost: string;
      smtpPort: number;
      smtpSecretRef: string;
      imapHost?: string;
      imapSecretRef?: string;
      dailyLimit: number;
    }>;
    dailyBudgetCapUsd: number;
  };
  secrets: Record<string, MaskedSecretEntry>;
}

export default function ProviderHubPage() {
  const { masked } = useDemoMask();
  const [data, setData] = useState<ProviderPayload | null>(null);
  const [secretRef, setSecretRef] = useState("llm.deepseek");
  const [secretValue, setSecretValue] = useState("");
  const [slotName, setSlotName] = useState("DeepSeek Fast Filter");
  const [slotModel, setSlotModel] = useState("deepseek-chat");
  const [statusMsg, setStatusMsg] = useState("");
  const [saving, setSaving] = useState(false);

  const loadConfig = async () => {
    const res = await fetch("/api/providers");
    const json = await res.json();
    if (json.ok) {
      setData({ config: json.config, secrets: json.secrets });
    }
  };

  useEffect(() => {
    void loadConfig();
  }, []);

  const handleAddLlmSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || !secretValue.trim()) return;
    setSaving(true);
    setStatusMsg("");
    try {
      const slotId = `slot_${Date.now().toString(36)}`;
      const nextSlots = [
        ...data.config.llmSlots,
        {
          id: slotId,
          name: slotName,
          kind: "deepseek",
          defaultModel: slotModel,
          enabled: true,
          priority: data.config.llmSlots.length + 1,
          dailyBudgetUsd: 5,
          secretRef,
        },
      ];
      const res = await fetch("/api/providers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          config: { llmSlots: nextSlots },
          secrets: { [secretRef]: secretValue.trim() },
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setData({ config: json.config, secrets: json.secrets });
        setSecretValue("");
        setStatusMsg("已使用 AES-256-GCM 密文落盘至 data/config/secrets.enc.json，返参已自动脱敏。");
      } else {
        setStatusMsg(`保存失败：${json.error}`);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (category: string, slotId: string) => {
    setStatusMsg(`正在测活 ${category}:${slotId}...`);
    const res = await fetch("/api/providers/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category, slotId, dryRun: true }),
    });
    const json = await res.json();
    if (json.ok) {
      setStatusMsg(`${json.result.ok ? "✓" : "✗"} ${json.result.message} (${json.result.latencyMs}ms)`);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-[#E5E2D9] bg-white p-6">
        <span className="rounded-full bg-[#EDF3EE] px-3 py-1 text-xs font-medium text-[#5E8A6A]">
          页面 10 · Provider Hub · AES-256-GCM Encrypted
        </span>
        <h1 className="mt-3 text-xl font-semibold">模型与搜索接口配置中心</h1>
        <p className="mt-1 text-sm text-[#5C5A54]">
          所有 LLM API Key、TinyFish / 搜索 Key、SMTP / IMAP 授权码与飞书 Webhook 均经 AES-256-GCM 密文落盘，接口返参强制脱敏。
        </p>
      </div>

      <form
        onSubmit={handleAddLlmSlot}
        className="rounded-2xl border border-[#E5E2D9] bg-white p-6 space-y-4"
      >
        <h2 className="text-sm font-semibold">新增大模型 Provider 槽位（pi-ai 多模型路由）</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block text-xs text-[#5C5A54]">
            槽位名称
            <input
              value={slotName}
              onChange={(e) => setSlotName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#E5E2D9] bg-[#FAF9F5] px-3 py-2 text-sm text-[#141413]"
            />
          </label>
          <label className="block text-xs text-[#5C5A54]">
            默认模型
            <input
              value={slotModel}
              onChange={(e) => setSlotModel(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#E5E2D9] bg-[#FAF9F5] px-3 py-2 text-sm text-[#141413]"
            />
          </label>
          <label className="block text-xs text-[#5C5A54]">
            Secret Ref
            <input
              value={secretRef}
              onChange={(e) => setSecretRef(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#E5E2D9] bg-[#FAF9F5] px-3 py-2 font-mono text-sm text-[#141413]"
            />
          </label>
          <label className="block text-xs text-[#5C5A54]">
            API Key（提交后密文落盘）
            <input
              type="password"
              value={secretValue}
              onChange={(e) => setSecretValue(e.target.value)}
              placeholder="sk-..."
              className="mt-1 w-full rounded-lg border border-[#E5E2D9] bg-[#FAF9F5] px-3 py-2 font-mono text-sm text-[#141413]"
            />
          </label>
        </div>
        <div className="flex items-center gap-4">
          <button
            type="submit"
            disabled={saving || !secretValue.trim()}
            className="rounded-xl bg-[#D97757] px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
          >
            {saving ? "加密落盘中..." : "加密保存并脱敏回显"}
          </button>
          {statusMsg && <span className="text-xs text-[#5C5A54]">{statusMsg}</span>}
        </div>
      </form>

      <div className="rounded-2xl border border-[#E5E2D9] bg-white p-6">
        <h2 className="text-sm font-semibold">已配置的模型路由与脱敏凭证</h2>
        {!data || data.config.llmSlots.length === 0 ? (
          <p className="mt-3 text-sm text-[#5C5A54]">尚未配置模型槽位，可在上方添加一个测试槽位。</p>
        ) : (
          <div className="mt-3 divide-y divide-[#E5E2D9]">
            {data.config.llmSlots.map((slot) => {
              const sec = data.secrets[slot.secretRef];
              return (
                <div key={slot.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <div className="text-sm font-medium">
                      {slot.name}{" "}
                      <span className="ml-2 rounded bg-[#F2F0E8] px-2 py-0.5 font-mono text-xs">
                        {slot.defaultModel}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-xs text-[#5C5A54]">
                      ref: {slot.secretRef} · secret:{" "}
                      {sec?.hasSecret ? (
                        masked ? (
                          <MaskedText value={sec.maskedValue} kind="secret" mono />
                        ) : (
                          sec.maskedValue
                        )
                      ) : (
                        "未设置"
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleTest("llm", slot.id)}
                    className="rounded-lg border border-[#E5E2D9] px-3 py-1.5 text-xs font-medium hover:bg-[#FAF9F5]"
                  >
                    连通性测活
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
