// @vitest-environment jsdom
// Audit 4.1 (2026-12-18): a full disk must not lose an edit.
//
// Uploads used to read localStorage. On an iPhone at the ~5 MB ceiling the
// cache write failed, `loadBoard()` came back empty, the PUT "succeeded" with
// nothing in it, and the pill said "Synced" — the edit was gone on reload.
// Uploads now read memory, and a refused cache write is shown as
// "No offline copy" (lib/syncIndicator.ts) instead of "Synced".

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { BoardState } from './board/types';
import { resetSyncEtags } from './lib/api';
import { CACHE_ACTIVITY_CAP } from './lib/storage';
import type { Session } from './types';

const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const EMPTY_BOARD = { projects: [], labels: [], activity: [], updates: [] };
const BIG_KEYS = ['sowpost.board', 'sowpost.records', 'sowpost.ahjs', 'sowpost.extrawork'];

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

/**
 * Storage full for the four big stores while `disk.full` is true. Spied on the
 * instance's PROTOTYPE — an instance spy never fires on jsdom's Storage (see
 * src/lib/storage.quota.test.ts for why).
 */
const disk = { full: false };
function installQuota() {
  const proto = Object.getPrototypeOf(localStorage) as Storage;
  const original = proto.setItem;
  vi.spyOn(proto, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
    if (disk.full && BIG_KEYS.includes(k)) {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    }
    original.call(this, k, v);
  });
}

type PutHandler = (body: unknown) => Promise<Response> | Response | undefined;

