import type { Metadata } from "next";
import fs from "node:fs";
import path from "node:path";
import { Plus_Jakarta_Sans, JetBrains_Mono, Newsreader } from "next/font/google";
import "./globals.css";
import { DemoMaskProvider } from "@/contexts/demo-mask-context";
import { AuthProvider } from "@/contexts/auth-context";
import { WorkspaceProvider } from "@/contexts/workspace-context";
import { AppShell } from "@/components/shell/AppShell";

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-jakarta",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-jetbrains",
  display: "swap",
});

const newsreader = Newsreader({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-newsreader",
  display: "swap",
});

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "TradePilot · AI 外贸获客与大客户作战台",
  description:
    "纯 TypeScript + Pi Agent 六循环外贸获客作战系统：我方武器库、8 维 ICP 与采购决策人（DMU）挖掘、四层验活与 IMAP 回信熔断。",
};

function detectMountedBackend(): boolean {
  if (
    process.env.NEXT_PUBLIC_API_BASE ||
    process.env.FTA_BACKEND_MOUNTED === "true" ||
    process.env.NODE_ENV === "production"
  ) {
    return true;
  }
  try {
    const s0Route = path.join(process.cwd(), "src", "app", "api", "s0", "company", "route.ts");
    const providersRoute = path.join(process.cwd(), "src", "app", "api", "providers", "route.ts");
    return fs.existsSync(s0Route) || fs.existsSync(providersRoute);
  } catch {
    return false;
  }
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const backendMounted = detectMountedBackend();
  const authRequired = process.env.FTA_REQUIRE_AUTH === "true";

  return (
    <html
      lang="zh-CN"
      className={`${plusJakarta.variable} ${jetbrainsMono.variable} ${newsreader.variable}`}
    >
      <body>
        <DemoMaskProvider>
          <AuthProvider backendMounted={backendMounted} authRequired={authRequired}>
            <WorkspaceProvider backendMounted={backendMounted}>
              <AppShell>{children}</AppShell>
            </WorkspaceProvider>
          </AuthProvider>
        </DemoMaskProvider>
      </body>
    </html>
  );
}
