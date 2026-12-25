import type {
  AnnotationItem,
  AuthSessionResponse,
  BadgeCounts,
  BadgeMode,
  CreateAnnotationRequest,
  CreateFilterRuleRequest,
  CreateNodeRequest,
  CreateOpmlSubscriptionRequest,
  CreateSourceRequest,
  CreateTokenRequest,
  CreateTokenResponse,
  DiscoveredFeedCandidate,
  EntryHydratedBody,
  EntryMetadata,
  FilterRule,
  NodeItem,
  OpmlSubscription,
  SaveUrlRequest,
  SourceItem,
  UpdateAnnotationRequest,
  UpdateEntryStateRequest,
  UpdateFilterRuleRequest,
  UpdateNodeRequest,
  UpdateSourceRequest,
  UpdateUserPreferencesRequest,
  UserPreferences,
} from "./schemas.ts";

export interface HttpResponseLike {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export interface HttpRequestInitLike {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  credentials?: "include" | "omit" | "same-origin";
}

export type FetchLike = (url: string, init?: HttpRequestInitLike) => Promise<HttpResponseLike>;

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
  }
}

export interface CreateReaderApiClientOptions {
  baseUrl?: string;
  fetchImpl: FetchLike;
  getBearerToken?: () => string | null | undefined;
}

export interface ListEntriesParams {
  source_id?: string | null;
  node_id?: string | null;
  favorite?: boolean;
  read_later?: boolean;
  min_rating?: number | null;
  q?: string | null;
  only_unread?: boolean;
  only_unseen?: boolean;
  collapse_duplicates?: boolean;
  limit?: number;
  offset?: number;
}

export interface OpmlImportResult {
  imported_count: number;
  existing_count: number;
  removed_count: number;
  categories_created: number;
  sources: Array<{ id: string; title: string; feed_url: string }>;
}

export interface SourcePollOutcome {
  source_id: string;
  status: string;
  inserted_count: number;
  updated_count: number;
  filtered_shorts_count?: number;
  filtered_rules_count?: number;
  next_poll_interval_sec?: number;
  error_message?: string;
}

export interface LiveOpmlSyncOutcome {
  subscription_id: string;
  status: string;
  summary?: OpmlImportResult;
  error_message?: string;
}

export interface ReaderApiClient {
  getSession(): Promise<AuthSessionResponse>;
  createToken(input: CreateTokenRequest): Promise<CreateTokenResponse>;

  listSources(): Promise<SourceItem[]>;
  discoverSources(url: string): Promise<{ candidates: DiscoveredFeedCandidate[] }>;
  createSource(
    input: CreateSourceRequest,
  ): Promise<{ source: SourceItem; poll?: SourcePollOutcome }>;
  updateSource(sourceId: string, input: UpdateSourceRequest): Promise<SourceItem>;
  deleteSource(sourceId: string): Promise<void>;
  refreshSource(sourceId: string): Promise<SourcePollOutcome>;
  attachSourceNode(
    sourceId: string,
    nodeId: string,
  ): Promise<{ source_id: string; node_ids: string[] }>;
  detachSourceNode(
    sourceId: string,
    nodeId: string,
  ): Promise<{ source_id: string; node_ids: string[] }>;

  listNodes(): Promise<NodeItem[]>;
  createNode(input: CreateNodeRequest): Promise<NodeItem>;
  updateNode(nodeId: string, input: UpdateNodeRequest): Promise<NodeItem>;
  deleteNode(nodeId: string): Promise<void>;

  listEntries(params?: ListEntriesParams): Promise<{ entries: EntryMetadata[]; has_more: boolean }>;
  getEntryBody(entryId: string): Promise<EntryHydratedBody>;
  saveUrl(input: SaveUrlRequest): Promise<EntryMetadata>;
  markEntriesSeen(entryIds: string[]): Promise<{ updated_ids: string[] }>;
  updateEntryState(
    entryId: string,
    patch: UpdateEntryStateRequest,
  ): Promise<{
    entry_id: string;
    unseen: boolean;
    unread: boolean;
    favorite: boolean;
    read_later: boolean;
    rating: number | null;
    sync_seq: number;
  }>;
  attachEntryNode(
    entryId: string,
    nodeId: string,
  ): Promise<{ entry_id: string; node_ids: string[] }>;
  detachEntryNode(
    entryId: string,
    nodeId: string,
  ): Promise<{ entry_id: string; node_ids: string[] }>;

