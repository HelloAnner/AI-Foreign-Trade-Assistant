import { ModuleStageShell } from "@/components/shell/ModuleStageShell";

export default function ImportPage() {
  return (
    <ModuleStageShell
      moduleNum="06"
      title="海关数据 / CSV 死名单批量清洗复活"
      sprintDay="D3 · 12-27"
      agentLabel="A1 + A2 缓存防空撞引擎"
      dataPath="data/cache/scanned-domains.jsonl"
      description="直接拖入历史积压的海关提单 Excel 或老旧 CSV 客户表，自动清洗脏编码与去重主域，优先撞库本地 scanned-domains.jsonl 防空撞，批量淘汰死站与同行工厂，低成本激活沉睡的高意向真买家与采购决策人（DMU）。"
      capabilities={[
        "智能字段映射与 GBK/UTF-8 脏编码自动修复，域名归一化去重",
        "Step 0 毫秒级命中已扫台账与 14 天网页正文缓存，绝不重复烧 Token",
        "按 S0-B 8 大外贸维度重新打分分层，自动补全缺失的 DMU 采购联系人",
        "与现有 data/companies/<domain>/ 子夹无损合并并标注历史来源",
      ]}
    />
  );
}
