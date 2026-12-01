// Low-level HTTP client for the Platform API. Every call goes through request(), which attaches the
// bearer token and a fresh X-Request-ID, sends If-Match and Idempotency-Key when asked, and turns
// RFC 9457 problem+json error bodies into ApiError. Typed endpoint wrappers live in endpoints.ts.
import { config } from "../config";

/** An RFC 9457 problem+json body as returned by the Platform API. */
export interface Problem {
  type?: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
  requestId?: string | null;
}

/** A failed API call. status 0 means the request never reached the server. */
export class ApiError extends Error {
  readonly status: number;
  readonly title: string;
  readonly detail: string;
  readonly requestId: string | null;

  constructor(problem: Problem) {
    super(problem.detail || problem.title);
    this.name = "ApiError";
    this.status = problem.status;
    this.title = problem.title;
    this.detail = problem.detail;
    this.requestId = problem.requestId ?? null;
  }

  /** A message for toasts and error panels, worded per status rather than echoing the raw title. */
  get friendly(): string {
    switch (this.status) {
      case 0:
        return "The server could not be reached. Check your connection and try again.";
      case 401:
        return "Your session has expired. Sign in again.";
      case 403:
        return `Not allowed: ${this.detail}`;
      case 409:
        return `Already handled: ${this.detail}`;
      case 412:
        return "Someone changed this while you were looking at it. Reload and try again.";
      case 422:
        return `Request rejected: ${this.detail}`;
      case 503:
        return `A service is unavailable: ${this.detail}`;
      default:
        return this.detail || this.title;
    }
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  /** Sent as is instead of JSON, e.g. an uploaded file; contentType says what it is. */
  rawBody?: Blob | Uint8Array | string;
  contentType?: string;
  ifMatch?: number | string;
  idempotencyKey?: string;
  signal?: AbortSignal;
}

/** Response body plus the ETag header, which callers send back as If-Match on the next write. */
export interface Envelope<T> {
  data: T;
  etag: string | null;
}

type TokenSource = () => string | null;

let tokenSource: TokenSource = () => null;
let onUnauthorized: () => void = () => undefined;

/**
 * Called by SessionProvider so the client can read the current access token and react to a 401
 * (re-run sign-in) without importing the auth layer.
 */
export function configureClient(source: TokenSource, unauthorized: () => void) {
  tokenSource = source;
  onUnauthorized = unauthorized;
}

export function newRequestId(): string {
  return crypto.randomUUID();
}

/** The API's ETags are quoted version numbers (W/"4" or "4"); returns the number, or null. */
export function etagVersion(etag: string | null): number | null {
  if (!etag) return null;
  const parsed = Number(etag.replace(/^W\//, "").replaceAll('"', ""));
  return Number.isFinite(parsed) ? parsed : null;
}

/** Reads an error response as a Problem, tolerating empty or non-JSON bodies (e.g. from a proxy). */
async function toProblem(response: Response): Promise<Problem> {
  const fallback: Problem = { title: response.statusText || "Error", status: response.status, detail: "" };
  const text = await response.text();
  if (!text) return fallback;
  try {
    const parsed = JSON.parse(text) as Partial<Problem>;
    return {
      ...fallback,
      ...parsed,
      status: parsed.status ?? response.status,
      detail: parsed.detail ?? parsed.title ?? fallback.title,
      requestId: parsed.requestId ?? response.headers.get("X-Request-ID"),
    };
  } catch {
    return { ...fallback, detail: text.slice(0, 300) };
  }
}

/** Sends one API request; resolves with the parsed body and ETag, or throws ApiError. */
export async function request<T>(path: string, options: RequestOptions = {}): Promise<Envelope<T>> {
  const headers = new Headers({ Accept: "application/json", "X-Request-ID": newRequestId() });
  const token = tokenSource();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (options.rawBody !== undefined) headers.set("Content-Type", options.contentType ?? "application/octet-stream");
  else if (options.body !== undefined) headers.set("Content-Type", "application/json");
  // If-Match carries the version the user saw; the server answers 412 if it has changed since.
  if (options.ifMatch !== undefined) headers.set("If-Match", `"${options.ifMatch}"`);
  // The same key on a retried POST makes the server replay the first response instead of acting twice.
  if (options.idempotencyKey) headers.set("Idempotency-Key", options.idempotencyKey);

  let response: Response;
  try {
    response = await fetch(`${config.apiBase}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
      signal: options.signal,
    });
  } catch (error) {
    // A cancelled query is not a failure; let React Query see the abort as is.
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError({ title: "Network Error", status: 0, detail: "network request failed" });
  }

  if (!response.ok) {
    const problem = await toProblem(response);
    if (response.status === 401) onUnauthorized();
    throw new ApiError(problem);
  }
  const etag = response.headers.get("ETag");
  if (response.status === 204) return { data: undefined as T, etag };
  const text = await response.text();
  return { data: (text ? JSON.parse(text) : undefined) as T, etag };
}

/** GET shortcut that returns only the body. */
export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  return (await request<T>(path, { signal })).data;
}

/** Builds a "?a=1&b=2" query string, skipping null, undefined and empty values. */
export function query(params: Record<string, string | number | boolean | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}
