// A small in-memory stand-in for the Netlify data functions, for App-level
// Phase 3 tests: the four stores with GET / PUT (the same newest-row-wins
// merges the server applies), /pollsync with etags, and POST /ops applying the
// REAL deltaOps.applyOps in server mode behind a per-device replay log — so
// the tests exercise the true rules, not a mock of them.
//
// "Another device" is modelled by mutating the server directly
// (`otherDevice`), because two rendered Apps cannot share one jsdom
// localStorage sanely.

import { vi } from 'vitest';
import type { BoardState } from '../../board/types';
import type { ExtraWorkState } from '../../extrawork/types';
import type { Ahj, PostRecord, TeamUser } from '../../types';
import { mergeAhjs } from '../ahj';
import { emptyBoard, mergeBoard } from '../board';
import { applyOps, type DeltaStateMap, type DeltaStore, type Op, type OpResult } from '../deltaOps';
import { emptyExtraWork, mergeExtraWork } from '../extraWork';
import { mergeRecords } from '../storage';

export interface LoggedRequest {
  url: string;
  path: string;
  method: string;
  body: unknown;
  keepalive?: boolean;
}

export interface FakeServerOptions {
  board?: BoardState;
  records?: PostRecord[];
  ahjs?: Ahj[];
  extrawork?: ExtraWorkState;
  /** The shared login roster `GET users` answers (default: none, as before). */
  users?: TeamUser[];
}

const STORES: DeltaStore[] = ['records', 'ahjs', 'board', 'extrawork'];

export class FakeSyncServer {
  board: BoardState;
  records: PostRecord[];
  ahjs: Ahj[];
  extrawork: ExtraWorkState;
  /** What `GET users` answers. Assign a new array to change the roster. */
  users: TeamUser[];
  private rev: Record<DeltaStore, number> = { records: 1, ahjs: 1, board: 1, extrawork: 1 };
  readonly replay = new Map<string, string[]>();
  readonly requests: LoggedRequest[] = [];

  /** When false every request rejects like fetch does offline (TypeError). */
  network = true;
  /** How /ops answers: normally, 404 (kill switch), 405 / 501 (an old deploy), or the SPA's index.html with a 200. */
  opsMode: 'ok' | '404' | '405' | '501' | 'html' = 'ok';
  /** Next N /ops requests answer this status instead (503, 413, …). */
  opsStatusQueue: number[] = [];
  /** Next /ops is APPLIED, but the answer is lost (network error). */
  ackLostOnce = false;
  /** The next N /ops answers are lost the same way (after being applied). */
  ackLostTimes = 0;
  /** Hold the next /pollsync: its answer is computed when it arrives, released by releasePoll(). */
  holdNextPoll = false;
  /** While true, EVERY /pollsync is held the same way until releasePoll(). */
  holdPolls = false;
  private heldPolls: (() => void)[] = [];
  /** Per store: how many /pollsync answers carried the store's whole data (a download). */
  readonly pollDownloads: Record<DeltaStore, number> = { records: 0, ahjs: 0, board: 0, extrawork: 0 };
  /** While true, /ops requests wait (unanswered, NOT yet applied) until releaseOps(). */
  holdOps = false;
  /** While true, /ops requests are APPLIED at once but their answers wait until releaseOps(). */
  holdOpsAnswer = false;
  private heldOps: (() => void)[] = [];
  /** Next N whole-store PUTs answer this status instead (nothing is merged). */
  putStatusQueue: number[] = [];
  /** While true, whole-store PUTs wait (unanswered, not yet merged) until releasePuts(). */
  holdPuts = false;
  private heldPuts: (() => void)[] = [];
  /** Answer chosen ops with this status instead of applying them (e.g. `invalid`). */
  refuseOp?: (op: Op) => OpResult['status'] | undefined;
  /** Every /ops answer, in order. */
  readonly opsAnswers: { store: DeltaStore; results: OpResult[] }[] = [];
  /** Counts how many times each op id was actually APPLIED (not duplicate). */
  readonly appliedCount = new Map<string, number>();

  constructor(opts: FakeServerOptions = {}) {
    this.board = opts.board ?? { ...emptyBoard() };
    this.records = opts.records ?? [];
    this.ahjs = opts.ahjs ?? [];
    this.extrawork = opts.extrawork ?? emptyExtraWork();
    this.users = opts.users ?? [];
  }

