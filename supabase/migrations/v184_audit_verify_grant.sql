-- v184: the integrity check (/api/admin/audit?verify=1) calls audit_verify_chain through the service role,
-- but v160 revoked EXECUTE from everyone else and the function was owned by postgres only, so the call failed.
GRANT EXECUTE ON FUNCTION public.audit_verify_chain(int) TO service_role;
