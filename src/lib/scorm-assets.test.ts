import { describe, expect, it } from 'bun:test';
import JSZip from 'jszip';
import { formatInlineAssetsReport, inlinePrivateAssets, parsePrivateAssetRef } from './scorm-assets';

const STORAGE_PATH = 'lessons/sub1/user1/1700000000000_diagram.png';
const SERVE_URL = `https://lms-attendo.vercel.app/api/files/serve?bucket=lesson-images&path=${encodeURIComponent(STORAGE_PATH)}`;

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function downloader(files: Record<string, string>, calls: string[] = []) {
  return async (bucket: string, path: string): Promise<Uint8Array> => {
    const key = `${bucket}/${path}`;
    calls.push(key);
    const value = files[key];
    if (value === undefined) throw new Error('Object not found');
    return encode(value);
  };
}

describe('parsePrivateAssetRef', () => {
  it('reads the serving route in absolute and relative form', () => {
    expect(parsePrivateAssetRef(SERVE_URL)).toEqual({ bucket: 'lesson-images', path: STORAGE_PATH });
    expect(parsePrivateAssetRef(`/api/files/serve?bucket=lesson-images&path=${encodeURIComponent(STORAGE_PATH)}`)).toEqual({
      bucket: 'lesson-images',
      path: STORAGE_PATH,
    });
  });

  it('reads the legacy public storage URL and the ?u= form of the route', () => {
    expect(
      parsePrivateAssetRef('https://proj.supabase.co/storage/v1/object/public/lesson-images/lessons/sub1/a.png')
    ).toEqual({ bucket: 'lesson-images', path: 'lessons/sub1/a.png' });

    const legacy = 'https://proj.supabase.co/storage/v1/object/public/video-files/u/videos/a.mp4';
    expect(parsePrivateAssetRef(`/api/files/serve?u=${encodeURIComponent(legacy)}`)).toEqual({
      bucket: 'video-files',
      path: 'u/videos/a.mp4',
    });
  });

  it('ignores external links, public buckets and traversal', () => {
    expect(parsePrivateAssetRef('https://www.youtube.com/embed/abc')).toBeNull();
    expect(parsePrivateAssetRef('https://proj.supabase.co/storage/v1/object/public/scorm-packages/x.zip')).toBeNull();
    expect(parsePrivateAssetRef('/api/files/serve?bucket=lesson-images&path=../../etc/passwd')).toBeNull();
    expect(parsePrivateAssetRef('data:image/png;base64,AAAA')).toBeNull();
    expect(parsePrivateAssetRef('')).toBeNull();
  });
});

