export interface Attachment {
  id: string;
  event_id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  uploaded_at: string;
}

export interface Report {
  id: string;
  symbol: string;
  name: string;
  report_date: string; // YYYY-MM-DD
  fiscal_date_ending: string; // YYYY-MM-DD
  estimate: string;
  currency: string;
  source: "alpha_vantage" | "manual";
  rescheduled_to: string | null;
  status: "active" | "rescheduled";
  first_seen_at: string | null;
  last_seen_at: string | null;
  attachments: Attachment[];
}

export interface ManualReportPayload {
  symbol: string;
  report_date: string; // YYYY-MM-DD
  fiscal_date_ending: string; // YYYY-MM-DD
  estimate?: string;
  currency?: string;
  force?: boolean;
}

export interface ReportsResponse {
  updated_at: string | null;
  reports: Report[];
}

export interface WatchlistItem {
  symbol: string;
  name: string;
}

export interface WatchlistResponse {
  items: WatchlistItem[];
  refiltered?: boolean;
}

export interface JobStatusResponse {
  running: boolean;
  trigger: string | null;
  last_run_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  event_count: number | null;
  matched_symbols: string[];
  missing_symbols: string[];
  next_run_at: string | null;
  cooldown_until: string | null;
  updated_at: string | null;
}

export class ApiError extends Error {
  status: number;
  data: unknown;

  constructor(status: number, message: string, data?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options?.headers,
    },
  });

  if (!res.ok) {
    let errorMessage = `HTTP ${res.status}: ${res.statusText}`;
    let data: unknown;
    try {
      data = await res.json();
      if (typeof data === "object" && data !== null && "detail" in data) {
        const detail = (data as { detail: unknown }).detail;
        if (typeof detail === "string") {
          errorMessage = detail;
        } else if (
          typeof detail === "object" &&
          detail !== null &&
          "message" in detail
        ) {
          errorMessage = String((detail as { message: unknown }).message);
        } else {
          errorMessage = JSON.stringify(detail);
        }
      }
    } catch {
      // not JSON
    }
    throw new ApiError(res.status, errorMessage, data);
  }

  return res.json() as Promise<T>;
}

export async function fetchReports(params?: {
  start?: string;
  end?: string;
  symbols?: string[];
}): Promise<ReportsResponse> {
  const query = new URLSearchParams();
  if (params?.start) query.set("start", params.start);
  if (params?.end) query.set("end", params.end);
  if (params?.symbols) {
    for (const sym of params.symbols) {
      query.append("symbol", sym);
    }
  }

  const qs = query.toString();
  return request<ReportsResponse>(`/api/reports${qs ? `?${qs}` : ""}`);
}

export async function fetchWatchlist(): Promise<WatchlistResponse> {
  return request<WatchlistResponse>("/api/watchlist");
}

export async function addWatchlistItem(
  item: WatchlistItem,
): Promise<WatchlistResponse> {
  return request<WatchlistResponse>("/api/watchlist", {
    method: "POST",
    body: JSON.stringify(item),
  });
}

export async function removeWatchlistItem(
  symbol: string,
): Promise<WatchlistResponse> {
  return request<WatchlistResponse>(
    `/api/watchlist/${encodeURIComponent(symbol)}`,
    {
      method: "DELETE",
    },
  );
}

export async function fetchJobStatus(): Promise<JobStatusResponse> {
  return request<JobStatusResponse>("/api/jobs/status");
}

export async function triggerRefresh(): Promise<JobStatusResponse> {
  return request<JobStatusResponse>("/api/jobs/refresh", {
    method: "POST",
  });
}

export function getCalendarIcsUrl(): string {
  return "/api/calendar.ics";
}

export function getAttachmentFileUrl(attachmentId: string): string {
  return `/api/attachments/${encodeURIComponent(attachmentId)}/file`;
}

export async function uploadReportAttachment(
  eventId: string,
  file: File,
): Promise<Attachment> {
  const formData = new FormData();
  formData.append("file", file);

  const res = await fetch(
    `/api/reports/${encodeURIComponent(eventId)}/attachments`,
    {
      method: "POST",
      body: formData,
    },
  );

  if (!res.ok) {
    let errorMessage = `HTTP ${res.status}: ${res.statusText}`;
    let data: unknown;
    try {
      data = await res.json();
      if (typeof data === "object" && data !== null && "detail" in data) {
        const detail = (data as { detail: unknown }).detail;
        if (typeof detail === "string") {
          errorMessage = detail;
        } else if (
          typeof detail === "object" &&
          detail !== null &&
          "message" in detail
        ) {
          errorMessage = String((detail as { message: unknown }).message);
        } else {
          errorMessage = JSON.stringify(detail);
        }
      }
    } catch {
      // not JSON
    }
    throw new ApiError(res.status, errorMessage, data);
  }

  return res.json() as Promise<Attachment>;
}

export async function deleteAttachment(attachmentId: string): Promise<void> {
  const res = await fetch(
    `/api/attachments/${encodeURIComponent(attachmentId)}`,
    {
      method: "DELETE",
    },
  );

  if (!res.ok) {
    let errorMessage = `HTTP ${res.status}: ${res.statusText}`;
    let data: unknown;
    try {
      data = await res.json();
      if (typeof data === "object" && data !== null && "detail" in data) {
        const detail = (data as { detail: unknown }).detail;
        if (typeof detail === "string") {
          errorMessage = detail;
        } else if (
          typeof detail === "object" &&
          detail !== null &&
          "message" in detail
        ) {
          errorMessage = String((detail as { message: unknown }).message);
        } else {
          errorMessage = JSON.stringify(detail);
        }
      }
    } catch {
      // not JSON
    }
    throw new ApiError(res.status, errorMessage, data);
  }
}

export async function createManualReport(
  payload: ManualReportPayload,
): Promise<Report> {
  return request<Report>("/api/reports", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateManualReport(
  eventId: string,
  payload: ManualReportPayload,
): Promise<Report> {
  return request<Report>(`/api/reports/${encodeURIComponent(eventId)}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function deleteManualReport(eventId: string): Promise<void> {
  const res = await fetch(`/api/reports/${encodeURIComponent(eventId)}`, {
    method: "DELETE",
  });

  if (!res.ok) {
    let errorMessage = `HTTP ${res.status}: ${res.statusText}`;
    let data: unknown;
    try {
      data = await res.json();
      if (typeof data === "object" && data !== null && "detail" in data) {
        const detail = (data as { detail: unknown }).detail;
        errorMessage =
          typeof detail === "string"
            ? detail
            : typeof detail === "object" &&
                detail !== null &&
                "message" in detail
              ? String((detail as { message: unknown }).message)
              : JSON.stringify(detail);
      }
    } catch {
      // not JSON
    }
    throw new ApiError(res.status, errorMessage, data);
  }
}
