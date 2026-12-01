export type Role = "VIEWER" | "PLANNER" | "SUPPLY_MANAGER" | "ADMIN";
export type RiskLevel = "HIGH" | "MEDIUM" | "LOW";
export type RecommendationKind = "REORDER" | "TRANSFER";
export type RecommendationStatus = "PENDING_REVIEW" | "PENDING_MANAGER" | "APPROVED" | "REJECTED" | "SUPERSEDED";

export interface Page<T> {
  items: T[];
  page: number;
  size: number;
  total: number;
}

export interface Me {
  username: string;
  displayName: string;
  email: string | null;
  roles: Role[];
}

export interface Summary {
  optimization: {
    asOfDate: string;
    high: number;
    medium: number;
    overstocked: number;
    reorders: number;
    transfers: number;
  } | null;
  approvals: { pendingReview: number; pendingManager: number; pendingValue: number };
  orders: { purchaseOrders: number; transferOrders: number; value: number };
  model: { modelVersion: string; weeklyWape: number; baselineWeeklyWape: number } | null;
  data: { rowsLoaded: number; rowsQuarantined: number; latestFeed: string | null };
  forecastServiceCircuit: "CLOSED" | "OPEN" | "HALF_OPEN" | string;
}

export type LocationType = "HUB" | "STORE";

/** A hub or a store. Suppliers ship to hubs; each hub trucks stock to the stores in its region. */
export interface Warehouse {
  warehouseId: string;
  name: string;
  city: string;
  state: string;
  latitude: number;
  longitude: number;
  locationType: LocationType;
  region: string | null;
  /** The hub that restocks this store; null for a hub. */
  hubId: string | null;
  high: number;
  medium: number;
  low: number;
  overstocked: number;
  pendingInbound: number;
  pendingOutbound: number;
}

export interface Risk {
  sku: string;
  productName: string;
  categoryCode: string;
  warehouseId: string;
  onHand: number;
  onOrder: number;
  meanDailyDemand: number;
  sdDailyDemand: number;
  leadTimeDays: number;
  daysOfCover: number | null;
  projectedStockoutDate: string | null;
  riskLevel: RiskLevel;
  overstocked: boolean;
  safetyStock: number;
  reorderPoint: number;
}

export interface OpenOrder {
  poId: string;
  orderQty: number;
  orderDate: string;
  promisedDate: string;
  expectedDate: string;
  delayed: boolean;
}

export interface OtherWarehouse {
  warehouseId: string;
  onHand: number;
  riskLevel: RiskLevel;
  daysOfCover: number | null;
  overstocked: boolean;
}

export interface Product {
  sku: string;
  name: string;
  categoryName: string;
  brand: string;
  unitCost: number;
  listPrice: number;
  shelfLifeDays: number | null;
  casePack: number;
  supplierId: string;
  supplierName: string;
  region: string;
  leadTimeMeanDays: number;
  onTimeRate: number;
}

export interface RiskDetail {
  risk: Risk;
  product: Product;
  openOrders: OpenOrder[];
  otherWarehouses: OtherWarehouse[];
}

export interface HistoryPoint {
  date: string;
  units_sold: number;
  promo_flag: boolean;
  stockout_flag: boolean | null;
  on_hand: number | null;
}

export interface BacktestPoint {
  date: string;
  actual: number | null;
  yhat: number;
  baseline: number | null;
}

export interface ForecastPoint {
  date: string;
  yhat: number;
  model_version: string;
}

export interface Series {
  forecastAvailable: boolean;
  reason?: string;
  data: {
    history: HistoryPoint[];
    backtest: BacktestPoint[];
    forecast: ForecastPoint[];
  };
}

export interface Recommendation {
  recommendationId: string;
  kind: RecommendationKind;
  sku: string;
  productName: string;
  warehouseId: string;
  sourceWarehouseId: string | null;
  supplierId: string | null;
  quantity: number;
  unitCost: number;
  totalValue: number;
  freightCost: number | null;
  distanceMiles: number | null;
  leadDays: number;
  expectedArrival: string;
  riskLevel: RiskLevel;
  reason: string;
  status: RecommendationStatus;
  endorsedBy: string | null;
  decidedBy: string | null;
  version: number;
  /** Transfers on the same route in one run share a truck; they are approved together. */
  shipmentId?: string | null;
  /** When the product runs out at the destination warehouse; only set in inbox lists. */
  stockoutDate?: string | null;
  /** The optimization run's "today": the date its data runs to. Only set in inbox lists. */
  asOfDate?: string | null;
}

export interface RecommendationEvent {
  eventId: number;
  fromStatus: RecommendationStatus | null;
  toStatus: RecommendationStatus;
  actor: string;
  actorRoles: Role[];
  comment: string | null;
  quantityBefore: number | null;
  quantityAfter: number | null;
  createdAt: string;
}

