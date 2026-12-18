/**
 * What a chat message may carry: one image or one video, with the video capped at a
 * minute. The size ceilings are here so the route, the UI and the migration all quote
 * the same numbers.
 */

export const CHAT_MEDIA_BUCKET = 'chat-media';

export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;   // 5 MB
export const VIDEO_MAX_BYTES = 50 * 1024 * 1024;  // 50 MB
export const VIDEO_MAX_SECONDS = 60;

export const IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
/** Only the two containers whose duration this code can read without a media tool. */
export const VIDEO_MIME = ['video/mp4', 'video/quicktime'] as const;

export type ChatMediaKind = 'image' | 'video';

export function mediaKindOf(mime: string): ChatMediaKind | null {
  if ((IMAGE_MIME as readonly string[]).includes(mime)) return 'image';
  if ((VIDEO_MIME as readonly string[]).includes(mime)) return 'video';
  return null;
}

export function maxBytesFor(kind: ChatMediaKind): number {
  return kind === 'image' ? IMAGE_MAX_BYTES : VIDEO_MAX_BYTES;
}

/**
 * Read the duration out of an MP4/MOV file by walking its boxes to `moov`/`mvhd`.
 * Returns null when the file does not carry one, and the caller refuses it: a video
 * whose length cannot be established is not accepted on the client's word.
 */
export function readMp4DurationSeconds(buffer: ArrayBuffer): number | null {
  const view = new DataView(buffer);
  const len = view.byteLength;

  const findBox = (start: number, end: number, type: string): { start: number; end: number } | null => {
    let offset = start;
    while (offset + 8 <= end) {
      let size = view.getUint32(offset);
      const boxType = String.fromCharCode(
        view.getUint8(offset + 4), view.getUint8(offset + 5),
        view.getUint8(offset + 6), view.getUint8(offset + 7),
      );
      let header = 8;
      if (size === 1) {
        // 64-bit size follows the type
        if (offset + 16 > end) return null;
        const high = view.getUint32(offset + 8);
        const low = view.getUint32(offset + 12);
        size = high * 2 ** 32 + low;
        header = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < header || offset + size > end) return null;
      if (boxType === type) return { start: offset + header, end: offset + size };
      offset += size;
    }
    return null;
  };

  const moov = findBox(0, len, 'moov');
  if (!moov) return null;
  const mvhd = findBox(moov.start, moov.end, 'mvhd');
  if (!mvhd) return null;

  const version = view.getUint8(mvhd.start);
  let timescale: number;
  let duration: number;
  if (version === 1) {
    if (mvhd.start + 32 > mvhd.end) return null;
    timescale = view.getUint32(mvhd.start + 20);
    const high = view.getUint32(mvhd.start + 24);
    const low = view.getUint32(mvhd.start + 28);
    duration = high * 2 ** 32 + low;
  } else {
    if (mvhd.start + 20 > mvhd.end) return null;
    timescale = view.getUint32(mvhd.start + 12);
    duration = view.getUint32(mvhd.start + 16);
  }

  if (!timescale || !duration) return null;
  return duration / timescale;
}