  /**
   * A teammate's (or SOW Bot's) write that this tab did not make: the store is
   * replaced and its etag moves, so the next /pollsync carries the new data.
   */
  teammate<S extends DeltaStore>(store: S, change: (cur: DeltaStateMap[S]) => DeltaStateMap[S]): void {
    this.set(store, change(this.get(store)));
  }

  etag(store: DeltaStore): string {
    return `${store}-${this.rev[store]}`;
  }

  private bump(store: DeltaStore) {
    this.rev[store]++;
  }

  get<S extends DeltaStore>(store: S): DeltaStateMap[S] {
    const m: Record<DeltaStore, unknown> = {
      board: this.board,
      records: this.records,
      ahjs: this.ahjs,
      extrawork: this.extrawork,
    };
    return m[store] as DeltaStateMap[S];
  }

  private set(store: DeltaStore, next: unknown) {
    if (store === 'board') this.board = next as BoardState;
    else if (store === 'records') this.records = next as PostRecord[];
    else if (store === 'ahjs') this.ahjs = next as Ahj[];
    else this.extrawork = next as ExtraWorkState;
    this.bump(store);
  }

  /** "Another device" writes through the same server rules. */
  otherDevice(store: DeltaStore, ops: Op[]): OpResult[] {
    const r = applyOps(store, this.get(store), ops, { mode: 'server', now: new Date().toISOString() });
    if (r.state !== this.get(store)) this.set(store, r.state);
    return r.results;
  }

  releasePoll(): void {
    const held = this.heldPolls;
    this.heldPolls = [];
    held.forEach((f) => f());
  }

  releasePuts(): void {
    this.holdPuts = false;
    const held = this.heldPuts;
    this.heldPuts = [];
    held.forEach((f) => f());
  }

  /** Release ONE held PUT by position (negative = from the end); the others stay held, holdPuts stays on. */
  releasePut(index: number): void {
    const i = index < 0 ? this.heldPuts.length + index : index;
    const [f] = this.heldPuts.splice(i, 1);
    f?.();
  }

  /** How many whole-store PUTs are waiting. */
  get heldPutCount(): number {
    return this.heldPuts.length;
  }

  releaseOps(): void {
    this.holdOps = false;
    this.holdOpsAnswer = false;
    const held = this.heldOps;
    this.heldOps = [];
    held.forEach((f) => f());
  }

  /** Requests whose path ends with `/ops` (optionally for one store). */
  opsRequests(store?: DeltaStore): { store: DeltaStore; clientId: string; ops: Op[]; keepalive?: boolean }[] {
    return this.requests
      .filter((r) => r.path === 'ops' && (!store || (r.body as { store: DeltaStore }).store === store))
      .map((r) => ({ ...(r.body as { store: DeltaStore; clientId: string; ops: Op[] }), keepalive: r.keepalive }));
  }

  /** Whole-store PUTs (of one store, or of any of the four — not settings / prefs). */
  puts(store?: DeltaStore): LoggedRequest[] {
    return this.requests.filter((r) => r.method === 'PUT' && (store ? r.path === store : (STORES as string[]).includes(r.path)));
  }

  /** Whole-store GETs (of one store, or of any of the four — not users / prefs / health …). */
  gets(store?: DeltaStore): LoggedRequest[] {
    return this.requests.filter((r) => r.method === 'GET' && (store ? r.path === store : (STORES as string[]).includes(r.path)));
  }

  /** Install as the global fetch. */
  install(): ReturnType<typeof vi.fn> {
    const f = vi.fn((url: string | URL, init?: RequestInit) => this.handle(String(url), init));
    vi.stubGlobal('fetch', f);
    return f;
  }

