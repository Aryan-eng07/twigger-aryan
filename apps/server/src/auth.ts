import crypto from "node:crypto";
import { apiTokens, users, eq, and, isNull, type TwiggyDb, type UserRow } from "@twiggy/db";
import { DomainError } from "@twiggy/contracts";

const TOKEN_PEPPER = process.env.TOKEN_PEPPER ?? "dev-local-pepper-change-in-production";

export function hashOpaqueToken(rawToken: string): string {
  return crypto.createHash("sha256").update(`${TOKEN_PEPPER}:${rawToken}`).digest("hex");
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string | null): boolean {
  if (!stored) return false;
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const salt = parts[1]!;
  const expectedHex = parts[2]!;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function generateOpaqueToken(prefix = "twg"): string {
  return `${prefix}_${crypto.randomBytes(24).toString("base64url")}`;
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

export async function issueApiToken(
  db: TwiggyDb,
  userId: string,
  label = "session",
  ttlHours = 24 * 7
): Promise<{ token: string; expiresAt: Date }> {
  const token = generateOpaqueToken("twg");
  const tokenHash = hashOpaqueToken(token);
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);

  await db.insert(apiTokens).values({
    id: generateId("tok"),
    userId,
    tokenHash,
    label,
    expiresAt,
  });

  return { token, expiresAt };
}

export async function revokeApiToken(db: TwiggyDb, rawToken: string): Promise<void> {
  const tokenHash = hashOpaqueToken(rawToken);
  await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiTokens.tokenHash, tokenHash), isNull(apiTokens.revokedAt)));
}

export function extractBearerToken(authHeader?: string): string | null {
  if (!authHeader) return null;
  const match = authHeader.trim().match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() ?? null;
}

export async function authenticateBearer(
  db: TwiggyDb,
  authHeader?: string
): Promise<UserRow> {
  const rawToken = extractBearerToken(authHeader);
  if (!rawToken) {
    throw new DomainError("UNAUTHORIZED", "Missing or malformed Authorization Bearer token.", 401);
  }
  const tokenHash = hashOpaqueToken(rawToken);

  const rows = await db
    .select({
      user: users,
      token: apiTokens,
    })
    .from(apiTokens)
    .innerJoin(users, eq(apiTokens.userId, users.id))
    .where(eq(apiTokens.tokenHash, tokenHash))
    .limit(1);

  const row = rows[0];
  if (!row || row.token.revokedAt) {
    throw new DomainError("UNAUTHORIZED", "Invalid or revoked Bearer token.", 401);
  }
  if (row.token.expiresAt.getTime() <= Date.now()) {
    throw new DomainError("UNAUTHORIZED", "Bearer token has expired.", 401);
  }
  return row.user;
}
