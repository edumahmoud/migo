UPDATE public.page_visits
   SET filtered = true
 WHERE filter_reason = 'datacenter';
