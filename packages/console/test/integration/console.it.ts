// M3 acceptance (SPEC.md Section 17): "A referral can be issued, acknowledged, marked arrived and counter-referred in
// the browser, with its timeline shown." Drives headless Chromium through the console against the demo stack
// (D-020, C-Q3), and checks the console backend against the real baseline.
//
// M4 adds the offline toggle (docs/plans/M4.md Section 6): a facility goes offline, its queue fills, another facility
// changes the referral meanwhile, and on reconnection the queue drains with the conflicting event rejected.
//
// Writes screenshots and summary.json to results/m3-console-<UTC time>/ and results/m4-console-offline-<UTC time>/.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ApiClient, deriveKey, publicKeyOf, referralEventsResponseSchema, SYSTEM_IDS } from "@referral/common";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config, registryFile, TEST_SEED } from "../fixtures.ts";
import { REPO, sampleMemory, startDemoStack, type DemoStack } from "./demo-stack.ts";

const PROJECT = "referral-it-demo";
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
const OUT = join(REPO, "results", `m3-console-${stamp}`);
const OUT4 = join(REPO, "results", `m4-console-offline-${stamp}`);

let stack: DemoStack;
let memory: ReturnType<typeof sampleMemory>;
let browser: Browser;

beforeAll(async () => {
  stack = await startDemoStack(PROJECT, registryFile, config, TEST_SEED);
  memory = sampleMemory(PROJECT);
  browser = await chromium.launch();
  mkdirSync(OUT, { recursive: true });
  mkdirSync(OUT4, { recursive: true });
}, 900_000);

afterAll(async () => {
  await browser?.close();
  const peak = memory ? await memory.stop() : {};
  if (summary.steps.length > 0) writeFileSync(join(OUT, "summary.json"), `${JSON.stringify({ ...summary, peakMemoryMiB: peak }, null, 2)}\n`);
  if (offline.steps.length > 0) writeFileSync(join(OUT4, "summary.json"), `${JSON.stringify({ ...offline, peakMemoryMiB: peak }, null, 2)}\n`);
  stack?.down();
});

const summary = {
  test: "M3 acceptance: issue, acknowledge, arrived, counter-refer in the browser, timeline shown",
  startedAt: new Date().toISOString(),
  seed: TEST_SEED,
  referralId: null as string | null,
  steps: [] as { step: string; actingAs: string; status: string; screenshot: string }[],
  timeline: null as null | { types: string[]; receiptsShown: number; checksBadge: string; accessLogRows: number },
};

const offline = {
  test: "M4: the console's offline toggle in the browser: queue fills offline, drains on reconnection, conflict rejected with its reason",
  startedAt: new Date().toISOString(),
  referralId: null as string | null,
  steps: [] as { step: string; actingAs: string; screenshot: string }[],
  finalQueue: null as null | { type: string; state: string; reasonCode: string | null }[],
};

