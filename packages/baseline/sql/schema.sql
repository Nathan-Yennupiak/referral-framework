-- Baseline database (SPEC.md Section 9; docs/plans/M2.md Section 2). Run by the custodian (database owner).
--
-- The application connects as referral_app, which may only INSERT and SELECT, except UPDATE on the derived
-- referral_state cache (B-Q2). Triggers reject UPDATE and DELETE by referral_app on the append-only tables.
-- The owner (custodian) can still bypass all of this. That is the realistic weakness under test: do NOT "fix" it.

CREATE TABLE registry (
  id         text PRIMARY KEY,
  entry      text NOT NULL                 -- canonical JSON of the registry entry
);

CREATE TABLE events (
  idx          bigint PRIMARY KEY,         -- global, gapless order (B-Q3)
  event_id     text NOT NULL UNIQUE,
  referral_id  text NOT NULL,
  event_text   text NOT NULL,              -- canonical JSON exactly as signed; not jsonb (jsonb re-orders keys)
  receipt_text text NOT NULL,              -- canonical JSON of the signed receipt, returned on resubmission
  committed_at timestamptz NOT NULL
);
CREATE INDEX events_by_referral ON events (referral_id, idx);

CREATE TABLE referral_state (              -- derived cache, recomputable from events
  referral_id   text PRIMARY KEY,
  state_text    text NOT NULL,             -- JSON of the ReferralState from common/lifecycle.ts
  from_facility text NOT NULL,
  to_facility   text NOT NULL,
  receivers     text[] NOT NULL,
  status        text NOT NULL,
  last_idx      bigint NOT NULL
);
CREATE INDEX referral_state_from ON referral_state (from_facility);
CREATE INDEX referral_state_receivers ON referral_state USING gin (receivers);

CREATE TABLE access_events (
  access_idx  bigint PRIMARY KEY,          -- gapless order of access events
  access_id   text NOT NULL UNIQUE,
  referral_id text NOT NULL,
  signed_text text NOT NULL,               -- canonical JSON of the signed access event
  recorded_at timestamptz NOT NULL
);
CREATE INDEX access_by_referral ON access_events (referral_id, access_idx);

CREATE TABLE exports (
  export_seq      bigint PRIMARY KEY,
  export_id       text NOT NULL UNIQUE,
  signed_manifest text NOT NULL,           -- canonical JSON of the signed manifest
  from_access_idx bigint NOT NULL,
  to_access_idx   bigint NOT NULL,
  content_text    text NOT NULL,
  created_at      timestamptz NOT NULL
);

CREATE TABLE export_deposits (             -- insert-only record of successful deposits in escrow
  export_id    text PRIMARY KEY REFERENCES exports (export_id),
  deposited_at timestamptz NOT NULL
);

CREATE TABLE audit_log (                   -- written only by trigger, on every insert
  audit_id   bigserial PRIMARY KEY,
  table_name text NOT NULL,
  row_key    text NOT NULL,
  actor      text NOT NULL,
  logged_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Every insert into an append-only table is logged. SECURITY DEFINER: referral_app cannot write audit_log itself.
CREATE FUNCTION audit_insert() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO audit_log (table_name, row_key, actor) VALUES (TG_TABLE_NAME, to_jsonb(NEW) ->> TG_ARGV[0], session_user);
  RETURN NEW;
END $$;

CREATE TRIGGER events_audit AFTER INSERT ON events FOR EACH ROW EXECUTE FUNCTION audit_insert('event_id');
CREATE TRIGGER access_audit AFTER INSERT ON access_events FOR EACH ROW EXECUTE FUNCTION audit_insert('access_id');
CREATE TRIGGER exports_audit AFTER INSERT ON exports FOR EACH ROW EXECUTE FUNCTION audit_insert('export_id');

-- Reject UPDATE and DELETE by the application role. The owner passes (the weakness under test).
CREATE FUNCTION reject_app_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'referral_app' THEN
    RAISE EXCEPTION 'append-only: % on % is not allowed for %', TG_OP, TG_TABLE_NAME, current_user;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON events FOR EACH ROW EXECUTE FUNCTION reject_app_change();
CREATE TRIGGER access_append_only BEFORE UPDATE OR DELETE ON access_events FOR EACH ROW EXECUTE FUNCTION reject_app_change();
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION reject_app_change();
CREATE TRIGGER exports_append_only BEFORE UPDATE OR DELETE ON exports FOR EACH ROW EXECUTE FUNCTION reject_app_change();
CREATE TRIGGER deposits_append_only BEFORE UPDATE OR DELETE ON export_deposits FOR EACH ROW EXECUTE FUNCTION reject_app_change();
CREATE TRIGGER state_no_delete BEFORE DELETE ON referral_state FOR EACH ROW EXECUTE FUNCTION reject_app_change();

-- Privileges of the application role.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO referral_app;
GRANT SELECT ON registry, events, referral_state, access_events, exports, export_deposits, audit_log TO referral_app;
GRANT INSERT ON events, referral_state, access_events, exports, export_deposits TO referral_app;
GRANT UPDATE ON referral_state TO referral_app;   -- B-Q2: the derived cache only
