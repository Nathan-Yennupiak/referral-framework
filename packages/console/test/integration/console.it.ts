// M3 acceptance (SPEC.md Section 17): "A referral can be issued, acknowledged, marked arrived and counter-referred in
// the browser, with its timeline shown." Drives headless Chromium through the console against the demo stack
// (D-020, C-Q3), and checks the console backend against the real baseline.
//
// Writes screenshots and summary.json to results/m3-console-<UTC time>/.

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

let stack: DemoStack;
let memory: ReturnType<typeof sampleMemory>;
let browser: Browser;

beforeAll(async () => {
  stack = await startDemoStack(PROJECT, registryFile, config, TEST_SEED);
  memory = sampleMemory(PROJECT);
  browser = await chromium.launch();
  mkdirSync(OUT, { recursive: true });
}, 900_000);

afterAll(async () => {
  await browser?.close();
  const peak = memory ? await memory.stop() : {};
  if (summary.steps.length > 0) writeFileSync(join(OUT, "summary.json"), `${JSON.stringify({ ...summary, peakMemoryMiB: peak }, null, 2)}\n`);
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
    expect(issued.body.receiptValid).toBe(true);
    expect(issued.body.responseSignatureValid).toBe(true);
    const id = issued.body.referralId as string;

    // The wrong facility: the baseline's own code comes back (the console never pre-empts the rules).
    const wrong = await post(`/api/referrals/${id}/actions`, { as: "CHPS-002", type: "ACKNOWLEDGE" });
    expect(wrong.status).toBe(403);
    expect(wrong.body.error.code).toBe("NOT_AUTHORISED");

    const redirect = await post(`/api/referrals/${id}/actions`, { as: "HC-001", type: "REDIRECT", redirectTo: "DH-001", reason: "NO_BED" });
    expect(redirect.status).toBe(200);
    for (const type of ["ACKNOWLEDGE", "ARRIVAL", "COUNTER_REFERRAL"]) {
      expect((await post(`/api/referrals/${id}/actions`, { as: "DH-001", type })).status).toBe(200);
    }
    const correction = await post(`/api/referrals/${id}/actions`, { as: "CHPS-002", type: "CORRECTION", corrects: issued.body.eventId, reason: "WRONG_URGENCY" });
    expect(correction.status).toBe(200);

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
