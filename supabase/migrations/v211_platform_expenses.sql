-- v211: platform expenses (hosting, domain, SMS/OTP, APIs, marketing, salaries, other) for the finance dashboard.
-- A monthly/yearly recurring expense is counted once per occurrence inside the selected period.
CREATE TABLE IF NOT EXISTS public.platform_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  category text NOT NULL CHECK (category IN ('hosting','domain','sms_otp','apis','marketing','salaries','other')),
  amount numeric(12,2) NOT NULL CHECK (amount >= 0),
  expense_date date NOT NULL,
  recurrence text NOT NULL DEFAULT 'none' CHECK (recurrence IN ('none','monthly','yearly')),
  recurrence_end date,
  note text CHECK (note IS NULL OR length(note) <= 500),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_platform_expenses_date ON public.platform_expenses(expense_date);
ALTER TABLE public.platform_expenses ENABLE ROW LEVEL SECURITY;
-- no policies: only the service role (server routes) can read or write.
CALL public.audit_attach('platform_expenses', 'payment', 'expense', 'expense', '');
