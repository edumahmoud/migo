'use client';

import { useEffect } from 'react';
import { pageLooksEmpty } from '@/lib/page-empty';

/**
 * Android WebView can come back from the background with a blank (white) page.
 * On resume: nudge a repaint, then if the page really is empty, reload once (guarded against loops).
 */
export default function ResumeGuard() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const root = document.documentElement;
      root.style.opacity = '0.999';
      requestAnimationFrame(() => {
        root.style.opacity = '';
      });
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          const body = document.body;
          if (!body) return;
          // Anything that paints counts as content: a video, a PDF frame, a canvas or an image can
          // fill the screen with no text at all, and reloading one of those is the bug being fixed.
          const painted = !!body.querySelector(
            'video,audio,iframe,canvas,img,svg,picture,input,button,a,table,[role="main"],[contenteditable="true"]'
          );
          if (!pageLooksEmpty(body.innerText, painted)) return;
          const last = Number(sessionStorage.getItem('attendo-resume-reload') || '0');
          if (Date.now() - last < 60000) return;
          sessionStorage.setItem('attendo-resume-reload', String(Date.now()));
          window.location.reload();
        } catch {
          /* ignore */
        }
      }, 2500);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onVisible);
      if (timer) clearTimeout(timer);
    };
  }, []);
  return null;
}
