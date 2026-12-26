import crypto from "node:crypto";
import path from "node:path";
import { SignJWT, jwtVerify } from "jose";
import {
  AuthStoreSchema,
  BoothTokenRecordSchema,
  SessionUserSchema,
  type AuthStore,
  type BoothTokenRecord,
  type SessionUser,
} from "@fta/shared";
import { AsyncKeyLock, atomicWriteJson, readJsonFile } from "../storage/fs-utils.js";

export const SESSION_COOKIE_NAME = "fta_session";

export interface AuthServiceOptions {
  jwtSecret?: string;
  adminUsername?: string;
  adminPassword?: string;
}

export class AuthService {
  private readonly authPath: string;
  private readonly lock = new AsyncKeyLock();
  private readonly jwtSecretBytes: Uint8Array;
  private readonly defaultUsername: string;
  private readonly defaultPassword: string;

  constructor(dataDir: string, options: AuthServiceOptions = {}) {
    this.authPath = path.join(dataDir, "config", "auth.json");
    const secret =
      options.jwtSecret ??
      process.env.FTA_JWT_SECRET ??
      "dev-only-change-me-jwt-signing-secret-0001";
    this.jwtSecretBytes = new TextEncoder().encode(secret);
    this.defaultUsername = options.adminUsername ?? process.env.FTA_ADMIN_USERNAME ?? "admin";
    this.defaultPassword = options.adminPassword ?? process.env.FTA_ADMIN_PASSWORD ?? "changeme123";
  }

  private hashPassword(password: string, saltHex: string): string {
    return crypto.scryptSync(password, Buffer.from(saltHex, "hex"), 64).toString("hex");
  }

  async ensureBootstrapped(): Promise<AuthStore> {
    return this.lock.run("auth", async () => {
      const existing = await readJsonFile(this.authPath, AuthStoreSchema);
      if (existing) {
        if (
          process.env.FTA_SYNC_ADMIN_PASSWORD === "true" &&
          this.defaultPassword &&
          this.defaultPassword.length >= 8
        ) {
          const computed = Buffer.from(
            this.hashPassword(this.defaultPassword, existing.passwordSalt),
            "hex",
          );
          const expected = Buffer.from(existing.passwordHash, "hex");
          const sameUser = existing.adminUsername === this.defaultUsername;
          const samePass =
            computed.length === expected.length && crypto.timingSafeEqual(computed, expected);
          if (!sameUser || !samePass) {
            const saltHex = crypto.randomBytes(16).toString("hex");
            const hashHex = this.hashPassword(this.defaultPassword, saltHex);
            const updated = AuthStoreSchema.parse({
              ...existing,
              adminUsername: this.defaultUsername,
              passwordHash: hashHex,
              passwordSalt: saltHex,
              updatedAt: new Date().toISOString(),
            });
            await atomicWriteJson(this.authPath, updated);
            return updated;
          }
        }
        return existing;
      }

      const saltHex = crypto.randomBytes(16).toString("hex");
      const hashHex = this.hashPassword(this.defaultPassword, saltHex);
      const store = AuthStoreSchema.parse({
        adminUsername: this.defaultUsername,
        passwordHash: hashHex,
        passwordSalt: saltHex,
        boothTokens: [],
        updatedAt: new Date().toISOString(),
      });
      await atomicWriteJson(this.authPath, store);
      return store;
    });
  }

