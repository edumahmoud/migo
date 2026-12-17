import { API_ERRORS } from '@/lib/api-errors';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, requireTeacher, authErrorResponse } from '@/lib/auth-helpers';
import { notifyUser, notifyUsers, getStudentIds, insertNotificationsAndPush } from '@/lib/notifications-service';
import { supabaseServer } from '@/lib/supabase-server';

// ─── POST handler ───

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { action } = body;

    // Determine which actions require teacher role
    const teacherOnlyActions = ['assignment_created', 'attendance_started', 'public_note_created', 'lecture_created', 'assignment_graded', 'poll_created', 'quiz_created'];

    // Authenticate based on action type
    let authResult;
    if (teacherOnlyActions.includes(action)) {
      authResult = await requireTeacher(request);
    } else {
      authResult = await authenticateRequest(request);
    }
    if (!authResult.success) {
      return authErrorResponse(authResult);
    }

    switch (action) {
      // ─── 1) Teacher creates a new assignment → notify all students ───
      case 'assignment_created': {
        const { subjectId, assignmentTitle, teacherName } = body;
        if (!subjectId || !assignmentTitle) {
          return NextResponse.json({ error: API_ERRORS.MISSING_REQUIRED_FIELDS, code: 'MISSING_REQUIRED_FIELDS' }, { status: 400 });
        }

        const studentIds = await getStudentIds(subjectId);
        await notifyUsers(
          studentIds,
          'assignment',
          'مهمة جديدة',
          `أنشأ المعلم ${teacherName || 'المعلم'} مهمة "${assignmentTitle}"`,
          `subject:${subjectId}:assignments`
        );
        return NextResponse.json({ success: true, notified: studentIds.length });
      }

      // ─── 2) Student submits an assignment → notify teacher ───
      case 'assignment_submitted': {
        const { assignmentId, teacherId, studentName, assignmentTitle } = body;
        if (!teacherId || !assignmentTitle) {
          return NextResponse.json({ error: API_ERRORS.MISSING_REQUIRED_FIELDS, code: 'MISSING_REQUIRED_FIELDS' }, { status: 400 });
        }

        const { subjectId: submittedSubjectId } = body;
        const submittedLink = submittedSubjectId ? `subject:${submittedSubjectId}:assignments` : `assignment:${assignmentId}`;

        await notifyUser(
          teacherId,
          'assignment',
          'تسليم مهمة جديد',
          `سلم الطالب ${studentName || 'طالب'} مهمة "${assignmentTitle}"`,
          submittedLink
        );
        return NextResponse.json({ success: true });
      }

      // ─── 3) Teacher grades a submission → notify the student ───
      case 'assignment_graded': {
        const { studentId, assignmentTitle, score, maxScore, teacherName, subjectId: gradedSubjectId } = body;
        if (!studentId || !assignmentTitle) {
          return NextResponse.json({ error: API_ERRORS.MISSING_REQUIRED_FIELDS, code: 'MISSING_REQUIRED_FIELDS' }, { status: 400 });
        }

        const scoreText = score !== undefined && maxScore !== undefined
          ? ` (${score}/${maxScore})`
          : '';

        const gradedLink = gradedSubjectId ? `subject:${gradedSubjectId}:assignments` : 'assignments';

        await notifyUser(
          studentId,
          'grade',
          'تم تقييم مهمة',
          `قيّم المعلم ${teacherName || 'المعلم'} مهمتك "${assignmentTitle}"${scoreText}`,
          gradedLink
        );
        return NextResponse.json({ success: true });
      }

      // ─── 4) Teacher starts attendance session → notify all students ───
      case 'attendance_started': {
        const { subjectId, subjectName, lectureTitle, teacherName } = body;
        if (!subjectId) {
          return NextResponse.json({ error: API_ERRORS.MISSING_REQUIRED_FIELDS, code: 'MISSING_REQUIRED_FIELDS' }, { status: 400 });
        }

        const studentIds = await getStudentIds(subjectId);
        const lectureText = lectureTitle ? ` "${lectureTitle}"` : '';
        await notifyUsers(
          studentIds,
          'attendance',
          'بدأت جلسة حضور',
          `بدأ المعلم ${teacherName || 'المعلم'} جلسة حضور${lectureText} في مقرر "${subjectName || 'المقرر'}"`,
          `subject:${subjectId}:lectures`
        );
        return NextResponse.json({ success: true, notified: studentIds.length });
      }

      // ─── 5) Teacher creates a public note → notify all students ───
      case 'public_note_created': {
        const { subjectId, notePreview, teacherName } = body;
        if (!subjectId) {
          return NextResponse.json({ error: API_ERRORS.MISSING_REQUIRED_FIELDS, code: 'MISSING_REQUIRED_FIELDS' }, { status: 400 });
        }

        const studentIds = await getStudentIds(subjectId);
        const previewText = notePreview ? `: ${notePreview}` : '';
        await notifyUsers(
          studentIds,
          'system',
          'ملاحظة جديدة',
          `نشر المعلم ${teacherName || 'المعلم'} ملاحظة جديدة${previewText}`,
          `subject:${subjectId}:notes`
        );
        return NextResponse.json({ success: true, notified: studentIds.length });
      }

      // ─── 6) Teacher creates a new lecture → notify all students ───
      case 'lecture_created': {
        const { subjectId, lectureTitle, teacherName, lectureDate, lectureTime } = body;
        if (!subjectId) {
          return NextResponse.json({ error: API_ERRORS.MISSING_REQUIRED_FIELDS, code: 'MISSING_REQUIRED_FIELDS' }, { status: 400 });
        }

        const studentIds = await getStudentIds(subjectId);
        const titleText = lectureTitle ? ` "${lectureTitle}"` : '';

        // Format date and time together
        let dateTimeText = '';
        if (lectureDate && lectureTime) {
          try {
            const formattedDate = new Date(lectureDate).toLocaleDateString('ar-SA', { year: 'numeric', month: 'short', day: 'numeric' });
            const [h, m] = lectureTime.split(':').map(Number);
            const period = h >= 12 ? 'م' : 'ص';
            const hour12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
            const timeStr = `${hour12}:${m.toString().padStart(2, '0')} ${period}`;
            dateTimeText = ` (${formattedDate} - ${timeStr})`;
          } catch {
            dateTimeText = ` (${lectureDate} - ${lectureTime})`;
          }
        } else if (lectureDate) {
          try {
            const formattedDate = new Date(lectureDate).toLocaleDateString('ar-SA', { year: 'numeric', month: 'short', day: 'numeric' });
            dateTimeText = ` (${formattedDate})`;
          } catch {
            dateTimeText = ` (${lectureDate})`;
          }
        } else if (lectureTime) {
          try {
            const [h, m] = lectureTime.split(':').map(Number);
            const period = h >= 12 ? 'م' : 'ص';
            const hour12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
            dateTimeText = ` (${hour12}:${m.toString().padStart(2, '0')} ${period})`;
          } catch {
            dateTimeText = ` (${lectureTime})`;
          }
        }

        const notifTitle = 'محاضرة جديدة';
        const notifMessage = `أنشأ المعلم ${teacherName || 'المعلم'} محاضرة${titleText}${dateTimeText}`;
        const notifLink = `subject:${subjectId}:lectures`;

        await notifyUsers(studentIds, 'lecture', notifTitle, notifMessage, notifLink);

        console.log(`[notify] lecture_created: notified ${studentIds.length} students for subject ${subjectId}`);
        return NextResponse.json({ success: true, notified: studentIds.length });
      }

      // ─── 7) Chat message notification ───
      case 'chat_message': {
        const { recipientId, senderName, groupName, conversationId } = body;
        if (!recipientId) {
          return NextResponse.json({ error: API_ERRORS.RECIPIENT_ID_REQUIRED, code: 'RECIPIENT_ID_REQUIRED' }, { status: 400 });
        }

        const chatLink = conversationId ? `chat:${conversationId}` : 'chat';
        // No message content in the notification: only who it is from and how many are waiting.
        const from = String(groupName || senderName || 'مستخدم').slice(0, 80);
        const { count: unreadBefore } = await supabaseServer
          .from('notifications')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', recipientId)
          .eq('type', 'chat')
          .eq('link', chatLink)
          .eq('read', false);
        const n = (unreadBefore ?? 0) + 1;
        const text = n === 1 ? `لديك رسالة من ${from}` : `لديك ${n} رسائل من ${from}`;

        // Direct insert (no content dedup): the text repeats, but every message should still reach the phone.
        await insertNotificationsAndPush([recipientId], 'chat', 'رسالة جديدة', text, chatLink);
        return NextResponse.json({ success: true });
      }

      // ─── 8) Team message (teacher sends note to a group) ───
      case 'team_message': {
        const { studentIds: teamStudentIds, message: teamMsg, teacherName: teamTeacher, subjectId: teamSubjectId } = body;
        if (!teamStudentIds || !Array.isArray(teamStudentIds) || teamStudentIds.length === 0 || !teamMsg) {
          return NextResponse.json({ error: 'معرفات الطلاب والرسالة مطلوبة' }, { status: 400 });
        }

        // Deep link: navigate to the subject's teams tab so the student sees the team context
        const teamLink = teamSubjectId ? `subject:${teamSubjectId}:teams` : 'teams';

        await notifyUsers(
          teamStudentIds,
          'team_message',
          'ملاحظة من المعلم',
          `لديك رسالة من ${teamTeacher || 'المعلم'}`,
          teamLink
        );
        return NextResponse.json({ success: true, notified: teamStudentIds.length });
      }

      // ─── 9) Teacher creates a new poll → notify all students ───
      case 'poll_created': {
        const { subjectId: pollSubjectId, pollQuestion, teacherName: pollTeacherName } = body;
        if (!pollSubjectId || !pollQuestion) {
          return NextResponse.json({ error: API_ERRORS.MISSING_REQUIRED_FIELDS, code: 'MISSING_REQUIRED_FIELDS' }, { status: 400 });
        }

        const pollStudentIds = await getStudentIds(pollSubjectId);
        const pollNotifTitle = 'استفتاء جديد';
        const pollNotifMessage = `أنشأ المعلم ${pollTeacherName || 'المعلم'} استفتاء "${pollQuestion}"`;
        const pollNotifLink = `subject:${pollSubjectId}:polls`;

        await notifyUsers(pollStudentIds, 'poll', pollNotifTitle, pollNotifMessage, pollNotifLink);

        console.log(`[notify] poll_created: notified ${pollStudentIds.length} students for subject ${pollSubjectId}`);
        return NextResponse.json({ success: true, notified: pollStudentIds.length });
      }

      // ─── 10) Teacher creates a new quiz → notify all students ───
      case 'quiz_created': {
        const { subjectId: quizSubjectId, quizTitle, quizId, teacherName: quizTeacherName, quizDate, quizTime, subjectName: quizSubjectName } = body;
        if (!quizSubjectId || !quizTitle) {
          return NextResponse.json({ error: API_ERRORS.MISSING_REQUIRED_FIELDS, code: 'MISSING_REQUIRED_FIELDS' }, { status: 400 });
        }

        const quizStudentIds = await getStudentIds(quizSubjectId);
        const titleText = quizTitle ? ` "${quizTitle}"` : '';

        // Look up subject name if not provided
        let subjectName = quizSubjectName || '';
        if (!subjectName) {
          try {
            const { supabaseServer } = await import('@/lib/supabase-server');
            const { data: subjectData } = await supabaseServer.from('subjects').select('name').eq('id', quizSubjectId).single();
            if (subjectData?.name) subjectName = subjectData.name;
          } catch { /* ignore */ }
        }

        // Format date and time together
        let dateTimeText = '';
        if (quizDate && quizTime) {
          try {
            const [y, m, d] = quizDate.split('-').map(Number);
            const formattedDate = new Date(y, m - 1, d).toLocaleDateString('ar-SA', { year: 'numeric', month: 'short', day: 'numeric' });
            const [h, min] = quizTime.split(':').map(Number);
            const period = h >= 12 ? 'م' : 'ص';
            const hour12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
            const timeStr = `${hour12}:${min.toString().padStart(2, '0')} ${period}`;
            dateTimeText = ` (${formattedDate} - ${timeStr})`;
          } catch {
            dateTimeText = ` (${quizDate} - ${quizTime})`;
          }
        } else if (quizDate) {
          try {
            const [y, m, d] = quizDate.split('-').map(Number);
            const formattedDate = new Date(y, m - 1, d).toLocaleDateString('ar-SA', { year: 'numeric', month: 'short', day: 'numeric' });
            dateTimeText = ` (${formattedDate})`;
          } catch {
            dateTimeText = ` (${quizDate})`;
          }
        }

        const subjectText = subjectName ? ` في مقرر "${subjectName}"` : '';
        const quizNotifTitle = 'اختبار جديد';
        const quizNotifMessage = `أنشأ المعلم ${quizTeacherName || 'المعلم'} اختبار${titleText}${subjectText}${dateTimeText}`;
        // Use quiz deep link format so students can navigate directly to the quiz
        const quizNotifLink = quizId
          ? `quiz:${quizSubjectId}:${quizId}`
          : `subject:${quizSubjectId}:exams`;

        await notifyUsers(quizStudentIds, 'quiz', quizNotifTitle, quizNotifMessage, quizNotifLink);

        console.log(`[notify] quiz_created: notified ${quizStudentIds.length} students for subject ${quizSubjectId}`);
        return NextResponse.json({ success: true, notified: quizStudentIds.length });
      }

      default:
        return NextResponse.json({ error: API_ERRORS.UNKNOWN_ACTION, code: 'UNKNOWN_ACTION' }, { status: 400 });
    }
  } catch (err) {
    console.error('[notify] Error:', err);
    return NextResponse.json({ error: API_ERRORS.INTERNAL_ERROR, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
