import { ModuleStageShell } from "@/components/shell/ModuleStageShell";

export default function HunterPage() {
  return (
    <ModuleStageShell
      moduleNum="04"
      title="关键词拓客 · 双栏实时 ReAct 作战台"
      sprintDay="D2 · 12-26"
      agentLabel="A1 发现 + A2 甄别 + A3 DMU 验活"
      dataPath="data/cache/search/"
      description="遵循五步递增检索漏斗：先查本地三级缓存零成本跳过，再以目标国母语扩词 + 负向排除算子搜候选主域，经 TinyFetch 三页直取快筛，仅对 Top 15% 难站升阶调用 TinyAgent，最后对真买家挖掘采购决策人（DMU）并过 85/55 验活闸门。"
      capabilities={[
        "左侧实时滚屏展示 Pi Agent ReAct 思考流、缓存命中提示与同行/死站淘汰理由",
        "右侧实时弹出 A/B 级真买家卡片，附带官网原文 URL 证据与 DMU 85+ 验活绿标",
        "内置百站寻源成本实时计量（目标 ~$0.14/百站，降本 88%）",
        "支持一键暂停/恢复、误杀纠偏回写 feedback-rules.json 与送入发信看板",
      ]}
    />
  );
}
