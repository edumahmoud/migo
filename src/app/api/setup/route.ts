import { API_ERRORS } from '@/lib/api-errors';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireSuperAdmin, authErrorResponse } from '@/lib/auth-helpers';

// ─── GET: Check if the system is initialized ───
export async function GET() {
  try {
    // Count users to determine if this is truly a fresh install
    const { count: userCount } = await supabaseServer
      .from('users')
      .select('*', { count: 'exact', head: true });

    // If there are already users in the database, the system is considered initialized
    // even if institution_settings hasn't been configured yet.
    // The setup wizard is ONLY for the very first time (no users at all).
    if (userCount && userCount > 0) {
      // Try to fetch institution settings for the response
      const { data: instData } = await supabaseServer
        .from('institution_settings')
        .select('*')
        .limit(1)
        .maybeSingle();

      return NextResponse.json({
        initialized: true,
        institution: instData || null,
        tableExists: true,
        hasUsers: true,
      });
    }

    // No users — check if institution_settings table exists
    const { data, error } = await supabaseServer
      .from('institution_settings')
      .select('*')
      .limit(1)
      .maybeSingle();

    if (error) {
      // PGRST205 = PostgREST schema cache error (table not found)
      // 42P01 = undefined table
      const isTableMissing = error.code === '42P01' ||
        error.code === 'PGRST205' ||
        error.message?.includes('does not exist') ||
        error.message?.includes('relation') ||
        error.message?.includes('Could not find the table');

      return NextResponse.json({ initialized: false, tableExists: !isTableMissing, hasUsers: false });
    }

    if (data) {
      // No users but institution data exists — still needs setup (create admin account)
      return NextResponse.json({ initialized: false, institution: data, tableExists: true, hasUsers: false });
    }

    return NextResponse.json({ initialized: false, tableExists: true, hasUsers: false });
  } catch (err) {
    console.error('[setup] Error:', err);
    return NextResponse.json({ initialized: false, error: API_ERRORS.INTERNAL_ERROR, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

// ─── POST: Save institution data ───
export async function POST(request: NextRequest) {
  try {
    // ─── Auth check ───
    // For initial setup (no users yet), allow without authentication
    const { count: userCount } = await supabaseServer
      .from('users')
      .select('*', { count: 'exact', head: true });

    console.log('[setup] POST: userCount =', userCount);

    if (userCount && userCount > 0) {
      // System already has users — require superadmin auth
      const adminResult = await requireSuperAdmin(request);
      if (!adminResult.success) {
        console.warn('[setup] POST: Superadmin auth failed:', adminResult.error);
        return authErrorResponse(adminResult);
      }
      console.log('[setup] POST: Superadmin authenticated, userId =', adminResult.user.id);
    }
    // If no users exist, this is initial setup — proceed without auth

    const body = await request.json();
    const {
      action,
      name,
      nameEn,
      type,
      logo_url,
      tagline,
      country,
      city,
      address,
      phone,
      email,
      website,
      timezone,
      academic_year,
      description,
    } = body;

    // ─── Action: Save institution data ───
    if (action === 'save_institution') {
      if (!name || !type) {
        return NextResponse.json({ error: 'اسم المؤسسة ونوعها مطلوبان' }, { status: 400 });
      }

      // Try using RPC first (if the migration has been run)
      const { data: rpcData, error: rpcError } = await supabaseServer
        .rpc('setup_initialize_system', {
          p_name: name,
          p_name_en: nameEn || null,
          p_type: type,
          p_logo_url: logo_url || null,
          p_tagline: tagline || null,
          p_country: country || null,
          p_city: city || null,
          p_address: address || null,
          p_phone: phone || null,
          p_email: email || null,
          p_website: website || null,
          p_timezone: timezone || null,
          p_academic_year: academic_year || null,
          p_description: description || null,
        });

      if (!rpcError && rpcData) {
        console.log('[setup] RPC succeeded:', rpcData);
        // RPC succeeded, but tagline might not be supported by the old function
        // Try to update tagline separately if provided
        if (tagline !== undefined) {
          const { data: existing } = await supabaseServer
            .from('institution_settings')
            .select('id')
            .maybeSingle();
          if (existing) {
            await supabaseServer
              .from('institution_settings')
              .update({ tagline: tagline || null })
              .eq('id', existing.id);
          }
        }
        return NextResponse.json({ success: true, action: rpcData.action || 'created', via: 'rpc' });
      }

      if (rpcError) {
        console.warn('[setup] RPC failed, falling back to direct insert/update:', rpcError.message);
      }

      // RPC not available - try direct insert (table might exist without RPC)
      const { data: existing } = await supabaseServer
        .from('institution_settings')
        .select('id')
        .maybeSingle();

      if (existing) {
        // Build update object, only include tagline if the column exists
        const updateObj: Record<string, unknown> = {
          name,
          name_en: nameEn || null,
          type,
          logo_url: logo_url || null,
          country: country || null,
          city: city || null,
          address: address || null,
          phone: phone || null,
          email: email || null,
          website: website || null,
          timezone: timezone || null,
          academic_year: academic_year || null,
          description: description || null,
        };

        // Try to include tagline in the update; if the column doesn't exist yet,
        // the error will be caught and we retry without it
        if (tagline !== undefined) {
          updateObj.tagline = tagline || null;
        }

        let { error } = await supabaseServer
          .from('institution_settings')
          .update(updateObj)
          .eq('id', existing.id);

        // v132b: If a column doesn't exist (tagline OR timezone), retry
        // without the offending column(s). This handles the case where
        // the migration hasn't been run yet on this database.
        if (error && (error.code === '42703' || error.message?.includes('does not exist'))) {
          const missingCols: string[] = [];
          if (error.message?.includes('tagline') && 'tagline' in updateObj) {
            missingCols.push('tagline');
            delete updateObj.tagline;
          }
          if (error.message?.includes('timezone') && 'timezone' in updateObj) {
            missingCols.push('timezone');
            delete updateObj.timezone;
          }
          if (missingCols.length > 0) {
            console.warn('[setup] Retrying update without missing columns:', missingCols);
            const retryResult = await supabaseServer
              .from('institution_settings')
              .update(updateObj)
              .eq('id', existing.id);
            error = retryResult.error;
          }
        }

        // Legacy: if the error specifically mentions tagline, retry without it
        // (kept for backward compat with older DB states)
        if (error && tagline !== undefined && error.message?.includes('tagline')) {
          delete updateObj.tagline;
          const retryResult = await supabaseServer
            .from('institution_settings')
            .update(updateObj)
            .eq('id', existing.id);
          error = retryResult.error;
        }

        if (error) {
          console.error('[setup] Error updating institution:', error);
          // v132b: return the actual DB error message so the admin can
          // see what went wrong (was previously swallowed behind a
          // generic Arabic message that made debugging impossible).
          return NextResponse.json({
            error: 'فشل في تحديث بيانات المؤسسة',
            details: error.message || String(error),
            code: error.code,
          }, { status: 500 });
        }

        return NextResponse.json({ success: true, action: 'updated', via: 'direct' });
      }

      // Insert new
      const insertObj: Record<string, unknown> = {
        name,
        name_en: nameEn || null,
        type,
        logo_url: logo_url || null,
        country: country || null,
        city: city || null,
        address: address || null,
        phone: phone || null,
        email: email || null,
        website: website || null,
        timezone: timezone || null,
        academic_year: academic_year || null,
        description: description || null,
      };

      // Try to include tagline; if column doesn't exist, retry without it
      if (tagline !== undefined) {
        insertObj.tagline = tagline || null;
      }

      let { error: insertError } = await supabaseServer
        .from('institution_settings')
        .insert(insertObj);

      // v132b: If a column doesn't exist (tagline OR timezone), retry
      // without the offending column(s). Handles pre-migration DBs.
      if (insertError && (insertError.code === '42703' || insertError.message?.includes('does not exist'))) {
        if (insertError.message?.includes('tagline') && 'tagline' in insertObj) {
          delete insertObj.tagline;
        }
        if (insertError.message?.includes('timezone') && 'timezone' in insertObj) {
          delete insertObj.timezone;
        }
        console.warn('[setup] Retrying insert without missing columns');
        const retryResult = await supabaseServer
          .from('institution_settings')
          .insert(insertObj);
        insertError = retryResult.error;
      }

      // Legacy: if the error specifically mentions tagline, retry without it
      if (insertError && tagline !== undefined && insertError.message?.includes('tagline')) {
        delete insertObj.tagline;
        const retryResult = await supabaseServer
          .from('institution_settings')
          .insert(insertObj);
        insertError = retryResult.error;
      }

      if (insertError) {
        console.error('[setup] Error saving institution:', insertError);
        // If table doesn't exist, return the SQL for manual execution
        const isTableMissing = insertError.code === '42P01' ||
          insertError.code === 'PGRST205' ||
          insertError.message?.includes('Could not find the table');

        if (isTableMissing) {
          return NextResponse.json({
            error: 'جدول institution_settings غير موجود. يرجى تنفيذ SQL التالي في محرر SQL في لوحة تحكم Supabase:',
            needsMigration: true,
            sql: getMigrationSQL(),
          }, { status: 500 });
        }

        return NextResponse.json({ error: 'فشل في حفظ بيانات المؤسسة' }, { status: 500 });
      }

      return NextResponse.json({ success: true, action: 'created', via: 'direct' });
    }

    return NextResponse.json({ error: API_ERRORS.UNKNOWN_ACTION, code: 'UNKNOWN_ACTION' }, { status: 400 });
  } catch (err) {
    console.error('[setup] Error:', err);
    return NextResponse.json({ error: API_ERRORS.INTERNAL_ERROR, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

function getMigrationSQL(): string {
  return `
-- Run this SQL in your Supabase SQL Editor
-- =========================================

-- 1. Institution settings table
CREATE TABLE IF NOT EXISTS institution_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  name_en TEXT,
  type TEXT NOT NULL CHECK (type IN ('center', 'school', 'university')),
  logo_url TEXT,
  tagline TEXT,
  country TEXT,
  city TEXT,
  address TEXT,
  phone TEXT,
  email TEXT,
  website TEXT,
  timezone TEXT,
  academic_year TEXT,
  description TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE institution_settings ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Anyone can read institution_settings" ON institution_settings
    FOR SELECT USING (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE POLICY "Service can insert institution_settings" ON institution_settings
    FOR INSERT WITH CHECK (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE POLICY "Service can update institution_settings" ON institution_settings
    FOR UPDATE USING (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE OR REPLACE FUNCTION update_institution_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_institution_updated_at ON institution_settings;
CREATE TRIGGER trg_institution_updated_at
  BEFORE UPDATE ON institution_settings
  FOR EACH ROW EXECUTE FUNCTION update_institution_updated_at();

-- 2. System initialized table (atomic first-user superadmin check)
CREATE TABLE IF NOT EXISTS system_initialized (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  initialized BOOLEAN NOT NULL DEFAULT true,
  initialized_by UUID,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Ensure only one row can exist (atomic first-user check)
CREATE UNIQUE INDEX IF NOT EXISTS system_initialized_single_row
  ON system_initialized ((initialized));

ALTER TABLE system_initialized ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Service can insert system_initialized" ON system_initialized
    FOR INSERT WITH CHECK (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE POLICY "Service can read system_initialized" ON system_initialized
    FOR SELECT USING (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 3. Setup initialization RPC function
CREATE OR REPLACE FUNCTION setup_initialize_system(
  p_name TEXT,
  p_name_en TEXT DEFAULT NULL,
  p_type TEXT DEFAULT 'center',
  p_logo_url TEXT DEFAULT NULL,
  p_tagline TEXT DEFAULT NULL,
  p_country TEXT DEFAULT NULL,
  p_city TEXT DEFAULT NULL,
  p_address TEXT DEFAULT NULL,
  p_phone TEXT DEFAULT NULL,
  p_email TEXT DEFAULT NULL,
  p_website TEXT DEFAULT NULL,
  p_timezone TEXT DEFAULT NULL,
  p_academic_year TEXT DEFAULT NULL,
  p_description TEXT DEFAULT NULL
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_id UUID;
  v_existing_id UUID;
BEGIN
  SELECT id INTO v_existing_id FROM institution_settings LIMIT 1;
  IF v_existing_id IS NOT NULL THEN
    UPDATE institution_settings SET
      name = p_name, name_en = p_name_en, type = p_type,
      logo_url = p_logo_url, tagline = p_tagline, country = p_country, city = p_city,
      address = p_address, phone = p_phone, email = p_email,
      website = p_website, timezone = p_timezone, academic_year = p_academic_year, description = p_description
    WHERE id = v_existing_id;
    RETURN json_build_object('action', 'updated', 'id', v_existing_id);
  END IF;
  INSERT INTO institution_settings (name, name_en, type, logo_url, tagline, country, city, address, phone, email, website, timezone, academic_year, description)
  VALUES (p_name, p_name_en, p_type, p_logo_url, p_tagline, p_country, p_city, p_address, p_phone, p_email, p_website, p_timezone, p_academic_year, p_description)
  RETURNING id INTO v_id;
  RETURN json_build_object('action', 'created', 'id', v_id);
END;
$$;

-- 4. Add superadmin to users role CHECK constraint
-- This is CRITICAL: without it, the DB trigger fails silently when creating
-- the first user with role='superadmin', causing "فشل في إنشاء الحساب" error
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK (role IN ('student', 'teacher', 'admin', 'superadmin'));

-- 5. Update auth trigger to make first user superadmin
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
DECLARE
  user_count integer;
BEGIN
  SELECT COUNT(*) INTO user_count FROM public.users;
  INSERT INTO public.users (id, email, name, role)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'name', split_part(NEW.email, '@', 1)),
    CASE
      WHEN user_count = 0 THEN 'superadmin'
      ELSE COALESCE(NEW.raw_user_meta_data->>'role', 'student')
    END
  );
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
`;
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
