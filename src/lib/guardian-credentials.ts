/**
 * Issuing, rotating and disabling a guardian's login.
 *
 * The plaintext password exists only in this module's return value, long enough
 * to be delivered once. Only the bcrypt hash is stored, so a password can never
 * be shown again: a rotation replaces it and delivers a new one.
 */
import { supabaseServer } from '@/lib/supabase-server';
import { isMailConfigured, sendMail } from '@/lib/email/mailer';
import { isBotConfigured, sendBotMessage } from '@/lib/telegram-bot';
import { generateGuardianPassword, hashGuardianPassword } from '@/lib/guardian-auth';

export type GuardianChannel = 'telegram' | 'email' | 'manual';

export interface IssueOutcome {
  ok: boolean;
  login_code: string;
  /** Present only when there was no channel to deliver on: show it once, then it is gone. */
  password: string | null;
  channel: GuardianChannel;
  delivery_error?: string;
}

interface StudentForGuardian { id: string; name: string | null; email: string | null }

async function studentOf(studentId: string): Promise<StudentForGuardian | null> {
  const { data } = await supabaseServer
    .from('users')
    .select('id, name, email')
    .eq('id', studentId)
    .maybeSingle();
  return (data as StudentForGuardian | null) ?? null;
}

/** The verified Telegram chat of a student, if the bot ever verified them. */
async function verifiedChatId(studentId: string): Promise<number | null> {
  const { data } = await supabaseServer
    .from('otp_codes')
    .select('telegram_chat_id')
    .eq('user_id', studentId)
    .eq('status', 'verified')
    .not('telegram_chat_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const id = (data as { telegram_chat_id: string | null } | null)?.telegram_chat_id;
  return id ? Number(id) : null;
}

function credentialsMessage(code: string, password: string): { html: string; text: string; subject: string } {
  const subject = 'بيانات الدخول إلى حساب ولي الأمر على AttenDo';
  const text = [
    'بيانات الدخول إلى حساب ولي الأمر على AttenDo:',
    `الرمز: ${code}`,
    `كلمة المرور: ${password}`,
    '',
    'افتح صفحة ولي الأمر من المنصة ثم أدخل الرمز وكلمة المرور.',
    'إذا لم تكن أنت من طلب ذلك، فبادر بإبلاغ الطالب أو المعلم لتغيير البيانات.',
  ].join('\n');
  const html = `<div dir="rtl" style="font-family:system-ui,sans-serif">
    <h2 style="margin:0 0 12px">بيانات الدخول إلى حساب ولي الأمر</h2>
    <p style="margin:0 0 8px">الرمز: <b style="font-size:18px">${code}</b></p>
    <p style="margin:0 0 8px">كلمة المرور: <b style="font-size:18px">${password}</b></p>
    <p style="margin:12px 0 0;color:#555">إذا لم تكن أنت من طلب ذلك، فبادر بإبلاغ الطالب أو المعلم لتغيير البيانات.</p>
  </div>`;
  return { html, text, subject };
}

async function audit(params: {
  action: string;
  actorId: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  studentId: string;
  studentLabel: string;
  after?: Record<string, unknown>;
  outcome?: 'success' | 'failure';
}): Promise<void> {
  try {
    await supabaseServer.from('audit_events').insert({
      category: 'guardian',
      action: params.action,
      outcome: params.outcome ?? 'success',
      severity: 'notice',
      actor_id: params.actorId,
      actor_email: params.actorEmail ?? null,
      actor_role: params.actorRole ?? null,
      target_type: 'guardian_account',
      target_id: params.studentId,
      target_label: params.studentLabel,
      after_data: params.after ?? null,
    });
  } catch (err) {
    console.error('[guardian-credentials] audit failed:', err);
  }
}

/** Creates the row for a student that somehow has none (older data, role change). */
export async function ensureGuardianForStudent(studentId: string): Promise<string | null> {
  const { data } = await supabaseServer
    .from('guardian_accounts')
    .select('id')
    .eq('student_id', studentId)
    .maybeSingle();
  if (data) return (data as { id: string }).id;
  const { data: code } = await supabaseServer.rpc('next_guardian_code');
  const loginCode = typeof code === 'string' ? code : null;
  if (!loginCode) return null;
  const { data: created } = await supabaseServer
    .from('guardian_accounts')
    .insert({ student_id: studentId, login_code: loginCode })
    .select('id')
    .maybeSingle();
  return (created as { id: string } | null)?.id ?? null;
}

/**
 * Issues (first time) or rotates the guardian login of a student.
 * Rotation changes code AND password, bumps the session epoch (every open
 * guardian session dies) and delivers the new pair on the same channel.
 */
export async function issueGuardianCredentials(params: {
  studentId: string;
  actorId: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  mode: 'initial' | 'rotate';
}): Promise<IssueOutcome | null> {
  const student = await studentOf(params.studentId);
  if (!student) return null;

  const guardianId = await ensureGuardianForStudent(params.studentId);
  if (!guardianId) return null;

  const { data: current } = await supabaseServer
    .from('guardian_accounts')
    .select('id, login_code, session_epoch, status')
    .eq('id', guardianId)
    .maybeSingle();
  const row = current as { id: string; login_code: string; session_epoch: number; status: string } | null;
  if (!row) return null;

  let loginCode = row.login_code;
  if (params.mode === 'rotate') {
    const { data: fresh } = await supabaseServer.rpc('next_guardian_code');
    if (typeof fresh === 'string' && fresh) loginCode = fresh;
  }

  const password = generateGuardianPassword();
  const passwordHash = await hashGuardianPassword(password);

  // Delivery first: if nothing can carry it, the caller shows it once.
  const chatId = await verifiedChatId(student.id);
  let channel: GuardianChannel = 'manual';
  let deliveryError: string | undefined;

  const message = credentialsMessage(loginCode, password);
  if (chatId && isBotConfigured()) {
    const sent = await sendBotMessage(
      chatId,
      `<b>بيانات الدخول إلى حساب ولي الأمر</b>\nالرمز: <code>${loginCode}</code>\nكلمة المرور: <code>${password}</code>\n\nإذا لم تكن أنت من طلب ذلك، فبادر بإبلاغ الطالب أو المعلم فورًا.`,
      undefined,
      'HTML',
    );
    if (sent.sent) channel = 'telegram';
    else deliveryError = sent.error;
  }
  if (channel === 'manual' && student.email && isMailConfigured()) {
    const sent = await sendMail({ to: student.email, subject: message.subject, html: message.html, text: message.text });
    if (sent.ok) channel = 'email';
    else deliveryError = sent.error;
  }

  const nowIso = new Date().toISOString();
  const { error } = await supabaseServer
    .from('guardian_accounts')
    .update({
      login_code: loginCode,
      password_hash: passwordHash,
      session_epoch: row.session_epoch + 1,
      credentials_issued_at: nowIso,
      delivered_at: channel === 'manual' ? null : nowIso,
      delivered_channel: channel,
      rotated_by: params.actorId,
      failed_attempts: 0,
      locked_until: null,
      updated_at: nowIso,
    })
    .eq('id', guardianId);
  if (error) {
    console.error('[guardian-credentials] update failed:', error.message);
    return null;
  }

  await audit({
    action: params.mode === 'rotate' ? 'guardian_credentials_rotated' : 'guardian_credentials_issued',
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    studentId: student.id,
    studentLabel: student.name ?? student.id,
    after: { login_code: loginCode, channel, delivery_error: deliveryError ?? null },
    outcome: deliveryError ? 'failure' : 'success',
  });

  return { ok: true, login_code: loginCode, password: channel === 'manual' ? password : null, channel, delivery_error: deliveryError };
}

export async function setGuardianStatus(params: {
  studentId: string;
  status: 'active' | 'disabled';
  actorId: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
}): Promise<boolean> {
  const student = await studentOf(params.studentId);
  if (!student) return false;
  const guardianId = await ensureGuardianForStudent(params.studentId);
  if (!guardianId) return false;

  const { data: current } = await supabaseServer
    .from('guardian_accounts')
    .select('session_epoch')
    .eq('id', guardianId)
    .maybeSingle();
  const epoch = (current as { session_epoch: number } | null)?.session_epoch ?? 0;

  // Disabling bumps the epoch too, so an open session stops immediately.
  const { error } = await supabaseServer
    .from('guardian_accounts')
    .update({
      status: params.status,
      session_epoch: params.status === 'disabled' ? epoch + 1 : epoch,
      updated_at: new Date().toISOString(),
    })
    .eq('id', guardianId);
  if (error) return false;

  await audit({
    action: params.status === 'disabled' ? 'guardian_account_disabled' : 'guardian_account_enabled',
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    studentId: student.id,
    studentLabel: student.name ?? student.id,
    after: { status: params.status },
  });
  return true;
}

export interface GuardianActor { id: string; role: string; email: string | null }

/**
 * Who may manage a student's guardian login: the student, an admin, a teacher
 * linked to the student (or teaching a course the student is in), and the
 * registration agent who enrolled them. Nobody else.
 */
export async function canManageGuardian(actor: GuardianActor, studentId: string): Promise<boolean> {
  if (actor.id === studentId) return true;
  if (actor.role === 'admin' || actor.role === 'superadmin') return true;

  if (actor.role === 'teacher') {
    const { data: link } = await supabaseServer
      .from('teacher_student_links')
      .select('id')
      .eq('teacher_id', actor.id)
      .eq('student_id', studentId)
      .eq('status', 'approved')
      .maybeSingle();
    if (link) return true;

    const { data: ownSubjects } = await supabaseServer
      .from('subjects')
      .select('id')
      .eq('teacher_id', actor.id);
    const ids = (ownSubjects ?? []).map((s: { id: string }) => s.id);
    if (ids.length === 0) return false;
    const { data: enrollment } = await supabaseServer
      .from('subject_students')
      .select('id')
      .eq('student_id', studentId)
      .in('subject_id', ids)
      .limit(1)
      .maybeSingle();
    return !!enrollment;
  }

  if (actor.role === 'registration_agent' || actor.role === 'agent') {
    const { data: agentRow } = await supabaseServer
      .from('registration_agents')
      .select('id')
      .eq('user_id', actor.id)
      .maybeSingle();
    const agentId = (agentRow as { id: string } | null)?.id;
    if (!agentId) return false;
    const { data: enrolled } = await supabaseServer
      .from('subject_students')
      .select('id')
      .eq('student_id', studentId)
      .eq('enrollment_agent_id', agentId)
      .limit(1)
      .maybeSingle();
    return !!enrolled;
  }

  return false;
}
