import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/**
 * The chat had no way to send a picture or a clip. The input row now carries an attach
 * button that uploads one image or one video (the server caps the video at a minute),
 * and the bubble shows it: an image inline, a video with controls.
 */

const SECTION = readFileSync('src/components/shared/chat-section.tsx', 'utf8');

describe('chat media', () => {
  test('there is an attach button wired to a file input', () => {
    expect(SECTION).toContain('ref={mediaInputRef}');
    expect(SECTION).toContain("accept=\"image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime\"");
    expect(SECTION).toContain('onClick={() => mediaInputRef.current?.click()}');
  });

  test('the upload goes through the checked route and the message carries it', () => {
    expect(SECTION).toContain("fetch('/api/chat/upload'");
    expect(SECTION).toContain('attachment: uploadJson.attachment');
  });

  test('a picture shows inline and a video plays with controls', () => {
    expect(SECTION).toContain("msg.attachment_type === 'image'");
    expect(SECTION).toContain('<img');
    expect(SECTION).toContain("msg.attachment_type === 'video'");
    expect(SECTION).toContain('<video');
    expect(SECTION).toContain('controls');
  });

  test('the labels are in both languages', () => {
    const ar = JSON.parse(readFileSync('src/i18n/messages/ar.json', 'utf8'));
    const en = JSON.parse(readFileSync('src/i18n/messages/en.json', 'utf8'));
    expect(ar.chat.attach).toBeTruthy();
    expect(en.chat.attach).toBeTruthy();
    expect(ar.chat.uploadFailed).toBeTruthy();
  });
});