/** Server stub: GETs from `serverBoard`, PUTs echo the body back (a merge of nothing new). */
function mockFetch(opts: { serverBoard?: unknown; onBoardPut?: PutHandler } = {}) {
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (u.includes('/pollsync')) {
      return new Response(
        JSON.stringify({ stores: { records: { etag: 'r' }, ahjs: { etag: 'a' }, board: { etag: 'b' }, extrawork: { etag: 'e' } } }),
        { status: 200 },
      );
    }
    if (u.includes('/board')) {
      if (init?.method === 'PUT') {
        const custom = opts.onBoardPut?.(body);
        if (custom) return custom;
        return new Response(JSON.stringify({ board: body, etag: 'b' }), { status: 200 });
      }
      return new Response(JSON.stringify({ board: opts.serverBoard ?? EMPTY_BOARD }), { status: 200 });
    }
    if (u.includes('/records')) {
      return new Response(JSON.stringify({ records: init?.method === 'PUT' ? body.records : [], etag: 'r' }), { status: 200 });
    }
    if (u.includes('/ahjs')) return new Response(JSON.stringify({ ahjs: [], etag: 'a' }), { status: 200 });
    if (u.includes('/extrawork')) return new Response(JSON.stringify({ entries: [], etag: 'e' }), { status: 200 });
    if (u.includes('/users')) return new Response(JSON.stringify({ users: [] }), { status: 200 });
    return new Response(JSON.stringify({ ok: true, hasKey: false }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function puts(fetchMock: ReturnType<typeof vi.fn>, store: 'board' | 'records') {
  return fetchMock.mock.calls
    .filter(([url, init]) => String(url).includes(`/${store}`) && (init as RequestInit)?.method === 'PUT')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

const boardPutNames = (fetchMock: ReturnType<typeof vi.fn>) =>
  puts(fetchMock, 'board').map((b: BoardState) => b.projects.map((p) => p.name));

function addProject(name: string) {
  const input = screen.getByLabelText('Add project');
  fireEvent.change(input, { target: { value: name } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

const pill = () => document.querySelector('.status-pill .status-item') as HTMLElement;

describe('storage full: the edit still reaches the team, and the pill says so', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSyncEtags();
    disk.full = false;
    vi.stubGlobal('ResizeObserver', RO);
    installQuota();
  });
  afterEach(() => {
    cleanup();
    disk.full = false;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('a board edit is PUT with the edited row; pill warns "No offline copy", then heals', async () => {
    const fetchMock = mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pill().title).toBe('Team synced'));

    disk.full = true;
    addProject('Typed on a full phone');

    // The upload carries the row even though the cache refused it.
    await waitFor(() => expect(boardPutNames(fetchMock).some((n) => n.includes('Typed on a full phone'))).toBe(true));
    expect(localStorage.getItem('sowpost.board') ?? '').not.toContain('Typed on a full phone');

    // Not plain "Synced": the team has it, this device has no offline copy.
    await waitFor(() => expect(pill().textContent).toBe('No offline copy'));
    expect(pill().className).toContain('warn');
    expect(pill().title).toMatch(/storage is full/);
    expect(screen.queryByText('Synced')).toBeNull();

    // Room again: the next board write lands and the pill returns to Synced.
    disk.full = false;
    addProject('After the cleanup');
    await waitFor(() => expect(pill().title).toBe('Team synced'));
    expect(pill().textContent).toBe('Synced');
    expect(localStorage.getItem('sowpost.board')).toContain('Typed on a full phone');
  });

  it('a records (Compose) edit is PUT with the edited record while the cache is refused', async () => {
    const fetchMock = mockFetch();
    render(<App />);
    await waitFor(() => expect(pill().title).toBe('Team synced'));

    disk.full = true;
    fireEvent.change(screen.getByLabelText(/Design Feedback/i), { target: { value: 'AC disconnect must be 200A' } });

    await waitFor(() =>
      expect(
        puts(fetchMock, 'records').some((b: { records: { notes: { design: string } }[] }) =>
          b.records.some((r) => r.notes.design === 'AC disconnect must be 200A'),
        ),
      ).toBe(true),
    );
    expect(localStorage.getItem('sowpost.records') ?? '').not.toContain('AC disconnect must be 200A');
    await waitFor(() => expect(pill().textContent).toBe('No offline copy'));

    disk.full = false;
    fireEvent.change(screen.getByLabelText(/Design Feedback/i), { target: { value: 'AC disconnect must be 200A.' } });
    await waitFor(() => expect(pill().title).toBe('Team synced'));
    expect(localStorage.getItem('sowpost.records')).toContain('AC disconnect must be 200A.');
  });

  it('a failed upload outranks a full disk: "Not saved", never "No offline copy"', async () => {
    mockFetch({ onBoardPut: () => new Response('{}', { status: 503 }) });
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pill().textContent).toBe('Not saved'));

    disk.full = true;
    addProject('Nowhere to go');
    await waitFor(() => expect(pill().title).toMatch(/storage is full/));
    expect(pill().textContent).toBe('Not saved');
    expect(pill().className).toContain('danger');
  });
});

describe('uploads from memory', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSyncEtags();
    disk.full = false;
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it(`the board PUT carries at most ${CACHE_ACTIVITY_CAP} activity entries — the newest — like the old cache-read upload`, async () => {
    const N = 1200;
    const serverBoard = {
      ...EMPTY_BOARD,
      activity: Array.from({ length: N }, (_, i) => ({
        id: `act-${i}`,
        projectId: 'p-old',
        actor: 'Aboud Yousef',
        action: 'update',
        changes: {},
        at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
      })),
    };
    const fetchMock = mockFetch({ serverBoard });
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pill().title).toBe('Team synced'));

    addProject('Edit after a big pull');
    await waitFor(() => expect(boardPutNames(fetchMock).some((n) => n.includes('Edit after a big pull'))).toBe(true));

    const bodies = puts(fetchMock, 'board') as BoardState[];
    // Mount sync PUT and the edit PUT alike.
    for (const b of bodies) expect(b.activity.length).toBeLessThanOrEqual(CACHE_ACTIVITY_CAP);
    const last = bodies[bodies.length - 1];
    const ids = new Set(last.activity.map((a) => a.id));
    expect(ids.has(`act-${N - 1}`)).toBe(true); // the newest server entry is kept
    expect(ids.has('act-0')).toBe(false);
  });

  it('an edit made while a push is in flight is carried by the next push, and an older answer cannot drop it', async () => {
    let releaseFirst: (r: Response) => void = () => {};
    let held = false;
    const fetchMock = mockFetch({
      onBoardPut: (body) => {
        const names = (body as BoardState).projects.map((p) => p.name);
        if (!held && names.includes('First edit') && !names.includes('Second edit')) {
          held = true;
          // The server's answer to the FIRST push — it never saw "Second edit".
          return new Promise<Response>((resolve) => {
            releaseFirst = resolve;
          }).then(() => new Response(JSON.stringify({ board: body, etag: 'b' }), { status: 200 }));
        }
        return undefined;
      },
    });
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pill().title).toBe('Team synced'));

    addProject('First edit');
    await waitFor(() => expect(held).toBe(true));
    addProject('Second edit'); // while the first push is still in flight

    await waitFor(() =>
      expect(boardPutNames(fetchMock).some((n) => n.includes('First edit') && n.includes('Second edit'))).toBe(true),
    );

    // The stale answer lands last. It is merged, not assigned: the row stays.
    releaseFirst(new Response());
    await waitFor(() => expect(pill().title).toBe('Team synced'));
    expect(screen.getByText('Second edit')).toBeTruthy();

    addProject('Third edit');
    await waitFor(() => expect(boardPutNames(fetchMock).some((n) => n.includes('Third edit'))).toBe(true));
    const last = boardPutNames(fetchMock).at(-1)!;
    expect(last).toEqual(expect.arrayContaining(['First edit', 'Second edit', 'Third edit']));
  });

  it('an older push succeeding after a newer one FAILED does not turn the pill green', async () => {
    let releaseFirst: () => void = () => {};
    let state: 'idle' | 'held' | 'done' = 'idle';
    mockFetch({
      onBoardPut: (body) => {
        const names = (body as BoardState).projects.map((p) => p.name);
        if (state === 'idle' && names.includes('Older push')) {
          state = 'held';
          return new Promise<void>((resolve) => {
            releaseFirst = resolve;
          }).then(() => new Response(JSON.stringify({ board: body, etag: 'b' }), { status: 200 }));
        }
        if (names.includes('Newer push')) return new Response('{}', { status: 503 });
        return undefined;
      },
    });
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pill().title).toBe('Team synced'));

    addProject('Older push');
    await waitFor(() => expect(state).toBe('held'));
    addProject('Newer push');
    await waitFor(() => expect(pill().textContent).toBe('Not saved'));

    releaseFirst();
    // Give the older answer time to land; the pill must not go green.
    await new Promise((r) => setTimeout(r, 50));
    expect(pill().textContent).toBe('Not saved');
  });
});

