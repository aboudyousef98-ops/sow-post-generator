// @vitest-environment jsdom
//
// The 2026-12-01 phone outage: caches at 7.19 MB against iOS Safari's ~5 MB
// ceiling, and no setItem in storage.ts was wrapped — the QuotaExceededError
// escaped mid-render and the error boundary ate the whole app. These tests pin
// the two rules that fix it: a cache write may fail but may never throw, and
// the board cache (the biggest, most re-fetchable store) is both the eviction
// target and trimmed at write time.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardActivity, BoardState } from '../board/types';
import { emptyBoard } from './board';
import { CACHE_ACTIVITY_CAP, loadBoard, safeWrite, saveBoard, saveRecords } from './storage';

const quotaError = () => new DOMException('The quota has been exceeded.', 'QuotaExceededError');

const act = (i: number): BoardActivity => ({
  id: `a${i}`,
  projectId: 'p1',
  actor: 'Aboud Yousef',
  action: 'update',
  changes: { statusId: { old: 'x', new: 'y' } },
  // Strictly increasing, so "newest" is unambiguous: a0 oldest, aN newest.
  at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
});

const boardWith = (n: number): BoardState => ({
  ...emptyBoard(),
  projects: [
    {
      id: 'p1',
      name: 'Torres, Anthony',
      statusId: 's1',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    } as BoardState['projects'][number],
  ],
  activity: Array.from({ length: n }, (_, i) => act(i)),
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('safeWrite — a cache write may fail but may never throw', () => {
  it('writes normally when there is room', () => {
    expect(safeWrite('sowpost.test', '"x"')).toBe(true);
    expect(localStorage.getItem('sowpost.test')).toBe('"x"');
  });

  it('on quota, evicts the board cache and retries — the write lands', () => {
    localStorage.setItem('sowpost.board', '{"big":"cache"}');
    // Spy on the INSTANCE, not Storage.prototype — jsdom's localStorage does
    // not dispatch through the prototype, so a prototype spy never fires.
    const original = localStorage.setItem.bind(localStorage);
    let failures = 1; // fail the first attempt only — as if evicting freed room
    vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (failures > 0) {
        failures--;
        throw quotaError();
      }
      original(k, v);
    });
    const removeSpy = vi.spyOn(localStorage, 'removeItem');
    expect(safeWrite('sowpost.records', '"drafts"')).toBe(true);
    expect(removeSpy).toHaveBeenCalledWith('sowpost.board');
    expect(localStorage.getItem('sowpost.records')).toBe('"drafts"');
  });

  it('returns false instead of throwing when even the retry fails', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw quotaError();
    });
    expect(safeWrite('sowpost.records', '"drafts"')).toBe(false);
  });

  it('saveRecords survives a full disk without throwing — typing never breaks', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw quotaError();
    });
    expect(() => saveRecords([])).not.toThrow();
  });
});

describe('the board cache is trimmed at write time', () => {
  it(`persists at most ${CACHE_ACTIVITY_CAP} activity entries`, () => {
    saveBoard(boardWith(CACHE_ACTIVITY_CAP + 700));
    const stored = JSON.parse(localStorage.getItem('sowpost.board')!) as BoardState;
    expect(stored.activity).toHaveLength(CACHE_ACTIVITY_CAP);
  });

  it('keeps the NEWEST entries — the ones that could still be unsynced', () => {
    saveBoard(boardWith(CACHE_ACTIVITY_CAP + 50));
    const stored = JSON.parse(localStorage.getItem('sowpost.board')!) as BoardState;
    const ids = new Set(stored.activity.map((a) => a.id));
    expect(ids.has(`a${CACHE_ACTIVITY_CAP + 49}`)).toBe(true); // newest kept
    expect(ids.has('a0')).toBe(false); // oldest dropped
  });

  it('leaves a small log alone and never touches projects or updates', () => {
    saveBoard(boardWith(5));
    const stored = JSON.parse(localStorage.getItem('sowpost.board')!) as BoardState;
    expect(stored.activity).toHaveLength(5);
    expect(stored.projects).toHaveLength(1);
  });

  it('round-trips through loadBoard without error after a trim', () => {
    saveBoard(boardWith(CACHE_ACTIVITY_CAP + 10));
    const loaded = loadBoard();
    expect(loaded.projects).toHaveLength(1);
    expect(loaded.activity.length).toBe(CACHE_ACTIVITY_CAP);
  });
});
