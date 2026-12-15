'use client';

import { useCallback } from 'react';
import { useAppStore } from '@/stores/app-store';
import { useAuthStore } from '@/stores/auth-store';

/**
 * «الكوينز» as a destination, from anywhere that can hit a coin refusal.
 *
 * Students and teachers both have the page in their own dashboard, so the button lands on the
 * same section the sidebar draws — no new route, no second copy of the coin screen.
 */
export function useGoToCoins(): () => void {
  const setCurrentPage = useAppStore((state) => state.setCurrentPage);
  const setStudentSection = useAppStore((state) => state.setStudentSection);
  const setTeacherSection = useAppStore((state) => state.setTeacherSection);
  const role = useAuthStore((state) => state.user?.role);

  return useCallback(() => {
    if (role === 'teacher') {
      setCurrentPage('teacher-dashboard');
      setTeacherSection('coins');
      return;
    }
    setCurrentPage('student-dashboard');
    setStudentSection('coins');
  }, [role, setCurrentPage, setStudentSection, setTeacherSection]);
}
