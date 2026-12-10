-- v268: replace the advisory lock with a row claim, and make one active attempt
-- per order a database guarantee.
--
-- v267 used pg_try_advisory_lock, which belongs to a database session. The route
-- runs over PostgREST's connection pool, so the lock and the unlock could land on
-- different backends: either the lock protects nothing, or it is never released
-- and every later run skips itself. A row with an expiry cannot do either.

ALTER TABLE public.cron_heartbeats ADD COLUMN IF NOT EXISTS locked_until timestamptz;

-- Two taps on Pay could insert two active attempts for one order. The partial
-- index makes the second insert fail, so the application's claim and the database
-- agree on what "one attempt at a time" means.
UPDATE public.order_payment_attempts a
   SET state = 'superseded', superseded_at = now()
 WHERE a.state = 'active'
   AND EXISTS (
     SELECT 1 FROM public.order_payment_attempts b
      WHERE b.order_id = a.order_id AND b.state = 'active' AND b.id <> a.id
        AND b.created_at > a.created_at
   );

CREATE UNIQUE INDEX IF NOT EXISTS uq_order_payment_attempts_active
  ON public.order_payment_attempts(order_id)
  WHERE state = 'active';
