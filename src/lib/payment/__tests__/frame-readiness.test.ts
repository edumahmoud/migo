import { describe, expect, test } from 'bun:test';
import { isFormDrawn, watchEmbeddedForm } from '@/lib/payment/frame-readiness';

/**
 * The embedded Paymob form is an iframe. It must not count as ready until it has
 * actually loaded, otherwise a dead frame leaves the customer on a blank box
 * with no message.
 */

type Listener = () => void;

function fakeFrame() {
  const listeners: Record<string, Listener[]> = {};
  const el = {
    tagName: 'IFRAME',
    src: 'https://accept.paymob.com/x',
    dataset: {} as Record<string, string>,
    addEventListener: (type: string, cb: Listener) => {
      (listeners[type] ||= []).push(cb);
    },
    fire: (type: string) => (listeners[type] || []).forEach((cb) => cb()),
  };
  return el;
}

function fakeHost(initial: { frames?: unknown[]; fields?: number } = {}) {
  const state = { frames: initial.frames ?? [], fields: initial.fields ?? 0 };
  const host = {
    querySelectorAll: (sel: string) => {
      if (sel === 'iframe') return state.frames;
      if (sel === 'input, select') return new Array(state.fields).fill({});
      return [];
    },
  };
  return { host, state };
}

describe('isFormDrawn', () => {
  test('a card field means the form is there', () => {
    const { host } = fakeHost({ fields: 1 });
    expect(isFormDrawn(host as unknown as ParentNode)).toBe(true);
  });

  test('an iframe that has not loaded is not the form', () => {
    const frame = fakeFrame();
    const { host } = fakeHost({ frames: [frame] });
    expect(isFormDrawn(host as unknown as ParentNode)).toBe(false);
    frame.dataset.pmFrameLoaded = '1';
    expect(isFormDrawn(host as unknown as ParentNode)).toBe(true);
  });
});

describe('watchEmbeddedForm', () => {
  test('a frame that never loads fails at the ceiling instead of hanging', () => {
    const frame = fakeFrame();
    const { host } = fakeHost({ frames: [frame] });
    let failed: string | null = null;
    let ready = false;
    let ceiling: (() => void) | null = null;

    watchEmbeddedForm({
      host: host as unknown as ParentNode,
      ceilingMs: 40000,
      isCancelled: () => false,
      onReady: () => { ready = true; },
      onFailed: (reason) => { failed = reason; },
      setTimeoutFn: (fn) => { ceiling = fn; return 1; },
      clearTimeoutFn: () => {},
      observeFn: () => ({ disconnect: () => {} }),
    });

    expect(ready).toBe(false);
    ceiling!();
    expect(failed).toBe('form_not_rendered');
  });

  test('a frame that errors fails immediately, without waiting', () => {
    const frame = fakeFrame();
    const { host } = fakeHost({ frames: [frame] });
    let failed: string | null = null;

    watchEmbeddedForm({
      host: host as unknown as ParentNode,
      ceilingMs: 40000,
      isCancelled: () => false,
      onReady: () => {},
      onFailed: (reason) => { failed = reason; },
      setTimeoutFn: () => 1,
      clearTimeoutFn: () => {},
      observeFn: () => ({ disconnect: () => {} }),
    });

    frame.fire('error');
    expect(failed).toBe('frame_error');
  });

  test('a frame that loads makes the form ready', () => {
    const frame = fakeFrame();
    const { host } = fakeHost({ frames: [frame] });
    let ready = false;

    watchEmbeddedForm({
      host: host as unknown as ParentNode,
      ceilingMs: 40000,
      isCancelled: () => false,
      onReady: () => { ready = true; },
      onFailed: () => {},
      setTimeoutFn: () => 1,
      clearTimeoutFn: () => {},
      observeFn: () => ({ disconnect: () => {} }),
    });

    frame.fire('load');
    expect(ready).toBe(true);
  });

  test('a cancelled sheet never reports anything', () => {
    const frame = fakeFrame();
    const { host } = fakeHost({ frames: [frame] });
    let called = false;
    let ceiling: (() => void) | null = null;

    watchEmbeddedForm({
      host: host as unknown as ParentNode,
      ceilingMs: 40000,
      isCancelled: () => true,
      onReady: () => { called = true; },
      onFailed: () => { called = true; },
      setTimeoutFn: (fn) => { ceiling = fn; return 1; },
      clearTimeoutFn: () => {},
      observeFn: () => ({ disconnect: () => {} }),
    });

    frame.fire('load');
    frame.fire('error');
    ceiling!();
    expect(called).toBe(false);
  });
});