export interface RecommendationDetail {
  recommendation: Recommendation;
  events: RecommendationEvent[];
}

export interface Decision {
  recommendation: Recommendation;
  draftOrderId: string | null;
  /** Products this decision covered. */
  shipmentLines?: number;
  /** Products left waiting on a new truck. */
  deferredLines?: number;
}

export interface DraftOrder {
  orderId: string;
  /** Line within the order; a shipment's order has one line per product. */
  lineNo?: number;
  kind: "PURCHASE" | "TRANSFER";
  recommendationId: string;
  sku: string;
  productName: string;
  warehouseId: string;
  sourceWarehouseId: string | null;
  supplierId: string | null;
  quantity: number;
  totalValue: number;
  freightCost: number | null;
  /** The truck this line rides on; its first characters make the TRK id. */
  shipmentId?: string | null;
  distanceMiles?: number | null;
  /** Days from approval to arrival: a loading day plus a day per 500 miles. */
  leadDays?: number;
  /** The day the truck leaves the hub; the day before is spent loading. */
  leavesOn?: string;
  expectedArrival: string;
  status: OrderStatus;
  startedAt?: string | null;
  arrivedAt?: string | null;
  createdBy: string;
  createdAt: string;
}

/** Where a truck is: loading at the hub, on the road, or delivered. */
export type OrderStatus = "NOT_STARTED" | "IN_TRANSIT" | "ARRIVED";

export interface AuditEntry {
  auditId: number;
  occurredAt: string;
  actor: string;
  actorRoles: Role[];
  action: string;
  entityType: string;
  entityId: string;
  before: string | null;
  after: string | null;
  requestId: string | null;
}

export interface Setting {
  key: string;
  value: number;
  description: string;
  minValue: number;
  maxValue: number;
  version: number;
  updatedAt: string;
  updatedBy: string;
}

export interface Job {
  kind: "ETL" | "FORECAST" | "OPTIMIZATION" | "TRAINING" | string;
  id: string;
  status: string;
  detail: string;
  startedAt: string;
  finishedAt: string | null;
}

export interface ModelVersion {
  model_version: string;
  algorithm: string;
  status: "CANDIDATE" | "ACTIVE" | "REJECTED" | "RETIRED";
  passed_gate: boolean;
  metrics: {
    weekly: { wape: number; baseline_wape: number };
    daily: { wape: number; baseline_wape: number };
  };
  created_at: string;
  status_changed_by?: string;
  status_reason?: string | null;
}

export interface ModelList {
  items: ModelVersion[];
  limit: number;
  offset: number;
  total: number;
}

export interface OptimizationRun {
  runId: string;
  status: "RUNNING" | "SUCCEEDED" | "FAILED";
  requestedBy: string;
  startedAt: string;
  finishedAt: string | null;
  result: OptimizationRunSummary | null;
  error: string | null;
}

export interface OptimizationRunSummary {
  runId: string;
  asOfDate: string;
  modelVersion: string;
  cells: number;
  high: number;
  medium: number;
  overstocked: number;
  reorders: number;
  transfers: number;
  superseded: number;
}

export interface ForecastRun {
  run_id: string;
  model_version: string | null;
  origin_date: string | null;
  horizon_days: number;
  status: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED";
  requested_by: string;
  finished_at: string | null;
}

export interface DisruptionResult {
  disruptionId: string;
  kind: string;
  startDate: string;
  endDate: string;
  description: string;
  impactedCells: number;
  flaggedSevenDaysAhead: number;
  share: number;
  medianLeadDays: number | null;
  caught: boolean;
}

export interface Evaluation {
  evaluated: number;
  caught: number;
  withoutStockouts: number;
  impactedCells: number;
  flaggedCells: number;
  cellShare: number;
  disruptions: DisruptionResult[];
}

export type FeedKind = "sales" | "inventory";

/** What happened to an uploaded feed; field names come from the forecast service as is. */
export interface FeedUploadResult {
  file_key: string;
  etl_run_id: string;
  kind: FeedKind;
  feed_date: string;
  sha256: string;
  /** LOADED: every row good. QUARANTINED: bad rows set aside, the rest loaded. REJECTED: nothing loaded. */
  status: "LOADED" | "QUARANTINED" | "REJECTED";
  /** Why the whole file was rejected, e.g. FILE_SCHEMA_MISMATCH or QUALITY_GATE_REJECTED. */
  reason?: string;
  detail?: string;
  row_count: number;
  good_rows: number;
  /** Good rows that were new; the rest were already loaded. */
  inserted_rows: number;
  quarantined_rows: number;
  reasons: { reason_code: string; count: number }[];
  /** The first 100 bad rows. */
  bad_rows: { line_number: number; reason_code: string; row: Record<string, string> }[];
  expected_header: string[];
  header?: string[];
}
