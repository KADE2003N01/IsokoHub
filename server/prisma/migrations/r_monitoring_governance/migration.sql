-- r_monitoring_governance — proactive monitoring, investigations, evidence, enforcement and
-- appeals (directive §H), implemented 2026-12-14. New tables and triggers only.
-- Rule lifecycle: OBSERVATION -> SHADOW -> REVIEW -> ACTIVE -> RETIRED. Stage changes are
-- explicit (never automatic) and audited by the application.
-- Rollback: drop the triggers, functions and tables created here.

CREATE TABLE "MonitoringRule" (
  "key"              TEXT PRIMARY KEY,
  "name"             TEXT NOT NULL,
  "description"      TEXT NOT NULL,
  "category"         TEXT NOT NULL,
  "severity"         TEXT NOT NULL DEFAULT 'MEDIUM' CHECK ("severity" IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  "stage"            TEXT NOT NULL DEFAULT 'OBSERVATION' CHECK ("stage" IN ('OBSERVATION', 'SHADOW', 'REVIEW', 'ACTIVE', 'RETIRED')),
  "params"           JSONB NOT NULL DEFAULT '{}',
  "created_at"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "stage_changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "stage_changed_by_label" TEXT,
  "last_evaluated_at" TIMESTAMP(3)
);

-- One observation of a rule matching a subject. "fingerprint" de-duplicates repeated
-- evaluations of the same condition within the rule's window.
CREATE TABLE "MonitoringSignal" (
  "id"            SERIAL PRIMARY KEY,
  "rule_key"      TEXT NOT NULL REFERENCES "MonitoringRule"("key") ON UPDATE CASCADE,
  "rule_stage"    TEXT NOT NULL,
  "subject_type"  TEXT NOT NULL,
  "subject_id"    TEXT,
  "summary"       TEXT NOT NULL,
  "metrics"       JSONB NOT NULL DEFAULT '{}',
  "fingerprint"   TEXT NOT NULL UNIQUE,
  "observed_at"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "MonitoringSignal_rule_key_observed_at_idx" ON "MonitoringSignal"("rule_key", "observed_at");

CREATE TABLE "MonitoringAlert" (
  "id"              SERIAL PRIMARY KEY,
  "signal_id"       INTEGER NOT NULL UNIQUE REFERENCES "MonitoringSignal"("id") ON UPDATE CASCADE,
  "rule_key"        TEXT NOT NULL REFERENCES "MonitoringRule"("key") ON UPDATE CASCADE,
  "severity"        TEXT NOT NULL,
  "status"          TEXT NOT NULL DEFAULT 'OPEN' CHECK ("status" IN ('OPEN', 'ACKNOWLEDGED', 'DISMISSED', 'ESCALATED')),
  "created_at"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "handled_at"      TIMESTAMP(3),
  "handled_by_label" TEXT,
  "handling_note"   TEXT,
  "investigation_id" INTEGER
);
CREATE INDEX "MonitoringAlert_status_created_at_idx" ON "MonitoringAlert"("status", "created_at");

CREATE TABLE "Investigation" (
  "id"              SERIAL PRIMARY KEY,
  "reference"       TEXT NOT NULL UNIQUE,
  "title"           TEXT NOT NULL,
  "subject_type"    TEXT NOT NULL,
  "subject_id"      TEXT,
  "status"          TEXT NOT NULL DEFAULT 'OPEN' CHECK ("status" IN ('OPEN', 'IN_REVIEW', 'FINDINGS_RECORDED', 'CLOSED')),
  "opened_at"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "opened_by_label" TEXT NOT NULL,
  "assigned_to_label" TEXT,
  "finding"         TEXT,
  "outcome"         TEXT CHECK ("outcome" IS NULL OR "outcome" IN ('CONFIRMED', 'NOT_CONFIRMED', 'FALSE_POSITIVE', 'INCONCLUSIVE')),
  "resolution"      TEXT,
  "closed_at"       TIMESTAMP(3),
  "closed_by_label" TEXT
);
CREATE INDEX "Investigation_status_opened_at_idx" ON "Investigation"("status", "opened_at");
ALTER TABLE "MonitoringAlert" ADD CONSTRAINT "MonitoringAlert_investigation_id_fkey"
  FOREIGN KEY ("investigation_id") REFERENCES "Investigation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Evidence is preserved exactly as captured: append-only, hashed.
CREATE TABLE "InvestigationEvidence" (
  "id"               SERIAL PRIMARY KEY,
  "investigation_id" INTEGER NOT NULL REFERENCES "Investigation"("id") ON UPDATE CASCADE,
  "kind"             TEXT NOT NULL CHECK ("kind" IN ('SIGNAL', 'AUDIT_EXTRACT', 'RECORD_SNAPSHOT', 'NOTE')),
  "description"      TEXT NOT NULL,
  "content"          JSONB NOT NULL,
  "sha256"           TEXT NOT NULL,
  "captured_at"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "captured_by_label" TEXT NOT NULL
);
CREATE INDEX "InvestigationEvidence_investigation_id_idx" ON "InvestigationEvidence"("investigation_id");
CREATE OR REPLACE FUNCTION isokohub_evidence_append_only() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'InvestigationEvidence is append-only';
END;
$$;
CREATE TRIGGER "InvestigationEvidence_append_only" BEFORE UPDATE OR DELETE ON "InvestigationEvidence" FOR EACH ROW EXECUTE FUNCTION isokohub_evidence_append_only();
CREATE TRIGGER "InvestigationEvidence_no_truncate" BEFORE TRUNCATE ON "InvestigationEvidence" FOR EACH STATEMENT EXECUTE FUNCTION isokohub_evidence_append_only();

CREATE TABLE "EnforcementAction" (
  "id"               SERIAL PRIMARY KEY,
  "investigation_id" INTEGER NOT NULL REFERENCES "Investigation"("id") ON UPDATE CASCADE,
  "subject_type"     TEXT NOT NULL,
  "subject_id"       TEXT NOT NULL,
  "action"           TEXT NOT NULL CHECK ("action" IN ('WARNING', 'VENDOR_LOCAL_SUSPENSION', 'REVIEW_HIDE', 'ACCOUNT_SUSPENSION', 'OTHER')),
  "status"           TEXT NOT NULL DEFAULT 'PROPOSED' CHECK ("status" IN ('PROPOSED', 'APPROVED', 'APPLIED', 'REJECTED', 'REVERSED')),
  "reason"           TEXT NOT NULL,
  "proposed_at"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "proposed_by_label" TEXT NOT NULL,
  "approved_at"      TIMESTAMP(3),
  "approved_by_label" TEXT,
  "applied_at"       TIMESTAMP(3),
  "reversed_at"      TIMESTAMP(3),
  "reversed_reason"  TEXT
);
CREATE INDEX "EnforcementAction_status_idx" ON "EnforcementAction"("status");

CREATE TABLE "EnforcementAppeal" (
  "id"                 SERIAL PRIMARY KEY,
  "enforcement_id"     INTEGER NOT NULL REFERENCES "EnforcementAction"("id") ON UPDATE CASCADE,
  "status"             TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK ("status" IN ('SUBMITTED', 'UNDER_REVIEW', 'UPHELD', 'OVERTURNED')),
  "statement"          TEXT NOT NULL,
  "submitted_at"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "recorded_by_label"  TEXT NOT NULL,
  "decided_at"         TIMESTAMP(3),
  "decided_by_label"   TEXT,
  "decision_reason"    TEXT
);
CREATE INDEX "EnforcementAppeal_status_idx" ON "EnforcementAppeal"("status");
