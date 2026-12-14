// Seeded random numbers: every random choice in a workload comes from here, so the same seed
// always gives the same workload (SPEC.md Section 14). Never Math.random, never the clock.

import { uniformFloat64 } from "pure-rand/distribution/uniformFloat64";
import { uniformInt } from "pure-rand/distribution/uniformInt";
import { xoroshiro128plus } from "pure-rand/generator/xoroshiro128plus";

export class Rng {
  readonly #g: ReturnType<typeof xoroshiro128plus>;

  constructor(seed: number) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error("seed must be an integer in [0, 2^32)");
    this.#g = xoroshiro128plus(seed | 0);
  }

  /** Uniform in [0, 1), 53 bits. */
  float(): number {
    return uniformFloat64(this.#g);
  }

  /** Uniform integer in [from, to], inclusive. */
  int(from: number, to: number): number {
    return uniformInt(this.#g, from, to);
  }

  /** Exponentially distributed value with the given mean. */
  exp(mean: number): number {
    return -Math.log(1 - this.float()) * mean;
  }

  bernoulli(p: number): boolean {
    return this.float() < p;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error("pick from empty list");
    return items[this.int(0, items.length - 1)]!;
  }

  /** Pick by weight; weights need not sum to 1. Entries are taken in the given (deterministic) order. */
  weighted<T>(entries: readonly (readonly [T, number])[]): T {
    const total = entries.reduce((a, [, w]) => a + w, 0);
    if (!(total > 0)) throw new Error("weighted pick needs a positive total weight");
    let u = this.float() * total;
    for (const [v, w] of entries) {
      if (u < w) return v;
      u -= w;
    }
    return entries[entries.length - 1]![0];
  }

  bytes(n: number): Uint8Array {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = this.int(0, 255);
    return out;
  }
}
