import type { FilterMatchField, FilterRuleType } from "@reader/core";

export interface EvaluableFilterRule {
  id: string;
  source_id: string | null;
  rule_type: FilterRuleType;
  match_field: FilterMatchField | string;
  pattern: string;
  is_regex: boolean;
}

export interface FilterableEntryInput {
  title: string;
  summary: string | null;
  contentText: string | null;
  canonicalUrl: string | null;
  author: string | null;
}

export interface FilterEvaluationResult {
  blocked: boolean;
  matchedAllowRules: string[];
  matchedBlockRules: string[];
}

const MAX_PATTERN_LENGTH = 300;

/**
 * Guards against malformed regexes or obvious catastrophic backtracking patterns
 * (e.g. nested quantifiers like `(a+)+` or `(.*)*`).
 */
export function validateFilterPattern(
  pattern: string,
  isRegex: boolean,
): { valid: true } | { valid: false; reason: string } {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return { valid: false, reason: "Filter pattern must not be empty." };
  }
  if (trimmed.length > MAX_PATTERN_LENGTH) {
    return { valid: false, reason: `Filter pattern exceeds ${MAX_PATTERN_LENGTH} characters.` };
  }
  if (!isRegex) {
    return { valid: true };
  }

  // Reject nested quantifiers such as (a+)+, (a*)*, ([a-z]+){2,}
  if (/\([^)]*[+*][^)]*\)\s*[+*{]/.test(trimmed)) {
    return {
      valid: false,
      reason: "Regex contains nested quantifiers that could cause slow backtracking.",
    };
  }

  try {
    // Validate compilation with case-insensitive unicode-safe flags
    new RegExp(trimmed, "i");
    return { valid: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid regular expression";
    return { valid: false, reason: `Invalid regex pattern: ${msg}` };
  }
}

function getFieldHaystack(entry: FilterableEntryInput, matchField: string): string {
  switch (matchField) {
    case "title":
      return entry.title;
    case "summary":
      return entry.summary ?? "";
    case "content":
      return entry.contentText ?? "";
    case "url":
      return entry.canonicalUrl ?? "";
    case "author":
      return entry.author ?? "";
    case "any":
      return [
        entry.title,
        entry.summary ?? "",
        entry.contentText ?? "",
        entry.canonicalUrl ?? "",
        entry.author ?? "",
      ].join("\n");
    default:
      // Default: title_and_summary
      return `${entry.title}\n${entry.summary ?? ""}`;
  }
}

function matchesRule(entry: FilterableEntryInput, rule: EvaluableFilterRule): boolean {
  const haystack = getFieldHaystack(entry, rule.match_field);
  if (!haystack) {
    return false;
  }

  const pattern = rule.pattern.trim();
  if (!pattern) {
    return false;
  }

  if (rule.is_regex) {
    const check = validateFilterPattern(pattern, true);
    if (!check.valid) {
      return false;
    }
    try {
      const regex = new RegExp(pattern, "i");
      return regex.test(haystack);
    } catch {
      return false;
    }
  }

  return haystack.toLowerCase().includes(pattern.toLowerCase());
}

/**
 * Evaluates active allowlist & blocklist rules against an incoming entry.
 *
 * Semantics:
 * - Matching any `allow` rule exempts the entry from `block` rules and records
 *   the matched allow patterns in `matchedAllowRules` (for UI highlighting).
 * - Otherwise, matching any `block` rule filters the entry out (`blocked = true`).
 * - A strict per-source allowlist can be expressed by combining a block rule (`.*` regex)
 *   with one or more `allow` rules.
 */
export function evaluateFilterRules(
  entry: FilterableEntryInput,
  rules: readonly EvaluableFilterRule[],
): FilterEvaluationResult {
  const matchedAllowRules: string[] = [];
  const matchedBlockRules: string[] = [];

  for (const rule of rules) {
    if (!matchesRule(entry, rule)) {
      continue;
    }
    if (rule.rule_type === "allow") {
      matchedAllowRules.push(rule.pattern);
    } else if (rule.rule_type === "block") {
      matchedBlockRules.push(rule.pattern);
    }
  }

  const blocked = matchedBlockRules.length > 0 && matchedAllowRules.length === 0;
  return {
    blocked,
    matchedAllowRules: Array.from(new Set(matchedAllowRules)),
    matchedBlockRules: Array.from(new Set(matchedBlockRules)),
  };
}
