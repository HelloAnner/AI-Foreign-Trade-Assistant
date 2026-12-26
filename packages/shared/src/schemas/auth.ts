import { z } from "zod";

export const LoginRequestSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const SessionUserSchema = z.object({
  username: z.string(),
  role: z.enum(["admin", "operator"]),
  issuedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});
export type SessionUser = z.infer<typeof SessionUserSchema>;

export const CreateBoothTokenRequestSchema = z.object({
  expoName: z.string().min(1),
  ttlHours: z.number().int().min(1).max(168).default(24),
  operatorLabel: z.string().default("Booth Operator"),
});
export type CreateBoothTokenRequest = z.infer<typeof CreateBoothTokenRequestSchema>;

export const BoothTokenRecordSchema = z.object({
  jti: z.string().min(1),
  expoName: z.string().min(1),
  operatorLabel: z.string(),
  revoked: z.boolean().default(false),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  revokedAt: z.string().datetime().optional(),
});
export type BoothTokenRecord = z.infer<typeof BoothTokenRecordSchema>;

export const AuthStoreSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  adminUsername: z.string().min(1),
  passwordHash: z.string().min(1),
  passwordSalt: z.string().min(1),
  boothTokens: z.array(BoothTokenRecordSchema).default([]),
  updatedAt: z.string().datetime(),
});
export type AuthStore = z.infer<typeof AuthStoreSchema>;
