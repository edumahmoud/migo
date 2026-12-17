/**
 * Deciding when the embedded payment form is really there.
 *
 * Paymob's SDK draws its form into our container as an iframe. Counting "any
 * child element" as ready was wrong: an iframe that never loads still counts,
 * so the ceiling never fired and the customer was left staring at an empty box
 * with no message and no way forward.
 *
 * Now a frame counts only once it has fired `load`, a frame that fires `error`
 * fails immediately, and anything still empty at the ceiling fails as before.
 * A drawn card field (input/select) is still the strongest signal and stays the
 * first thing we look for, so the success path is unchanged.
 */

export type FrameFailure = 'form_not_rendered' | 'frame_error';

interface FrameElementLike {
  tagName?: string;
  src?: string;
  dataset?: Record<string, string>;
  addEventListener?: (type: string, cb: () => void) => void;
}

const LOADED_FLAG = 'pmFrameLoaded';
const WATCHED_FLAG = 'pmFrameWatched';

function frames(host: ParentNode): FrameElementLike[] {
  const list = host.querySelectorAll ? host.querySelectorAll('iframe') : [];
  return Array.from(list as unknown as FrameElementLike[]);
}

function fields(host: ParentNode): number {
  const list = host.querySelectorAll ? host.querySelectorAll('input, select') : [];
  return list ? (list as unknown as ArrayLike<unknown>).length : 0;
}

/** True once the container holds a real field, or a frame that has loaded. */
export function isFormDrawn(host: ParentNode | null | undefined): boolean {
  if (!host) return false;
  if (fields(host) > 0) return true;
  return frames(host).some((f) => f.dataset?.[LOADED_FLAG] === '1');
}

export interface WatchOptions {
  host: ParentNode | null | undefined;
  ceilingMs: number;
  isCancelled: () => boolean;
  onReady: () => void;
  onFailed: (reason: FrameFailure) => void;
  /** Injected so a test can drive the clock. */
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (id: unknown) => void;
  observeFn?: (target: Node, cb: () => void) => { disconnect: () => void } | null;
}

/**
 * Watch the container until the form is drawn, a frame errors, or the ceiling
 * passes. Returns a stop function; calling it twice is safe.
 */
export function watchEmbeddedForm(opts: WatchOptions): () => void {
  const {
    host,
    ceilingMs,
    isCancelled,
    onReady,
    onFailed,
    setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
    clearTimeoutFn = (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    observeFn,
  } = opts;

  let stopped = false;
  let observer: { disconnect: () => void } | null = null;
  let timer: unknown = null;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    observer?.disconnect();
    if (timer !== null) clearTimeoutFn(timer);
  };

  const ready = () => {
    if (stopped || isCancelled()) return;
    stop();
    onReady();
  };

  const failed = (reason: FrameFailure) => {
    if (stopped || isCancelled()) return;
    stop();
    onFailed(reason);
  };

  // Attach listeners to frames that are not watched yet. A frame that errors is
  // a failed form; a frame that loads may be the form arriving.
  const watchFrames = () => {
    if (!host) return;
    for (const frame of frames(host)) {
      if (!frame.dataset || frame.dataset[WATCHED_FLAG] === '1') continue;
      frame.dataset[WATCHED_FLAG] = '1';
      frame.addEventListener?.('error', () => failed('frame_error'));
      frame.addEventListener?.('load', () => {
        if (!frame.dataset) return;
        frame.dataset[LOADED_FLAG] = '1';
        if (isFormDrawn(host)) ready();
      });
    }
  };

  const check = () => {
    if (stopped || isCancelled()) return;
    watchFrames();
    if (isFormDrawn(host)) ready();
  };

  if (host && observeFn) {
    observer = observeFn(host as unknown as Node, check);
  }
  check();
  if (stopped) return stop;

  timer = setTimeoutFn(() => {
    if (stopped || isCancelled()) return;
    if (isFormDrawn(host)) {
      ready();
      return;
    }
    failed('form_not_rendered');
  }, ceilingMs);

  return stop;
}
