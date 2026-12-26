import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "外贸获客 Agent 作战台 · AI Foreign Trade Assistant",
  description: "Pure TypeScript + Pi Agent + Local File Workspace DB",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen bg-[#FAF9F5] text-[#141413]">
        <header className="border-b border-[#E5E2D9] bg-[#FAF9F5]/90 backdrop-blur">
          <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3.5">
            <div className="flex items-center gap-3">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#D97757] text-xs font-semibold text-white">
                Pi
              </span>
              <div>
                <div className="text-sm font-semibold tracking-tight">外贸获客 Agent 作战台</div>
                <div className="text-[11px] text-[#5C5A54]">
                  Pure TS · Pi Agent Core · data/ File DB
                </div>
              </div>
            </div>
            <nav className="flex items-center gap-5 text-sm text-[#5C5A54]">
              <Link href="/" className="hover:text-[#141413]">
                基座状态
              </Link>
              <Link href="/settings/providers" className="hover:text-[#141413]">
                10 · 模型与接口配置
              </Link>
              <a
                href="/api/openapi"
                target="_blank"
                rel="noreferrer"
                className="rounded-md border border-[#E5E2D9] bg-white px-2.5 py-1 text-xs font-medium text-[#141413] hover:bg-[#F2F0E8]"
              >
                OpenAPI 3.1
              </a>
            </nav>
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-6 py-8">{children}</main>
      </body>
    </html>
  );
}
