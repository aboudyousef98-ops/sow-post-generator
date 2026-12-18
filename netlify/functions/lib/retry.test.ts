import { afterEach, describe, expect, it, vi } from 'vitest';
import { conflictPauseMs, pauseAfterConflict } from './retry';

afterEach(() => vi.useRealTimers());

describe('conflictPauseMs', () => {
  it('grows with the attempt and adds bounded jitter', () => {
    expect(conflictPauseMs(0, () => 0)).toBe(40);
    expect(conflictPauseMs(3, () => 0)).toBe(160);
    expect(conflictPauseMs(0, () => 0.999)).toBe(59);
  });

  it('keeps the worst-case total of a 5-attempt loop well under a second', () => {
    let total = 0;
    for (let a = 0; a < 4; a++) total += conflictPauseMs(a, () => 0.999);
    expect(total).toBeLessThan(500);
  });
});

describe('pauseAfterConflict', () => {
  it('waits before the next attempt', async () => {
    vi.useFakeTimers();
    let done = false;
    const p = pauseAfterConflict(0, 5).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(39);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(25);
    await p;
    expect(done).toBe(true);
  });

  it('does not wait after the final attempt', async () => {
    vi.useFakeTimers();
    await pauseAfterConflict(4, 5); // resolves with no timer advance
  });
});
