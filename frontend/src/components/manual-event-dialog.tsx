"use client";

import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ApiError,
  Report,
  WatchlistItem,
  createManualReport,
  updateManualReport,
  uploadReportAttachment,
} from "@/lib/api";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AlertTriangleIcon,
  CalendarIcon,
  FileTextIcon,
  Loader2Icon,
  UploadIcon,
  XIcon,
} from "lucide-react";

const PROXIMITY_WARNING_DAYS = 60;

export function toLocalDateString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getTodayDateString(): string {
  return toLocalDateString(new Date());
}

export function getYesterdayDateString(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return toLocalDateString(d);
}

/** Return the last calendar day of the month preceding `isoDate` (YYYY-MM-DD). */
export function getEndOfPriorMonth(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return "";
  const year = Number(match[1]);
  const month = Number(match[2]); // 1-12
  // Day 0 of (year, month - 1) is the last day of the previous month.
  const endOfPrev = new Date(year, month - 1, 0);
  return toLocalDateString(endOfPrev);
}

function daysBetween(aIso: string, bIso: string): number {
  const [ay, am, ad] = aIso.split("-").map(Number);
  const [by, bm, bd] = bIso.split("-").map(Number);
  const aUtc = Date.UTC(ay, am - 1, ad);
  const bUtc = Date.UTC(by, bm - 1, bd);
  return Math.round(Math.abs(aUtc - bUtc) / (1000 * 60 * 60 * 24));
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface ManualEventDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  watchlist: WatchlistItem[];
  existingReports: Report[];
  initialDate?: string | null;
  eventToEdit?: Report | null;
  onSaved: (saved: Report) => void | Promise<unknown>;
}

interface ConflictInfo {
  type: "duplicate_date" | "duplicate_fiscal_period" | "proximity";
  report: Report;
  daysApart: number;
}

export function ManualEventDialog(props: ManualEventDialogProps) {
  const { open, eventToEdit, initialDate } = props;
  // Remount inner form cleanly whenever open/target changes so state initializes fresh without effects.
  const formKey = `${open ? "open" : "closed"}-${eventToEdit?.id ?? "new"}-${initialDate ?? ""}`;
  return <ManualEventDialogInner key={formKey} {...props} />;
}

