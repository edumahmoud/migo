import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/**
 * Force-update used to write one row per device inside the request. The devices
 * that share a build now move in a single update, and dead push tokens are
 * cleared in one more, so the request no longer grows with the device count.
 */

const ROUTE = readFileSync('src/app/api/admin/app-devices/route.ts', 'utf8');
const forceUpdate = ROUTE.slice(ROUTE.indexOf("case 'force_update'"), ROUTE.indexOf("case 'clear_update'"));

describe('force_update', () => {
  test('groups the devices by the build they run', () => {
    expect(forceUpdate).toContain('const byVersion = new Map<string, string[]>()');
    expect(forceUpdate).toContain(".in('device_id', deviceIds)");
  });

  test('no per-device update is left in the loop', () => {
    expect(forceUpdate).not.toContain('.update({ update_from_version: r.app_version })');
  });

  test('dead push tokens are cleared in one update', () => {
    expect(forceUpdate).toContain('const staleTokens: string[] = []');
    expect(forceUpdate).toContain(".in('fcm_token', staleTokens)");
  });
});
