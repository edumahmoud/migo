"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * Keeps the Android status bar in step with the app theme.
 *
 * The APK exposes `window.AttendoNative.setStatusBarColor(hex, lightIcons)` and ships its
 * own shim that paints the bar teal (#0d9488) while an auth page is on screen and white
 * (#ffffff) everywhere else. In dark mode that white is the only light band left, sitting
 * above the header. Here we repaint it with the header surface colour, which is what the
 * native shim cannot know about.
 *
 * Light mode is left exactly as the shim paints it. Pages without the native bridge (the
 * browser, the PWA) are untouched.
 */

type NativeStatusBarBridge = {
  setStatusBarColor?: (hex: string, lightIcons: boolean) => void;
};

/** --card in dark mode (oklch(0.27 0.028 255)); the header is painted with it. */
const DARK_BAR = "#1D2734";

export default function NativeStatusBar() {
  const pathname = usePathname();

  useEffect(() => {
    const bridge = (window as unknown as { AttendoNative?: NativeStatusBarBridge })
      .AttendoNative;
    if (!bridge?.setStatusBarColor) return; // not inside the app

    const timers: ReturnType<typeof setTimeout>[] = [];

    const paint = () => {
      const isDark = document.documentElement.classList.contains("dark");
      // The native shim owns the teal auth band; leave it alone.
      const onAuthHero =
        !!document.querySelector(".auth-mobile-hero") && window.innerWidth < 1024;
      if (!isDark || onAuthHero) return;
      try {
        bridge.setStatusBarColor?.(DARK_BAR, true);
      } catch {
        /* older app build without the bridge method */
      }
    };

    // The native shim repaints up to 400ms after a navigation, so re-apply afterwards too.
    const repaint = () => {
      paint();
      [300, 900, 1800, 3200].forEach((delay) =>
        timers.push(setTimeout(paint, delay)),
      );
    };

    repaint();

    const observer = new MutationObserver(paint);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    document.addEventListener("visibilitychange", repaint);
    window.addEventListener("resize", repaint);

    return () => {
      timers.forEach(clearTimeout);
      observer.disconnect();
      document.removeEventListener("visibilitychange", repaint);
      window.removeEventListener("resize", repaint);
    };
  }, [pathname]);

  return null;
}
