export interface SyncCursorState {
  cursor: number;
  hasMore: boolean;
}

export function nextSyncCursor(currentCursor: number, incomingMaxSeq: number): number {
  return incomingMaxSeq > currentCursor ? incomingMaxSeq : currentCursor;
}

export type { components, operations, paths, webhooks } from "./generated/openapi.ts";
export * from "./schemas.ts";
