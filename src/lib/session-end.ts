/**
 * End this device's session on the server, before a global sign-out.
 *
 * The two sign-outs after a password change are global on purpose. A global
 * sign-out alone leaves this device's own session row open in the registry, so the
 * account looks occupied by a session nobody is using any more. Ending it first
 * keeps the record honest.
 *
 * Never throws: the global sign-out that follows is what actually signs the user
 * out, and it must not be skipped because this call failed.
 */
export interface SessionEndingClient {
  auth: {
    getSession: () => Promise<{ data: { session?: { access_token?: string } | null } }>;
  };
}

export async function endThisSessionFirst(client: SessionEndingClient): Promise<boolean> {
  try {
    const { data } = await client.auth.getSession();
    const token = data.session?.access_token;
    if (!token) return false;
    const res = await fetch('/api/auth/session/end', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      keepalive: true,
    });
    return res.ok;
  } catch {
    return false;
  }
}