const cachedProject = (id: string, name: string) => ({
  id,
  name,
  coordinator: 'Aboud Yousef',
  statusId: null,
  phaseId: null,
  designedDate: null,
  rating: null,
  position: 1,
  createdAt: '2026-12-01T09:00:00.000Z',
  createdBy: 'Aboud Yousef',
  updatedAt: '2026-12-01T09:00:00.000Z',
  updatedBy: 'Aboud Yousef',
  schemaVersion: 1,
});

// Review finding C (2026-12-18): a write to ANOTHER key that hits the quota
// makes safeWrite delete the board cache and retry. The retry lands, so that
// write reports success — and the board's lost offline copy went unreported.
describe('board cache evicted to make room for another store', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSyncEtags();
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('says "No offline copy" until the next board write lands', async () => {
    localStorage.setItem(
      'sowpost.board',
      JSON.stringify({ ...EMPTY_BOARD, projects: [cachedProject('p-cached', 'Cached Row')] }),
    );
    const fetchMock = mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pill().title).toBe('Team synced'));

    // The next records write fails once — the retry after eviction lands.
    const proto = Object.getPrototypeOf(localStorage) as Storage;
    const original = proto.setItem;
    let failOnce = true;
    vi.spyOn(proto, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (failOnce && k === 'sowpost.records') {
        failOnce = false;
        throw new DOMException('full', 'QuotaExceededError');
      }
      original.call(this, k, v);
    });

    // A records write: start a post from the cached row.
    const row = screen.getByText('Cached Row').closest('tr')!;
    fireEvent.click(within(row).getByTitle('Start a post for this project'));

    await waitFor(() => expect(pill().textContent).toBe('No offline copy'));
    expect(localStorage.getItem('sowpost.board')).toBeNull();
    expect(localStorage.getItem('sowpost.records')).not.toBeNull(); // the retry landed

    // A board write puts the board copy back: green again.
    fireEvent.click(screen.getByRole('button', { name: 'Board' }));
    addProject('Rewrites the board cache');
    await waitFor(() => expect(pill().title).toBe('Team synced'));
    expect(localStorage.getItem('sowpost.board')).toContain('Cached Row');
    // Let the debounced push go out here, not into the next test's fetch stub.
    await waitFor(() =>
      expect(boardPutNames(fetchMock).some((n) => n.includes('Rewrites the board cache'))).toBe(true),
    );
  });
});