  listAnnotations(entryId: string): Promise<AnnotationItem[]>;
  createAnnotation(entryId: string, input: CreateAnnotationRequest): Promise<AnnotationItem>;
  updateAnnotation(annotationId: string, input: UpdateAnnotationRequest): Promise<AnnotationItem>;
  deleteAnnotation(annotationId: string): Promise<void>;

  listFilterRules(): Promise<FilterRule[]>;
  createFilterRule(input: CreateFilterRuleRequest): Promise<FilterRule>;
  updateFilterRule(ruleId: string, input: UpdateFilterRuleRequest): Promise<FilterRule>;
  deleteFilterRule(ruleId: string): Promise<void>;

  getBadges(): Promise<BadgeCounts>;
  updateBadgePreferences(badgeMode: BadgeMode): Promise<{ badge_mode: BadgeMode }>;

  getPreferences(): Promise<UserPreferences>;
  updatePreferences(patch: UpdateUserPreferencesRequest): Promise<UserPreferences>;

  importOpml(xml: string): Promise<OpmlImportResult>;
  exportOpml(): Promise<string>;
  listOpmlSubscriptions(): Promise<OpmlSubscription[]>;
  createOpmlSubscription(
    input: CreateOpmlSubscriptionRequest,
  ): Promise<{ subscription: OpmlSubscription; sync?: LiveOpmlSyncOutcome }>;
  deleteOpmlSubscription(subscriptionId: string): Promise<void>;
  syncOpmlSubscription(subscriptionId: string): Promise<LiveOpmlSyncOutcome>;

  getArchiveZipUrl(): string;
  getAccountExportUrl(): string;
  getOpmlExportUrl(): string;
}

