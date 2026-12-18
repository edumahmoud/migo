import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  IMAGE_MAX_BYTES, VIDEO_MAX_BYTES, VIDEO_MAX_SECONDS, mediaKindOf, readMp4DurationSeconds,
} from '@/lib/chat/media-limits';

/** A minimal MP4: ftyp, then moov holding one mvhd with the given length. */
function mp4(seconds: number, timescale = 600): ArrayBuffer {
  const mvhd = new Uint8Array(8 + 100);
  const view = new DataView(mvhd.buffer);
  view.setUint32(0, mvhd.length);                     // box size
  mvhd.set([0x6d, 0x76, 0x68, 0x64], 4);              // 'mvhd'
  view.setUint8(8, 0);                                // version 0
  view.setUint32(8 + 12, timescale);                  // timescale
  view.setUint32(8 + 16, Math.round(seconds * timescale)); // duration

  const moov = new Uint8Array(8 + mvhd.length);
  const moovView = new DataView(moov.buffer);
  moovView.setUint32(0, moov.length);
  moov.set([0x6d, 0x6f, 0x6f, 0x76], 4);              // 'moov'
  moov.set(mvhd, 8);

  const ftyp = new Uint8Array([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);
  const out = new Uint8Array(ftyp.length + moov.length);
  out.set(ftyp, 0);
  out.set(moov, ftyp.length);
  return out.buffer;
}

describe('chat media limits', () => {
  test('an image or a video is recognised, anything else is not', () => {
    expect(mediaKindOf('image/png')).toBe('image');
    expect(mediaKindOf('video/mp4')).toBe('video');
    expect(mediaKindOf('application/pdf')).toBeNull();
    expect(mediaKindOf('video/webm')).toBeNull(); // length unreadable, refused
  });

  test('the ceilings are the ones the route and the migration quote', () => {
    expect(IMAGE_MAX_BYTES).toBe(5 * 1024 * 1024);
    expect(VIDEO_MAX_BYTES).toBe(50 * 1024 * 1024);
    expect(VIDEO_MAX_SECONDS).toBe(60);
    const sql = readFileSync('supabase/migrations/v345_chat_media.sql', 'utf8');
    expect(sql).toContain('attachment_size <= 5 * 1024 * 1024');
    expect(sql).toContain('attachment_size <= 50 * 1024 * 1024');
    expect(sql).toContain('attachment_duration_seconds <= 60');
  });

  test('the length comes out of the file itself', () => {
    expect(readMp4DurationSeconds(mp4(45))).toBeCloseTo(45, 3);
    expect(readMp4DurationSeconds(mp4(95))).toBeCloseTo(95, 3);
  });

  test('a file with no readable length is refused rather than trusted', () => {
    expect(readMp4DurationSeconds(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer)).toBeNull();
  });

  test('the route refuses a video over a minute on the server', () => {
    const route = readFileSync('src/app/api/chat/upload/route.ts', 'utf8');
    expect(route).toContain('durationSeconds > VIDEO_MAX_SECONDS');
    expect(route).toContain("code: 'VIDEO_TOO_LONG'");
    expect(route).toContain('conversationAccess(auth.user.id, conversationId)');
  });
});