function ManualEventDialogInner({
  open,
  onOpenChange,
  watchlist,
  existingReports,
  initialDate,
  eventToEdit,
  onSaved,
}: ManualEventDialogProps) {
  const isEditing = Boolean(eventToEdit);
  const todayStr = getTodayDateString();
  const yesterdayStr = getYesterdayDateString();

  const sortedWatchlist = useMemo(
    () => [...watchlist].sort((a, b) => a.symbol.localeCompare(b.symbol)),
    [watchlist],
  );

  const defaultReportDate =
    eventToEdit?.report_date ??
    (initialDate && initialDate < todayStr ? initialDate : yesterdayStr);

  const [symbol, setSymbol] = useState<string>(
    eventToEdit?.symbol ?? sortedWatchlist[0]?.symbol ?? "",
  );
  const [reportDate, setReportDate] = useState<string>(defaultReportDate);
  const [fiscalDateEnding, setFiscalDateEnding] = useState<string>(
    eventToEdit?.fiscal_date_ending ?? getEndOfPriorMonth(defaultReportDate),
  );
  const [fiscalManuallyEdited, setFiscalManuallyEdited] =
    useState<boolean>(isEditing);
  const [estimate, setEstimate] = useState<string>(eventToEdit?.estimate ?? "");
  const [currency, setCurrency] = useState<string>(
    eventToEdit?.currency || "USD",
  );
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [confirmedWarning, setConfirmedWarning] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const selectedCompany = useMemo(
    () => sortedWatchlist.find((item) => item.symbol === symbol) ?? null,
    [sortedWatchlist, symbol],
  );

  const dateError = useMemo(() => {
    if (!reportDate) return "Earnings date is required.";
    if (reportDate >= todayStr) {
      return `Manual events must be strictly in the past (before ${todayStr}).`;
    }
    return null;
  }, [reportDate, todayStr]);

  const fiscalError = useMemo(() => {
    if (!fiscalDateEnding) return "Fiscal period end date is required.";
    if (reportDate && fiscalDateEnding > reportDate) {
      return "Fiscal period end date cannot be after the earnings date.";
    }
    return null;
  }, [fiscalDateEnding, reportDate]);

  const conflicts = useMemo<ConflictInfo[]>(() => {
    if (!symbol || !reportDate) return [];
    const results: ConflictInfo[] = [];
    for (const r of existingReports) {
      if (r.symbol !== symbol) continue;
      if (r.rescheduled_to) continue;
      if (eventToEdit && r.id === eventToEdit.id) continue;

      const diff = daysBetween(r.report_date, reportDate);
      if (r.report_date === reportDate) {
        results.push({ type: "duplicate_date", report: r, daysApart: 0 });
      } else if (fiscalDateEnding && r.fiscal_date_ending === fiscalDateEnding) {
        results.push({
          type: "duplicate_fiscal_period",
          report: r,
          daysApart: diff,
        });
      } else if (diff <= PROXIMITY_WARNING_DAYS) {
        results.push({ type: "proximity", report: r, daysApart: diff });
      }
    }
    results.sort((a, b) => {
      if (a.type === "duplicate_date" && b.type !== "duplicate_date") return -1;
      if (b.type === "duplicate_date" && a.type !== "duplicate_date") return 1;
      return a.daysApart - b.daysApart;
    });
    return results;
  }, [symbol, reportDate, fiscalDateEnding, existingReports, eventToEdit]);

  const duplicateDateConflict = conflicts.find(
    (c) => c.type === "duplicate_date",
  );
  const softWarnings = conflicts.filter((c) => c.type !== "duplicate_date");
  const hasSoftWarning = softWarnings.length > 0;

  const handleReportDateChange = (nextDate: string) => {
    setReportDate(nextDate);
    setConfirmedWarning(false);
    setServerError(null);
    if (!fiscalManuallyEdited && nextDate) {
      setFiscalDateEnding(getEndOfPriorMonth(nextDate));
    }
  };

  const handleFilesSelected = (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    const pdfs = list.filter(
      (f) =>
        f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"),
    );
    if (pdfs.length === 0) {
      toast.error("Only PDF files can be attached.");
      return;
    }
    if (pdfs.length < list.length) {
      toast.warning("Skipped non-PDF files. Only PDF files are supported.");
    }
    setPendingFiles((prev) => [...prev, ...pdfs]);
  };

  const removePendingFile = (index: number) => {
    setPendingFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const canSubmit =
    !isSaving &&
    Boolean(symbol) &&
    !dateError &&
    !fiscalError &&
    !duplicateDateConflict &&
    (!hasSoftWarning || confirmedWarning);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    setIsSaving(true);
    setServerError(null);
    try {
      const payload = {
        symbol,
        report_date: reportDate,
        fiscal_date_ending: fiscalDateEnding,
        estimate: estimate.trim(),
        currency: estimate.trim() ? currency.trim() || "USD" : "",
        force: hasSoftWarning && confirmedWarning,
      };

      const saved =
        isEditing && eventToEdit
          ? await updateManualReport(eventToEdit.id, payload)
          : await createManualReport(payload);

      if (!isEditing && pendingFiles.length > 0) {
        let failedUploads = 0;
        for (const file of pendingFiles) {
          try {
            await uploadReportAttachment(saved.id, file);
          } catch (err) {
            failedUploads += 1;
            const msg =
              err instanceof ApiError ? err.message : "Upload failed";
            toast.error(`Saved event, but failed to attach ${file.name}`, {
              description: msg,
            });
          }
        }
        if (failedUploads === 0) {
          toast.success(
            `Added ${saved.symbol} report (${saved.report_date}) with ${pendingFiles.length} PDF${pendingFiles.length === 1 ? "" : "s"}`,
          );
        }
      } else {
        toast.success(
          isEditing
            ? `Updated ${saved.symbol} report (${saved.report_date})`
            : `Added ${saved.symbol} report (${saved.report_date})`,
        );
      }

      await onSaved(saved);
      onOpenChange(false);
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : "Failed to save manual event.";
      setServerError(msg);
      toast.error(isEditing ? "Could not update event" : "Could not add event", {
        description: msg,
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[88vh] overflow-y-auto border-border/40 bg-background/95 backdrop-blur-xl p-6 shadow-2xl">
        <DialogHeader className="gap-1 pb-2 border-b border-border/40">
          <DialogTitle className="text-lg font-bold tracking-tight flex items-center gap-2">
            <CalendarIcon className="w-5 h-5 text-blue-400" />
            {isEditing ? "Edit Manual Earnings Event" : "Add Past Earnings Event"}
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            {isEditing
              ? "Update details for this manually entered historical report."
              : "Record a historical financial report for a watchlist company. Future events are synced automatically from Alpha Vantage."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 pt-1">
          {/* Symbol (Watchlist dropdown) */}
          <div className="space-y-1.5">
            <Label htmlFor="manual-symbol" className="text-xs font-medium">
              Company (Watchlist)
            </Label>
            <select
              id="manual-symbol"
              value={symbol}
              onChange={(e) => {
                setSymbol(e.target.value);
                setConfirmedWarning(false);
                setServerError(null);
              }}
              disabled={sortedWatchlist.length === 0 || isSaving}
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              {sortedWatchlist.length === 0 ? (
                <option value="">No symbols in watchlist</option>
              ) : (
                sortedWatchlist.map((item) => (
                  <option key={item.symbol} value={item.symbol}>
                    {item.symbol}
                    {item.name && item.name !== item.symbol
                      ? ` — ${item.name}`
                      : ""}
                  </option>
                ))
              )}
            </select>
            {selectedCompany && (
              <p className="text-[11px] text-muted-foreground">
                Company name will be set to{" "}
                <span className="font-medium text-foreground/90">
                  {selectedCompany.name || selectedCompany.symbol}
                </span>
                .
              </p>
            )}
          </div>

          {/* Dates Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label
                htmlFor="manual-report-date"
                className="text-xs font-medium"
              >
                Earnings Date
              </Label>
              <Input
                id="manual-report-date"
                type="date"
                max={yesterdayStr}
                value={reportDate}
                onChange={(e) => handleReportDateChange(e.target.value)}
                disabled={isSaving}
                required
                className="text-sm"
              />
              {dateError && (
                <p className="text-[11px] text-rose-400">{dateError}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label
                htmlFor="manual-fiscal-date"
                className="text-xs font-medium"
              >
                Fiscal Period End
              </Label>
              <Input
                id="manual-fiscal-date"
                type="date"
                max={reportDate || yesterdayStr}
                value={fiscalDateEnding}
                onChange={(e) => {
                  setFiscalDateEnding(e.target.value);
                  setFiscalManuallyEdited(true);
                  setConfirmedWarning(false);
                  setServerError(null);
                }}
                disabled={isSaving}
                required
                className="text-sm"
              />
              {fiscalError ? (
                <p className="text-[11px] text-rose-400">{fiscalError}</p>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  Defaults to end of prior month
                </p>
              )}
            </div>
          </div>

          {/* EPS Estimate & Currency */}
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2 space-y-1.5">
              <Label htmlFor="manual-estimate" className="text-xs font-medium">
                EPS Estimate{" "}
                <span className="text-muted-foreground font-normal">
                  (optional)
                </span>
              </Label>
              <Input
                id="manual-estimate"
                type="text"
                placeholder="e.g. 0.89"
                value={estimate}
                onChange={(e) => setEstimate(e.target.value)}
                disabled={isSaving}
                maxLength={32}
                className="text-sm font-mono"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="manual-currency" className="text-xs font-medium">
                Currency
              </Label>
              <Input
                id="manual-currency"
                type="text"
                placeholder="USD"
                value={currency}
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                disabled={isSaving}
                maxLength={10}
                className="text-sm font-mono uppercase"
              />
            </div>
          </div>

          {/* Hard duplicate error */}
          {duplicateDateConflict && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200 flex items-start gap-2.5">
              <AlertTriangleIcon className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-rose-300">
                  Duplicate Event Date
                </p>
                <p className="mt-0.5">
                  {symbol} already has an earnings event on{" "}
                  <span className="font-mono font-semibold">{reportDate}</span>{" "}
                  (
                  {duplicateDateConflict.report.source === "manual"
                    ? "manual"
                    : "Alpha Vantage"}
                  ). Choose a different date.
                </p>
              </div>
            </div>
          )}

          {/* Soft proximity / fiscal-period warning with explicit confirmation */}
          {!duplicateDateConflict && hasSoftWarning && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 space-y-2.5">
              <div className="flex items-start gap-2.5">
                <AlertTriangleIcon className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-semibold text-amber-300">
                    Possible Duplicate or Wrong Date
                  </p>
                  {softWarnings.map((w) => {
                    const sourceLabel =
                      w.report.source === "manual"
                        ? "manual entry"
                        : "Alpha Vantage";
                    return (
                      <p key={w.report.id}>
                        {w.type === "duplicate_fiscal_period" ? (
                          <>
                            {symbol} already has a {sourceLabel} event for
                            fiscal period{" "}
                            <span className="font-mono font-semibold">
                              {w.report.fiscal_date_ending}
                            </span>{" "}
                            on{" "}
                            <span className="font-mono font-semibold">
                              {w.report.report_date}
                            </span>
                            .
                          </>
                        ) : (
                          <>
                            {symbol} already has a {sourceLabel} event on{" "}
                            <span className="font-mono font-semibold">
                              {w.report.report_date}
                            </span>{" "}
                            ({w.daysApart} day{w.daysApart === 1 ? "" : "s"}{" "}
                            away). Quarterly reports are typically ~90 days
                            apart.
                          </>
                        )}
                      </p>
                    );
                  })}
                </div>
              </div>

              <label className="flex items-center gap-2 pt-1 border-t border-amber-500/20 cursor-pointer select-none text-amber-100">
                <input
                  type="checkbox"
                  checked={confirmedWarning}
                  onChange={(e) => setConfirmedWarning(e.target.checked)}
                  className="rounded border-amber-400/50 accent-amber-500"
                />
                <span>
                  I&apos;m sure this date is accurate —{" "}
                  {isEditing ? "save changes" : "add event"} anyway
                </span>
              </label>
            </div>
          )}

          {/* Optional PDF attachments during creation */}
          {!isEditing && (
            <div className="space-y-2 pt-1 border-t border-border/40">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-medium flex items-center gap-1.5">
                  <FileTextIcon className="w-3.5 h-3.5 text-muted-foreground" />
                  Attach PDF Reports{" "}
                  <span className="text-muted-foreground font-normal">
                    (optional)
                  </span>
                </Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isSaving}
                  onClick={() => fileInputRef.current?.click()}
                  className="h-7 px-2.5 text-xs"
                >
                  <UploadIcon className="w-3.5 h-3.5 mr-1.5" />
                  Browse PDF
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) {
                      handleFilesSelected(e.target.files);
                      e.target.value = "";
                    }
                  }}
                />
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  if (e.dataTransfer.files?.length) {
                    handleFilesSelected(e.dataTransfer.files);
                  }
                }}
                className={`rounded-lg border border-dashed transition-colors ${
                  isDragging
                    ? "border-blue-400 bg-blue-500/10"
                    : "border-border/40 bg-card/30"
                } ${pendingFiles.length === 0 ? "p-3 text-center" : "p-2"}`}
              >
                {pendingFiles.length === 0 ? (
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full flex flex-col items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <UploadIcon className="w-4 h-4 opacity-70" />
                    <span>Drop PDF files here or click to attach</span>
                  </button>
                ) : (
                  <ul className="space-y-1.5">
                    {pendingFiles.map((file, idx) => (
                      <li
                        key={`${file.name}-${idx}`}
                        className="flex items-center justify-between gap-2 rounded-md border border-border/30 bg-background/50 px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <FileTextIcon className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                          <span className="truncate font-medium">
                            {file.name}
                          </span>
                          <span className="text-[11px] text-muted-foreground shrink-0">
                            ({formatBytes(file.size)})
                          </span>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={isSaving}
                          onClick={() => removePendingFile(idx)}
                          className="h-6 w-6 text-muted-foreground hover:text-destructive shrink-0"
                        >
                          <XIcon className="w-3.5 h-3.5" />
                          <span className="sr-only">Remove {file.name}</span>
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {serverError && (
            <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-md px-3 py-2">
              {serverError}
            </p>
          )}

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={isSaving}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!canSubmit}
              variant={hasSoftWarning ? "destructive" : "default"}
            >
              {isSaving ? (
                <>
                  <Loader2Icon className="w-4 h-4 mr-1.5 animate-spin" />
                  Saving...
                </>
              ) : hasSoftWarning ? (
                isEditing ? (
                  "Save Anyway"
                ) : (
                  "Add Anyway"
                )
              ) : isEditing ? (
                "Save Changes"
              ) : (
                "Add Event"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
