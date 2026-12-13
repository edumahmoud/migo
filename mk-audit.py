import json
q = chr(39)
OID = "'b898f952-f400-4e23-bc7f-ff669430ef14'"
inner = ("select coalesce(jsonb_agg(jsonb_build_object("
         "'at', a.created_at, 'action', a.action, 'outcome', a.outcome, 'reason', a.reason, "
         "'code', a.metadata->>'error_code', 'msg', left(a.metadata->>'message', 400))), '[]'::jsonb)::text "
         "from (select * from public.audit_events where target_id = " + OID + " order by created_at desc limit 6) a")
sql = "do $x$ declare r text; begin " + inner + " into r; raise exception 'AUDIT %', r; end $x$;"
open('/tmp/setaudit.js', 'w').write('const ed=globalThis.monaco.editor.getEditors()[0]; ed.setValue(' + json.dumps(sql) + '); return "len=" + ed.getModel().getValue().length;')
print(sql)
