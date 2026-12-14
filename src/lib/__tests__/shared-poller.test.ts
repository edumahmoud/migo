import { describe, test, expect, beforeEach, afterEach, mock } from 'bun:test';
import { subscribePoll, activePolls } from '../shared-poller';

describe('one timer per polled endpoint', () => {
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  let timers: Array<{ fn: () => void; ms: number }>;
  let cleared: number;

  beforeEach(() => {
    timers = [];
    cleared = 0;
    // @ts-expect-error test double
    globalThis.setInterval = ((fn: () => void, ms: number) => {
      timers.push({ fn, ms });
      return timers.length as unknown as ReturnType<typeof setInterval>;
    }) as unknown as typeof setInterval;
    globalThis.clearInterval = (() => { cleared++; }) as unknown as typeof clearInterval;
  });

  afterEach(() => {
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
  });

  test('two components watching the same endpoint share one timer', () => {
    const a = mock(() => {});
    const b = mock(() => {});
    const offA = subscribePoll('platform-announcements', 600000, a);
    const offB = subscribePoll('platform-announcements', 600000, b);
    expect(timers.length).toBe(1);
    expect(timers[0].ms).toBe(600000);
    expect(activePolls()).toEqual(['platform-announcements']);

    timers[0].fn();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);

    offA();
    offB();
    expect(cleared).toBe(1);
    expect(activePolls()).toEqual([]);
  });

  test('different endpoints keep their own timer, and the last listener stops it', () => {
    const offA = subscribePoll('announcements', 600000, () => {});
    const offB = subscribePoll('platform-announcements', 600000, () => {});
    expect(timers.length).toBe(2);
    offA();
    expect(cleared).toBe(1);
    expect(activePolls()).toEqual(['platform-announcements']);
    offB();
    expect(activePolls()).toEqual([]);
  });

  test('a second subscriber after the first left starts a fresh timer', () => {
    const offA = subscribePoll('announcements', 600000, () => {});
    offA();
    const offB = subscribePoll('announcements', 600000, () => {});
    expect(timers.length).toBe(2);
    expect(activePolls()).toEqual(['announcements']);
    offB();
  });
});