  async verifyLogin(username: string, password: string): Promise<{ token: string; user: SessionUser } | null> {
    const store = await this.ensureBootstrapped();
    if (username !== store.adminUsername) return null;

    const computed = Buffer.from(this.hashPassword(password, store.passwordSalt), "hex");
    const expected = Buffer.from(store.passwordHash, "hex");
    if (computed.length !== expected.length || !crypto.timingSafeEqual(computed, expected)) {
      return null;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const expSec = nowSec + 7 * 24 * 60 * 60; // 7 days

    const token = await new SignJWT({ sub: store.adminUsername, role: "admin", kind: "session" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(nowSec)
      .setExpirationTime(expSec)
      .sign(this.jwtSecretBytes);

    const user = SessionUserSchema.parse({
      username: store.adminUsername,
      role: "admin",
      issuedAt: new Date(nowSec * 1000).toISOString(),
      expiresAt: new Date(expSec * 1000).toISOString(),
    });

    return { token, user };
  }

  async verifySessionToken(token: string): Promise<SessionUser | null> {
    try {
      const { payload } = await jwtVerify(token, this.jwtSecretBytes);
      if (payload.kind !== "session" || typeof payload.sub !== "string") return null;
      return SessionUserSchema.parse({
        username: payload.sub,
        role: payload.role === "operator" ? "operator" : "admin",
        issuedAt: new Date((payload.iat ?? 0) * 1000).toISOString(),
        expiresAt: new Date((payload.exp ?? 0) * 1000).toISOString(),
      });
    } catch {
      return null;
    }
  }

  /**
   * Issues a short-lived signed Booth QR H5 token for WeChat scan (PDF #1 Sec 2.4 & 5.3).
   * Can be revoked immediately per expo session via revokeBoothToken(jti).
   */
  async issueBoothToken(params: {
    expoName: string;
    ttlHours?: number;
    operatorLabel?: string;
  }): Promise<{ token: string; record: BoothTokenRecord }> {
    const ttlHours = Math.min(168, Math.max(1, params.ttlHours ?? 24));
    const jti = `booth_${crypto.randomBytes(8).toString("hex")}`;
    const nowSec = Math.floor(Date.now() / 1000);
    const expSec = nowSec + ttlHours * 3600;
    const operatorLabel = params.operatorLabel ?? "Booth Operator";

    const token = await new SignJWT({
      jti,
      kind: "booth_qr",
      expoName: params.expoName,
      operatorLabel,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setJti(jti)
      .setIssuedAt(nowSec)
      .setExpirationTime(expSec)
      .sign(this.jwtSecretBytes);

    const record = BoothTokenRecordSchema.parse({
      jti,
      expoName: params.expoName,
      operatorLabel,
      revoked: false,
      createdAt: new Date(nowSec * 1000).toISOString(),
      expiresAt: new Date(expSec * 1000).toISOString(),
    });

    await this.lock.run("auth", async () => {
      const store = await this.ensureBootstrappedUnsafe();
      store.boothTokens.push(record);
      store.updatedAt = new Date().toISOString();
      await atomicWriteJson(this.authPath, store);
    });

    return { token, record };
  }

  async verifyBoothToken(token: string): Promise<BoothTokenRecord | null> {
    try {
      const { payload } = await jwtVerify(token, this.jwtSecretBytes);
      if (payload.kind !== "booth_qr" || typeof payload.jti !== "string") return null;
      const store = await this.ensureBootstrapped();
      const record = store.boothTokens.find((t) => t.jti === payload.jti);
      if (!record || record.revoked) return null;
      if (Date.parse(record.expiresAt) <= Date.now()) return null;
      return record;
    } catch {
      return null;
    }
  }

  async revokeBoothToken(jti: string): Promise<boolean> {
    return this.lock.run("auth", async () => {
      const store = await this.ensureBootstrappedUnsafe();
      const record = store.boothTokens.find((t) => t.jti === jti);
      if (!record) return false;
      record.revoked = true;
      record.revokedAt = new Date().toISOString();
      store.updatedAt = new Date().toISOString();
      await atomicWriteJson(this.authPath, store);
      return true;
    });
  }

  async listBoothTokens(): Promise<BoothTokenRecord[]> {
    const store = await this.ensureBootstrapped();
    return [...store.boothTokens].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private async ensureBootstrappedUnsafe(): Promise<AuthStore> {
    const existing = await readJsonFile(this.authPath, AuthStoreSchema);
    if (existing) return existing;
    const saltHex = crypto.randomBytes(16).toString("hex");
    const hashHex = this.hashPassword(this.defaultPassword, saltHex);
    const store = AuthStoreSchema.parse({
      adminUsername: this.defaultUsername,
      passwordHash: hashHex,
      passwordSalt: saltHex,
      boothTokens: [],
      updatedAt: new Date().toISOString(),
    });
    await atomicWriteJson(this.authPath, store);
    return store;
  }
}
