import { API_ERRORS } from '@/lib/api-errors';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest } from '@/lib/auth-helpers';

// -------------------------------------------------------
// DELETE /api/todos — Delete a user todo
// Body: { id }
// -------------------------------------------------------
export async function DELETE(request: NextRequest) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) {
      return NextResponse.json({ error: authResult.error }, { status: authResult.status });
    }

    const body = await request.json();
    const { id } = body;

    if (!id) {
      return NextResponse.json({ error: API_ERRORS.TODO_ID_REQUIRED, code: 'TODO_ID_REQUIRED' }, { status: 400 });
    }

    // Ensure user can only delete their own todos
    const { data: existing, error: fetchError } = await supabaseServer
      .from('user_todos')
      .select('user_id')
      .eq('id', id)
      .single();

    if (fetchError || !existing) {
      return NextResponse.json({ error: API_ERRORS.TODO_NOT_FOUND, code: 'TODO_NOT_FOUND' }, { status: 404 });
    }

    if (existing.user_id !== authResult.user.id) {
      return NextResponse.json({ error: API_ERRORS.NOT_AUTHORIZED, code: 'NOT_AUTHORIZED' }, { status: 403 });
    }

    const { error } = await supabaseServer
      .from('user_todos')
      .delete()
      .eq('id', id);

    if (error) {
      console.error('Error deleting todo:', error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('DELETE /api/todos error:', err);
    return NextResponse.json({ error: API_ERRORS.INTERNAL_ERROR, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as HEAD, apiNotFound as OPTIONS };
