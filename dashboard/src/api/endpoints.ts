import { ApiError, get, query, request } from "./client";
import type { Envelope } from "./client";
import type {
  AuditEntry,
  Decision,
  DraftOrder,
  OrderStatus,
  Evaluation,
  FeedKind,
  FeedUploadResult,
  ForecastRun,
  Job,
  Me,
  ModelList,
  OptimizationRun,
  OptimizationRunSummary,
  Page,
  Recommendation,
  RecommendationDetail,
  RecommendationKind,
  Risk,
  RiskDetail,
  RiskLevel,
  Series,
  Setting,
  Summary,
  Warehouse,
} from "./types";

export interface RiskFilters {
  level?: RiskLevel | "";
  warehouseId?: string;
  category?: string;
  search?: string;
  sort?: RiskSort;
  page: number;
  size: number;
}

const OPTIMIZATION_POLL_MS = 2000;
const OPTIMIZATION_TIMEOUT_MS = 5 * 60 * 1000;

export type RiskSort = "urgency" | "stockout" | "cover" | "demand" | "onHand" | "product" | "warehouse";
export type InboxSort = "urgency" | "value" | "stockout";

export interface AuditFilters {
  entityType?: string;
  actor?: string;
  page: number;
  size: number;
}

export const api = {
  me: (signal?: AbortSignal) => get<Me>("/me", signal),
  summary: (signal?: AbortSignal) => get<Summary>("/dashboard/summary", signal),
  warehouses: (signal?: AbortSignal) => get<Warehouse[]>("/warehouses", signal),
  risks: (filters: RiskFilters, signal?: AbortSignal) => get<Page<Risk>>(`/risks${query({ ...filters })}`, signal),
  risk: (sku: string, warehouseId: string, signal?: AbortSignal) =>
    get<RiskDetail>(`/risks/${encodeURIComponent(sku)}/${encodeURIComponent(warehouseId)}`, signal),
  series: (sku: string, warehouseId: string, historyDays: number, signal?: AbortSignal) =>
    get<Series>(`/series/${encodeURIComponent(sku)}/${encodeURIComponent(warehouseId)}${query({ historyDays })}`, signal),
  recommendations: (
    params: {
      status: string;
      kind?: RecommendationKind | "";
      warehouseId?: string;
      sku?: string;
      sort?: InboxSort;
      page: number;
      size: number;
    },
    signal?: AbortSignal,
  ) => get<Page<Recommendation>>(`/recommendations${query({ ...params })}`, signal),
  recommendation: (id: string, signal?: AbortSignal) => request<RecommendationDetail>(`/recommendations/${id}`, { signal }),
  /** lineIds limits the decision to those products of a shipment; the rest stay waiting on a new truck. */
  approve: (id: string, version: number, body: { comment?: string; quantity?: number; lineIds?: string[] }) =>
    request<Decision>(`/recommendations/${id}/approve`, {
      method: "POST",
      body,
      ifMatch: version,
      idempotencyKey: crypto.randomUUID(),
    }),
  reject: (id: string, version: number, comment: string, lineIds?: string[]) =>
    request<Decision>(`/recommendations/${id}/reject`, {
      method: "POST",
      body: { comment, lineIds },
      ifMatch: version,
      idempotencyKey: crypto.randomUUID(),
    }),
  orders: (params: { kind?: string; status?: string; page: number; size: number }, signal?: AbortSignal) =>
    get<Page<DraftOrder>>(`/orders${query({ ...params })}`, signal),
  /** Marks a truck on the way or arrived; status only moves forward. */
  advanceOrder: (orderId: string, status: Exclude<OrderStatus, "NOT_STARTED">) =>
    request<{ orderId: string; status: OrderStatus }>(`/orders/${encodeURIComponent(orderId)}/status`, {
      method: "POST",
      body: { status },
      idempotencyKey: crypto.randomUUID(),
    }),
  audit: (filters: AuditFilters, signal?: AbortSignal) => get<Page<AuditEntry>>(`/audit${query({ ...filters })}`, signal),
  settings: (signal?: AbortSignal) => get<Setting[]>("/settings", signal),
  updateSetting: (key: string, value: number, version: number) =>
    request<Setting>(`/settings/${encodeURIComponent(key)}`, { method: "PUT", body: { value }, ifMatch: version }),
  /** One day's sales or inventory CSV; the server checks every row and quarantines the bad ones. */
  uploadFeed: (kind: FeedKind, feedDate: string, file: Blob | Uint8Array) =>
    request<FeedUploadResult>(`/feeds${query({ kind, feedDate })}`, {
      method: "POST",
      rawBody: file,
      contentType: "text/csv",
      idempotencyKey: crypto.randomUUID(),
    }),
  runOptimization: async (): Promise<Envelope<OptimizationRunSummary>> => {
    let run = (await request<OptimizationRun>("/optimization-runs", { method: "POST", idempotencyKey: crypto.randomUUID() })).data;
    const deadline = Date.now() + OPTIMIZATION_TIMEOUT_MS;
    while (run.status === "RUNNING") {
      if (Date.now() > deadline) {
        throw new ApiError({ title: "Still running", status: 504, detail: "The optimization is still running. Check Recent jobs on the Admin page." });
      }
      await new Promise((resolve) => setTimeout(resolve, OPTIMIZATION_POLL_MS));
      run = await get<OptimizationRun>(`/optimization-runs/${run.runId}`);
    }
    if (run.status === "FAILED" || !run.result) {
      throw new ApiError({ title: "Optimization failed", status: 500, detail: run.error ?? "The optimization run failed." });
    }
    return { data: run.result, etag: null };
  },
  requestForecast: () => request<ForecastRun>("/forecast-runs", { method: "POST", idempotencyKey: crypto.randomUUID() }),
  jobs: (signal?: AbortSignal) => get<Job[]>("/jobs?limit=40", signal),
  models: (signal?: AbortSignal) => get<ModelList>("/models", signal),
  activateModel: (version: string, reason: string) =>
    request<unknown>(`/models/${encodeURIComponent(version)}/activation`, {
      method: "POST",
      body: { reason },
      idempotencyKey: crypto.randomUUID(),
    }),
  evaluation: (signal?: AbortSignal) => get<Evaluation>("/evaluation/risk-flags", signal),
  runEvaluation: () =>
    request<Evaluation>("/evaluation/risk-flags", { method: "POST", idempotencyKey: crypto.randomUUID() }),
};
