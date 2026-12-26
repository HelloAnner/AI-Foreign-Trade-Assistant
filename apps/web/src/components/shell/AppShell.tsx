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
  const { authenticated } = useAuth();
  const { masked } = useDemoMask();

  const isLoginRoute = pathname === "/login";

  useEffect(() => {
    if (!authenticated && !isLoginRoute) {
      router.replace("/login");
    }
  }, [authenticated, isLoginRoute, router]);

  if (isLoginRoute) {
    return <>{children}</>;
  }

  return (
    <div className="min-h-screen bg-[var(--canvas-bg)] text-[var(--ink-primary)]">
      <Sidebar />
      <div className="pl-[var(--sidebar-width)] flex min-h-screen flex-col">
        <Topbar />
        {masked && (
          <div className="flex items-center justify-center gap-2 border-b border-[var(--amber-border)] bg-[var(--amber-tint)] px-4 py-1 text-[11.5px] font-medium text-[var(--amber-600)]">
            <EyeOff className="h-3.5 w-3.5" />
            <span>
              录屏隐私脱敏模式已开启 — 全站测试邮箱、WhatsApp 号码、API Key 与发件授权码均已自动遮罩（按 ⌘⇧M 恢复）
            </span>
          </div>
        )}
        <main className="mx-auto w-full max-w-[var(--content-max-width)] flex-1 px-6 py-5">
          {children}
        </main>
      </div>
    </div>
  );
}