  private json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }

  async handle(url: string, init?: RequestInit): Promise<Response> {
    const method = (init?.method ?? 'GET').toUpperCase();
    const path = url.split('?')[0].split('/').pop() ?? '';
    let body: unknown;
    try {
      body = init?.body ? JSON.parse(String(init.body)) : undefined;
    } catch {
      body = undefined;
    }
    this.requests.push({ url, path, method, body, keepalive: init?.keepalive });
    if (!this.network) throw new TypeError('Failed to fetch');

    if (path === 'pollsync') {
      const etags = ((body as { etags?: Record<string, string> })?.etags ?? {}) as Record<string, string>;
      const stores: Record<string, { etag: string; data?: unknown }> = {};
      for (const s of STORES) {
        const e = this.etag(s);
        if (etags[s] === e) stores[s] = { etag: e };
        else {
          stores[s] = { etag: e, data: s === 'extrawork' ? this.extrawork : this.get(s) };
          this.pollDownloads[s]++;
        }
      }
      const answer = this.json(200, { stores });
      if (this.holdNextPoll || this.holdPolls) {
        this.holdNextPoll = false;
        await new Promise<void>((r) => this.heldPolls.push(r));
      }
      return answer;
    }
    if (path === 'ops') {
      if (this.holdOps) await new Promise<void>((r) => this.heldOps.push(r));
      if (!this.holdOpsAnswer) return this.ops(body);
      let answer: Response | undefined;
      let error: unknown;
      try {
        answer = this.ops(body);
      } catch (e) {
        error = e;
      }
      await new Promise<void>((r) => this.heldOps.push(r));
      if (!answer) throw error;
      return answer;
    }
    if ((STORES as string[]).includes(path)) {
      const store = path as DeltaStore;
      if (method === 'GET') return this.json(200, this.wire(store));
      if (method === 'PUT') {
        if (this.holdPuts) await new Promise<void>((r) => this.heldPuts.push(r));
        const forcedPut = this.putStatusQueue.shift();
        if (forcedPut) return this.json(forcedPut, { error: `forced ${forcedPut}` });
        const b = body as Record<string, unknown>;
        if (store === 'board') this.set('board', mergeBoard(this.board, b as unknown as BoardState));
        else if (store === 'records') this.set('records', mergeRecords(this.records, (b.records ?? []) as PostRecord[]).records);
        else if (store === 'ahjs') this.set('ahjs', mergeAhjs(this.ahjs, (b.ahjs ?? []) as Ahj[]));
        else this.set('extrawork', mergeExtraWork(this.extrawork, { entries: (b.entries ?? []) as ExtraWorkState['entries'] }));
        return this.json(200, { ...this.wire(store), etag: this.etag(store) });
      }
    }
    if (path === 'settings') return this.json(404, { error: 'not found' });
    if (path === 'users') return this.json(200, { users: this.users });
    return this.json(200, { ok: true, hasKey: false });
  }

  private wire(store: DeltaStore): Record<string, unknown> {
    if (store === 'board') return { board: this.board };
    if (store === 'records') return { records: this.records };
    if (store === 'ahjs') return { ahjs: this.ahjs };
    return { entries: this.extrawork.entries };
  }

  private ops(body: unknown): Response {
    if (this.opsMode === '404') return this.json(404, { error: 'delta sync off' });
    if (this.opsMode === '405' || this.opsMode === '501') return new Response('', { status: Number(this.opsMode) });
    if (this.opsMode === 'html') {
      return new Response('<!doctype html><html><body><div id="root"></div></body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }
    const forced = this.opsStatusQueue.shift();
    if (forced) return this.json(forced, { error: `forced ${forced}` });
    const b = body as { store: DeltaStore; clientId: string; ops: Op[] };
    if (!b || !STORES.includes(b.store) || typeof b.clientId !== 'string' || !Array.isArray(b.ops) || !b.ops.length) {
      return this.json(400, { error: 'bad envelope' });
    }
    const log = this.replay.get(b.clientId) ?? [];
    const refused = new Map<string, OpResult['status']>();
    for (const o of b.ops) {
      const st = !log.includes(o.id) ? this.refuseOp?.(o) : undefined;
      if (st) refused.set(o.id, st);
    }
    const fresh = b.ops.filter((o) => !log.includes(o.id) && !refused.has(o.id));
    const prevEtag = this.etag(b.store);
    const before = this.get(b.store);
    const r = applyOps(b.store, before, fresh, { mode: 'server', now: new Date().toISOString() });
    for (const [id, status] of refused) r.results.push({ id, status });
    if (r.state !== before) this.set(b.store, r.state);
    for (const o of fresh) this.appliedCount.set(o.id, (this.appliedCount.get(o.id) ?? 0) + 1);
    this.replay.set(b.clientId, [...log, ...fresh.map((o) => o.id)].slice(-300));
    const byId = new Map(r.results.map((x) => [x.id, x]));
    const results: OpResult[] = b.ops.map((o) => byId.get(o.id) ?? { id: o.id, status: 'duplicate' });
    if (this.ackLostOnce || this.ackLostTimes > 0) {
      if (this.ackLostOnce) this.ackLostOnce = false;
      else this.ackLostTimes--;
      throw new TypeError('Failed to fetch (answer lost)');
    }
    this.opsAnswers.push({ store: b.store, results });
    return this.json(200, { results, touched: r.touched, prevEtag, etag: this.etag(b.store) });
  }
}
