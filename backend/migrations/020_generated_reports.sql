-- PDFs built on deploy / API boot for the current calendar quarter (Kigali).
CREATE TABLE IF NOT EXISTS generated_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('executive', 'partner')),
  period_key TEXT NOT NULL,
  range_from TIMESTAMPTZ NOT NULL,
  range_to TIMESTAMPTZ NOT NULL,
  filename TEXT NOT NULL,
  pdf BYTEA NOT NULL,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, kind, period_key)
);

CREATE INDEX IF NOT EXISTS generated_reports_project_idx
  ON generated_reports (project_id, generated_at DESC);
