import Link from "next/link";
import { getFtaRuntime } from "@fta/core";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const runtime = await getFtaRuntime();
  const [migrations, cacheStats, accounts] = await Promise.all([
    runtime.db.migrations.getStatus(),
    runtime.cache.getStats(),
    runtime.db.listAccounts(),
  ]);
  const queueMetrics = runtime.queue.getQueueMetrics();
  const sseStats = runtime.eventBus.getStats();

  return (
    <div className="space-y-8">
      <section className="rounded-2xl border border-[#E5E2D9] bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#F7EDE8] px-3 py-1 text-xs font-medium text-[#D97757]">
              D1.1 Infrastructure Baseline · Ready
            </span>
            <h1 className="mt-3 text-2xl font-semibold tracking-tight text-[#141413]">
              纯 TypeScript + Pi Agent 外贸获客工程基座
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-[#5C5A54]">
              零 PostgreSQL / Redis / Playwright 重中间件；本地 <code className="rounded bg-[#F2F0E8] px-1.5 py-0.5 text-xs">data/</code>{" "}
              一企一夹文件数据库 + 三级缓存防空撞 + AES-256-GCM 凭证加密保险库 + 异步任务队列与断线重连 SSE 事件总线已全部就绪。
            </p>
          </div>
          <Link
            href="/settings/providers"
            className="rounded-xl bg-[#141413] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#2c2c2a]"
          >
            打开页面 10 · 模型与接口配置 →
          </Link>
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-[#E5E2D9] bg-white p-5">
          <div className="text-xs font-medium text-[#5C5A54]">文件库 Schema 版本</div>
          <div className="mt-2 text-2xl font-semibold">
            v{migrations.currentVersion}{" "}
            <span className="text-xs font-normal text-[#5E8A6A]">/ latest v{migrations.latestVersion}</span>
          </div>
          <div className="mt-2 text-xs text-[#5C5A54]">
            {migrations.collections.length} 个核心实体集合已迁移就绪
          </div>
        </div>

        <div className="rounded-2xl border border-[#E5E2D9] bg-white p-5">
          <div className="text-xs font-medium text-[#5C5A54]">客户文件夹索引</div>
          <div className="mt-2 text-2xl font-semibold">{accounts.length}</div>
          <div className="mt-2 text-xs text-[#5C5A54]">一企一夹 · 含采购决策人（DMU）结构化档案</div>
        </div>

        <div className="rounded-2xl border border-[#E5E2D9] bg-white p-5">
          <div className="text-xs font-medium text-[#5C5A54]">三级缓存与已扫台账</div>
          <div className="mt-2 text-2xl font-semibold">{cacheStats.scannedDomainsCount}</div>
          <div className="mt-2 text-xs text-[#5C5A54]">
            Search {cacheStats.searchEntries} · Pages {cacheStats.pageEntries} · Saved ${cacheStats.estimatedSavedUsd}
          </div>
        </div>

        <div className="rounded-2xl border border-[#E5E2D9] bg-white p-5">
          <div className="text-xs font-medium text-[#5C5A54]">任务队列与 SSE 总线</div>
          <div className="mt-2 text-2xl font-semibold">
            {queueMetrics.running} / {queueMetrics.concurrency}
          </div>
          <div className="mt-2 text-xs text-[#5C5A54]">
            SSE Seq #{sseStats.currentSeq} · 缓冲 {sseStats.bufferedEvents} 条断线重放
          </div>
        </div>
      </section>

      <section className="rounded-2xl border border-[#E5E2D9] bg-white p-6">
        <h2 className="text-sm font-semibold text-[#141413]">已激活的 12 个核心业务集合</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          {migrations.collections.map((col) => (
            <span
              key={col}
              className="rounded-lg border border-[#E5E2D9] bg-[#FAF9F5] px-2.5 py-1 font-mono text-xs text-[#141413]"
            >
              {col}
            </span>
          ))}
        </div>
      </section>
    </div>
  );
}
