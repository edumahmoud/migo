/**
 * Whether Coins may be switched on in an environment at all.
 *
 * The blocker is the legacy client: a course exam graded from an app build that sends no quiz id
 * cannot be told apart from a study quiz. Charging it would take coins for an exam the user was
 * promised would be free; treating it as free would give AI away to anyone who omits the id.
 * Neither is acceptable, so Coins stays off until every client sends a quizId — and the switch
 * that made unlabelled calls free (COINS_LEGACY_FREE_UNKNOWN) is itself the evidence that some
 * client still does not.
 */
export interface RolloutState {
  enabled: boolean;
  blockers: string[];
}

export function coinsRolloutState(): RolloutState {
  const blockers: string[] = [];
  if (process.env.COINS_LEGACY_FREE_UNKNOWN === 'true') {
    blockers.push(
      'COINS_LEGACY_FREE_UNKNOWN is on: clients still send no quiz id, so a course exam cannot be told from a study quiz.',
    );
  }
  if (process.env.COINS_ALLOW_UNVERIFIED_EXAMS === 'true') {
    blockers.push('COINS_ALLOW_UNVERIFIED_EXAMS is on: exam grading without verified course context would be metered.');
  }
  return { enabled: process.env.COINS_ENABLED === 'true' && blockers.length === 0, blockers };
}
