// The console's pages (SPEC.md Section 13, first version: docs/plans/M3.md Section 2). Plain React and CSS.
// Routes live in the URL hash: #/inbox, #/new, #/referral/<id>.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  ACTION_LABELS,
  api,
  ConsoleApiError,
  TIER_LABELS,
  type AccessEntry,
  type AllowedAction,
  type ConsoleConfig,
  type Identity,
  type Summary,
  type Timeline,
} from "./api.ts";

type Route = { page: "inbox" } | { page: "new" } | { page: "referral"; id: string };

function parseRoute(hash: string): Route {
  const m = /^#\/referral\/([0-9A-Z]{26})$/.exec(hash);
  if (m) return { page: "referral", id: m[1]! };
  if (hash === "#/new") return { page: "new" };
  return { page: "inbox" };
}

const go = (hash: string) => {
  window.location.hash = hash;
};

const errorText = (e: unknown) => (e instanceof ConsoleApiError ? `${e.code}: ${e.message}` : String(e));
const shortId = (id: string) => `…${id.slice(-8)}`;

export function App() {
  const [config, setConfig] = useState<ConsoleConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const [acting, setActing] = useState<string>(() => localStorage.getItem("acting") ?? "");

  useEffect(() => {
    api.config().then(setConfig, (e: unknown) => setError(errorText(e)));
    const onHash = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (config && !config.identities.some((i) => i.id === acting)) setActing(config.demoPath[0] ?? config.identities[0]!.id);
  }, [config, acting]);

  const choose = (id: string) => {
    localStorage.setItem("acting", id);
    setActing(id);
  };

  return (
    <>
      <div className="banner" role="note">
        Synthetic data only. No real patients, staff or identity numbers. Not connected to any live system.
      </div>
      <header>
        <h1>Referral console</h1>
        {config && <Switcher config={config} acting={acting} onChange={choose} />}
        <nav>
          <a href="#/inbox">Inbox</a>
          <a href="#/new">New referral</a>
        </nav>
      </header>
      <main>
        {error && <p className="error">Cannot reach the console backend: {error}</p>}
        {config && acting && route.page === "inbox" && <Inbox config={config} acting={acting} />}
        {config && acting && route.page === "new" && <NewReferral config={config} acting={acting} />}
        {config && acting && route.page === "referral" && <ReferralView key={`${route.id}|${acting}`} config={config} acting={acting} referralId={route.id} />}
      </main>
      <footer>Demonstration only. Not a measured component: no experiment result comes from this console.</footer>
    </>
  );
}

// 1. Facility switcher ---------------------------------------------------------------------------------------------

