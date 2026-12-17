// ============================================================
// Supabase-backed store for Google OAuth state nonces (v333)
// ============================================================
import { supabaseServer } from '@/lib/supabase-server';
import type { OAuthStateStore } from './oauth-state';

export const supabaseOAuthStateStore: OAuthStateStore = {
  async save(nonce, userId, expiresAt) {
    const { error } = await supabaseServer
      .from('google_oauth_states')
      .insert({ nonce, user_id: userId, expires_at: expiresAt });
    if (error) {
      throw new Error(`Failed to store Google OAuth state: ${error.message}`);
    }
  },

  async claim(nonce) {
    const { data, error } = await supabaseServer.rpc('claim_google_oauth_state', { p_nonce: nonce });
    if (error) {
      console.error('[google-oauth-state] claim failed', error.message);
      return false;
    }
    return data === true;
  },
};
