import type { FeedKind } from "../api/types";

/** The server checks the file; this is the request limit of the platform API. */
export const MAX_FEED_BYTES = 1_048_576;

/** Columns of each feed, in order. The server is the authority; this only warns before upload. */
export const FEED_COLUMNS: Record<FeedKind, string[]> = {
  sales: ["feed_date", "sale_id", "sku", "warehouse_id", "units_sold", "unit_price", "promo_flag"],
  inventory: ["feed_date", "inventory_id", "sku", "warehouse_id", "on_hand", "on_order", "reorder_point", "stockout_flag"],
};

/** Splits CSV text into records, honouring quotes, doubled quotes and CRLF. Stops after maxRecords. */
export function parseCsv(text: string, maxRecords = Infinity): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let cell = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length && records.length < maxRecords; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      record.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      record.push(cell);
      records.push(record);
      record = [];
      cell = "";
    } else cell += ch;
  }
  if (records.length < maxRecords && (cell !== "" || record.length > 0)) {
    record.push(cell);
    records.push(record);
  }
  return records;
}

export interface FeedPreview {
  header: string[];
  rows: string[][];
  /** Data lines in the file, not counting the header or blank lines. */
  rowCount: number;
  headerMatches: boolean;
}

export function previewFeed(text: string, kind: FeedKind, shown = 10): FeedPreview {
  const [header = [], ...rows] = parseCsv(text, shown + 1);
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "").length;
  const trimmed = header.map((name) => name.trim());
  const expected = FEED_COLUMNS[kind];
  return {
    header: trimmed,
    rows,
    rowCount: Math.max(0, lines - 1),
    headerMatches: trimmed.length === expected.length && trimmed.every((name, i) => name === expected[i]),
  };
}

const FIELD_LABELS: Record<string, string> = {
  feed_date: "date",
  sale_id: "sale ID",
  inventory_id: "inventory ID",
  sku: "product",
  warehouse_id: "warehouse",
  units_sold: "units sold",
  unit_price: "unit price",
  promo_flag: "promo flag",
  on_hand: "on hand",
  on_order: "on order",
  reorder_point: "reorder point",
  stockout_flag: "stockout flag",
};

/** Plain words for a quarantine reason code such as MISSING_FIELD:sku. */
export function reasonLabel(code: string): string {
  const [kind, field = ""] = code.split(":");
  const name = FIELD_LABELS[field] ?? field;
  switch (kind) {
    case "MISSING_FIELD":
      return `Missing ${name}`;
    case "BAD_TYPE":
      return `${capitalize(name)} is not a valid value`;
    case "NEGATIVE_VALUE":
      return `${capitalize(name)} is negative`;
    case "BAD_DATE":
      return `${capitalize(name)} is not a date`;
    case "UNKNOWN_SKU":
      return "Unknown product";
    case "UNKNOWN_WAREHOUSE":
      return "Unknown warehouse";
    case "UNKNOWN_SUPPLIER":
      return "Unknown supplier";
    case "DUPLICATE_KEY":
      return "Same ID appears twice in the file";
    case "FEED_DATE_MISMATCH":
      return "Date differs from the feed date";
    default:
      return code;
  }
}

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The day after an ISO date or timestamp (the API sends 2025-12-31T00:00:00.000Z), for the next feed to load. */
export function nextDay(isoDate: string): string {
  const day = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}