// Review finding D (2026-12-18): uploads read memory, so another tab's rows
// reach this tab's uploads only if they reach its memory.
describe('another tab wrote the board', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSyncEtags();
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("merges the other tab's row into memory, and this tab's next push carries it", async () => {
    const fetchMock = mockFetch();
    render(<App session={ADMIN} />);
    await waitFor(() => expect(pill().title).toBe('Team synced'));

    // What the other tab's saveBoard leaves on disk, then the event it fires here.
    localStorage.setItem(
      'sowpost.board',
      JSON.stringify({ ...EMPTY_BOARD, projects: [cachedProject('p-other', 'From The Other Tab')] }),
    );
    const putsBefore = puts(fetchMock, 'board').length;
    window.dispatchEvent(new StorageEvent('storage', { key: 'sowpost.board' }));

    await waitFor(() => expect(screen.getByText('From The Other Tab')).toBeTruthy());
    // No push from the event itself — the other tab uploads its own edit.
    await new Promise((r) => setTimeout(r, 500));
    expect(puts(fetchMock, 'board').length).toBe(putsBefore);

    addProject('Edited here');
    await waitFor(() => expect(boardPutNames(fetchMock).some((n) => n.includes('Edited here'))).toBe(true));
    expect(boardPutNames(fetchMock).at(-1)).toEqual(expect.arrayContaining(['From The Other Tab', 'Edited here']));
  });

  it('an event that brings nothing new does not replace the board (no re-render)', async () => {
    mockFetch();
    let commits = 0;
    render(
      <Profiler id="app" onRender={() => commits++}>
        <App session={ADMIN} />
      </Profiler>,
    );
    await waitFor(() => expect(pill().title).toBe('Team synced'));
    addProject('Already here');
    await waitFor(() => expect(localStorage.getItem('sowpost.board')).toContain('Already here'));
    await new Promise((r) => setTimeout(r, 600)); // let the edit's push settle

    const before = commits;
    window.dispatchEvent(new StorageEvent('storage', { key: 'sowpost.board' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(commits).toBe(before);

    // Control: an event that DOES bring a row re-renders.
    localStorage.setItem(
      'sowpost.board',
      JSON.stringify({ ...EMPTY_BOARD, projects: [cachedProject('p-new', 'Genuinely New')] }),
    );
    window.dispatchEvent(new StorageEvent('storage', { key: 'sowpost.board' }));
    await waitFor(() => expect(screen.getByText('Genuinely New')).toBeTruthy());
    expect(commits).toBeGreaterThan(before);
  });
});
