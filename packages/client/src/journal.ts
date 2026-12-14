// The measures SPEC.md Section 11 asks the client to record (for E4), derived from its journal and queue
// (docs/plans/M4.md Section 2.4). M6 writes them into E4's results files.

import type { QueueEntry } from "./client.ts";
import type { JournalRow } from "./store.ts";

export interface Reconnection {
  /** When connectivity came back (ms). */
  at: number;
  /** Unfinished events at that moment. */
  queueLength: number;
  /** Time from reconnection until the queue was empty, or null if it did not empty before the next outage. */
  timeToEmptyMs: number | null;
}

export interface ClientMeasures {
  /** (time, unfinished events) after every journaled change. */
  queueLength: { at: number; length: number }[];
  reconnections: Reconnection[];
  rejectionsByReason: Record<string, number>;
  committed: number;
  rejected: number;
  failovers: number;
  duplicatesAbsorbed: number;
  transientFailures: number;
  anomalies: number;
}

export function measures(journal: readonly JournalRow[], queue: readonly QueueEntry[]): ClientMeasures {
  const count = (k: JournalRow["kind"]) => journal.filter((j) => j.kind === k).length;
  const reconnections: Reconnection[] = [];
  journal.forEach((j, i) => {
    if (j.kind !== "NETWORK_ON") return;
    let timeToEmpty: number | null = j.queueLength === 0 ? 0 : null;
    for (const later of journal.slice(i + 1)) {
      if (timeToEmpty !== null || later.kind === "NETWORK_OFF") break;
      if (later.kind === "QUEUE_EMPTY") timeToEmpty = later.at - j.at;
    }
    reconnections.push({ at: j.at, queueLength: j.queueLength, timeToEmptyMs: timeToEmpty });
  });
  const rejectionsByReason: Record<string, number> = {};
  for (const q of queue) if (q.state === "REJECTED" && q.reasonCode) rejectionsByReason[q.reasonCode] = (rejectionsByReason[q.reasonCode] ?? 0) + 1;
  return {
    queueLength: journal.map((j) => ({ at: j.at, length: j.queueLength })),
    reconnections,
    rejectionsByReason,
    committed: queue.filter((q) => q.state === "COMMITTED").length,
    rejected: queue.filter((q) => q.state === "REJECTED").length,
    failovers: count("FAILOVER"),
    duplicatesAbsorbed: count("DUPLICATE_ABSORBED"),
    transientFailures: count("TRANSIENT"),
    anomalies: count("ANOMALY"),
  };
}
