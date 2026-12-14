// Replay schedule (docs/plans/M1.md Section 4.5, decision M1-Q5).
//
// Replay is open-loop: each event has a fixed send time, whatever happens to earlier requests. Events of
// one referral depend on each other, so the schedule keeps each event at least `minGapMs` (D, default 10 s)
// after the previous event of the same referral, and never reorders events within a referral. Between
// them, slots are filled with other referrals' events, in workload-file order as far as possible.

export interface ScheduleStep {
  /** Events per second during this step. */
  rate: number;
  /** Number of events sent in this step. */
  count: number;
  /** Label written to requests.csv, e.g. "warmup", "measure", "step-3". */
  phase: string;
}

export interface ScheduledSend {
  /** Index into the workload's item list. */
  item: number;
  /** Planned send time, ms after the start of the run. */
  sendAtMs: number;
  phase: string;
}

class MinHeap<T> {
  readonly #a: T[] = [];
  readonly less: (x: T, y: T) => boolean;
  constructor(less: (x: T, y: T) => boolean) {
    this.less = less;
  }
  get size(): number {
    return this.#a.length;
  }
  peek(): T | undefined {
    return this.#a[0];
  }
  push(v: T): void {
    const a = this.#a;
    a.push(v);
    for (let i = a.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (!this.less(a[i]!, a[p]!)) break;
      [a[i], a[p]] = [a[p]!, a[i]!];
      i = p;
    }
  }
  pop(): T | undefined {
    const a = this.#a;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0 && last !== undefined) {
      a[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && this.less(a[l]!, a[m]!)) m = l;
        if (r < a.length && this.less(a[r]!, a[m]!)) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m]!, a[i]!];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Build a schedule over `referralOf` (the referral id of each workload item, in file order).
 * Throws if the workload runs out of eligible events before the steps are filled: open-loop replay may
 * not silently send fewer events than planned.
 */
export function buildSchedule(referralOf: readonly string[], steps: readonly ScheduleStep[], minGapMs: number): ScheduledSend[] {
  // Per-referral queues of item indexes, in file order.
  const queues = new Map<string, number[]>();
  for (const [i, ref] of referralOf.entries()) {
    const q = queues.get(ref);
    if (q) q.push(i);
    else queues.set(ref, [i]);
  }
  const pos = new Map<string, number>(); // next position in each referral's queue
  // Ready: head events eligible now, smallest file index first. Waiting: heads not yet eligible.
  const ready = new MinHeap<number>((x, y) => x < y);
  const waiting = new MinHeap<{ at: number; item: number }>((x, y) => x.at < y.at || (x.at === y.at && x.item < y.item));
  for (const q of queues.values()) ready.push(q[0]!);

  const out: ScheduledSend[] = [];
  let stepStart = 0;
  for (const step of steps) {
    const interval = 1000 / step.rate;
    for (let k = 0; k < step.count; k++) {
      const at = stepStart + k * interval;
      while (waiting.size > 0 && waiting.peek()!.at <= at) ready.push(waiting.pop()!.item);
      const item = ready.pop();
      if (item === undefined) {
        throw new Error(`workload too small: no eligible event at ${at.toFixed(0)} ms (step ${step.phase}); generate a longer workload`);
      }
      out.push({ item, sendAtMs: at, phase: step.phase });
      const ref = referralOf[item]!;
      const p = (pos.get(ref) ?? 0) + 1;
      pos.set(ref, p);
      const next = queues.get(ref)![p];
      if (next !== undefined) waiting.push({ at: at + minGapMs, item: next });
    }
    stepStart += step.count * interval;
  }
  return out;
}

/** Light mode (SPEC.md Section 14): 2-minute warm-up then 300 events, all at 1 event/s. */
export function lightSteps(rate = 1, warmupSeconds = 120, measured = 300): ScheduleStep[] {
  return [
    { rate, count: Math.round(warmupSeconds * rate), phase: "warmup" },
    { rate, count: measured, phase: "measure" },
  ];
}
