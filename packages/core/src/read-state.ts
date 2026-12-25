import type { BadgeMode, EntryMetadata } from "./schemas.ts";

export interface TwoStageReadState {
  unseen: boolean;
  unread: boolean;
}

export interface StateTransitionResult {
  next: TwoStageReadState;
  changed: boolean;
}

/**
 * Newly ingested items always start unseen=true and unread=true (FR-104).
 */
export function createInitialReadState(): TwoStageReadState {
  return { unseen: true, unread: true };
}

/**
 * Viewport scroll-past transitions unseen -> false ONLY.
 * Never alters unread status (FR-104).
 */
export function applyScrollPast(current: TwoStageReadState): StateTransitionResult {
  if (!current.unseen) {
    return { next: current, changed: false };
  }
  return {
    next: { unseen: false, unread: current.unread },
    changed: true,
  };
}

/**
 * Explicit user interaction (preview open or external browser handoff)
 * transitions unread -> false and unseen -> false (FR-104).
 */
export function applyExplicitRead(current: TwoStageReadState): StateTransitionResult {
  if (!current.unseen && !current.unread) {
    return { next: current, changed: false };
  }
  return {
    next: { unseen: false, unread: false },
    changed: true,
  };
}

/**
 * Pressing M or clicking the read/unread toggle flips unread.
 * Marking read clears unseen; marking unread keeps unseen=false so already-seen
 * items do not re-trigger unseen badges.
 */
export function applyToggleRead(current: TwoStageReadState): StateTransitionResult {
  if (current.unread) {
    return { next: { unseen: false, unread: false }, changed: true };
  }
  return { next: { unseen: false, unread: true }, changed: true };
}

/**
 * Strict reverse-chronological sort (published_at DESC, id DESC) per FR-CORE-01.
 */
export function sortEntriesChronologically<T extends Pick<EntryMetadata, "id" | "published_at">>(
  entries: readonly T[],
): T[] {
  return [...entries].sort((a, b) => {
    const diff = Date.parse(b.published_at) - Date.parse(a.published_at);
    if (diff !== 0) {
      return diff;
    }
    return b.id.localeCompare(a.id);
  });
}

export interface ComputedBadgeSummary {
  badge_mode: BadgeMode;
  active_count: number;
  unseen_total: number;
  unread_total: number;
  by_source: Record<string, { unseen_count: number; unread_count: number }>;
}

/**
 * Computes unseen/unread totals from entries and selects the active badge count
 * defaulting to unseen_total unless badge_mode is explicitly set to "unread".
 */
export function computeBadgeSummary(
  entries: readonly Pick<EntryMetadata, "source_id" | "unseen" | "unread">[],
  badgeMode: BadgeMode = "unseen",
): ComputedBadgeSummary {
  let unseenTotal = 0;
  let unreadTotal = 0;
  const bySource: Record<string, { unseen_count: number; unread_count: number }> = {};

  for (const entry of entries) {
    if (entry.unseen) {
      unseenTotal += 1;
    }
    if (entry.unread) {
      unreadTotal += 1;
    }
    const bucket = bySource[entry.source_id] ?? { unseen_count: 0, unread_count: 0 };
    if (entry.unseen) {
      bucket.unseen_count += 1;
    }
    if (entry.unread) {
      bucket.unread_count += 1;
    }
    bySource[entry.source_id] = bucket;
  }

  return {
    badge_mode: badgeMode,
    active_count: badgeMode === "unread" ? unreadTotal : unseenTotal,
    unseen_total: unseenTotal,
    unread_total: unreadTotal,
    by_source: bySource,
  };
}
