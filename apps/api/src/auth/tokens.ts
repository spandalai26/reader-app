import { createHash, randomBytes } from "node:crypto";

export const SESSION_COOKIE_NAME = "reader_session";

export function generatePersonalAccessToken(): string {
  return `rdr_${randomBytes(32).toString("base64url")}`;
}

export function hashToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function parseCookieHeader(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) {
    return null;
  }

  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    if (key === name) {
      const value = trimmed.slice(eqIndex + 1).trim();
      return value.length > 0 ? decodeURIComponent(value) : null;
    }
  }

  return null;
}
