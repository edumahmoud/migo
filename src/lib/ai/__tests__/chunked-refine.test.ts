import { describe, expect, test } from 'bun:test';
import { splitIntoChunks, stitchChunks, refineInChunks } from '../chunked-refine';

describe('splitIntoChunks', () => {
  test('round-trips the input exactly', () => {
    const content = ['سطر أول', 'سطر ثانٍ', '', 'فقرة أخرى', 'سطر أخير'].join('\n');
    expect(splitIntoChunks(content, 1000).join('\n')).toBe(content);
  });

  test('packs lines up to the limit and keeps order', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `سطر رقم ${i} فيه كلام متوسط الطول`);
    const chunks = splitIntoChunks(lines.join('\n'), 200);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('\n')).toBe(lines.join('\n'));
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(200);
  });

  test('cuts a single oversized line at a sentence end', () => {
    const sentence = 'هذه جملة عربية طويلة بعض الشيء لاختبار القطع. ';
    const long = sentence.repeat(20);
    const chunks = splitIntoChunks(long, 300);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(300);
    expect(chunks.join('')).toBe(long);
  });

  test('drops nothing when the document is smaller than one chunk', () => {
    const content = 'نص قصير.';
    expect(splitIntoChunks(content, 6000)).toEqual([content]);
  });
});

describe('stitchChunks', () => {
  test('keeps order and separates parts', () => {
    expect(stitchChunks(['أ', 'ب', 'ج'])).toBe('أ\n\nب\n\nج');
  });

  test('skips empty parts', () => {
    expect(stitchChunks(['أ', '   ', 'ب'])).toBe('أ\n\nب');
  });
});

describe('refineInChunks', () => {
  const now = () => 1000;
  const farDeadline = 10_000_000;

  test('formats every part and stitches the results', async () => {
    const content = ['أ'.repeat(80), 'ب'.repeat(80)].join('\n');
    const result = await refineInChunks({
      content,
      maxChars: 100,
      deadlineMs: farDeadline,
      now,
      refine: async text => `[${text}]`,
    });
    expect(result.parts.length).toBe(2);
    expect(result.partial).toBe(false);
    expect(result.text).toBe(`[${'أ'.repeat(80)}]\n\n[${'ب'.repeat(80)}]`);
  });

  test('rejects a short result and retries that part', async () => {
    let call = 0;
    const content = 'ج'.repeat(100);
    const result = await refineInChunks({
      content,
      maxChars: 200,
      deadlineMs: farDeadline,
      now,
      refine: async () => {
        call++;
        return call === 1 ? 'قصير' : 'ج'.repeat(100);
      },
    });
    expect(call).toBe(2);
    expect(result.parts[0].attempts.length).toBe(2);
    expect(result.parts[0].attempts[0].rejected).toContain('too short');
    expect(result.parts[0].outputChars).toBe(100);
  });

  test('splits a part that stays short and formats the halves', async () => {
    // The whole part comes back summarised, but each half is formatted properly.
    const content = ['س'.repeat(700), 'ش'.repeat(700)].join('\n');
    const result = await refineInChunks({
      content,
      maxChars: 1500,
      deadlineMs: farDeadline,
      now,
      minSplitChars: 500,
      refine: async text => (text.length > 800 ? 'ملخص قصير' : text),
    });
    expect(result.parts[0].split).toBe(true);
    expect(result.parts[0].children?.length).toBe(2);
    expect(result.parts[0].outputChars).toBeGreaterThan(1300);
  });

  test('retries a part that grows past the ceiling and accepts the smaller result', async () => {
    let call = 0;
    const content = 'ص'.repeat(100);
    const result = await refineInChunks({
      content,
      maxChars: 200,
      deadlineMs: farDeadline,
      now,
      refine: async () => {
        call++;
        return call === 1 ? 'ص'.repeat(200) : 'ص'.repeat(110);
      },
    });
    expect(result.parts[0].attempts[0].rejected).toContain('too long');
    expect(result.parts[0].outputChars).toBe(110);
  });

  test('keeps the longest attempt when every try is short and splitting is off', async () => {
    const content = 'د'.repeat(100);
    const result = await refineInChunks({
      content,
      maxChars: 200,
      deadlineMs: farDeadline,
      now,
      maxSplitDepth: 0,
      refine: async () => 'د'.repeat(10),
    });
    expect(result.parts[0].outputChars).toBe(10);
    expect(result.parts[0].attempts.every(a => a.rejected.includes('too short'))).toBe(true);
  });

  test('retries when a part throws', async () => {
    let call = 0;
    const content = 'ه'.repeat(100);
    const result = await refineInChunks({
      content,
      maxChars: 200,
      deadlineMs: farDeadline,
      now,
      refine: async () => {
        call++;
        if (call === 1) throw new Error('429');
        return 'ه'.repeat(100);
      },
    });
    expect(result.parts[0].attempts[0].rejected).toContain('threw');
    expect(result.parts[0].outputChars).toBe(100);
  });

  test('stops before the deadline and says it is partial', async () => {
    let clock = 0;
    const content = ['و'.repeat(90), 'ز'.repeat(90), 'ح'.repeat(90)].join('\n');
    const result = await refineInChunks({
      content,
      maxChars: 100,
      deadlineMs: 13000,
      now: () => clock,
      refine: async text => {
        clock += 12000; // each part eats almost the whole budget
        return `[${text}]`;
      },
    });
    expect(result.partial).toBe(true);
    expect(result.parts.length).toBe(1);
  });

  test('formats several parts at once and keeps their order', async () => {
    const content = ['أ'.repeat(50), 'ب'.repeat(50), 'ج'.repeat(50)].join('\n');
    const result = await refineInChunks({
      content,
      maxChars: 60,
      deadlineMs: farDeadline,
      now,
      concurrency: 3,
      refine: async text => `<${text}>`,
    });
    expect(result.parts.length).toBe(3);
    expect(result.parts.map(p => p.index)).toEqual([0, 1, 2]);
    expect(result.text.startsWith('<')).toBe(true);
    expect(result.text.indexOf('أ')).toBeLessThan(result.text.indexOf('ب'));
    expect(result.text.indexOf('ب')).toBeLessThan(result.text.indexOf('ج'));
  });

  test('reports per-part input and output sizes', async () => {
    const content = ['ط'.repeat(50), 'ي'.repeat(50)].join('\n');
    const result = await refineInChunks({
      content,
      maxChars: 60,
      deadlineMs: farDeadline,
      now,
      refine: async text => text,
    });
    expect(result.parts.map(p => p.inputChars)).toEqual([50, 50]);
    expect(result.parts.map(p => p.outputChars)).toEqual([50, 50]);
    // Parts are joined with a blank line, so the whole is one character longer
    // than the single newline the input used between them.
    expect(result.outputChars).toBe(result.inputChars + 1);
  });
});
