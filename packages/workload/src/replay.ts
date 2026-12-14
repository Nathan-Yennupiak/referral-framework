// Open-loop replayer (SPEC.md Section 14). Sends each event at its scheduled time, whether or not earlier
// requests have finished, so a slow system cannot slow the offered load. Records, per request: scheduled
// and actual send time, response time, HTTP status, error code and receipt.

import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { HEADERS, canonicalJson, signRequest, utf8ToBytes, type SignedEvent } from "@referral/common";
import { Agent, request } from "undici";
import type { ScheduledSend } from "./schedule.ts";

export interface RequestRecord {
  seq: number;
  phase: string;
  eventId: string;
  referralId: string;
  type: string;
  signer: string;
  scheduledMs: number; // planned offset from run start
  sentMs: number; // actual offset from run start (monotonic clock)
  sentAt: string; // wall-clock ISO time of sending
  latencyMs: number | null; // until the full response body arrived; null on timeout/network error
  status: number; // HTTP status; 0 = no response
  errorCode: string; // API error code, TIMEOUT, NETWORK, or empty
  receipt: string; // JSON of the receipt on success, else empty
}

export interface ReplayOptions {
  targetUrl: string; // base URL of the shared API
  events: readonly SignedEvent[];
  schedule: readonly ScheduledSend[];
  keyOf: (signer: string) => Uint8Array; // facility keys (derived from the workload seed)
  connections?: number; // CONFIG: HTTP connection pool size (default 512, so sending is never pool-limited)
  timeoutMs?: number; // CONFIG: per-request timeout (default 30 s)
  leadMs?: number; // delay before the first send (default 200 ms)
}

export async function replay(opts: ReplayOptions): Promise<RequestRecord[]> {
  const agent = new Agent({ connections: opts.connections ?? 512, keepAliveTimeout: 60_000, pipelining: 1 });
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const records: RequestRecord[] = [];
  const pending: Promise<void>[] = [];
  const url = new URL("/v1/events", opts.targetUrl);
  const start = performance.now() + (opts.leadMs ?? 200);

  for (const [seq, s] of opts.schedule.entries()) {
    const wait = start + s.sendAtMs - performance.now();
    if (wait > 0) await sleep(wait);
    const event = opts.events[s.item]!;
    const body = canonicalJson(event);
    const timestamp = new Date().toISOString();
    const signature = signRequest({ method: "POST", path: url.pathname, body: utf8ToBytes(body), timestamp }, opts.keyOf(event.signer));
    const sentMs = performance.now() - start;
    const rec: RequestRecord = {
      seq,
      phase: s.phase,
      eventId: event.eventId,
      referralId: event.referralId,
      type: event.type,
      signer: event.signer,
      scheduledMs: s.sendAtMs,
      sentMs,
      sentAt: timestamp,
      latencyMs: null,
      status: 0,
      errorCode: "",
      receipt: "",
    };
    records.push(rec);
    pending.push(
      (async () => {
        try {
          const res = await request(url, {
            method: "POST",
            dispatcher: agent,
            headers: {
              "content-type": "application/json",
              [HEADERS.signer]: event.signer,
              [HEADERS.timestamp]: timestamp,
              [HEADERS.signature]: signature,
            },
            body,
            headersTimeout: timeoutMs,
            bodyTimeout: timeoutMs,
          });
          const text = await res.body.text();
          rec.latencyMs = performance.now() - start - sentMs;
          rec.status = res.statusCode;
          const parsed = safeJson(text);
          if (res.statusCode >= 200 && res.statusCode < 300) {
            const receipt = (parsed as { receipt?: unknown } | undefined)?.receipt;
            rec.receipt = receipt === undefined ? "" : JSON.stringify(receipt);
          } else {
            rec.errorCode = (parsed as { error?: { code?: string } } | undefined)?.error?.code ?? `HTTP_${res.statusCode}`;
          }
        } catch (err) {
          const code = (err as { code?: string }).code ?? "";
          rec.errorCode = code.includes("TIMEOUT") ? "TIMEOUT" : "NETWORK";
        }
      })(),
    );
  }
  await Promise.all(pending);
  await agent.close();
  return records;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const CSV_COLUMNS: (keyof RequestRecord)[] = [
  "seq", "phase", "eventId", "referralId", "type", "signer", "scheduledMs", "sentMs", "sentAt", "latencyMs", "status", "errorCode", "receipt",
];

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : typeof v === "number" ? v.toFixed(3) : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function writeRequestsCsv(path: string, records: readonly RequestRecord[]): void {
  const lines = [CSV_COLUMNS.join(","), ...records.map((r) => CSV_COLUMNS.map((c) => csvCell(r[c])).join(","))];
  writeFileSync(path, lines.join("\n") + "\n");
}

/** Achieved send rate: (n - 1) / (last send - first send). */
export function achievedRate(records: readonly RequestRecord[]): number {
  if (records.length < 2) return NaN;
  const sent = records.map((r) => r.sentMs);
  return ((records.length - 1) * 1000) / (Math.max(...sent) - Math.min(...sent));
}

export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}
