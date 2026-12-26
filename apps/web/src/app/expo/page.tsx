import { ModuleStageShell } from "@/components/shell/ModuleStageShell";

export default function ExpoPage() {
  return (
    <ModuleStageShell
      moduleNum="05"
      title="展会名片收割台 & 微信扫码 55s 现场 Agent"
      sprintDay="D3 · 12-27"
      agentLabel="A4 · Pi Booth Agent"
      dataPath="data/companies/*/expo/"
      description="展中由 PC 端生成带短期签名 Token 的专属二维码，业务员微信扫码拍照并语音速记痛点，55 秒内生成带买家抬头、认证徽章与优势型号的一对一定制 PDF 与母语 WhatsApp 话术；展后 3 分钟批量 OCR 30+ 歪斜名片并自动合并升级老客文件夹。"
      capabilities={[
        "微信扫码直连移动端 H5 会话页（零审核上线，单场展会令牌可吊销）",
        "并发读取 data/company/ 武器书架与 TinyFetch 极速背调买家官网",
        "纯 TypeScript 2–3s 渲染 1–2 页一对一定制介绍书 PDF 并同步点亮页面 08",
        "展后批量名片 OCR 旋正归一，命中老客域名遵循追加不覆盖、评级单调上升",
      ]}
    />
  );
}
