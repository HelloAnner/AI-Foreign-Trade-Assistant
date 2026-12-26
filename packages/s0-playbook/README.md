# `@fta/s0-playbook` — S0 我方武器库、ICP 规则引擎、老客 URL 反推与连通性诊断

基于 Gate-0 定稿架构（《2026-12-24 外贸获客系统功能与架构总设计》，Zotero Key: `FJM9VELK`）实现的 100% 纯 TypeScript S0 模块，采用 `data/` 本地文件数据库、Zero-Playwright 多 Provider 网页清洗抓取与 `@mariozechner/pi-agent-core` / `pi-ai` ReAct 引擎。

## 文件落盘规范（`data/`）

- `data/company/profile.json` — 我方企业 6 大供给维度（工厂产能 / 品类工艺 / 贸易柔性 / 认证验厂 / 多产品线 SKU / 外发人设）与字段页码溯源 `fieldProvenance`
- `data/company/assets/` — PDF 武器书架（原 PDF 限制 `<= 10MB` + `%PDF-` 魔数校验、`index.json`、`*.pages.json` 逐页文本索引）
- `data/company/diagnostics.json` — AI 体检完整度报告（0–100 分 + 高转化背书缺口建议）
- `data/icp/icp.json` — 8 大专业外贸维度 ICP 画像（含 **采购决策人 DMU** 多语种角色优先级与泛公共邮箱降权、四维评分滑块、多语种扩词与负向排除算子）
- `data/icp/feedback-rules.json` — 业务员「误杀 / 误放」纠偏自学习规则补丁库
- `data/icp/reverse-runs/` — 老客 URL 反推运行记录与证据留痕
- `data/cache/pages/` — 14 天本地网页 Markdown 缓存（SHA-256 键）

## S0 REST API 清单（`apps/web/src/app/api/s0/**`）

| 端点 | 方法 | 说明 |
|---|---|---|
| `/api/s0/health` | `GET` | S0 子系统健康与完整度、PDF 数量、DMU 角色数、缓存页数总览 |
| `/api/s0/company` | `GET` / `PUT` / `PATCH` | 读取、全量替换或增量更新我方企业档案（S0-A） |
| `/api/s0/company/products` | `GET` / `POST` | 列出 / 新增多产品线 SKU（支持绑定 PDF 目录） |
| `/api/s0/company/products/:productId` | `PUT` / `PATCH` / `DELETE` | 更新或删除单条产品线并双向同步 PDF 绑定 |
| `/api/s0/company/extract` | `POST` | 上传画册 PDF/CSV/文本抽取结构化字段（支持 `Accept: text/event-stream` SSE 流式进度 + 原文 `sourcePage` 溯源 + 自动存书架） |
| `/api/s0/company/diagnostics` | `GET` / `POST` | 获取或重新执行 AI 画像体检（0–100 分与缺失高转化背书清单） |
| `/api/s0/assets` | `GET` / `POST` | 列出 / 上传多份产品目录 PDF（支持 `multipart/form-data` 与 JSON Base64） |
| `/api/s0/assets/:assetId` | `GET` / `PATCH` / `DELETE` | 查看元数据、编辑 SKU 标签/分类/绑定或删除 PDF |
| `/api/s0/assets/:assetId/preview` | `GET` | 浏览器内联预览 PDF（`Content-Type: application/pdf`、`?download=1` 触发下载） |
| `/api/s0/assets/:assetId/bind` | `POST` / `DELETE` | 绑定 / 解绑 PDF 目录到一条或多条产品线 |
| `/api/s0/icp` | `GET` / `PUT` / `PATCH` | 读取 / 保存 8 维 ICP 规则与 DMU 配置（S0-B） |
| `/api/s0/icp/templates` | `GET` / `POST` | 列出 / 一键应用外贸行业预设模板（工业阀门 / 精密汽配 / LED 照明 / 消费家居） |
| `/api/s0/icp/reverse` | `POST` | 输入 2–3 个理想老客户网址，30 秒内并发抓站并反推 8 维 ICP、同行排除词与 DMU 角色（支持 SSE 与 `apply: true` 落盘） |
| `/api/s0/icp/simulate` | `POST` | 四维权重实时试算（含 DMU 可达性评分与硬淘汰/软加分/纠偏规则命中）+ 多语种检索词预览 |
| `/api/s0/icp/feedback` | `GET` / `POST` | 查看 / 提交误杀或误放纠偏并生成结构化规则补丁 |
| `/api/s0/icp/feedback/:ruleId` | `PATCH` / `DELETE` | 一键采纳（写回 `icp.json`）、驳回或删除纠偏补丁 |
| `/api/s0/connectivity/test` | `POST` | 单项或批量一键测通 LLM / 搜索 API / 抓取 API / SMTP / IMAP / 飞书 / 企微 Webhook 并返回明确诊断与修复建议 |

## D1.5 合入主干接入说明

本分支严格只新增 `packages/s0-playbook/` 与 `apps/web/src/app/api/s0/`，与 `wt-infra` / `wt-ui-shell` 零文件冲突。D1.5 合入 `main` 时仅需在 `apps/web` 做两处轻接线：
1. `apps/web/package.json` 的 `dependencies` 增加 `"@fta/s0-playbook": "*"`；
2. `apps/web/next.config.ts` 的 `transpilePackages` 增加 `"@fta/s0-playbook"`，`serverExternalPackages` 增加 `"pdf-parse"`, `"imapflow"`, `"nodemailer"`；根 `vitest.config.ts` 增加 `"@fta/s0-playbook"` alias。
