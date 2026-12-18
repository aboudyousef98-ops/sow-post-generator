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
import {
  CACHE_ACTIVITY_CAP,
  loadBoard,
  onBoardCacheEvicted,
  safeWrite,
  saveBoard,
  saveRecords,
  trimCachedActivity,
} from './storage';

const quotaError = () => new DOMException('The quota has been exceeded.', 'QuotaExceededError');

// HOW TO FAKE A FULL DISK (fixed 2026-12-18). These tests used to spy on the
// INSTANCE — `vi.spyOn(localStorage, 'setItem')` — and two of them failed
// because the write simply succeeded. The spy never ran: jsdom's Storage is a
// legacy platform object with a NAMED-PROPERTY setter (WebIDL
// [LegacyOverrideBuiltIns]-style proxy), so defining an own property called
// `setItem` on it does not install a method — it stores an ITEM whose key is
// "setItem" and whose value is the spy's source text. `localStorage.setItem`
// still resolves to Storage.prototype.setItem. The third test passed only
// because it asserted "does not throw", which an un-mocked write satisfies.
//
// Which object to spy on depends on which localStorage the run has: jsdom's
// (Node < 25, the case today — Storage.prototype) or src/test-setup.ts's
// MemoryStorage shim (Node 26, where the shim's own class prototype is the
// right target and Storage.prototype would be wrong). Spying on the instance's
// actual prototype is correct for both. Each test also asserts the spy fired,
// so a mock that silently does nothing fails loudly instead of passing.
function storageProto(): Storage {
  return Object.getPrototypeOf(localStorage) as Storage;
}

/** Make the next `times` setItem calls throw QuotaExceededError (default: all of them). */
function failWrites(times = Infinity) {
  const proto = storageProto();
  const original = proto.setItem;
  let left = times;
  return vi.spyOn(proto, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
    if (left > 0) {
      left--;
      throw quotaError();
    }
    original.call(this, k, v);
  });
}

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
    const setSpy = failWrites(1); // fail the first attempt only — as if evicting freed room
    const removeSpy = vi.spyOn(storageProto(), 'removeItem');
    expect(safeWrite('sowpost.records', '"drafts"')).toBe(true);
    expect(setSpy).toHaveBeenCalledTimes(2); // the failed write + the retry
    expect(removeSpy).toHaveBeenCalledWith('sowpost.board');
    expect(localStorage.getItem('sowpost.board')).toBeNull();
    expect(localStorage.getItem('sowpost.records')).toBe('"drafts"');
  });

  it('returns false instead of throwing when even the retry fails', () => {
    const setSpy = failWrites();
    expect(safeWrite('sowpost.records', '"drafts"')).toBe(false);
    expect(setSpy).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem('sowpost.records')).toBeNull();
  });

  it('saveRecords survives a full disk without throwing — typing never breaks', () => {
    const setSpy = failWrites();
    expect(() => saveRecords([])).not.toThrow();
    expect(setSpy).toHaveBeenCalled();
  });

  it('the save* functions report whether the cache write landed', () => {
    expect(saveRecords([])).toBe(true);
    expect(saveBoard(emptyBoard())).toBe(true);
    failWrites();
    expect(saveRecords([])).toBe(false);
    expect(saveBoard(emptyBoard())).toBe(false);
  });
});

// A write to another key that evicts the board cache still returns true, so
// the eviction is reported on its own channel (2026-12-18).
describe('onBoardCacheEvicted', () => {
  it('fires when an existing board cache is evicted for another key, even though the write lands', () => {
    localStorage.setItem('sowpost.board', '{"projects":[]}');
    const heard = vi.fn();
    const off = onBoardCacheEvicted(heard);
    failWrites(1);
    expect(safeWrite('sowpost.records', '"drafts"')).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
    off();
  });

  it('stays quiet when there was no board cache, or when the board write itself failed', () => {
    const heard = vi.fn();
    const off = onBoardCacheEvicted(heard);
    failWrites(1);
    expect(safeWrite('sowpost.records', '"drafts"')).toBe(true); // no board cache to lose
    vi.restoreAllMocks();
    localStorage.setItem('sowpost.board', '{"projects":[]}');
    failWrites(1);
    expect(safeWrite('sowpost.board', '{"projects":[1]}')).toBe(true); // its own result says it
    expect(heard).not.toHaveBeenCalled();
    off();
  });

  it('an unsubscribed listener is not called', () => {
    localStorage.setItem('sowpost.board', '{"projects":[]}');
    const heard = vi.fn();
    onBoardCacheEvicted(heard)();
    failWrites(1);
    safeWrite('sowpost.records', '"drafts"');
    expect(heard).not.toHaveBeenCalled();
  });
});

describe('trimCachedActivity — also applied to the upload (2026-12-18)', () => {
  // Uploads read memory now, and memory holds the server's full log (up to
  // 5000 entries, ~2 MB). The upload is trimmed with this same function so the
  // PUT body is no bigger than when it was read from the cache. App-level pin:
  // src/App.storagefull.test.tsx.
  it(`keeps exactly the newest ${CACHE_ACTIVITY_CAP} entries and every project`, () => {
    const big = boardWith(CACHE_ACTIVITY_CAP + 4700);
    const out = trimCachedActivity(big);
    expect(out.activity).toHaveLength(CACHE_ACTIVITY_CAP);
    expect(out.activity.some((a) => a.id === `a${CACHE_ACTIVITY_CAP + 4699}`)).toBe(true);
    expect(out.activity.some((a) => a.id === 'a0')).toBe(false);
    expect(out.projects).toBe(big.projects);
  });

  it('returns a small board untouched (same object)', () => {
    const small = boardWith(10);
    expect(trimCachedActivity(small)).toBe(small);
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