const post = async (path: string, body: unknown) => {
  const res = await fetch(new URL(path, stack.consoleUrl), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};
const get = async (path: string) => {
  const res = await fetch(new URL(path, stack.consoleUrl));
  return { status: res.status, body: (await res.json()) as any };
};

describe("console backend against the baseline", () => {
  it("runs a full lifecycle, holds verified receipts, and passes the baseline's rejections through", async () => {
    const issued = await post("/api/referrals", { as: "CHPS-002", to: "HC-001", urgency: "ROUTINE", referralReason: "SEVERE_MALARIA" });
    expect(issued.status).toBe(200);
    expect(issued.body.state).toBe("COMMITTED"); // through CHPS-002's own queue, with a verified receipt
    const id = issued.body.referralId as string;

    // The wrong facility: the baseline's own code comes back, and the event stays in the queue as REJECTED (the
    // console never pre-empts the rules).
    const wrong = await post(`/api/referrals/${id}/actions`, { as: "CHPS-002", type: "ACKNOWLEDGE" });
    expect(wrong.status).toBe(200);
    expect(wrong.body).toMatchObject({ state: "REJECTED", reasonCode: "NOT_AUTHORISED" });

    const redirect = await post(`/api/referrals/${id}/actions`, { as: "HC-001", type: "REDIRECT", redirectTo: "DH-001", reason: "NO_BED" });
    expect(redirect.body.state).toBe("COMMITTED");
    for (const type of ["ACKNOWLEDGE", "ARRIVAL", "COUNTER_REFERRAL"]) {
      expect((await post(`/api/referrals/${id}/actions`, { as: "DH-001", type })).body.state).toBe("COMMITTED");
    }
    const correction = await post(`/api/referrals/${id}/actions`, { as: "CHPS-002", type: "CORRECTION", corrects: issued.body.eventId, reason: "WRONG_URGENCY" });
    expect(correction.body.state).toBe("COMMITTED");

    const t = await get(`/api/referrals/${id}?as=CHPS-002`);
    expect(t.status).toBe(200);
    expect(t.body.state.status).toBe("CLOSED");
    expect(t.body.events.map((e: any) => e.event.type)).toEqual(["ISSUE", "REDIRECT", "ACKNOWLEDGE", "ARRIVAL", "COUNTER_REFERRAL", "CORRECTION"]);
    expect(t.body.events.every((e: any) => e.receipt !== null)).toBe(true);
    expect(t.body.checks.ok).toBe(true);
    // The referral reason stayed in the console: the record holds only the document hash.
    expect(JSON.stringify(t.body.events.map((e: any) => e.event))).not.toContain("SEVERE_MALARIA");
    expect(t.body.events[0].document.referralReason).toBe("SEVERE_MALARIA");

    // What the baseline itself holds matches, byte for byte, what the console showed.
    const nhia = new ApiClient({ baseUrl: stack.baselineUrl, serverPublicKey: publicKeyOf(deriveKey(TEST_SEED, SYSTEM_IDS.baseline)) }).as({
      id: "NHIA-01",
      key: deriveKey(TEST_SEED, "NHIA-01"),
    });
    const direct = await nhia.request("GET", `/v1/referrals/${id}/events`);
    expect(direct.signatureValid).toBe(true);
    expect(referralEventsResponseSchema.parse(direct.body).events.map((e) => e.event)).toEqual(t.body.events.map((e: any) => e.event));

    // NHIA may read every referral but gets no actions; a facility outside the referral may not read it.
    const asNhia = await get(`/api/referrals/${id}?as=NHIA-01`);
    expect(asNhia.status).toBe(200);
    expect(asNhia.body.allowed).toEqual([]);
    const outsider = await get(`/api/referrals/${id}?as=CHPS-001`);
    expect(outsider.status).toBe(403);
    expect(outsider.body.error.code).toBe("FORBIDDEN");

    // Every read above is in the access log (R8), signed by the baseline.
    const access = await get(`/api/referrals/${id}/access?as=CHPS-002`);
    expect(access.body.accessEvents.length).toBeGreaterThan(0);
    expect(access.body.accessEvents.every((a: any) => a.signatureValid === true)).toBe(true);
    expect(access.body.accessEvents.some((a: any) => a.reader === "NHIA-01")).toBe(true);
  });

  it("refuses free text and choices outside the lists", async () => {
    expect((await post("/api/referrals", { as: "CHPS-001", to: "HC-001", urgency: "URGENT", referralReason: "patient is unwell" })).status).toBe(400);
    expect((await post("/api/referrals", { as: "CHPS-001", to: "HC-001", urgency: "URGENT", referralReason: "TRAUMA", note: "x" })).status).toBe(400);
    expect((await post("/api/referrals", { as: "NHIA-01", to: "HC-001", urgency: "URGENT", referralReason: "TRAUMA" })).status).toBe(400);
  });
});

describe("acceptance flow in the browser", () => {
  let page: Page;
  let shot = 0;

  const actAs = async (id: string) => {
    await page.getByLabel("Acting as").selectOption(id);
  };
  const statusIs = async (status: string) => {
    await page.getByTestId("referral-status").filter({ hasText: new RegExp(`^${status}$`) }).waitFor({ timeout: 15_000 });
  };
  const record = async (step: string, actingAs: string, status: string) => {
    shot += 1;
    const file = `${String(shot).padStart(2, "0")}-${step.toLowerCase().replace(/[^a-z]+/g, "-")}.png`;
    await page.screenshot({ path: join(OUT, file), fullPage: true });
    summary.steps.push({ step, actingAs, status, screenshot: file });
  };

  it("issues, acknowledges, marks arrived and counter-refers a referral, and shows its timeline", async () => {
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(stack.consoleUrl);
    await page.getByText("Synthetic data only").first().waitFor();

    // 1. Issue, as the CHPS compound at the start of the suggested demo path.
    await actAs("CHPS-001");
    await page.getByRole("link", { name: "New referral" }).click();
    await page.getByLabel("Receiving facility").selectOption("HC-001");
    await page.getByLabel("Urgency").selectOption("EMERGENCY");
    await page.getByLabel("Referral reason").selectOption("OBSTETRIC_COMPLICATION");
    await page.getByRole("button", { name: "Issue referral" }).click();
    await page.waitForURL(/#\/referral\/[0-9A-Z]{26}$/);
    const referralId = /#\/referral\/([0-9A-Z]{26})$/.exec(page.url())![1]!;
    summary.referralId = referralId;
    await statusIs("ISSUED");
    await record("Issued", "CHPS-001", "ISSUED");

    // 2 to 4. The receiving health centre acknowledges, marks arrival, counter-refers.
    await actAs("HC-001");
    await statusIs("ISSUED");
    for (const [button, status] of [
      ["Acknowledge", "ACKNOWLEDGED"],
      ["Arrived", "ARRIVED"],
      ["Counter-refer", "CLOSED"],
    ] as const) {
      await page.getByRole("button", { name: button, exact: true }).click();
      await statusIs(status);
      await record(button, "HC-001", status);
    }

    // The referring facility sees the whole timeline, with receipts and a green badge.
    await actAs("CHPS-001");
    await statusIs("CLOSED");
    const items = page.getByTestId("timeline-event");
    await expect.poll(() => items.count()).toBe(4);
    const texts = await items.allInnerTexts();
    expect(texts.map((t) => /^(\w+)/.exec(t)![1])).toEqual(["ISSUE", "ACKNOWLEDGE", "ARRIVAL", "COUNTER_REFERRAL"]);
    expect(texts.filter((t) => t.includes("Receipt: committed")).length).toBe(4);
    const badge = (await page.getByTestId("checks-badge").innerText()).trim();
    expect(badge).toContain("console checks: passed");
    const accessRows = await page.getByRole("table", { name: "Access log" }).locator("tbody tr").count();
    expect(accessRows).toBeGreaterThan(0);
    await page.getByTestId("checks-badge").click();
    await record("Timeline", "CHPS-001", "CLOSED");
    summary.timeline = { types: texts.map((t) => /^(\w+)/.exec(t)![1]!), receiptsShown: 4, checksBadge: badge, accessLogRows: accessRows };

    // The receiving facility's inbox lists it.
    await actAs("HC-001");
    await page.getByRole("link", { name: "Inbox" }).click();
    await page.getByRole("link", { name: `…${referralId.slice(-8)}` }).waitFor();
    await record("Inbox", "HC-001", "CLOSED");
    await page.close();
  }, 120_000);
});

describe("offline toggle in the browser (M4)", () => {
  it("queues while offline, drains on reconnection, and shows a conflicting event rejected with its reason", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    let shot = 0;
    const record = async (step: string, actingAs: string) => {
      shot += 1;
      const file = `${String(shot).padStart(2, "0")}-${step.toLowerCase().replace(/[^a-z]+/g, "-")}.png`;
      await page.screenshot({ path: join(OUT4, file), fullPage: true });
      offline.steps.push({ step, actingAs, screenshot: file });
    };
    const actAs = (id: string) => page.getByLabel("Acting as").selectOption(id);
    const network = (state: "Online" | "Offline") => page.getByTestId("network-state").filter({ hasText: new RegExp(`^${state}$`) }).waitFor();

    await page.goto(stack.consoleUrl);
    await actAs("CHPS-003");
    await network("Online");

    // 1. Online: CHPS-003 refers a patient to HC-001.
    await page.getByRole("link", { name: "New referral" }).click();
    await page.getByLabel("Receiving facility").selectOption("HC-001");
    await page.getByRole("button", { name: "Issue referral" }).click();
    await page.waitForURL(/#\/referral\/[0-9A-Z]{26}$/);
    const referralId = /#\/referral\/([0-9A-Z]{26})$/.exec(page.url())![1]!;
    offline.referralId = referralId;
    await page.getByTestId("referral-status").filter({ hasText: /^ISSUED$/ }).waitFor();

    // 2. CHPS-003 loses connectivity, then corrects its referral and issues a second one: both queue.
    await page.getByRole("button", { name: "Go offline" }).click();
    await network("Offline");
    await page.getByRole("button", { name: "Correct…" }).click();
    await page.getByLabel("Reason code").selectOption("WRONG_URGENCY");
    await page.getByRole("button", { name: "Submit correct" }).click();
    await page.getByRole("status").filter({ hasText: /queued at this facility/ }).waitFor();
    await page.getByText(/is offline: this is its last copy/).waitFor();
    await page.getByRole("link", { name: "New referral" }).click();
    await page.getByLabel("Receiving facility").selectOption("HC-001");
    await page.getByRole("button", { name: "Issue referral" }).click();
    await page.waitForURL(/#\/queue$/);
    await page.getByTestId("queue-count").filter({ hasText: /^2 waiting$/ }).waitFor();
    await record("Offline queue filling", "CHPS-003");

    // 3. Meanwhile HC-001, online, redirects the first referral to DH-001.
    await actAs("HC-001");
    await network("Online");
    await page.goto(`${stack.consoleUrl}/#/referral/${referralId}`);
    await page.getByRole("button", { name: "Redirect…" }).click();
    await page.getByLabel("Redirect to").selectOption("DH-001");
    await page.getByRole("button", { name: "Submit redirect" }).click();
    await page.getByRole("status").filter({ hasText: /Redirect: committed/ }).waitFor();
    await record("Meanwhile redirected", "HC-001");

    // 4. CHPS-003 reconnects: the queue drains; the correction no longer describes the referral and is rejected.
    await actAs("CHPS-003");
    await page.goto(`${stack.consoleUrl}/#/queue`);
    await network("Offline");
    await page.getByRole("button", { name: "Go online" }).click();
    await network("Online");
    await page.getByTestId("queue-count").filter({ hasText: /^0 waiting$/ }).waitFor({ timeout: 20_000 });
    const rows = page.getByTestId("queue-row");
    await page.locator('[data-testid="queue-row"][data-type="CORRECTION"][data-state="REJECTED"]').waitFor();
    const final = await rows.evaluateAll((els) =>
      els.map((e) => ({ type: e.getAttribute("data-type")!, state: e.getAttribute("data-state")!, text: (e as unknown as { innerText: string }).innerText })),
    );
    offline.finalQueue = final.map((r) => ({ type: r.type, state: r.state, reasonCode: /INVALID_TRANSITION|NOT_AUTHORISED|BAD_SIGNATURE|DUPLICATE_CONFLICT|INVALID_EVENT/.exec(r.text)?.[0] ?? null }));
    expect(offline.finalQueue).toEqual([
      { type: "ISSUE", state: "COMMITTED", reasonCode: null },
      { type: "CORRECTION", state: "REJECTED", reasonCode: "INVALID_TRANSITION" },
      { type: "ISSUE", state: "COMMITTED", reasonCode: null },
    ]);
    await page.getByText(/last reconnection: queue empty after \d+ ms/).waitFor();
    await record("Reconnected queue drained", "CHPS-003");
    await page.close();
  }, 180_000);
});
