import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { AuthService, FtaRuntime, SESSION_COOKIE_NAME } from "@fta/core";
import { middleware } from "../src/middleware";
import { GET as getHealth } from "../src/app/api/health/route";

describe("D6.1 Production Hardening — Auth Middleware, Security Headers, Health Telemetry & Password Sync", () => {
  const prevEnv: Record<string, string | undefined> = {};
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-d61-hardening-"));
    for (const key of [
      "FTA_DATA_DIR",
      "FTA_REQUIRE_AUTH",
      "FTA_REQUIRE_BOOTH_AUTH",
      "FTA_JWT_SECRET",
      "FTA_MASTER_KEY",
      "FTA_ADMIN_USERNAME",
      "FTA_ADMIN_PASSWORD",
      "FTA_SYNC_ADMIN_PASSWORD",
    ]) {
      prevEnv[key] = process.env[key];
    }
    process.env.FTA_DATA_DIR = tmpDir;
    process.env.FTA_JWT_SECRET = "prod-test-jwt-signing-secret-64-chars-long-0123456789abcdef";
    process.env.FTA_MASTER_KEY = "prod-test-master-aes256gcm-key-64-chars-long-0123456789abcdef";
    process.env.FTA_ADMIN_USERNAME = "admin";
    process.env.FTA_ADMIN_PASSWORD = "StrongProdPassword!2026";
    process.env.FTA_REQUIRE_AUTH = "true";
    process.env.FTA_REQUIRE_BOOTH_AUTH = "true";
    delete (globalThis as { __ftaRuntime?: unknown }).__ftaRuntime;
  });

  afterEach(async () => {
    delete (globalThis as { __ftaRuntime?: unknown }).__ftaRuntime;
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("blocks unauthenticated API requests with 401, redirects browser pages to /login, and attaches security headers", async () => {
    const apiRes = await middleware(new NextRequest("https://trade.example.com/api/companies"));
    expect(apiRes.status).toBe(401);
    expect(apiRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(apiRes.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
    expect(apiRes.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");

    const pageRes = await middleware(new NextRequest("https://trade.example.com/radar?filter=high"));
    expect(pageRes.status).toBe(307);
    expect(pageRes.headers.get("location")).toContain("/login?next=%2Fradar%3Ffilter%3Dhigh");

    const healthRes = await middleware(new NextRequest("https://trade.example.com/api/health"));
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("X-Content-Type-Options")).toBe("nosniff");

    const trialRes = await middleware(new NextRequest("https://trade.example.com/trial.html"));
    expect(trialRes.status).toBe(200);

    const pdfDownloadRes = await middleware(
      new NextRequest("https://trade.example.com/downloads/waimao-ai-checklist-cta.pdf"),
    );
    expect(pdfDownloadRes.status).toBe(200);
  });

  it("allows authenticated HttpOnly JWT session cookie and scoped booth_qr token on proposal PDFs", async () => {
    const auth = new AuthService(tmpDir, {
      jwtSecret: process.env.FTA_JWT_SECRET,
      adminUsername: process.env.FTA_ADMIN_USERNAME,
      adminPassword: process.env.FTA_ADMIN_PASSWORD,
    });
    const login = await auth.verifyLogin("admin", "StrongProdPassword!2026");
    expect(login).not.toBeNull();

    const authedApiReq = new NextRequest("https://trade.example.com/api/companies", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${login!.token}` },
    });
    const authedRes = await middleware(authedApiReq);
    expect(authedRes.status).toBe(200);

    // Booth QR token cannot access general admin APIs, only proposal PDFs
    const booth = await auth.issueBoothToken({ expoName: "Hannover Messe 2026", ttlHours: 12 });
    const boothBlocked = await middleware(
      new NextRequest("https://trade.example.com/api/companies", {
        headers: { authorization: `Bearer ${booth.token}` },
      }),
    );
    expect(boothBlocked.status).toBe(401);

    const boothProposalOk = await middleware(
      new NextRequest(
        `https://trade.example.com/api/expo/proposals/schubert-salzer.com/proposal.pdf?boothToken=${encodeURIComponent(booth.token)}`,
      ),
    );
    expect(boothProposalOk.status).toBe(200);
  });

  it("syncs admin password when FTA_SYNC_ADMIN_PASSWORD=true and reports hardened security/memory metrics in /api/health", async () => {
    const runtime1 = new FtaRuntime({
      dataDir: tmpDir,
      masterKey: process.env.FTA_MASTER_KEY,
      jwtSecret: process.env.FTA_JWT_SECRET,
      adminUsername: "admin",
      adminPassword: "OldPassword!123",
    });
    await runtime1.ensureInitialized();
    await runtime1.vault.setSecret("hub.deepseek", "sk-real-secret-value-1234567890");
    expect(await runtime1.auth.verifyLogin("admin", "OldPassword!123")).not.toBeNull();

    // Rotate password on restart with FTA_SYNC_ADMIN_PASSWORD=true
    process.env.FTA_SYNC_ADMIN_PASSWORD = "true";
    process.env.FTA_ADMIN_PASSWORD = "RotatedStrongPassword!2026";
    const runtime2 = new FtaRuntime({
      dataDir: tmpDir,
      masterKey: process.env.FTA_MASTER_KEY,
      jwtSecret: process.env.FTA_JWT_SECRET,
      adminUsername: "admin",
      adminPassword: process.env.FTA_ADMIN_PASSWORD,
    });
    await runtime2.ensureInitialized();
    expect(await runtime2.auth.verifyLogin("admin", "OldPassword!123")).toBeNull();
    expect(await runtime2.auth.verifyLogin("admin", "RotatedStrongPassword!2026")).not.toBeNull();

    // Verify encrypted vault file contains zero plaintext secret
    const rawVault = await fs.readFile(path.join(tmpDir, "config", "secrets.enc.json"), "utf8");
    expect(rawVault).not.toContain("sk-real-secret-value-1234567890");
    expect(rawVault).toContain("aes-256-gcm");

    // Verify /api/health telemetry
    const healthRes = await getHealth();
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      process: { rssMb: number; playwrightProcesses: number; memoryBudgetMb: number };
      security: {
        authRequired: boolean;
        boothAuthRequired: boolean;
        masterKeyHardened: boolean;
        jwtSecretHardened: boolean;
        vaultEncrypted: boolean;
        vaultAlgorithm: string;
      };
      storage: { dataDir?: string };
    };
    expect(health.ok).toBe(true);
    expect(health.process.playwrightProcesses).toBe(0);
    expect(health.process.rssMb).toBeGreaterThan(0);
    expect(health.security.authRequired).toBe(true);
    expect(health.security.boothAuthRequired).toBe(true);
    expect(health.security.masterKeyHardened).toBe(true);
    expect(health.security.jwtSecretHardened).toBe(true);
    expect(health.security.vaultEncrypted).toBe(true);
    expect(health.security.vaultAlgorithm).toBe("aes-256-gcm");
    // Should not expose host dataDir path when auth is enforced
    expect(health.storage.dataDir).toBeUndefined();
  });
});
