// ============================================================
// Guards for deleting a user from the admin surface (v341)
// ============================================================
// Two ways an admin could lock the platform out with one click:
//   - deleting their own account, which ends their own session's authority;
//   - deleting the last superadmin, which leaves nobody who can promote anyone.
// Both are refused here, with a message the admin can act on. Recovery after the
// fact needs the server secret behind /api/admin/bootstrap-superadmin, which is a
// developer task, not an admin one.
// ============================================================

export type UserDeleteRefusal = {
  ok: false;
  status: 403 | 409;
  error: string;
};

export type UserDeleteDecision = { ok: true } | UserDeleteRefusal;

export interface UserDeleteContext {
  callerId: string;
  targetId: string;
  targetRole: string | null;
  /** How many superadmins exist right now, including the target. */
  superadminCount: number;
}

export function decideUserDeletion({ callerId, targetId, targetRole, superadminCount }: UserDeleteContext): UserDeleteDecision {
  if (callerId === targetId) {
    return {
      ok: false,
      status: 403,
      error: 'لا يمكنك حذف حسابك الخاص. اطلب من مسؤول آخر حذفه إذا لزم.',
    };
  }

  if (targetRole === 'superadmin' && superadminCount <= 1) {
    return {
      ok: false,
      status: 409,
      error: 'لا يمكن حذف آخر حساب مدير عام على المنصة. أضف مديراً عاماً آخر أولاً ثم احذف هذا الحساب.',
    };
  }

  return { ok: true };
}
