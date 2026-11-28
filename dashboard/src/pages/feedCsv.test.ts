import { describe, expect, it } from "vitest";
import { nextDay, parseCsv, previewFeed, reasonLabel } from "./feedCsv";

describe("parseCsv", () => {
  it("handles quotes, doubled quotes, CRLF and a byte-order mark", () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"'],
    ]);
  });

  it("keeps a last line without a newline and stops after maxRecords", () => {
    expect(parseCsv("a\nb\nc")).toEqual([["a"], ["b"], ["c"]]);
    expect(parseCsv("a\nb\nc", 2)).toEqual([["a"], ["b"]]);
  });
});

describe("previewFeed", () => {
  const header = "feed_date,sale_id,sku,warehouse_id,units_sold,unit_price,promo_flag";

  it("counts data rows and checks the columns against the feed type", () => {
    const text = `${header}\n` + Array.from({ length: 12 }, (_, i) => `2026-01-01,S-${i},A,W,1,2,0`).join("\n") + "\n\n";
    const preview = previewFeed(text, "sales");
    expect(preview.rowCount).toBe(12);
    expect(preview.rows).toHaveLength(10);
    expect(preview.headerMatches).toBe(true);
    expect(previewFeed(text, "inventory").headerMatches).toBe(false);
  });
});

describe("reasonLabel", () => {
  it("names the field in plain words", () => {
    expect(reasonLabel("MISSING_FIELD:sku")).toBe("Missing product");
    expect(reasonLabel("NEGATIVE_VALUE:on_hand")).toBe("On hand is negative");
    expect(reasonLabel("DUPLICATE_KEY")).toBe("Same ID appears twice in the file");
    expect(reasonLabel("SOMETHING_NEW")).toBe("SOMETHING_NEW");
  });
});

it("nextDay crosses month and year ends", () => {
  expect(nextDay("2025-12-31")).toBe("2026-01-01");
  expect(nextDay("2024-02-28")).toBe("2024-02-29");
  // The summary API serializes the date as a UTC timestamp.
  expect(nextDay("2025-12-31T00:00:00.000Z")).toBe("2026-01-01");
});