describe('inlinePrivateAssets', () => {
  it('copies the image into the package and rewrites src to a relative path', async () => {
    const zip = new JSZip();
    const calls: string[] = [];
    const result = await inlinePrivateAssets(zip, `<p>hi</p><img src="${SERVE_URL}" alt="x" />`, {
      assetPrefix: '',
      download: downloader({ [`lesson-images/${STORAGE_PATH}`]: 'PNG-BYTES' }, calls),
    });

    expect(result.report.inlined).toBe(1);
    expect(result.report.skipped).toHaveLength(0);
    expect(result.html).toContain('src="assets/1700000000000_diagram.png"');
    expect(result.html).not.toContain('api/files/serve');

    const file = zip.file('assets/1700000000000_diagram.png');
    expect(file).not.toBeNull();
    expect(await file!.async('string')).toBe('PNG-BYTES');
  });

  it('uses ../ for pages in a subfolder and copies a repeated image once', async () => {
    const zip = new JSZip();
    const cache = new Map<string, string>();
    const budget = { bytes: 0 };
    const calls: string[] = [];
    const download = downloader({ [`lesson-images/${STORAGE_PATH}`]: 'PNG-BYTES' }, calls);
    const page = `<img src="${SERVE_URL}"><img src='${SERVE_URL}'>`;

    const first = await inlinePrivateAssets(zip, page, { assetPrefix: '../', cache, budget, download });
    const second = await inlinePrivateAssets(zip, page, { assetPrefix: '../', cache, budget, download });

    expect(first.html).toContain('src="../assets/1700000000000_diagram.png"');
    expect(first.html).toContain("src='../assets/1700000000000_diagram.png'");
    expect(second.html).toContain('../assets/1700000000000_diagram.png');
    expect(second.report.inlined).toBe(0);
    expect(calls).toHaveLength(1);
    expect(budget.bytes).toBe('PNG-BYTES'.length);
  });

  it('keeps the stored link and reports the file when the download fails', async () => {
    const zip = new JSZip();
    const result = await inlinePrivateAssets(zip, `<img src="${SERVE_URL}">`, {
      assetPrefix: '',
      download: downloader({}),
    });

    expect(result.html).toContain('api/files/serve');
    expect(result.report.skipped).toHaveLength(1);
    expect(result.report.skipped[0].location).toBe(`lesson-images/${STORAGE_PATH}`);

    const report = formatInlineAssetsReport(result.report);
    expect(report).toContain(STORAGE_PATH);
    expect(report).toContain('تعذر تنزيل');
  });

  it('skips a file over the per-file ceiling and reports why', async () => {
    const zip = new JSZip();
    const result = await inlinePrivateAssets(zip, `<img src="${SERVE_URL}">`, {
      assetPrefix: '',
      maxFileBytes: 4,
      download: downloader({ [`lesson-images/${STORAGE_PATH}`]: 'PNG-BYTES' }),
    });

    expect(result.report.inlined).toBe(0);
    expect(result.report.skipped[0].reason).toContain('أكبر من الحد');
    expect(result.html).toContain('api/files/serve');
  });

  it('leaves download links (<a href>) as stored and reports them', async () => {
    const zip = new JSZip();
    const pdf = 'https://lms-attendo.vercel.app/api/files/serve?bucket=subject-files&path=sub1%2Fnotes.pdf';
    const result = await inlinePrivateAssets(zip, `<a href="${pdf}">notes</a><img src="${SERVE_URL}">`, {
      assetPrefix: '',
      download: downloader({ [`lesson-images/${STORAGE_PATH}`]: 'PNG-BYTES' }),
    });

    expect(result.html).toContain(`href="${pdf}"`);
    expect(result.report.linked).toHaveLength(1);
    expect(result.report.linked[0].location).toBe('subject-files/sub1/notes.pdf');
    expect(result.report.inlined).toBe(1);
  });

  it('gives an Arabic or spaced file name a safe, visible name', async () => {
    const zip = new JSZip();
    const arabic = 'lessons/sub1/user1/صورة الدرس.png';
    const spaced = 'lessons/sub1/user1/my photo (1).jpeg';
    const html =
      `<img src="/api/files/serve?bucket=lesson-images&path=${encodeURIComponent(arabic)}">` +
      `<img src="/api/files/serve?bucket=lesson-images&path=${encodeURIComponent(spaced)}">`;

    const result = await inlinePrivateAssets(zip, html, {
      assetPrefix: '',
      download: downloader({ [`lesson-images/${arabic}`]: 'A', [`lesson-images/${spaced}`]: 'B' }),
    });

    expect(result.html).toContain('src="assets/file.png"');
    expect(result.html).toContain('src="assets/my_photo__1.jpeg"');
    expect(zip.file('assets/file.png')).not.toBeNull();
    expect(zip.file('assets/.png')).toBeNull();
  });

  it('stops copying once the package budget is spent and reports the rest', async () => {
    const zip = new JSZip();
    const calls: string[] = [];
    const paths = ['a.png', 'b.png', 'c.png'].map(name => `lessons/sub1/user1/${name}`);
    const files: Record<string, string> = {};
    for (const path of paths) files[`lesson-images/${path}`] = 'x'.repeat(60);
    const html = paths
      .map(path => `<img src="/api/files/serve?bucket=lesson-images&path=${encodeURIComponent(path)}">`)
      .join('');

    const result = await inlinePrivateAssets(zip, html, {
      assetPrefix: '',
      maxTotalBytes: 60,
      download: downloader(files, calls),
    });

    expect(result.report.inlined).toBe(1);
    expect(result.report.skipped).toHaveLength(2);
    expect(result.report.skipped[0].location).toBe('lesson-images/lessons/sub1/user1/b.png');
    expect(result.report.skipped[0].reason.length).toBeGreaterThan(0);
    expect(result.html).toContain(encodeURIComponent('lessons/sub1/user1/b.png'));
    expect(calls).toHaveLength(1);
  });

  it('returns the html untouched when nothing private is referenced', async () => {
    const zip = new JSZip();
    const html = '<p>plain</p><img src="https://example.com/a.png">';
    const result = await inlinePrivateAssets(zip, html, { assetPrefix: '', download: downloader({}) });
    expect(result.html).toBe(html);
    expect(result.report.inlined).toBe(0);
  });
});
