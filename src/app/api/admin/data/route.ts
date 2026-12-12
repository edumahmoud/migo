import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

export async function GET(request: NextRequest) {
  // ── Auth gate: only admin/superadmin can access admin data ──
  const authResult = await requireAdmin(request);
  if (!authResult.success) return authErrorResponse(authResult);

  try {
    const { searchParams } = new URL(request.url);
    const type = searchParams.get('type') || 'all';

    const results: Record<string, unknown> = {};
    const errors: string[] = [];

    if (type === 'all' || type === 'users') {
      const { data: users, error: usersError } = await supabaseServer
        .from('users')
        .select('id, email, name, username, role, teacher_code, avatar_url, gender, title_id, created_at, updated_at, locale, student_code, account_status, phone, phone_verified, auto_payout_enabled, commission_rate, registration_code')
        .neq('role', 'student') // students are served page by page by /api/admin/users-list
        .order('created_at', { ascending: false });

      if (usersError) {
        console.error('[admin/data] Error fetching users:', JSON.stringify(usersError));
        errors.push(`users: ${usersError.message} (code: ${usersError.code})`);
      } else {
        // Batch enrichment: get subject/student/teacher counts + agent-teacher links
        // Run batch queries in parallel
        const [subjectsData, subjectStudentsData, agentsData] = await Promise.all([
          // Get all subjects with teacher_id (for teacher subject count + student enrichment)
          supabaseServer
            .from('subjects')
            .select('id, teacher_id')
            .limit(20000),
          // Distinct approved students per teacher, computed in the database (one row per teacher)
          supabaseServer.rpc('admin_teacher_student_counts'),
          // Get all registration_agents (links agent user_id → teacher_id)
          // Used by admin/supervisor user detail panel to show:
          //   - For an agent: which teacher they belong to + teacher_code
          //   - For a teacher: how many agents they have
          supabaseServer
            .from('registration_agents')
            .select('user_id, teacher_id, display_name, is_active'),
        ]);

        // ─── Build maps from subjects ───
        // subjectId → teacherId
        const subjectTeacherMap: Record<string, string> = {};
        // teacherId → count of subjects
        const teacherSubjectCountMap: Record<string, number> = {};
        if (subjectsData.data) {
          for (const row of subjectsData.data) {
            subjectTeacherMap[row.id] = row.teacher_id;
            teacherSubjectCountMap[row.teacher_id] = (teacherSubjectCountMap[row.teacher_id] || 0) + 1;
          }
        }

        // teacherId → distinct approved students (RPC)
        const teacherStudentCount: Record<string, number> = {};
        for (const row of (subjectStudentsData.data || []) as Array<{ teacher_id: string; student_count: number }>) {
          teacherStudentCount[row.teacher_id] = Number(row.student_count) || 0;
        }

        // ─── Build agent-teacher maps from registration_agents ───
        // agentUserId → teacherId (for agent detail panel: "belongs to teacher X")
        const agentTeacherIdMap: Record<string, string> = {};
        // agentUserId → display_name
        const agentDisplayNameMap: Record<string, string> = {};
        // teacherId → count of all agents (active + inactive)
        const teacherAgentCountMap: Record<string, number> = {};
        if (agentsData.data) {
          for (const row of agentsData.data) {
            if (row.user_id) {
              agentTeacherIdMap[row.user_id] = row.teacher_id;
              if (row.display_name) agentDisplayNameMap[row.user_id] = row.display_name;
            }
            // v130 fix: count ALL agents (active + inactive) so the stat
            // matches the agents list shown in the teacher detail panel.
            if (row.teacher_id) {
              teacherAgentCountMap[row.teacher_id] = (teacherAgentCountMap[row.teacher_id] || 0) + 1;
            }
          }
        }

        // Merge counts into users
        const enrichedUsers = (users || []).map((u: Record<string, unknown>) => {
          const meta: Record<string, unknown> = { ...u };
          const uid = u.id as string;
          if (u.role === 'teacher') {
            meta.subjectCount = teacherSubjectCountMap[uid] || 0;
            meta.studentCount = teacherStudentCount[uid] || 0;
            meta.agentCount = teacherAgentCountMap[uid] || 0;
          }
          if (u.role === 'registration_agent') {
            meta.linkedTeacherId = agentTeacherIdMap[uid] || null;
            meta.agentDisplayName = agentDisplayNameMap[uid] || null;
          }
          return meta;
        });

        results.users = enrichedUsers;

        // Totals per role + 8 newest accounts + creation dates (for the growth chart), all cheap and bounded.
        const roles = ['student', 'teacher', 'admin', 'superadmin', 'registration_agent'] as const;
        const [roleCounts, recent, dates] = await Promise.all([
          Promise.all(roles.map((r) => supabaseServer.from('users').select('id', { count: 'exact', head: true }).eq('role', r))),
          supabaseServer.from('users').select('id, name, email, role, avatar_url, gender, title_id, created_at').order('created_at', { ascending: false }).limit(8),
          supabaseServer.from('users').select('role, created_at').order('created_at', { ascending: false }).limit(20000),
        ]);
        const totals: Record<string, number> = { total: 0 };
        roles.forEach((r, i) => { totals[r] = roleCounts[i].count ?? 0; totals.total += totals[r]; });
        results.userTotals = totals;
        results.recentUsers = recent.data || [];
        const dateRows = (dates.data || []) as { role: string | null; created_at: string }[];
        results.userDates = dateRows.map((d) => d.created_at);
        // The same rows split by role, so each card's trend line counts only its own accounts.
        const datesByRole: Record<string, string[]> = {};
        dateRows.forEach((d) => { const r = d.role || 'unknown'; (datesByRole[r] ||= []).push(d.created_at); });
        results.userRoleDates = datesByRole;
      }
    }

    if (type === 'all' || type === 'subjects') {
      const { data: subjects, error: subjectsError } = await supabaseServer
        .from('subjects')
        .select('*')
        .order('created_at', { ascending: false });

      if (subjectsError) {
        console.error('Error fetching subjects:', subjectsError);
        errors.push(`subjects: ${subjectsError.message}`);
      } else {
        results.subjects = subjects || [];
      }
    }

    if (type === 'all' || type === 'scores') {
      // Only the latest 100 rows (without the heavy user_answers column) plus DB-side aggregates.
      const [recent, stats] = await Promise.all([
        supabaseServer
          .from('scores')
          .select('id, student_id, teacher_id, quiz_id, quiz_title, score, total, completed_at')
          .order('completed_at', { ascending: false })
          .limit(100),
        supabaseServer.rpc('admin_score_stats'),
      ]);

      if (recent.error) {
        console.error('Error fetching scores:', recent.error);
        errors.push(`scores: ${recent.error.message}`);
      } else {
        results.scores = recent.data || [];
      }
      if (!stats.error && stats.data) results.scoreStats = stats.data;
    }

    if (type === 'all' || type === 'quizzes') {
      const { count: quizCount, error: quizError } = await supabaseServer
        .from('quizzes')
        .select('*', { count: 'exact', head: true });

      if (quizError) {
        console.error('Error fetching quiz count:', quizError);
        errors.push(`quizzes: ${quizError.message}`);
      } else {
        results.quizCount = quizCount ?? 0;
      }
    }

    if (type === 'all' || type === 'videos') {
      // Count plus creation dates, so the card can draw a trend line from the same rows.
      const [videoCountRes, videoDatesRes] = await Promise.all([
        supabaseServer.from('subject_videos').select('*', { count: 'exact', head: true }),
        supabaseServer.from('subject_videos').select('created_at').order('created_at', { ascending: false }).limit(20000),
      ]);

      if (videoCountRes.error) {
        console.error('Error fetching video count:', videoCountRes.error);
        errors.push(`videos: ${videoCountRes.error.message}`);
      } else {
        results.videoCount = videoCountRes.count ?? 0;
      }
      if (!videoDatesRes.error) {
        results.videoDates = (videoDatesRes.data || []).map((d: { created_at: string }) => d.created_at);
      }
    }

    if (type === 'all' || type === 'lessons') {
      const [lessonCountRes, lessonDatesRes] = await Promise.all([
        supabaseServer.from('lectures').select('*', { count: 'exact', head: true }),
        supabaseServer.from('lectures').select('created_at').order('created_at', { ascending: false }).limit(20000),
      ]);

      if (lessonCountRes.error) {
        console.error('Error fetching lesson count:', lessonCountRes.error);
        errors.push(`lessons: ${lessonCountRes.error.message}`);
      } else {
        results.lessonCount = lessonCountRes.count ?? 0;
      }
      if (!lessonDatesRes.error) {
        results.lessonDates = (lessonDatesRes.data || []).map((d: { created_at: string }) => d.created_at);
      }
    }

    if (type === 'all' || type === 'scorm') {
      const { count: scormPackageCount, error: scormError } = await supabaseServer
        .from('scorm_packages')
        .select('*', { count: 'exact', head: true });

      if (scormError) {
        console.error('Error fetching SCORM package count:', scormError);
        errors.push(`scorm: ${scormError.message}`);
      } else {
        results.scormPackageCount = scormPackageCount ?? 0;
      }
    }

    if (type === 'banned') {
      const { data: bannedAll, error: bannedError } = await supabaseServer
        .from('banned_users')
        .select('*')
        .order('banned_at', { ascending: false });

      if (bannedError) {
        console.error('Error fetching banned users:', bannedError);
        errors.push(`banned: ${bannedError.message}`);
      } else {
        // Accounts deleted by an admin are kept as blocks (email + phone) but are listed separately from real bans.
        const banned = (bannedAll || []).filter((b: Record<string, unknown>) => b.source !== 'deleted');
        const deletedAll = (bannedAll || []).filter((b: Record<string, unknown>) => b.source === 'deleted' && b.is_active !== false);
        results.deleted = deletedAll.map((d: Record<string, unknown>) => ({ id: d.id, email: d.email, phone: d.phone ?? null, banned_at: d.banned_at }));
        // Batch enrichment: get all user names in one query
        const bannedUserIds = (banned || [])
          .map((ban: Record<string, unknown>) => ban.user_id as string)
          .filter(Boolean);
        const bannedByIds = (banned || [])
          .map((ban: Record<string, unknown>) => ban.banned_by as string)
          .filter(Boolean);
        const allUserIds = [...new Set([...bannedUserIds, ...bannedByIds])];

        const userNameMap: Record<string, string> = {};
        if (allUserIds.length > 0) {
          const { data: userNames } = await supabaseServer
            .from('users')
            .select('id, name')
            .in('id', allUserIds);
          if (userNames) {
            for (const u of userNames) {
              userNameMap[u.id] = u.name;
            }
          }
        }

        const enrichedBanned = (banned || []).map((ban: Record<string, unknown>) => ({
          ...ban,
          user_name: ban.user_id ? userNameMap[ban.user_id as string] || undefined : undefined,
          banned_by_name: ban.banned_by ? userNameMap[ban.banned_by as string] || undefined : undefined,
        }));

        results.banned = enrichedBanned;
      }
    }

    // If there were critical errors, include them in the response
    if (errors.length > 0) {
      console.error('Admin data fetch had errors:', errors);
      // Still return partial data with error info
      return NextResponse.json({ 
        success: true, 
        data: results,
        warnings: errors 
      });
    }

    return NextResponse.json({ success: true, data: results });
  } catch (error) {
    console.error('Admin data fetch error:', error);
    return NextResponse.json(
      { success: false, error: 'حدث خطأ أثناء جلب البيانات', details: error instanceof Error ? error.message : String(error) },
      { status: 500 }
    );
  }
}


import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
