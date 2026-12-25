import { z } from "zod";

export const AuthModeSchema = z.enum(["local", "multi_user"]);
export type AuthMode = z.infer<typeof AuthModeSchema>;

export const TokenScopeSchema = z.enum(["sync:rw", "ingest:write", "admin"]);
export type TokenScope = z.infer<typeof TokenScopeSchema>;

export const ErrorResponseSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

export const AuthSessionResponseSchema = z.object({
  user_id: z.string().uuid(),
  display_name: z.string().min(1),
  auth_mode: AuthModeSchema,
});
export type AuthSessionResponse = z.infer<typeof AuthSessionResponseSchema>;

export const CreateTokenRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
  scopes: z.array(TokenScopeSchema).min(1),
});
export type CreateTokenRequest = z.infer<typeof CreateTokenRequestSchema>;

export const CreateTokenResponseSchema = z.object({
  id: z.string().uuid(),
  token: z.string().min(1),
  scopes: z.array(TokenScopeSchema).min(1),
});
export type CreateTokenResponse = z.infer<typeof CreateTokenResponseSchema>;

export const MediaTypeSchema = z.enum(["article", "newsletter", "video", "podcast"]);
export type MediaType = z.infer<typeof MediaTypeSchema>;

export const BadgeModeSchema = z.enum(["unseen", "unread"]);
export type BadgeMode = z.infer<typeof BadgeModeSchema>;

export const ThemeModeSchema = z.enum(["light", "dark", "system"]);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const LayoutModeSchema = z.enum(["list", "card", "magazine"]);
export type LayoutMode = z.infer<typeof LayoutModeSchema>;

export const PollStrategySchema = z.enum(["feed", "synthetic_html"]);
export type PollStrategy = z.infer<typeof PollStrategySchema>;

export const NodeKindSchema = z.enum(["tag", "folder", "smart_view"]);
export type NodeKind = z.infer<typeof NodeKindSchema>;

export const NodeItemSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  slug: z.string().min(1),
  kind: NodeKindSchema,
  color: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
  parent_node_ids: z.array(z.string().uuid()).default([]),
  unseen_count: z.number().int().nonnegative().optional(),
  unread_count: z.number().int().nonnegative().optional(),
  source_count: z.number().int().nonnegative().optional(),
  entry_count: z.number().int().nonnegative().optional(),
  sync_seq: z.number().int().nonnegative(),
});
export type NodeItem = z.infer<typeof NodeItemSchema>;

export const CreateNodeRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  kind: NodeKindSchema.default("tag"),
  color: z.string().trim().max(32).nullable().optional(),
  icon: z.string().trim().max(32).nullable().optional(),
  parent_node_ids: z.array(z.string().uuid()).max(20).optional(),
});
export type CreateNodeRequest = z.infer<typeof CreateNodeRequestSchema>;

export const UpdateNodeRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    kind: NodeKindSchema.optional(),
    color: z.string().trim().max(32).nullable().optional(),
    icon: z.string().trim().max(32).nullable().optional(),
    parent_node_ids: z.array(z.string().uuid()).max(20).optional(),
  })
  .refine(
    (d) =>
      d.name !== undefined ||
      d.kind !== undefined ||
      d.color !== undefined ||
      d.icon !== undefined ||
      d.parent_node_ids !== undefined,
    { message: "At least one node field must be provided" },
  );
export type UpdateNodeRequest = z.infer<typeof UpdateNodeRequestSchema>;

export const AttachNodeRequestSchema = z.object({
  node_id: z.string().uuid(),
});
export type AttachNodeRequest = z.infer<typeof AttachNodeRequestSchema>;

export const FilterRuleTypeSchema = z.enum(["allow", "block"]);
export type FilterRuleType = z.infer<typeof FilterRuleTypeSchema>;

export const FilterMatchFieldSchema = z.enum([
  "title",
  "summary",
  "content",
  "url",
  "author",
  "title_and_summary",
  "any",
]);
export type FilterMatchField = z.infer<typeof FilterMatchFieldSchema>;