function Switcher({ config, acting, onChange }: { config: ConsoleConfig; acting: string; onChange: (id: string) => void }) {
  const groups = new Map<string, Identity[]>();
  for (const i of config.identities) {
    const g = i.kind === "READER" ? "Insurer (reads only)" : (TIER_LABELS[i.tier ?? ""] ?? String(i.tier));
    groups.set(g, [...(groups.get(g) ?? []), i]);
  }
  const member = (id: string) => config.identities.find((i) => i.id === id)?.member ?? "";
  return (
    <div className="switcher">
      <label>
        Acting as{" "}
        <select aria-label="Acting as" value={acting} onChange={(e) => onChange(e.target.value)}>
          <optgroup label="Suggested demo path">
            {config.demoPath.map((id) => (
              <option key={`demo-${id}`} value={id}>
                {id} ({member(id)})
              </option>
            ))}
          </optgroup>
          {[...groups].map(([g, ids]) => (
            <optgroup key={g} label={g}>
              {ids.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.id} ({i.member})
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <label>
        System{" "}
        <select aria-label="System" value="baseline" onChange={() => undefined}>
          <option value="baseline">Baseline (PostgreSQL, one custodian)</option>
          <option value="prototype" disabled>
            Prototype (Fabric): from M5b
          </option>
        </select>
      </label>
    </div>
  );
}

// 3. Inbox ---------------------------------------------------------------------------------------------------------

function Inbox({ config, acting }: { config: ConsoleConfig; acting: string }) {
  const isReader = config.identities.find((i) => i.id === acting)?.kind === "READER";
  const [facility, setFacility] = useState<string>(config.demoPath[0] ?? "");
  const [rows, setRows] = useState<Summary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lookup, setLookup] = useState("");

  useEffect(() => {
    setRows(null);
    setError(null);
    api.inbox(acting, isReader ? facility : undefined).then(
      (r) => setRows(r.referrals),
      (e: unknown) => setError(errorText(e)),
    );
  }, [acting, isReader, facility]);

  return (
    <section>
      <h2>Inbox of {isReader ? facility : acting}</h2>
      {isReader && (
        <p>
          NHIA may read every referral. Choose a facility to list:{" "}
          <select aria-label="Facility to list" value={facility} onChange={(e) => setFacility(e.target.value)}>
            {config.identities
              .filter((i) => i.kind === "FACILITY")
              .map((i) => (
                <option key={i.id}>{i.id}</option>
              ))}
          </select>
        </p>
      )}
      <form
        className="lookup"
        onSubmit={(e) => {
          e.preventDefault();
          if (/^[0-9A-Z]{26}$/.test(lookup.trim())) go(`#/referral/${lookup.trim()}`);
        }}
      >
        <label>
          Open referral by id <input aria-label="Referral id" value={lookup} onChange={(e) => setLookup(e.target.value)} size={30} />
        </label>{" "}
        <button type="submit">Open</button>
      </form>
      {error && <p className="error">{error}</p>}
      {rows === null && !error && <p>Loading…</p>}
      {rows && rows.length === 0 && <p>No referrals yet.</p>}
      {rows && rows.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Referral</th>
              <th>Direction</th>
              <th>From</th>
              <th>To</th>
              <th>Status</th>
              <th>Last index</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.referralId}-${r.role}`}>
                <td>
                  <a href={`#/referral/${r.referralId}`} title={r.referralId}>
                    {shortId(r.referralId)}
                  </a>
                </td>
                <td>{r.role === "sent" ? "Outgoing" : "Incoming"}</td>
                <td>{r.fromFacility}</td>
                <td>{r.toFacility}</td>
                <td>
                  <span className={`status status-${r.status}`}>{r.status}</span>
                </td>
                <td>{r.lastIndex}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

// 2. New referral --------------------------------------------------------------------------------------------------

function NewReferral({ config, acting }: { config: ConsoleConfig; acting: string }) {
  const me = config.identities.find((i) => i.id === acting);
  const pathNext = config.demoPath[config.demoPath.indexOf(acting) + 1];
  const facilities = config.identities.filter((i) => i.kind === "FACILITY" && i.id !== acting);
  const [to, setTo] = useState<string>(pathNext ?? facilities[0]?.id ?? "");
  const [urgency, setUrgency] = useState<string>(config.urgencies[0] ?? "");
  const [reason, setReason] = useState<string>(config.reasonCodes.REFERRAL[0] ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (me?.kind !== "FACILITY") return <p>NHIA reads and verifies; it cannot issue referrals. Switch to a facility.</p>;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.issue({ as: acting, to, urgency, referralReason: reason });
      go(`#/referral/${r.referralId}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <h2>New referral from {acting}</h2>
      <form onSubmit={submit} className="form">
        <label>
          Receiving facility
          <select aria-label="Receiving facility" value={to} onChange={(e) => setTo(e.target.value)}>
            {facilities.map((f) => (
              <option key={f.id} value={f.id}>
                {f.id} ({TIER_LABELS[f.tier ?? ""] ?? f.tier}, {f.member})
              </option>
            ))}
          </select>
        </label>
        <label>
          Urgency
          <select aria-label="Urgency" value={urgency} onChange={(e) => setUrgency(e.target.value)}>
            {config.urgencies.map((u) => (
              <option key={u}>{u}</option>
            ))}
          </select>
        </label>
        <label>
          Referral reason
          <select aria-label="Referral reason" value={reason} onChange={(e) => setReason(e.target.value)}>
            {config.reasonCodes.REFERRAL.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        <p className="hint">
          The patient token is generated automatically: a random value that identifies no one. The referral reason goes
          into a synthetic referral document kept by this console; the record holds only the document's SHA-256 hash.
        </p>
        <button type="submit" disabled={busy}>
          Issue referral
        </button>
      </form>
      {error && <p className="error">{error}</p>}
    </section>
  );
}

// 4. Referral timeline and 5. access log -------------------------------------------------------------------------

function ReferralView({ config, acting, referralId }: { config: ConsoleConfig; acting: string; referralId: string }) {
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [access, setAccess] = useState<AccessEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setTimeline(await api.timeline(acting, referralId));
      setAccess((await api.access(acting, referralId)).accessEvents);
    } catch (e) {
      setError(errorText(e));
    }
  }, [acting, referralId]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (body: { type: string; redirectTo?: string; corrects?: string; reason?: string }) => {
    setMessage(null);
    setError(null);
    try {
      const r = await api.act(referralId, { as: acting, ...body });
      setMessage(`${ACTION_LABELS[body.type] ?? body.type}: committed at index ${r.index}.`);
    } catch (e) {
      setError(`Rejected by the ${config.system.name}: ${errorText(e)}`);
    }
    await load();
  };

  return (
    <section>
      <h2>
        Referral <code>{referralId}</code>
      </h2>
      {error && <p className="error" role="alert">{error}</p>}
      {message && <p className="ok" role="status">{message}</p>}
      {timeline === null && !error && <p>Loading…</p>}
      {timeline && (
        <>
          <p className="summary">
            Status <span className={`status status-${timeline.state?.status}`} data-testid="referral-status">{timeline.state?.status ?? "unknown"}</span>
            {timeline.state && (
              <>
                {" "}
                · from {timeline.state.fromFacility} to {timeline.state.toFacility}
              </>
            )}{" "}
            · served by {timeline.servedBy ?? "?"}
          </p>
          <Checks checks={timeline.checks} />
          <Actions acting={acting} allowed={timeline.allowed} config={config} timeline={timeline} onAct={act} />
          <h3>Timeline</h3>
          <ol className="timeline" aria-label="Timeline">
            {timeline.events.map((e) => (
              <li key={e.event.eventId} data-testid="timeline-event">
                <div className="event-head">
                  <span className="etype">{e.event.type}</span> signed by <strong>{e.event.signer}</strong> · index {e.index}
                </div>
                <div className="event-body">
                  Signed at {e.event.clientTimestamp} (the facility's clock; the committed order is authoritative)
                  {e.event.urgency && <> · urgency {e.event.urgency}</>}
                  {e.event.redirectTo && <> · redirected to {e.event.redirectTo}</>}
                  {e.event.reason && <> · reason {e.event.reason}</>}
                  {e.event.corrects && <> · corrects {shortId(e.event.corrects)}</>}
                  {e.document && (
                    <>
                      {" "}
                      · document hash {e.event.documentHash?.slice(0, 12)}…
                      {e.document.referralReason && <> (referral reason {e.document.referralReason}, kept off the record)</>}
                    </>
                  )}
                </div>
                <div className="event-receipt">
                  {e.receipt ? (
                    <>
                      Receipt: committed {e.receipt.committedAt} at index {e.receipt.index}, signed by the {config.system.name}
                    </>
                  ) : (
                    <>No receipt held by this console (the event was submitted elsewhere)</>
                  )}
                </div>
              </li>
            ))}
          </ol>
          <h3>Access log</h3>
          <p className="hint">Every read of this referral is recorded (R8), including this console's own reads.</p>
          {access && (
            <table aria-label="Access log">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Reader</th>
                  <th>Member</th>
                  <th>Route</th>
                  <th>Signature</th>
                </tr>
              </thead>
              <tbody>
                {access.map((a) => (
                  <tr key={a.accessId}>
                    <td>{a.timestamp}</td>
                    <td>{a.reader}</td>
                    <td>{a.readerMember}</td>
                    <td>
                      <code>{a.path}</code>
                    </td>
                    <td>{a.signatureValid ? `valid (${a.servedBy})` : "INVALID"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}

function Checks({ checks }: { checks: Timeline["checks"] }) {
  return (
    <details className={`badge ${checks.ok ? "badge-ok" : "badge-bad"}`}>
      <summary data-testid="checks-badge">
        {checks.ok ? "✔" : "✘"} {checks.label}: {checks.ok ? "passed" : "FAILED"}
      </summary>
      <ul>
        {checks.items.map((i) => (
          <li key={i.check}>
            {i.ok ? "✔" : "✘"} <strong>{i.check}</strong>: {i.detail}
          </li>
        ))}
      </ul>
      <p className="hint">Checks run by this console with the shared code. The verifier (M6) will replace this badge.</p>
    </details>
  );
}

function Actions(props: {
  acting: string;
  allowed: AllowedAction[];
  config: ConsoleConfig;
  timeline: Timeline;
  onAct: (body: { type: string; redirectTo?: string; corrects?: string; reason?: string }) => Promise<void>;
}) {
  const { allowed, config, onAct } = props;
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (body: { type: string; redirectTo?: string; corrects?: string; reason?: string }) => {
    setBusy(true);
    await onAct(body);
    setOpen(null);
    setBusy(false);
  };
  if (allowed.length === 0) {
    return <p className="hint">The lifecycle rules allow {props.acting} no action on this referral now.</p>;
  }
  return (
    <div className="actions">
      <span>Actions the rules allow {props.acting}: </span>
      {allowed.map((a) =>
        a.type === "REDIRECT" || a.type === "DECLINE" || a.type === "CORRECTION" ? (
          <button key={a.type} disabled={busy} onClick={() => setOpen(open === a.type ? null : a.type)}>
            {ACTION_LABELS[a.type]}…
          </button>
        ) : (
          <button key={a.type} disabled={busy} onClick={() => void run({ type: a.type })}>
            {ACTION_LABELS[a.type]}
          </button>
        ),
      )}
      {open && (
        <DetailForm
          action={allowed.find((a) => a.type === open)!}
          reasons={config.reasonCodes[open as "REDIRECT" | "DECLINE" | "CORRECTION"]}
          timeline={props.timeline}
          busy={busy}
          onSubmit={run}
        />
      )}
    </div>
  );
}

function DetailForm(props: {
  action: AllowedAction;
  reasons: string[];
  timeline: Timeline;
  busy: boolean;
  onSubmit: (body: { type: string; redirectTo?: string; corrects?: string; reason?: string }) => Promise<void>;
}) {
  const { action } = props;
  const [reason, setReason] = useState(props.reasons[0] ?? "");
  const [target, setTarget] = useState(action.redirectTargets?.[0] ?? "");
  const [corrects, setCorrects] = useState(action.correctable?.[0] ?? "");
  const typeOf = (id: string) => props.timeline.events.find((e) => e.event.eventId === id)?.event.type ?? "";
  return (
    <form
      className="form detail"
      onSubmit={(e) => {
        e.preventDefault();
        void props.onSubmit({
          type: action.type,
          reason,
          ...(action.type === "REDIRECT" ? { redirectTo: target } : {}),
          ...(action.type === "CORRECTION" ? { corrects } : {}),
        });
      }}
    >
      {action.type === "REDIRECT" && (
        <label>
          Redirect to
          <select aria-label="Redirect to" value={target} onChange={(e) => setTarget(e.target.value)}>
            {action.redirectTargets!.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
      )}
      {action.type === "CORRECTION" && (
        <label>
          Event to correct
          <select aria-label="Event to correct" value={corrects} onChange={(e) => setCorrects(e.target.value)}>
            {action.correctable!.map((id) => (
              <option key={id} value={id}>
                {typeOf(id)} {shortId(id)}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Reason code
        <select aria-label="Reason code" value={reason} onChange={(e) => setReason(e.target.value)}>
          {props.reasons.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </label>
      <button type="submit" disabled={props.busy}>
        Submit {ACTION_LABELS[action.type]?.toLowerCase()}
      </button>
    </form>
  );
}
