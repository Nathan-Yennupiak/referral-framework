// The console backend's JSON API, as the browser sees it (src/server/app.ts). No keys ever reach the browser.

export interface Identity {
  id: string;
  kind: "FACILITY" | "READER";
  tier: string | null;
  member: string;
}

export interface ConsoleConfig {
  system: { name: string };
  identities: Identity[];
  demoPath: string[];
  reasonCodes: Record<"REDIRECT" | "DECLINE" | "CORRECTION" | "REFERRAL", string[]>;
  urgencies: string[];
}

export interface Summary {
  referralId: string;
  status: string;
  fromFacility: string;
  toFacility: string;
  lastIndex: number;
  role: "sent" | "received";
}

export interface SignedEvent {
  eventId: string;
  referralId: string;
  type: string;
  fromFacility: string;
  toFacility: string;
  redirectTo: string | null;
  corrects: string | null;
  urgency: string | null;
  documentHash: string | null;
  reason: string | null;
  clientTimestamp: string;
  signer: string;
}

export interface TimelineEntry {
  index: number;
  event: SignedEvent;
  receipt: { kind: string; index: number; committedAt: string } | null;
  document: { kind: string; referralReason: string | null } | null;
}

export interface AllowedAction {
  type: string;
  redirectTargets?: string[];
  correctable?: string[];
}

export interface Timeline {
  referralId: string;
  servedBy: string | null;
  state: { status: string; fromFacility: string; toFacility: string } | null;
  events: TimelineEntry[];
  allowed: AllowedAction[];
  checks: { ok: boolean; label: string; items: { check: string; ok: boolean; detail: string }[] };
}

export interface AccessEntry {
  accessId: string;
  reader: string;
  readerMember: string;
  path: string;
  timestamp: string;
  servedBy: string;
  signatureValid: boolean;
}

export class ConsoleApiError extends Error {
  readonly code: string;
  constructor(code: string, detail: string) {
    super(detail);
    this.code = code;
  }
}

async function request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const json = (await res.json().catch(() => undefined)) as { error?: { code: string; detail: string } } | undefined;
  if (!res.ok) throw new ConsoleApiError(json?.error?.code ?? `HTTP_${res.status}`, json?.error?.detail ?? res.statusText);
  return json as T;
}

const q = (params: Record<string, string | undefined>) =>
  new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined)).toString();

export const api = {
  config: () => request<ConsoleConfig>("GET", "/api/config"),
  inbox: (as: string, facility?: string) =>
    request<{ facility: string | null; referrals: Summary[] }>("GET", `/api/inbox?${q({ as, facility })}`),
  timeline: (as: string, referralId: string) => request<Timeline>("GET", `/api/referrals/${referralId}?${q({ as })}`),
  access: (as: string, referralId: string) =>
    request<{ accessEvents: AccessEntry[] }>("GET", `/api/referrals/${referralId}/access?${q({ as })}`),
  issue: (body: { as: string; to: string; urgency: string; referralReason: string }) =>
    request<{ referralId: string; eventId: string; index: number }>("POST", "/api/referrals", body),
  act: (referralId: string, body: { as: string; type: string; redirectTo?: string; corrects?: string; reason?: string }) =>
    request<{ eventId: string; index: number }>("POST", `/api/referrals/${referralId}/actions`, body),
};

/** Button labels for the event types (SPEC.md Section 13). */
export const ACTION_LABELS: Record<string, string> = {
  ACKNOWLEDGE: "Acknowledge",
  REDIRECT: "Redirect",
  DECLINE: "Decline",
  ARRIVAL: "Arrived",
  NON_ARRIVAL: "Not arrived",
  COUNTER_REFERRAL: "Counter-refer",
  CORRECTION: "Correct",
};

export const TIER_LABELS: Record<string, string> = {
  TEACHING_HOSPITAL: "Teaching hospital",
  REGIONAL_HOSPITAL: "Regional hospital",
  DISTRICT_HOSPITAL: "District hospitals",
  HEALTH_CENTRE: "Health centres",
  CHPS: "CHPS compounds",
};