export const FilterRuleSchema = z.object({
  id: z.string().uuid(),
  source_id: z.string().uuid().nullable().optional(),
  rule_type: FilterRuleTypeSchema,
  match_field: FilterMatchFieldSchema,
  pattern: z.string().min(1),
  is_regex: z.boolean(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime().optional(),
  sync_seq: z.number().int().nonnegative(),
});
export type FilterRule = z.infer<typeof FilterRuleSchema>;

export const CreateFilterRuleRequestSchema = z.object({
  source_id: z.string().uuid().nullable().optional(),
  rule_type: FilterRuleTypeSchema,
  match_field: FilterMatchFieldSchema.default("title_and_summary"),
  pattern: z.string().trim().min(1).max(300),
  is_regex: z.boolean().default(false),
});
export type CreateFilterRuleRequest = z.infer<typeof CreateFilterRuleRequestSchema>;

export const UpdateFilterRuleRequestSchema = z
  .object({
    source_id: z.string().uuid().nullable().optional(),
    rule_type: FilterRuleTypeSchema.optional(),
    match_field: FilterMatchFieldSchema.optional(),
    pattern: z.string().trim().min(1).max(300).optional(),
    is_regex: z.boolean().optional(),
  })
  .refine(
    (d) =>
      d.source_id !== undefined ||
      d.rule_type !== undefined ||
      d.match_field !== undefined ||
      d.pattern !== undefined ||
      d.is_regex !== undefined,
    { message: "At least one filter rule field must be provided" },
  );
export type UpdateFilterRuleRequest = z.infer<typeof UpdateFilterRuleRequestSchema>;

export const AnnotationItemSchema = z.object({
  id: z.string().uuid(),
  entry_id: z.string().uuid(),
  quote_text: z.string().nullable().optional(),
  note_markdown: z.string(),
  version: z.number().int().positive(),
  sync_seq: z.number().int().nonnegative(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type AnnotationItem = z.infer<typeof AnnotationItemSchema>;

export const CreateAnnotationRequestSchema = z.object({
  quote_text: z.string().trim().max(4000).nullable().optional(),
  note_markdown: z.string().trim().min(1).max(20_000),
});
export type CreateAnnotationRequest = z.infer<typeof CreateAnnotationRequestSchema>;

export const UpdateAnnotationRequestSchema = z.object({
  quote_text: z.string().trim().max(4000).nullable().optional(),
  note_markdown: z.string().trim().min(1).max(20_000),
  base_version: z.number().int().positive().optional(),
});
export type UpdateAnnotationRequest = z.infer<typeof UpdateAnnotationRequestSchema>;

export const UserPreferencesSchema = z.object({
  badge_mode: BadgeModeSchema,
  theme_mode: ThemeModeSchema,
  layout_mode: LayoutModeSchema,
  custom_css: z.string().max(32_000),
});
export type UserPreferences = z.infer<typeof UserPreferencesSchema>;

export const UpdateUserPreferencesRequestSchema = z
  .object({
    badge_mode: BadgeModeSchema.optional(),
    theme_mode: ThemeModeSchema.optional(),
    layout_mode: LayoutModeSchema.optional(),
    custom_css: z.string().max(32_000).optional(),
  })
  .refine(
    (d) =>
      d.badge_mode !== undefined ||
      d.theme_mode !== undefined ||
      d.layout_mode !== undefined ||
      d.custom_css !== undefined,
    { message: "At least one preference field must be provided" },
  );
export type UpdateUserPreferencesRequest = z.infer<typeof UpdateUserPreferencesRequestSchema>;

export const DiscoveredFeedCandidateSchema = z.object({
  feed_url: z.string().url(),
  title: z.string().min(1),
  kind: z.string().min(1),
  site_url: z.string().nullable().optional(),
  poll_strategy: PollStrategySchema.default("feed"),
  is_synthetic: z.boolean().default(false),
});
export type DiscoveredFeedCandidate = z.infer<typeof DiscoveredFeedCandidateSchema>;

export const SourceKindSchema = z.enum([
  "rss",
  "atom",
  "json_feed",
  "youtube",
  "podcast",
  "newsletter",
  "manual_url",
]);
export type SourceKind = z.infer<typeof SourceKindSchema>;

export const BadgeCountsSchema = z.object({
  badge_mode: BadgeModeSchema.default("unseen"),
  unseen_total: z.number().int().nonnegative(),
  unread_total: z.number().int().nonnegative(),
  by_node: z.array(
    z.object({
      node_id: z.string().uuid(),
      unseen_count: z.number().int().nonnegative(),
      unread_count: z.number().int().nonnegative(),
    }),
  ),
  by_source: z
    .array(
      z.object({
        source_id: z.string().uuid(),
        unseen_count: z.number().int().nonnegative(),
        unread_count: z.number().int().nonnegative(),
      }),
    )
    .optional(),
});
export type BadgeCounts = z.infer<typeof BadgeCountsSchema>;

export const UpdateBadgePreferencesSchema = z.object({
  badge_mode: BadgeModeSchema,
});
export type UpdateBadgePreferences = z.infer<typeof UpdateBadgePreferencesSchema>;

export const SourceItemSchema = z.object({
  id: z.string().uuid(),
  kind: SourceKindSchema,
  title: z.string(),
  site_url: z.string().nullable().optional(),
  feed_url: z.string().nullable().optional(),
  poll_interval_sec: z.number().int().positive(),
  last_polled_at: z.string().datetime().nullable().optional(),
  consecutive_failures: z.number().int().nonnegative(),
  last_error: z.string().nullable().optional(),
  exclude_shorts: z.boolean(),
  poll_strategy: PollStrategySchema.optional(),
  node_ids: z.array(z.string().uuid()).optional(),
  unseen_count: z.number().int().nonnegative().optional(),
  unread_count: z.number().int().nonnegative().optional(),
  sync_seq: z.number().int().nonnegative(),
});
export type SourceItem = z.infer<typeof SourceItemSchema>;

export const CreateSourceRequestSchema = z.object({
  feed_url: z.string().url(),
  title: z.string().trim().min(1).max(300).optional(),
  exclude_shorts: z.boolean().default(true),
  poll_strategy: PollStrategySchema.default("feed"),
  node_ids: z.array(z.string().uuid()).max(20).optional(),
  poll_now: z.boolean().default(true),
});
export type CreateSourceRequest = z.infer<typeof CreateSourceRequestSchema>;

export const UpdateSourceRequestSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  poll_interval_sec: z.number().int().min(300).max(86_400).optional(),
  exclude_shorts: z.boolean().optional(),
});
export type UpdateSourceRequest = z.infer<typeof UpdateSourceRequestSchema>;

export const OpmlSubscriptionSchema = z.object({
  id: z.string().uuid(),
  opml_url: z.string().url(),
  title: z.string().nullable().optional(),
  poll_interval_sec: z.number().int().positive(),
  last_synced_at: z.string().datetime().nullable().optional(),
  consecutive_failures: z.number().int().nonnegative(),
  last_error: z.string().nullable().optional(),
  created_at: z.string().datetime(),
});
export type OpmlSubscription = z.infer<typeof OpmlSubscriptionSchema>;

export const CreateOpmlSubscriptionRequestSchema = z.object({
  opml_url: z.string().url(),
  title: z.string().trim().min(1).max(300).optional(),
  sync_now: z.boolean().default(true),
});
export type CreateOpmlSubscriptionRequest = z.infer<typeof CreateOpmlSubscriptionRequestSchema>;

export const EntryMetadataSchema = z.object({
  id: z.string().uuid(),
  source_id: z.string().uuid(),
  source_title: z.string().nullable().optional(),
  cluster_key: z.string().nullable().optional(),
  duplicate_count: z.number().int().nonnegative().optional(),
  canonical_url: z.string().nullable().optional(),
  title: z.string(),
  author: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  media_type: MediaTypeSchema,
  enclosure_url: z.string().nullable().optional(),
  enclosure_mime: z.string().nullable().optional(),
  duration_sec: z.number().int().nonnegative().nullable().optional(),
  is_short: z.boolean().optional(),
  is_confirmation_email: z.boolean().optional(),
  published_at: z.string().datetime(),
  unseen: z.boolean(),
  unread: z.boolean(),
  favorite: z.boolean(),
  read_later: z.boolean(),
  rating: z.number().int().min(1).max(5).nullable().optional(),
  playback_position_sec: z.number().int().nonnegative().optional(),
  playback_speed: z.number().positive().optional(),
  completed: z.boolean().optional(),
  node_ids: z.array(z.string().uuid()).optional(),
  annotation_count: z.number().int().nonnegative().optional(),
  matched_allow_rules: z.array(z.string()).optional(),
  sync_seq: z.number().int().nonnegative(),
});
export type EntryMetadata = z.infer<typeof EntryMetadataSchema>;

export const SyncEntityTypeSchema = z.enum([
  "entry_state",
  "entry_node",
  "source",
  "node",
  "annotation",
]);
export type SyncEntityType = z.infer<typeof SyncEntityTypeSchema>;

export const SyncMutationOpSchema = z.enum([
  "mark_seen",
  "set_unread",
  "set_favorite",
  "set_read_later",
  "set_rating",
  "update_playback",
  "add_node",
  "remove_node",
  "upsert_annotation",
  "delete_annotation",
  "unsubscribe_source",
]);
export type SyncMutationOp = z.infer<typeof SyncMutationOpSchema>;

export const SyncMutationSchema = z.object({
  mutation_id: z.string().uuid(),
  entity_type: SyncEntityTypeSchema,
  entity_id: z.string().uuid(),
  op: SyncMutationOpSchema,
  client_timestamp: z.string().datetime(),
  payload: z.record(z.unknown()).optional(),
});
export type SyncMutation = z.infer<typeof SyncMutationSchema>;

export const SyncMutationBatchRequestSchema = z.object({
  mutations: z.array(SyncMutationSchema).max(250),
});
export type SyncMutationBatchRequest = z.infer<typeof SyncMutationBatchRequestSchema>;

export const DeltaQuerySchema = z.object({
  cursor: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
export type DeltaQuery = z.infer<typeof DeltaQuerySchema>;

export const SaveUrlRequestSchema = z.object({
  url: z.string().url(),
  title: z.string().trim().min(1).max(300).optional(),
  node_ids: z.array(z.string().uuid()).max(20).optional(),
  read_later: z.boolean().default(true),
  note_markdown: z.string().trim().max(20_000).optional(),
});
export type SaveUrlRequest = z.infer<typeof SaveUrlRequestSchema>;

export const DiscoverSourceRequestSchema = z.object({
  url: z.string().url(),
});
export type DiscoverSourceRequest = z.infer<typeof DiscoverSourceRequestSchema>;

export const EntriesQuerySchema = z.object({
  source_id: z.string().uuid().optional(),
  node_id: z.string().uuid().optional(),
  favorite: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  read_later: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  min_rating: z.coerce.number().int().min(1).max(5).optional(),
  q: z
    .string()
    .trim()
    .max(300)
    .transform((v) => (v.length > 0 ? v : undefined))
    .optional(),
  only_unread: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  only_unseen: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  collapse_duplicates: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type EntriesQuery = z.infer<typeof EntriesQuerySchema>;

export const MarkSeenRequestSchema = z.object({
  entry_ids: z.array(z.string().uuid()).min(1).max(250),
});
export type MarkSeenRequest = z.infer<typeof MarkSeenRequestSchema>;

export const UpdateEntryStateRequestSchema = z
  .object({
    unseen: z.boolean().optional(),
    unread: z.boolean().optional(),
    favorite: z.boolean().optional(),
    read_later: z.boolean().optional(),
    rating: z.number().int().min(1).max(5).nullable().optional(),
  })
  .refine(
    (data) =>
      data.unseen !== undefined ||
      data.unread !== undefined ||
      data.favorite !== undefined ||
      data.read_later !== undefined ||
      data.rating !== undefined,
    { message: "At least one state field must be provided" },
  );
export type UpdateEntryStateRequest = z.infer<typeof UpdateEntryStateRequestSchema>;

export const EntryHydratedBodySchema = z.object({
  id: z.string().uuid(),
  content_html: z.string().nullable(),
  content_text: z.string().nullable(),
  extracted_html: z.string().nullable().optional(),
  translated_html: z.string().nullable().optional(),
  translated_lang: z.string().nullable().optional(),
});
export type EntryHydratedBody = z.infer<typeof EntryHydratedBodySchema>;
