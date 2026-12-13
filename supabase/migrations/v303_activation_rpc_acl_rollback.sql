-- Rollback for v303: put the function back to the Postgres default, EXECUTE to
-- PUBLIC, which is the state it was in before.

grant execute on function public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text,text) to public;

revoke execute on function public.activate_subscription_after_payment(uuid,text,numeric,text,text,jsonb,uuid,integer,numeric,text,text) from service_role;
