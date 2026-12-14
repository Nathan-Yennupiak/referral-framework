// The serving system for the client's integration tests: the real baseline stack (deploy/baseline), started with
// the baseline package's own harness, and read back through the shared API as NHIA (which may read everything).

import { ApiClient, canonicalJson, historyResponseSchema } from "@referral/common";
import { startStack, type Stack } from "@referral/baseline/testing/stack";
import { HttpTransport, type Target } from "../../src/transport.ts";
import { keyOf, registryFile, TEST_SEED } from "../fixtures.ts";

export async function startBaseline(project: string): Promise<Stack> {
  return startStack({ project, registry: registryFile, seed: TEST_SEED });
}

export const targetsFor = (stack: Stack): Target[] => [{ name: "baseline", baseUrl: stack.baseUrl, serverPublicKey: stack.baselinePublicKey }];

export const httpTransport = () => new HttpTransport(10_000); // O-Q4: request timeout 10 s

/** Every event the baseline holds at index >= from, as committed (canonical text). */
export async function recordFrom(stack: Stack, from: number): Promise<{ eventId: string; index: number; text: string }[]> {
  const nhia = new ApiClient({ baseUrl: stack.baseUrl, serverPublicKey: stack.baselinePublicKey, identity: { id: "NHIA-01", key: keyOf("NHIA-01") } });
  const out: { eventId: string; index: number; text: string }[] = [];
  for (let next: number | null = from; next !== null; ) {
    const res = await nhia.request("GET", `/v1/history?from=${next}&limit=1000`);
    if (res.status !== 200 || res.signatureValid !== true) throw new Error(`history read failed: ${res.status}`);
    const page = historyResponseSchema.parse(res.body);
    for (const e of page.events) out.push({ eventId: e.event.eventId, index: e.index, text: canonicalJson(e.event) });
    next = page.next;
  }
  return out;
}

/** The index the next committed event will get. */
export async function nextIndex(stack: Stack): Promise<number> {
  const all = await recordFrom(stack, 0);
  return all.length === 0 ? 0 : all[all.length - 1]!.index + 1;
}
