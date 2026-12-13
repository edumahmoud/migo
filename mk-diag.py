import json
q = chr(39)
sql = (
    "do $x$ declare r text; g text; begin "
    "select coalesce(string_agg(o.id::text || " + q + " status=" + q + " || o.status || " + q + " amount=" + q + " || o.amount::text || "
    + q + " grand=" + q + " || coalesce(o.grand_total::text, " + q + "null" + q + ") || " + q + " plan=" + q + " || coalesce(o.plan_id::text, " + q + "-" + q + ") || "
    + q + " days=" + q + " || coalesce(o.plan_duration_days::text, " + q + "-" + q + ") || " + q + " gw=" + q + " || coalesce(o.gateway_id::text, " + q + "-" + q + ") || "
    + q + " at=" + q + " || o.created_at::text, " + q + " | " + q + "), " + q + "none" + q + ") "
    "from (select * from public.orders order by created_at desc limit 3) o into r; "
    "select coalesce(jsonb_agg(to_jsonb(pg) - " + q + "credentials" + q + " - " + q + "configuration" + q + "), " + q + "[]" + q + "::jsonb)::text "
    "from public.payment_gateways pg into g; "
    "raise exception " + q + "DB orders[%] gateways[%]" + q + ", r, g; end $x$;"
)
open('/tmp/setdiag.js', 'w').write('const ed=globalThis.monaco.editor.getEditors()[0]; ed.setValue(' + json.dumps(sql) + '); return "len=" + ed.getModel().getValue().length;')
print(sql[:100])
