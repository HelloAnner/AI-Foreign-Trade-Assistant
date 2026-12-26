import { NextRequest, NextResponse } from "next/server";

const SESSION_COOKIE_NAME = "fta_session";
const DEV_JWT_FALLBACK = "dev-only-change-me-jwt-signing-secret-0001";

function applySecurityHeaders(res: NextResponse): NextResponse {
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "SAMEORIGIN");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()");
  return res;
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(input.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Pure WebCrypto HS256 JWT verification (Edge-native, zero Node API warnings).
 * Matches tokens signed by @fta/core AuthService via jose SignJWT (alg: HS256).
 */
async function verifyJwtKind(
  token: string | undefined,
  allowedKinds: Array<"session" | "booth_qr">,
): Promise<boolean> {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;

  try {
    const [headerB64, payloadB64, sigB64] = parts;
    if (!headerB64 || !payloadB64 || !sigB64) return false;
    const headerJson = JSON.parse(new TextDecoder().decode(base64UrlToBytes(headerB64))) as {
      alg?: string;
    };
    if (headerJson.alg !== "HS256") return false;

    const secret = process.env.FTA_JWT_SECRET || DEV_JWT_FALLBACK;
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );

    const data = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const sigBytes = base64UrlToBytes(sigB64);
    const validSig = await crypto.subtle.verify(
      "HMAC",
      key,
      sigBytes.buffer.slice(sigBytes.byteOffset, sigBytes.byteOffset + sigBytes.byteLength) as ArrayBuffer,
      data,
    );
    if (!validSig) return false;

    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payloadB64))) as {
      kind?: string;
      sub?: string;
      jti?: string;
      exp?: number;
    };

    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp === "number" && payload.exp <= nowSec) return false;

    const kind = payload.kind;
    if (typeof kind !== "string" || !allowedKinds.includes(kind as "session" | "booth_qr")) {
      return false;
    }
    if (kind === "session" && typeof payload.sub !== "string") return false;
    if (kind === "booth_qr" && typeof payload.jti !== "string") return false;
    return true;
  } catch {
    return false;
  }
}

function extractBearerToken(req: NextRequest): string | undefined {
  const auth = req.headers.get("authorization") ?? "";
  if (auth.startsWith("Bearer ")) {
    const token = auth.slice(7).trim();
    return token || undefined;
  }
  return undefined;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (
    pathname.startsWith("/_next/") ||
    pathname === "/favicon.ico" ||
    pathname === "/robots.txt"
  ) {
    return applySecurityHeaders(NextResponse.next());
  }

  const requireAuth = process.env.FTA_REQUIRE_AUTH === "true";
  if (!requireAuth) {
    return applySecurityHeaders(NextResponse.next());
  }

  // Public health, authentication & launch trial landing endpoints
  if (
    pathname === "/login" ||
    pathname === "/trial.html" ||
    pathname.startsWith("/downloads/") ||
    pathname === "/api/health" ||
    pathname === "/api/auth/login" ||
    pathname === "/api/auth/logout" ||
    pathname === "/api/auth/me"
  ) {
    return applySecurityHeaders(NextResponse.next());
  }

  // Booth live scan validates its own scoped booth_qr JWT or admin session in route handler
  if (pathname === "/api/expo/booth/scan") {
    return applySecurityHeaders(NextResponse.next());
  }

  const cookieToken = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  const bearerToken = extractBearerToken(req);

  // Proposal PDF downloads accept either admin session or scoped booth_qr JWT
  if (pathname.startsWith("/api/expo/proposals/")) {
    const queryBoothToken = req.nextUrl.searchParams.get("boothToken") ?? undefined;
    const ok =
      (await verifyJwtKind(cookieToken, ["session"])) ||
      (await verifyJwtKind(bearerToken, ["session", "booth_qr"])) ||
      (await verifyJwtKind(queryBoothToken, ["booth_qr"]));
    if (ok) {
      return applySecurityHeaders(NextResponse.next());
    }
    return applySecurityHeaders(
      NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 }),
    );
  }

  const validSession =
    (await verifyJwtKind(cookieToken, ["session"])) ||
    (await verifyJwtKind(bearerToken, ["session"]));

  if (validSession) {
    return applySecurityHeaders(NextResponse.next());
  }

  if (pathname.startsWith("/api/")) {
    return applySecurityHeaders(
      NextResponse.json(
        { ok: false, error: "Authentication required. Please sign in at /login." },
        { status: 401 },
      ),
    );
  }

  const loginUrl = req.nextUrl.clone();
  const requested = `${pathname}${req.nextUrl.search}`;
  loginUrl.pathname = "/login";
  loginUrl.search = "";
  if (requested && requested !== "/") {
    loginUrl.searchParams.set("next", requested);
  }
  return applySecurityHeaders(NextResponse.redirect(loginUrl));
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
