import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type DragEvent } from "react";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import { fmt } from "../api/format";
import type { FeedKind, FeedUploadResult } from "../api/types";
import { useToast } from "../components/toastContext";
import { FEED_COLUMNS, MAX_FEED_BYTES, nextDay, previewFeed, reasonLabel, type FeedPreview } from "./feedCsv";

function friendly(error: unknown) {
  return error instanceof ApiError ? error.friendly : "The upload failed.";
}

function article(kind: FeedKind) {
  return kind === "inventory" ? "an" : "a";
}

function sizeLabel(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
}

function Preview({ file, preview, kind }: { file: File; preview: FeedPreview; kind: FeedKind }) {
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div className="btn-row">
        <span className="muted">
          <span className="visually-hidden">{file.name}: </span>
          {fmt.int(preview.rowCount)} rows
        </span>
        {preview.headerMatches ? (
          <span className="chip low">Columns match {article(kind)} {kind} feed</span>
        ) : (
          <span className="chip high">Columns do not match {article(kind)} {kind} feed</span>
        )}
      </div>
      {!preview.headerMatches && (
        <p className="cell-sub">
          Expected <span className="mono">{FEED_COLUMNS[kind].join(",")}</span>
        </p>
      )}
      <div className="table-wrap feed-preview" style={{ maxHeight: 280 }}>
        <table aria-label="First rows of the file">
          <thead>
            <tr>
              <th className="num">Line</th>
              {preview.header.map((name, i) => (
                <th key={`${name}-${i}`} className="mono">{name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((row, r) => (
              <tr key={r}>
                <td className="num muted">{r + 2}</td>
                {preview.header.map((_, c) => (
                  <td key={c} className="mono">{row[c] ?? ""}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {preview.rowCount > preview.rows.length && <p className="cell-sub">First {preview.rows.length} rows shown.</p>}
    </div>
  );
}

function headline(result: FeedUploadResult) {
  if (result.status === "LOADED") return `All ${fmt.int(result.row_count)} rows passed the checks`;
  if (result.status === "QUARANTINED")
    return `${fmt.int(result.quarantined_rows)} of ${fmt.int(result.row_count)} rows quarantined, ${fmt.int(result.good_rows)} loaded`;
  return `File rejected: ${result.detail ?? result.reason}`;
}

function Result({ result }: { result: FeedUploadResult }) {
  const client = useQueryClient();
  const toast = useToast();
  const optimize = useMutation({
    mutationFn: api.runOptimization,
    onSuccess: ({ data }) => {
      toast.show(`Optimization done: ${fmt.int(data.high)} high risk, ${fmt.int(data.reorders)} reorders, ${fmt.int(data.transfers)} transfers.`);
      void client.invalidateQueries();
    },
    onError: (e) => toast.show(friendly(e), "error"),
  });
  const tone = result.status === "LOADED" ? "low" : result.status === "QUARANTINED" ? "medium" : "high";
  const already = result.good_rows - result.inserted_rows;
  return (
    <div role="status" style={{ display: "grid", gap: 12, borderTop: "1px solid var(--line)", paddingTop: 12 }}>
      <div className="btn-row">
        <span className={`chip ${tone}`}>{fmt.status(result.status)}</span>
        <strong>{headline(result)}</strong>
      </div>
      {result.reason === "FILE_SCHEMA_MISMATCH" && (
        <dl className="cell-sub" style={{ display: "grid", gap: 4, margin: 0 }}>
          <dt>Expected</dt>
          <dd className="mono" style={{ margin: 0 }}>{result.expected_header.join(",")}</dd>
          <dt>Found</dt>
          <dd className="mono" style={{ margin: 0 }}>{(result.header ?? []).join(",") || "nothing"}</dd>
        </dl>
      )}
      {result.row_count > 0 && result.reason !== "FEED_DATE_OUT_OF_RANGE" && (
        <div className="grid kpis">
          {[
            ["Rows in file", result.row_count],
            ["New rows loaded", result.inserted_rows],
            ["Already loaded", already],
            ["Quarantined", result.quarantined_rows],
          ].map(([label, value]) => (
            <div key={label} className="field">
              <span>{label}</span>
              <strong className="num">{fmt.int(Number(value))}</strong>
            </div>
          ))}
        </div>
      )}
      {result.reasons.length > 0 && (
        <div className="btn-row">
          {result.reasons.map((r) => (
            <span key={r.reason_code} className="chip neutral" title={r.reason_code}>
              {reasonLabel(r.reason_code)} × {fmt.int(r.count)}
            </span>
          ))}
        </div>
      )}
      {result.bad_rows.length > 0 && (
        <div className="table-wrap" style={{ maxHeight: 320 }}>
          <table aria-label="Quarantined rows">
            <thead>
              <tr>
                <th className="num">Line</th>
                <th>Reason</th>
                <th>Row as sent</th>
              </tr>
            </thead>
            <tbody>
              {result.bad_rows.map((row) => (
                <tr key={row.line_number}>
                  <td className="num">{row.line_number}</td>
                  <td>
                    <div className="cell-title">{reasonLabel(row.reason_code)}</div>
                    <div className="cell-sub mono">{row.reason_code}</div>
                  </td>
                  <td className="mono cell-sub">
                    {Object.entries(row.row)
                      .map(([k, v]) => `${k}=${v === "" ? "∅" : v}`)
                      .join("  ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {result.quarantined_rows > result.bad_rows.length && (
        <p className="cell-sub">First {result.bad_rows.length} quarantined rows shown.</p>
      )}
      {/* Optimization takes each product's latest stock and reads demand up to the latest stock day,
          so new inventory changes its result at once and new sales only after that day's inventory. */}
      {result.inserted_rows > 0 && result.kind === "inventory" && (
        <div className="btn-row">
          <button type="button" className="btn primary" disabled={optimize.isPending} onClick={() => optimize.mutate()}>
            {optimize.isPending ? "Running…" : "Run optimization"}
          </button>
          <span className="muted">Reassess risks and recommendations with the new stock levels.</span>
        </div>
      )}
      {result.inserted_rows > 0 && result.kind === "sales" && (
        <p className="cell-sub">Optimization reads demand up to the latest inventory day, so these sales count once inventory for {fmt.date(result.feed_date)} is loaded too.</p>
      )}
    </div>
  );
}

export function FeedUpload() {
  const client = useQueryClient();
  const toast = useToast();
  const summary = useQuery({ queryKey: ["summary"], queryFn: ({ signal }) => api.summary(signal) });
  const [kind, setKind] = useState<FeedKind>("sales");
  const [feedDate, setFeedDate] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  const [dragging, setDragging] = useState(false);
  const [inputKey, setInputKey] = useState(0);

  // Suggest the day after the latest loaded feed.
  const latestFeed = summary.data?.data.latestFeed;
  useEffect(() => {
    if (latestFeed && !feedDate) setFeedDate(nextDay(latestFeed));
  }, [latestFeed, feedDate]);

  useEffect(() => {
    let current = true;
    setBytes(null);
    if (file && file.size <= MAX_FEED_BYTES) {
      // FileReader rather than file.arrayBuffer(), which older browsers and jsdom lack.
      const reader = new FileReader();
      reader.onload = () => current && setBytes(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(file);
    }
    return () => {
      current = false;
    };
  }, [file]);

  const upload = useMutation({
    // The bytes as read, so the server checks exactly the file that was previewed.
    mutationFn: () => api.uploadFeed(kind, feedDate, new Uint8Array(bytes!)),
    onSuccess: ({ data }) => {
      void client.invalidateQueries({ queryKey: ["summary"] });
      void client.invalidateQueries({ queryKey: ["jobs"] });
      if (data.status === "REJECTED") toast.show("The file was rejected. Nothing was loaded.", "error");
    },
    onError: (e) => toast.show(friendly(e), "error"),
  });

  const choose = (next: File | null | undefined) => {
    upload.reset();
    setFile(next ?? null);
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    choose(event.dataTransfer.files[0]);
  };
  const clear = () => {
    choose(null);
    setInputKey((k) => k + 1);
  };

  const tooBig = file !== null && file.size > MAX_FEED_BYTES;
  const preview = useMemo(() => (bytes === null ? null : previewFeed(new TextDecoder().decode(bytes), kind)), [bytes, kind]);
  const ready = bytes !== null && !tooBig && /^\d{4}-\d{2}-\d{2}$/.test(feedDate) && !upload.isPending;

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Upload a feed</h2>
        <span className="muted">One day of sales or inventory, checked row by row like the nightly ETL</span>
      </div>
      <div className="feed-body">
        <div className="feed-controls">
          <div className="field">
            <span id="feed-kind-label">Feed</span>
            <div className="segmented" role="radiogroup" aria-labelledby="feed-kind-label">
              {(["sales", "inventory"] as const).map((k) => (
                <label key={k}>
                  <input
                    type="radio"
                    name="feed-kind"
                    value={k}
                    checked={kind === k}
                    onChange={() => { upload.reset(); setKind(k); }}
                  />
                  {k === "sales" ? "Sales" : "Inventory"}
                </label>
              ))}
            </div>
          </div>
          <label className="field">
            <span>Feed date</span>
            <input className="input" type="date" value={feedDate} onChange={(e) => { upload.reset(); setFeedDate(e.target.value); }} />
          </label>
        </div>
        <p className="feed-columns">
          <span>Columns</span>
          {FEED_COLUMNS[kind].map((c) => (
            <code key={c}>{c}</code>
          ))}
        </p>
        <label
          className={`dropzone roomy${dragging ? " active" : ""}${file ? " has-file" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <input
            key={inputKey}
            className="file-input"
            type="file"
            accept=".csv,text/csv"
            aria-label="CSV file"
            onChange={(e) => choose(e.target.files?.[0])}
          />
          <svg className="dropzone-icon" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
            <path d="M14 3v5h5" />
            <path d="M12 17v-6M9.5 13.5 12 11l2.5 2.5" />
          </svg>
          {file ? (
            <>
              <span className="dropzone-title mono">{file.name}</span>
              <span className="dropzone-sub">{sizeLabel(file.size)} · drop another file or click to replace it</span>
            </>
          ) : (
            <>
              <span className="dropzone-title">
                Drop a CSV here or <u>browse</u>
              </span>
              <span className="dropzone-sub">One day of {kind}, up to 1 MiB</span>
            </>
          )}
        </label>
        {tooBig && <p role="alert" style={{ color: "var(--high)" }}>{file.name} is {sizeLabel(file.size)}; the limit is 1 MiB.</p>}
        {file && preview && <Preview file={file} preview={preview} kind={kind} />}
        <div className="btn-row">
          <button type="button" className="btn primary" disabled={!ready} onClick={() => upload.mutate()}>
            {upload.isPending ? "Checking…" : "Upload and check"}
          </button>
          {file && (
            <button type="button" className="btn" onClick={clear} disabled={upload.isPending}>
              Clear
            </button>
          )}
        </div>
        {upload.data && <Result result={upload.data.data} />}
      </div>
    </section>
  );
}
