'use client';

/**
 * A teacher grants a seat on one of their own courses by student code + course
 * code. No payment is involved, so the request lands as `pending` and waits for
 * an administrator in the admin grants section.
 */

import { useState } from 'react';
import { Gift, Loader2 } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';

export default function TeacherGrantCard() {
  const [studentCode, setStudentCode] = useState('');
  const [courseCode, setCourseCode] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!studentCode.trim() || !courseCode.trim()) return;
    setBusy(true);
    try {
      const res = await fetch('/api/teacher/enrollments/grant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ studentCode, courseCode }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || 'تعذّر إنشاء المنحة');
        return;
      }
      toast.success('تم إرسال المنحة، وهي في انتظار موافقة الإدارة');
      setStudentCode('');
      setCourseCode('');
    } catch {
      toast.error('تعذّر إنشاء المنحة');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Gift className="h-4 w-4" />
          منح مقرر لطالب
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            value={studentCode}
            onChange={(e) => setStudentCode(e.target.value)}
            placeholder="كود الطالب"
            className="h-9 text-sm"
          />
          <Input
            value={courseCode}
            onChange={(e) => setCourseCode(e.target.value)}
            placeholder="كود المقرر"
            className="h-9 text-sm"
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] text-muted-foreground">المنحة تحتاج موافقة الإدارة قبل أن تفتح للطالب.</p>
          <Button
            type="button"
            size="sm"
            onClick={() => void submit()}
            disabled={busy || !studentCode.trim() || !courseCode.trim()}
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            منح
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