export function createReaderApiClient(options: CreateReaderApiClientOptions): ReaderApiClient {
  const baseUrl = (options.baseUrl ?? "/api/v1").replace(/\/+$/, "");

  const buildHeaders = (extra?: Record<string, string>): Record<string, string> => {
    const headers: Record<string, string> = { ...(extra ?? {}) };
    const token = options.getBearerToken?.();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  };

  async function requestJson<T>(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<T> {
    const headers = buildHeaders(
      init.body !== undefined
        ? { "Content-Type": "application/json", ...(init.headers ?? {}) }
        : init.headers,
    );
    const res = await options.fetchImpl(`${baseUrl}${path}`, {
      method: init.method ?? "GET",
      headers,
      credentials: "include",
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });

    if (!res.ok) {
      let code = "HTTP_ERROR";
      let message = `Request failed with status ${res.status}`;
      try {
        const errBody = (await res.json()) as { code?: string; message?: string };
        if (errBody.code) code = errBody.code;
        if (errBody.message) message = errBody.message;
      } catch {
        // Ignore parse error on non-JSON failure responses
      }
      throw new ApiClientError(res.status, code, message);
    }

    if (res.status === 204) {
      return undefined as T;
    }

    return (await res.json()) as T;
  }

  return {
    getSession() {
      return requestJson<AuthSessionResponse>("/auth/session");
    },

    createToken(input) {
      return requestJson<CreateTokenResponse>("/auth/tokens", {
        method: "POST",
        body: input,
      });
    },

    async listSources() {
      const data = await requestJson<{ sources: SourceItem[] }>("/sources");
      return data.sources;
    },

    discoverSources(url) {
      return requestJson<{ candidates: DiscoveredFeedCandidate[] }>("/sources/discover", {
        method: "POST",
        body: { url },
      });
    },

    createSource(input) {
      return requestJson<{ source: SourceItem; poll?: SourcePollOutcome }>("/sources", {
        method: "POST",
        body: input,
      });
    },

    updateSource(sourceId, input) {
      return requestJson<SourceItem>(`/sources/${encodeURIComponent(sourceId)}`, {
        method: "PATCH",
        body: input,
      });
    },

    deleteSource(sourceId) {
      return requestJson<void>(`/sources/${encodeURIComponent(sourceId)}`, {
        method: "DELETE",
      });
    },

    refreshSource(sourceId) {
      return requestJson<SourcePollOutcome>(`/sources/${encodeURIComponent(sourceId)}/refresh`, {
        method: "POST",
      });
    },

    attachSourceNode(sourceId, nodeId) {
      return requestJson<{ source_id: string; node_ids: string[] }>(
        `/sources/${encodeURIComponent(sourceId)}/nodes`,
        {
          method: "POST",
          body: { node_id: nodeId },
        },
      );
    },

    detachSourceNode(sourceId, nodeId) {
      return requestJson<{ source_id: string; node_ids: string[] }>(
        `/sources/${encodeURIComponent(sourceId)}/nodes/${encodeURIComponent(nodeId)}`,
        { method: "DELETE" },
      );
    },

    async listNodes() {
      const data = await requestJson<{ nodes: NodeItem[] }>("/nodes");
      return data.nodes;
    },

    createNode(input) {
      return requestJson<NodeItem>("/nodes", {
        method: "POST",
        body: input,
      });
    },

    updateNode(nodeId, input) {
      return requestJson<NodeItem>(`/nodes/${encodeURIComponent(nodeId)}`, {
        method: "PATCH",
        body: input,
      });
    },

    deleteNode(nodeId) {
      return requestJson<void>(`/nodes/${encodeURIComponent(nodeId)}`, {
        method: "DELETE",
      });
    },

    listEntries(params = {}) {
      const queryParts: string[] = [];
      if (params.source_id) {
        queryParts.push(`source_id=${encodeURIComponent(params.source_id)}`);
      }
      if (params.node_id) {
        queryParts.push(`node_id=${encodeURIComponent(params.node_id)}`);
      }
      if (params.favorite !== undefined) {
        queryParts.push(`favorite=${params.favorite ? "true" : "false"}`);
      }
      if (params.read_later !== undefined) {
        queryParts.push(`read_later=${params.read_later ? "true" : "false"}`);
      }
      if (params.min_rating !== undefined && params.min_rating !== null) {
        queryParts.push(`min_rating=${params.min_rating}`);
      }
      if (params.q && params.q.trim().length > 0) {
        queryParts.push(`q=${encodeURIComponent(params.q.trim())}`);
      }
      if (params.only_unread !== undefined) {
        queryParts.push(`only_unread=${params.only_unread ? "true" : "false"}`);
      }
      if (params.only_unseen !== undefined) {
        queryParts.push(`only_unseen=${params.only_unseen ? "true" : "false"}`);
      }
      if (params.collapse_duplicates !== undefined) {
        queryParts.push(`collapse_duplicates=${params.collapse_duplicates ? "true" : "false"}`);
      }
      if (params.limit !== undefined) {
        queryParts.push(`limit=${params.limit}`);
      }
      if (params.offset !== undefined) {
        queryParts.push(`offset=${params.offset}`);
      }
      const qs = queryParts.length > 0 ? `?${queryParts.join("&")}` : "";
      return requestJson<{ entries: EntryMetadata[]; has_more: boolean }>(`/entries${qs}`);
    },

    getEntryBody(entryId) {
      return requestJson<EntryHydratedBody>(`/entries/${encodeURIComponent(entryId)}/body`);
    },

    saveUrl(input) {
      return requestJson<EntryMetadata>("/entries/save-url", {
        method: "POST",
        body: input,
      });
    },

    markEntriesSeen(entryIds) {
      return requestJson<{ updated_ids: string[] }>("/entries/mark-seen", {
        method: "POST",
        body: { entry_ids: entryIds },
      });
    },

    updateEntryState(entryId, patch) {
      return requestJson(`/entries/${encodeURIComponent(entryId)}/state`, {
        method: "PATCH",
        body: patch,
      });
    },

    attachEntryNode(entryId, nodeId) {
      return requestJson<{ entry_id: string; node_ids: string[] }>(
        `/entries/${encodeURIComponent(entryId)}/nodes`,
        {
          method: "POST",
          body: { node_id: nodeId },
        },
      );
    },

    detachEntryNode(entryId, nodeId) {
      return requestJson<{ entry_id: string; node_ids: string[] }>(
        `/entries/${encodeURIComponent(entryId)}/nodes/${encodeURIComponent(nodeId)}`,
        { method: "DELETE" },
      );
    },

    async listAnnotations(entryId) {
      const data = await requestJson<{ annotations: AnnotationItem[] }>(
        `/entries/${encodeURIComponent(entryId)}/annotations`,
      );
      return data.annotations;
    },

    createAnnotation(entryId, input) {
      return requestJson<AnnotationItem>(`/entries/${encodeURIComponent(entryId)}/annotations`, {
        method: "POST",
        body: input,
      });
    },

    updateAnnotation(annotationId, input) {
      return requestJson<AnnotationItem>(`/annotations/${encodeURIComponent(annotationId)}`, {
        method: "PATCH",
        body: input,
      });
    },

    deleteAnnotation(annotationId) {
      return requestJson<void>(`/annotations/${encodeURIComponent(annotationId)}`, {
        method: "DELETE",
      });
    },

    async listFilterRules() {
      const data = await requestJson<{ rules: FilterRule[] }>("/filter-rules");
      return data.rules;
    },

    createFilterRule(input) {
      return requestJson<FilterRule>("/filter-rules", {
        method: "POST",
        body: input,
      });
    },

    updateFilterRule(ruleId, input) {
      return requestJson<FilterRule>(`/filter-rules/${encodeURIComponent(ruleId)}`, {
        method: "PATCH",
        body: input,
      });
    },

    deleteFilterRule(ruleId) {
      return requestJson<void>(`/filter-rules/${encodeURIComponent(ruleId)}`, {
        method: "DELETE",
      });
    },

    getBadges() {
      return requestJson<BadgeCounts>("/badges");
    },

    updateBadgePreferences(badgeMode) {
      return requestJson<{ badge_mode: BadgeMode }>("/badges/preferences", {
        method: "PATCH",
        body: { badge_mode: badgeMode },
      });
    },

    getPreferences() {
      return requestJson<UserPreferences>("/preferences");
    },

    updatePreferences(patch) {
      return requestJson<UserPreferences>("/preferences", {
        method: "PATCH",
        body: patch,
      });
    },

    async importOpml(xml) {
      const res = await options.fetchImpl(`${baseUrl}/opml/import`, {
        method: "POST",
        headers: buildHeaders({ "Content-Type": "application/xml" }),
        credentials: "include",
        body: xml,
      });
      if (!res.ok) {
        throw new ApiClientError(
          res.status,
          "OPML_IMPORT_FAILED",
          `OPML import failed (${res.status})`,
        );
      }
      return (await res.json()) as OpmlImportResult;
    },

    async exportOpml() {
      const res = await options.fetchImpl(`${baseUrl}/opml/export`, {
        method: "GET",
        headers: buildHeaders(),
        credentials: "include",
      });
      if (!res.ok) {
        throw new ApiClientError(
          res.status,
          "OPML_EXPORT_FAILED",
          `OPML export failed (${res.status})`,
        );
      }
      return res.text();
    },

    async listOpmlSubscriptions() {
      const data = await requestJson<{ subscriptions: OpmlSubscription[] }>("/opml/subscriptions");
      return data.subscriptions;
    },

    createOpmlSubscription(input) {
      return requestJson<{ subscription: OpmlSubscription; sync?: LiveOpmlSyncOutcome }>(
        "/opml/subscriptions",
        { method: "POST", body: input },
      );
    },

    deleteOpmlSubscription(subscriptionId) {
      return requestJson<void>(`/opml/subscriptions/${encodeURIComponent(subscriptionId)}`, {
        method: "DELETE",
      });
    },

    syncOpmlSubscription(subscriptionId) {
      return requestJson<LiveOpmlSyncOutcome>(
        `/opml/subscriptions/${encodeURIComponent(subscriptionId)}/sync`,
        { method: "POST" },
      );
    },

    getArchiveZipUrl() {
      return `${baseUrl}/export/archive.zip`;
    },

    getAccountExportUrl() {
      return `${baseUrl}/account/export`;
    },

    getOpmlExportUrl() {
      return `${baseUrl}/opml/export`;
    },
  };
}
