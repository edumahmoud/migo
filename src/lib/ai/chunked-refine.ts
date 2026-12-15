/**
 * Chunked formatting for long documents.
 *
 * One pass over a 42,758-character book came back as 750 characters — the table
 * of contents and nothing else. The model will not faithfully rewrite a whole
 * document in a single call, so the work is split: format each part on its own,
 * stitch the parts back in order, and reject a part whose result is far shorter
 * than its input (retrying that part once) instead of silently dropping it.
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
}

export interface ChunkedResult {
  text: string;
  parts: ChunkOutcome[];
  /** True when the deadline stopped the run before every part was formatted. */
  partial: boolean;
  /** Characters the caller would have had if the model had kept the whole input. */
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
  /** A part shorter than this fraction of its input is rejected and retried. */
  minRatio?: number;
  /** Do not start a part with less than this much time left. */
  minTimeForPartMs?: number;
  maxAttemptsPerPart?: number;
  /** How many parts to format at once. Parts keep their order either way. */
  concurrency?: number;
  now?: () => number;
}

/**
 * Format every part, in order, rejecting results that lost most of their input.
 *
 * A rejected part is retried; if every attempt is short, the longest one is kept
 * and reported, because a short part is still better than a hole in the
 * document. When the deadline leaves no room for another part, the run stops and
 * says so rather than hanging past the function's limit.
 */
export async function refineInChunks(options: RefineInChunksOptions): Promise<ChunkedResult> {
  const {
    content,
    refine,
    deadlineMs,
    maxChars = 6000,
    minRatio = 0.6,
    minTimeForPartMs = 12000,
    maxAttemptsPerPart = 2,
    concurrency = 1,
    now = Date.now,
  } = options;

  const chunks = splitIntoChunks(content, maxChars);
  const formatted: string[] = [];
  const parts: ChunkOutcome[] = [];
  let partial = false;

  const formatPart = async (input: string, index: number): Promise<{ outcome: ChunkOutcome; text: string }> => {
    const attempts: ChunkAttempt[] = [];
    let best = '';
    let accepted = false;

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
      const ratio = input.trim().length === 0 ? 1 : trimmed.length / input.trim().length;
      if (trimmed.length === 0) {
        attempts.push({ attempt, chars: 0, rejected: 'empty result' });
        continue;
      }
      if (ratio < minRatio) {
        attempts.push({ attempt, chars: trimmed.length, rejected: `too short: ${trimmed.length} of ${input.trim().length} chars (${Math.round(ratio * 100)}%)` });
        if (trimmed.length > best.length) best = trimmed;
        continue;
      }

      attempts.push({ attempt, chars: trimmed.length, rejected: '' });
      best = trimmed;
      accepted = true;
      break;
    }

    return {
      outcome: { index, inputChars: input.trim().length, outputChars: best.length, attempts },
      text: best,
    };
  };

  const waveSize = Math.max(1, concurrency);
  for (let start = 0; start < chunks.length; start += waveSize) {
    if (deadlineMs - now() < minTimeForPartMs) {
      partial = true;
      break;
    }
    const wave = chunks.slice(start, start + waveSize);
    const done = await Promise.all(wave.map((input, offset) => formatPart(input, start + offset)));
    for (const item of done) {
      parts.push(item.outcome);
      formatted.push(item.text);
    }
  }

  return {
    text: stitchChunks(formatted),
    parts,
    partial,
    inputChars: content.trim().length,
    outputChars: stitchChunks(formatted).length,
  };
}
