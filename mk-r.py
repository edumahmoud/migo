import json
OID = "b898f952-f400-4e23-bc7f-ff669430ef14"
sql = (
    "do $x$ declare m text; begin "
    "select jsonb_build_object("
    "'latest_order', (select to_jsonb(o) from (select id, amount, grand_total, currency, status, plan_id, plan_duration_days, subject_id, created_at from public.orders order by created_at desc limit 1) o), "
    "'latest_ledger', (select jsonb_build_object('order_id', l.order_id, 'gross', l.gross_amount, 'fee', l.gateway_fee, 'src', l.gateway_fee_source, 'mode', l.gateway_fee_mode, 'fee_teacher', l.gateway_fee_teacher, 'fee_platform', l.gateway_fee_platform, 'platform_share', l.platform_share, 'teacher_share', l.teacher_share, 'created', l.created_at) from public.financial_ledger l order by l.created_at desc limit 1), "
    "'latest_order_fees', (select coalesce(jsonb_agg(jsonb_build_object('code', f.code, 'charge_mode', f.charge_mode, 'calc', f.calculated_amount, 'teacher_pct', f.teacher_share_percent)), '[]'::jsonb) from public.order_fees f where f.order_id = (select id from public.orders order by created_at desc limit 1)), "
    "'old_order', (select jsonb_build_object('id', o.id, 'status', o.status, 'amount', o.amount, 'subject_id', o.subject_id, 'created', o.created_at, 'subject_exists', exists(select 1 from public.subjects s where s.id = o.subject_id), 'payments', (select count(*) from public.payments p where p.order_id = o.id), 'ledger_rows', (select count(*) from public.financial_ledger l2 where l2.order_id = o.id)) from public.orders o where o.id = '" + OID + "'), "
    "'fee_catalog', (select coalesce(jsonb_agg(jsonb_build_object('code', code, 'charge_mode', charge_mode, 'value', value, 'teacher_pct', teacher_share_percent, 'active', is_active)), '[]'::jsonb) from public.fee_catalog)"
    ")::text into m; "
    "raise exception 'R %', m; end $x$;"
)
open('/tmp/setr.js', 'w').write('const ed=globalThis.monaco.editor.getEditors()[0]; ed.setValue(' + json.dumps(sql) + '); return "ok";')
print('ok')
