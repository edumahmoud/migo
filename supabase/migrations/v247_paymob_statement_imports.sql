-- v247: remember which gateway statement files were already imported.
--
-- The reconciliation starts from the CSV the Paymob dashboard exports. Running
-- the same file twice would double the rows in any later comparison and hide
-- real differences, so every import records the file's name, its sha256 and the
-- period it covers. The unique hash is the guard: a file that was already
-- imported is refused before a single row is compared.
--
-- The file itself stays on the operator's machine (it holds real transaction
-- data); only its fingerprint and counts are stored here.

CREATE TABLE IF NOT EXISTS public.paymob_statement_imports (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  filename      TEXT NOT NULL,
  sha256        TEXT NOT NULL UNIQUE,
  period_from   DATE,
  period_to     DATE,
  rows          INTEGER NOT NULL DEFAULT 0,
  gross         NUMERIC(14,2) NOT NULL DEFAULT 0,
  refunded      NUMERIC(14,2) NOT NULL DEFAULT 0,
  diffs         INTEGER NOT NULL DEFAULT 0,
  imported_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  imported_by   TEXT
);

CREATE INDEX IF NOT EXISTS paymob_statement_imports_period_idx
  ON public.paymob_statement_imports (period_from DESC, period_to DESC);

ALTER TABLE public.paymob_statement_imports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.paymob_statement_imports FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.paymob_statement_imports TO service_role;

COMMENT ON TABLE public.paymob_statement_imports IS
  'One row per imported Paymob statement file, keyed by sha256, so the same export cannot be reconciled twice.';
