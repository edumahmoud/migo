/**
 * Chunked formatting for long documents.
 *
 * One pass over a 42,758-character book came back as 750 characters — the table
 * of contents and nothing else. The model will not faithfully rewrite a whole
 * document in a single call, so the work is split: format each part on its own,
 * stitch the parts back in order, and check every result against its input.
 *
 * A part is accepted only when it keeps at least `minRatio` of its input and does
 * not grow past `maxRatio`. A short part is retried; if it stays short it is
 * split in half and the halves are formatted instead, because a part the model
 * refuses to expand is usually a part it has quietly summarised. A part that
 * grows is retried once, then kept, since nothing better can be produced.
 *
 * The rules the model works under live in the prompts; this module only decides
 * how much text it sees at a time and whether the answer is usable.
 */

export interface ChunkAttempt {
  attempt: number;
  chars: number;
  /** Why this attempt was not accepted. Empty when it was accepted. */
  rejected: string;
}

export interface ChunkOutcome {
  index: number;
  inputChars: number;
  outputChars: number;
  attempts: ChunkAttempt[];
  /** True when the part was too short to accept and was split into halves. */
  split?: boolean;
  /** The halves, when the part was split. */
  children?: ChunkOutcome[];
}

export interface ChunkedResult {
  text: string;
  parts: ChunkOutcome[];
  /** True when the deadline stopped the run before every part was formatted. */
  partial: boolean;
  inputChars: number;
  outputChars: number;
}

/**
 * Split on line boundaries, packing lines up to `maxChars`. A single line longer
 * than `maxChars` is cut at a sentence end where one is available, otherwise at
 * the limit. `chunks.join('\n')` reproduces the input exactly.
 */
export function splitIntoChunks(content: string, maxChars = 6000): string[] {
  const chunks: string[] = [];
  let current: string | null = null;

  const flush = () => {
    if (current !== null && current.trim().length > 0) chunks.push(current);
    current = null;
  };

  for (const rawLine of content.split('\n')) {
    let line = rawLine;

    while (line.length > maxChars) {
      const slice = line.slice(0, maxChars);
      const ends = [slice.lastIndexOf('. '), slice.lastIndexOf('؟ '), slice.lastIndexOf('! '), slice.lastIndexOf('。')];
      const best = Math.max(...ends);
      const cut = best > maxChars * 0.5 ? best + 1 : maxChars;
      if (current !== null) flush();
      chunks.push(line.slice(0, cut));
      line = line.slice(cut);
    }

    if (current === null) {
      current = line;
    } else if (current.length + 1 + line.length > maxChars) {
      flush();
      current = line;
    } else {
      current = `${current}\n${line}`;
    }
  }
  flush();
  return chunks;
}

/** Put the formatted parts back together in order. */
export function stitchChunks(parts: string[]): string {
  return parts
    .map(part => part.trim())
    .filter(part => part.length > 0)
    .join('\n\n');
}

export interface RefineInChunksOptions {
  content: string;
  /** Format one part. The caller wires this to the AI provider. */
  refine: (text: string) => Promise<string>;
  /** Absolute timestamp (ms) by which the whole run must be done. */
  deadlineMs: number;
  maxChars?: number;
  /** A part shorter than this fraction of its input is rejected. */
  minRatio?: number;
  /** A part longer than this fraction of its input is rejected. */
  maxRatio?: number;
  /** Do not start a part with less than this much time left. */
  minTimeForPartMs?: number;
  maxAttemptsPerPart?: number;
  /** How many times a stubborn part may be halved (0 disables splitting). */
  maxSplitDepth?: number;
  /** A part below this many characters is never split again. */
  minSplitChars?: number;
  /** How many parts to format at once. Parts keep their order either way. */
  concurrency?: number;
  now?: () => number;
}

interface PartResult {
  outcome: ChunkOutcome;
  text: string;
}

/**
 * Format every part, in order, rejecting results that lost or added too much.
 *
 * A rejected part is retried; a part that stays short is halved and its halves
 * formatted instead; a part that stays long is kept, because there is nothing
 * better to produce. When the deadline leaves no room for another part, the run
 * stops and says so rather than hanging past the function's limit.
 */
