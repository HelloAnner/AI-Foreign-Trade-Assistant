"use client";

import React, { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";
import { useAuth } from "@/contexts/auth-context";
import { useDemoMask } from "@/contexts/demo-mask-context";
import { EyeOff } from "lucide-react";

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { authenticated, loading } = useAuth();
  const { masked, setMasked } = useDemoMask();

  const isLoginRoute = pathname === "/login";

  useEffect(() => {
    if (!loading && !authenticated && !isLoginRoute) {
      router.replace("/login");
    }
  }, [loading, authenticated, isLoginRoute, router]);

  if (isLoginRoute) {
    return <>{children}</>;
  }

  return (
    <div className="min-h-screen bg-[var(--canvas-bg)] text-[var(--ink-primary)]">
      <Sidebar />
      <div className="pl-[var(--sidebar-width)] flex min-h-screen flex-col">
        <Topbar />
        {masked && (
          <div className="flex items-center justify-center gap-2.5 border-b border-[var(--amber-border)] bg-[var(--amber-tint)] px-4 py-1 text-[11.5px] font-medium text-[var(--amber-600)]">
            <EyeOff className="h-3.5 w-3.5 shrink-0" />
            <span>
              录屏隐私脱敏模式已开启 — 全站真实测试邮箱、WhatsApp、API Key、Webhook 与展位令牌均已自动打码（⌘⇧M）
            </span>
            <button
              type="button"
              onClick={() => setMasked(false)}
              className="rounded border border-[var(--amber-500)]/40 bg-white/80 px-1.5 py-0.2 text-[10.5px] font-semibold text-[var(--amber-600)] hover:bg-white cursor-pointer"
            >
              关闭脱敏
            </button>
          </div>
        )}
        <main className="mx-auto w-full max-w-[var(--content-max-width)] flex-1 px-6 py-5">
          <div key={pathname} className="animate-route-enter">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
