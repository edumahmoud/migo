/**
 * Whether sign-in by WhatsApp code is switched on.
 *
 * Sending a sign-in code to an account that is already verified is a policy change, so it ships
 * dark: the routes answer exactly as they would for an unknown account and send nothing unless
 * WA_LOGIN_ENABLED is explicitly 'true' in the environment. The sign-in panel reads the same flag
 * through /api/messaging/channel and falls back to the honest message, so live never shows a button
 * that cannot deliver.
 */
export function waLoginEnabled(): boolean {
  return process.env.WA_LOGIN_ENABLED === 'true';
}
