// The M5a checks, run against the test network once the chaincode is deployed.
import { createWriteStream } from "node:fs";
import { evaluate, submitPut, type Connection, type EvaluateOutcome, type SubmitOutcome } from "./gateway.ts";
import { docker, sleep } from "./host.ts";

export interface RoundTrip {
  passed: boolean;
  failures: string[];
  key: string;
  whoamiOrg1: EvaluateOutcome;
  whoamiOrg2: EvaluateOutcome;
  submit: SubmitOutcome;
  getOrg1: EvaluateOutcome;
  /** Org2's peer may commit the block a moment after Org1's: retried for up to 10 s, attempts recorded. */
  getOrg2: EvaluateOutcome & { attempts: number };
  getMissing: EvaluateOutcome;
}

/**
 * The acceptance check, "submit and query succeed" (plan Section 2.5):
 * whoami on each organisation's peer; put through Org1; get from both peers; get of a key never written must fail.
 */
export async function roundTrip(org1: Connection, org2: Connection, key: string, value: string): Promise<RoundTrip> {
  const failures: string[] = [];
  const whoamiOrg1 = await evaluate(org1, "whoami");
  if (whoamiOrg1.value !== "Org1MSP") failures.push(`whoami via Org1 returned ${JSON.stringify(whoamiOrg1)}`);
  const whoamiOrg2 = await evaluate(org2, "whoami");
  if (whoamiOrg2.value !== "Org2MSP") failures.push(`whoami via Org2 returned ${JSON.stringify(whoamiOrg2)}`);

  const submit = await submitPut(org1, key, value);
  if (!submit.ok) failures.push(`submit failed: ${submit.error}`);

  const getOrg1 = await evaluate(org1, "get", [key]);
  if (getOrg1.value !== value) failures.push(`get via Org1 returned ${JSON.stringify(getOrg1)}`);

  let getOrg2: EvaluateOutcome & { attempts: number } = { ok: false, ms: 0, attempts: 0 };
  const until = Date.now() + 10_000;
  for (let attempts = 1; ; attempts++) {
    getOrg2 = { ...(await evaluate(org2, "get", [key])), attempts };
    if (getOrg2.value === value || Date.now() > until) break;
    await sleep(250);
  }
  if (getOrg2.value !== value) failures.push(`get via Org2 returned ${JSON.stringify(getOrg2)}`);

  const missingKey = `${key}-never-written`;
  const getMissing = await evaluate(org1, "get", [missingKey]);
  if (getMissing.ok) failures.push(`get of a missing key succeeded: ${JSON.stringify(getMissing)}`);
  else if (!getMissing.error?.includes(`no value for key ${missingKey}`)) {
    failures.push(`get of a missing key failed for the wrong reason: ${getMissing.error}`);
  }

  return { passed: failures.length === 0, failures, key, whoamiOrg1, whoamiOrg2, submit, getOrg1, getOrg2, getMissing };
}

export interface LoadResult {
  ratePerSecond: number;
  seconds: number;
  scheduled: number;
  committed: number;
  failed: number;
  maxInFlight: number;
  /** Start of the first submit to the end of the last, in ms. */
  wallMs: number;
  errors: Record<string, number>;
}

/**
 * Open-loop load: one `put` every 1000/rate ms for `seconds`, each waited on to its commit status, regardless of how
 * long earlier ones take. Every submit is written to `csvPath`. This only exercises the network for the memory
 * measurement; its latencies are not a thesis result (the test network is not our design).
 */
export async function loadPhase(c: Connection, ratePerSecond: number, seconds: number, csvPath: string): Promise<LoadResult> {
  const out = createWriteStream(csvPath, { encoding: "utf8" });
  out.write("i,scheduled_ms,start_ms,end_ms,ok,block,error\n");
  const total = Math.round(ratePerSecond * seconds);
  const interval = 1000 / ratePerSecond;
  const t0 = performance.now();
  let inFlight = 0;
  let maxInFlight = 0;
  let committed = 0;
  let failed = 0;
  const errors: Record<string, number> = {};
  const pending: Promise<void>[] = [];
  for (let i = 0; i < total; i++) {
    const due = t0 + i * interval;
    const wait = due - performance.now();
    if (wait > 0) await sleep(wait);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const start = performance.now();
    pending.push(
      submitPut(c, `load-${i}`, `v${i}`).then((r) => {
        inFlight--;
        const end = performance.now();
        if (r.ok) committed++;
        else {
          failed++;
          const k = (r.error ?? "unknown").slice(0, 120);
          errors[k] = (errors[k] ?? 0) + 1;
        }
        const err = r.error ? JSON.stringify(r.error.slice(0, 200)) : "";
        out.write(`${i},${(due - t0).toFixed(1)},${(start - t0).toFixed(1)},${(end - t0).toFixed(1)},${r.ok},${r.blockNumber ?? ""},${err}\n`);
      }),
    );
  }
  await Promise.all(pending);
  await new Promise<void>((r) => out.end(r));
  return { ratePerSecond, seconds, scheduled: total, committed, failed, maxInFlight, wallMs: performance.now() - t0, errors };
}

export interface OrdererCheck {
  /** One of four orderers stopped: BFT (f = 1) should still order. */
  oneDown: SubmitOutcome;
  /** Two of four stopped: no quorum, the submit should not commit within the deadline. */
  twoDown: SubmitOutcome;
  /** Both restarted: ordering should resume. Retried for up to 3 minutes; attempts recorded. */
  recovered: SubmitOutcome & { attempts: number };
  /** Whether the transaction sent while two were down was committed after all, once they came back. */
  twoDownKeyAfterRecovery: EvaluateOutcome;
  asExpected: boolean;
}

/** Informative only, not an acceptance criterion (plan Section 2.5). Leaves all four orderers running. */
export async function ordererCheck(c: Connection, stamp: string): Promise<OrdererCheck> {
  await docker(["stop", "orderer3.example.com"]);
  const oneDown = await submitPut(c, `bft-one-down-${stamp}`, "x");
  await docker(["stop", "orderer4.example.com"]);
  const twoDownKey = `bft-two-down-${stamp}`;
  const twoDown = await submitPut(c, twoDownKey, "x", 30_000);
  await docker(["start", "orderer3.example.com", "orderer4.example.com"]);
  let recovered: SubmitOutcome & { attempts: number } = { ok: false, ms: 0, attempts: 0 };
  const until = Date.now() + 180_000;
  for (let attempts = 1; Date.now() < until; attempts++) {
    recovered = { ...(await submitPut(c, `bft-recovered-${stamp}-${attempts}`, "x", 30_000)), attempts };
    if (recovered.ok) break;
    await sleep(5_000);
  }
  const twoDownKeyAfterRecovery = await evaluate(c, "get", [twoDownKey]);
  return {
    oneDown,
    twoDown,
    recovered,
    twoDownKeyAfterRecovery,
    asExpected: oneDown.ok && !twoDown.ok && recovered.ok,
  };
}
