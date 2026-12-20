import { type AuthMode, AuthModeSchema } from "@reader/core";
import { Pool } from "pg";

export const DEFAULT_DATABASE_URL =
  "postgresql://reader:reader_dev_password@localhost:5433/reader_dev";

export const LOCAL_OWNER_ID = "00000000-0000-0000-0000-000000000001";

export function createPool(connectionString?: string): Pool {
  return new Pool({
    connectionString: connectionString ?? process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
  });
}

export function parseAuthMode(raw?: string): AuthMode {
  const value = raw ?? process.env.AUTH_MODE ?? "local";
  const parsed = AuthModeSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Invalid AUTH_MODE "${value}". Expected "local" or "multi_user".`);
  }
  return parsed.data;
}