export async function refineInChunks(options: RefineInChunksOptions): Promise<ChunkedResult> {
  const {
    content,
    refine,
    deadlineMs,
    maxChars = 6000,
    minRatio = 0.6,
    maxRatio = 1.3,
    minTimeForPartMs = 12000,
    maxAttemptsPerPart = 2,
    maxSplitDepth = 1,
    minSplitChars = 1200,
    concurrency = 1,
    now = Date.now,
  } = options;

  const chunks = splitIntoChunks(content, maxChars);
  const parts: ChunkOutcome[] = [];
  const formatted: string[] = [];
  let partial = false;

  const formatPart = async (input: string, index: number, depth: number): Promise<PartResult> => {
    const attempts: ChunkAttempt[] = [];
    const inputChars = input.trim().length;
    let bestShort = '';
    let bestLong = '';

    for (let attempt = 1; attempt <= maxAttemptsPerPart; attempt++) {
      if (attempt > 1 && deadlineMs - now() < minTimeForPartMs / 2) {
        attempts.push({ attempt, chars: 0, rejected: 'no time left for a retry' });
        break;
      }

      let output = '';
      try {
        output = await refine(input);
      } catch (error) {
        attempts.push({ attempt, chars: 0, rejected: `threw: ${error instanceof Error ? error.message : String(error)}` });
        continue;
      }

      const trimmed = output.trim();
      if (trimmed.length === 0) {
        attempts.push({ attempt, chars: 0, rejected: 'empty result' });
        continue;
      }

      const ratio = inputChars === 0 ? 1 : trimmed.length / inputChars;
      if (ratio < minRatio) {
        attempts.push({ attempt, chars: trimmed.length, rejected: `too short: ${trimmed.length} of ${inputChars} chars (${Math.round(ratio * 100)}%)` });
        if (trimmed.length > bestShort.length) bestShort = trimmed;
        continue;
      }
      if (ratio > maxRatio) {
        attempts.push({ attempt, chars: trimmed.length, rejected: `too long: ${trimmed.length} of ${inputChars} chars (${Math.round(ratio * 100)}%)` });
        if (!bestLong || trimmed.length < bestLong.length) bestLong = trimmed;
        continue;
      }

      attempts.push({ attempt, chars: trimmed.length, rejected: '' });
      return { outcome: { index, inputChars, outputChars: trimmed.length, attempts }, text: trimmed };
    }

    // Still short: the model summarised instead of reformatting. Split it in half
    // and format the halves, so the content survives instead of being dropped.
    const canSplit =
      depth < maxSplitDepth &&
      inputChars > minSplitChars &&
      deadlineMs - now() > minTimeForPartMs;

    if (canSplit) {
      const halves = splitIntoChunks(input, Math.ceil(input.length / 2));
      if (halves.length > 1) {
        const done: PartResult[] = [];
        for (let h = 0; h < halves.length; h++) {
          if (deadlineMs - now() < minTimeForPartMs / 2) break;
          done.push(await formatPart(halves[h], index, depth + 1));
        }
        if (done.length > 0) {
          const text = stitchChunks(done.map(d => d.text));
          return {
            outcome: {
              index,
              inputChars,
              outputChars: text.length,
              attempts,
              split: true,
              children: done.map(d => d.outcome),
            },
            text,
          };
        }
      }
    }

    // Nothing acceptable and no room to split: keep the least-bad result.
    const fallback = bestShort.length >= (bestLong.length || 0) ? bestShort : bestLong;
    return {
      outcome: { index, inputChars, outputChars: fallback.length, attempts },
      text: fallback,
    };
  };

  const waveSize = Math.max(1, concurrency);
  for (let start = 0; start < chunks.length; start += waveSize) {
    if (deadlineMs - now() < minTimeForPartMs) {
      partial = true;
      break;
    }
    const wave = chunks.slice(start, start + waveSize);
    const done = await Promise.all(wave.map((input, offset) => formatPart(input, start + offset, 0)));
    for (const item of done) {
      parts.push(item.outcome);
      formatted.push(item.text);
    }
  }

  const text = stitchChunks(formatted);
  return {
    text,
    parts,
    partial,
    inputChars: content.trim().length,
    outputChars: text.length,
  };
}
