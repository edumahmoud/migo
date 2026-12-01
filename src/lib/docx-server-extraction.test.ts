import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

// Regression: mammoth in Node only accepts { buffer } / { path }; { arrayBuffer }
// throws "Could not find file in options" and made DOCX extraction return HTTP 500.
describe('server DOCX extraction', () => {
  for (const route of ['extract-pdf-url', 'extract-pdf']) {
    test(`${route} passes a Node Buffer to mammoth`, () => {
      const src = readFileSync(join(process.cwd(), 'src/app/api/files', route, 'route.ts'), 'utf8');
      expect(src).toContain('mammoth.convertToHtml({ buffer: Buffer.from(arrayBuffer) })');
      expect(src).not.toContain('mammoth.convertToHtml({ arrayBuffer })');
    });
  }
  test('mammoth rejects arrayBuffer option in Node', async () => {
    const mammoth = await import('mammoth');
    let threw = false;
    try { await mammoth.convertToHtml({ arrayBuffer: new ArrayBuffer(4) } as never); } catch { threw = true; }
    expect(threw).toBe(true);
  });
});
