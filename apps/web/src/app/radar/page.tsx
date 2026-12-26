import { ModuleStageShell } from "@/components/shell/ModuleStageShell";

export default function RadarPage() {
  return (
    <ModuleStageShell
      moduleNum="09"
      title="大客户与同行动态监控雷达（Watchlist）"
      sprintDay="D4 · 12-28"
      agentLabel="A5 · Pi Radar Agent"
      dataPath="data/companies/*/radar-snapshots/"
      description="针对重点盯盘的海外大买家与标杆竞品，依托 TinyFetch / TinyMonitor 定时巡检新品发布、扩产公告、高管换人（新任 Head of Procurement）与公开 RFQ 招标异动，经语义去噪后秒推飞书交互抢单卡片。"
      capabilities={[
        "对比历史 radar-snapshots/ 过滤无意义页面改版噪音，只报真商机异动",
        "精准捕捉 Dual Sourcing / 新 SKU 线 / 新任采购总监等最佳切入窗口",
        "秒推飞书交互式抢单卡片，附带基于 S0-A 武器库起草的切入信草稿",
        "2 步人工审核后一键送入页面 08 节流发信序列",
      ]}
    />
  );
}
