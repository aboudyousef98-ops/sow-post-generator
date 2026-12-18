// @vitest-environment jsdom
// Phone Requirements (Phase 2.1): kind switch over AHJ / Utility / Funding /
// SOW Notes, post / pin / delete+Undo / edit, per-kind slices stitched back
// onto the LATEST store, remembered kind, skeletons.

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ahj, AhjPost, Session, Settings, PostRecord } from '../types';
import type { BoardState } from '../board/types';
import { SOW_NOTES_ID, boardsOfKind, kindOf } from '../lib/ahj';
import { emptyBoard } from '../lib/board';
import { defaultSettings } from '../lib/storage';
import { loadReqKind } from '../lib/mobileReqPrefs';
import MobileApp from './MobileApp';
import MobileRequirements from './MobileRequirements';

const T0 = '2026-12-01T10:00:00.000Z';
const post = (id: string, text: string, extra: Partial<AhjPost> = {}): AhjPost => ({
  id,
  text,
  by: 'Anas',
  at: T0,
  history: [],
  pinned: false,
  updatedAt: T0,
  ...extra,
});
const board = (id: string, name: string, kind: Ahj['kind'], posts: AhjPost[], aliases: string[] = []): Ahj => ({
  id,
  name,
  aliases,
  kind,
  posts,
  updatedAt: T0,
  schemaVersion: 1,
});

const STORE = (): Ahj[] => [
  board('a1', 'Harris County', 'ahj', [post('pa1', 'Wet stamp required'), post('pa2', 'Setback is 3 ft')], ['HC']),
  board('u1', 'CenterPoint', 'utility', [post('pu1', 'Net metering form NM-4'), post('pu2', 'Disconnect must be lockable')]),
  board('f1', 'Solrite', 'funding', [post('pf1', 'Needs signed W-9')]),
  { id: 'legacy', name: 'No kind field', aliases: [], posts: [post('pl1', 'legacy post')], updatedAt: T0, schemaVersion: 1 },
];

type Toast = { text: string; action?: { label: string; fn: () => void } };
const toasts: Toast[] = [];
const writes: Ahj[][] = [];

function Harness({
  initial = STORE(),
  username = 'omar',
  loading,
}: {
  initial?: Ahj[];
  username?: string;
  loading?: boolean;
}) {
  const [ahjs, setAhjs] = useState(initial);
  const latest = useRef(ahjs);
  latest.current = ahjs;
  return (
    <MobileRequirements
      ahjs={ahjs}
      setAhjs={(next) => {
        writes.push(next);
        latest.current = next;
        setAhjs(next);
      }}
      getLatest={() => latest.current}
      me="Omar Rajab"
      username={username}
      toast={(text, action) => toasts.push({ text, action })}
      loading={loading}
    />
  );
}

const kindBtn = (name: string) => screen.getByRole('button', { name });
const lastWrite = () => writes[writes.length - 1];
const byId = (all: Ahj[], id: string) => all.find((a) => a.id === id)!;

beforeEach(() => {
  toasts.length = 0;
  writes.length = 0;
  localStorage.clear();
});
afterEach(cleanup);

describe('kind switch and slices', () => {
  it('lists only the boards of the chosen kind (a kindless board is AHJ)', () => {
    render(<Harness />);
    expect(screen.getByRole('heading', { name: 'AHJ Requirements' })).toBeTruthy();
    expect(screen.getByText('Harris County')).toBeTruthy();
    expect(screen.getByText('No kind field')).toBeTruthy();
    expect(screen.queryByText('CenterPoint')).toBeNull();
    expect(screen.queryByText('Solrite')).toBeNull();

    fireEvent.click(kindBtn('Utility'));
    expect(screen.getByRole('heading', { name: 'Utility Requirements' })).toBeTruthy();
    expect(screen.getByText('CenterPoint')).toBeTruthy();
    expect(screen.queryByText('Harris County')).toBeNull();

    fireEvent.click(kindBtn('Funding'));
    expect(screen.getByRole('heading', { name: 'Solrite / Funding Requirements' })).toBeTruthy();
    expect(screen.getByText('Solrite')).toBeTruthy();
    expect(screen.queryByText('CenterPoint')).toBeNull();
  });

  it('uses the kind noun in placeholders and empty states', () => {
    render(<Harness initial={[]} />);
    fireEvent.click(kindBtn('Utility'));
    expect(screen.getByText('No Utility boards yet — add them on desktop.')).toBeTruthy();
    expect(screen.getByPlaceholderText('Search Utilities and posts…')).toBeTruthy();
    fireEvent.click(kindBtn('Funding'));
    expect(screen.getByText('No Funding source boards yet — add them on desktop.')).toBeTruthy();
    fireEvent.click(kindBtn('AHJ'));
    expect(screen.getByText('No AHJ boards yet — add them on desktop.')).toBeTruthy();
  });

  it('resets search and the open board when the kind changes', () => {
    render(<Harness />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'harris' } });
    fireEvent.click(kindBtn('Utility'));
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
    fireEvent.click(kindBtn('AHJ'));
    fireEvent.click(screen.getByText('Harris County'));
    expect(screen.getByRole('button', { name: /AHJs/ })).toBeTruthy(); // inside a board
    fireEvent.click(screen.getByRole('button', { name: /AHJs/ }));
    fireEvent.click(kindBtn('Funding'));
    expect(screen.getByText('Solrite')).toBeTruthy(); // list, not a stale board
  });

  it('searches names, aliases and post text within the kind only', () => {
    render(<Harness />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'HC' } });
    expect(screen.getByText('Harris County')).toBeTruthy(); // alias
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'setback' } });
    const hit = screen.getByText('Post by Anas').closest('button')!;
    expect(within(hit).getByText('Harris County')).toBeTruthy();
    expect(hit.querySelector('mark')!.textContent.toLowerCase()).toBe('setback');
    fireEvent.click(kindBtn('Utility'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'setback' } });
    expect(screen.getByText('Nothing mentions “setback”.')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lockable' } });
    expect(screen.getByText('CenterPoint', { selector: 'strong' })).toBeTruthy();
    // tapping a hit opens that board
    fireEvent.click(screen.getByText('Post by Anas').closest('button')!);
    expect(screen.getByText('Disconnect must be lockable')).toBeTruthy();
  });
});

describe('writes leave the other kinds untouched', () => {
  const others = (all: Ahj[], not: Ahj['kind']) => all.filter((a) => kindOf(a) !== not);

  it.each([
    ['AHJ', 'ahj', 'Harris County', 'a1'],
    ['Utility', 'utility', 'CenterPoint', 'u1'],
    ['Funding', 'funding', 'Solrite', 'f1'],
  ] as const)('post / pin / edit / delete in %s', (label, kind, name, id) => {
    render(<Harness />);
    const before = STORE();
    fireEvent.click(kindBtn(label));
    fireEvent.click(screen.getByText(name));

    // post
    fireEvent.change(screen.getByPlaceholderText(`Post a new requirement for ${name}…`), { target: { value: '  New rule  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post' }));
    let w = lastWrite();
    expect(byId(w, id).posts.at(-1)).toMatchObject({ text: 'New rule', by: 'Omar Rajab', pinned: false });
    expect(others(w, kind)).toEqual(others(before, kind)); // full-store assertion
    expect(boardsOfKind(w, kind).map((b) => b.id).sort()).toEqual(kind === 'ahj' ? [id, 'legacy'] : [id]);

    // pin the new post
    const card = screen.getByText('New rule').closest('article')!;
    fireEvent.click(within(card).getByRole('button', { name: 'Pin to top' }));
    w = lastWrite();
    expect(byId(w, id).posts.at(-1)!.pinned).toBe(true);
    expect(others(w, kind)).toEqual(others(before, kind));

    // edit
    fireEvent.click(within(screen.getByText('New rule').closest('article')!).getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Edit requirement' }), { target: { value: 'Newer rule' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    w = lastWrite();
    const edited = byId(w, id).posts.at(-1)!;
    expect(edited.text).toBe('Newer rule');
    expect(edited.history.map((h) => h.text)).toEqual(['New rule']);
    expect(others(w, kind)).toEqual(others(before, kind));

    // delete
    fireEvent.click(within(screen.getByText('Newer rule').closest('article')!).getByRole('button', { name: 'Delete' }));
    w = lastWrite();
    expect(byId(w, id).posts.at(-1)!.deleted).toMatchObject({ by: 'Omar Rajab' });
    expect(others(w, kind)).toEqual(others(before, kind));
    expect(screen.queryByText('Newer rule')).toBeNull();
  });

  it('Undo after a later change (even in another kind) does not revert it', () => {
    render(<Harness />);
    fireEvent.click(kindBtn('Utility'));
    fireEvent.click(screen.getByText('CenterPoint'));
    fireEvent.click(within(screen.getByText('Net metering form NM-4').closest('article')!).getByRole('button', { name: 'Delete' }));
    const undo = toasts.find((t) => t.action?.label === 'Undo')!.action!;
    // later changes: pin another utility post, then switch kind and post an AHJ rule
    fireEvent.click(within(screen.getByText('Disconnect must be lockable').closest('article')!).getByRole('button', { name: 'Pin to top' }));
    fireEvent.click(screen.getByRole('button', { name: /Utilities/ }));
    fireEvent.click(kindBtn('AHJ'));
    fireEvent.click(screen.getByText('Harris County'));
    fireEvent.change(screen.getByPlaceholderText(/Post a new requirement/), { target: { value: 'Later AHJ rule' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post' }));

    act(() => undo.fn());
    const w = lastWrite();
    const u = byId(w, 'u1');
    expect(u.posts.find((p) => p.id === 'pu1')!.deleted).toBeUndefined(); // restored
    expect(u.posts.find((p) => p.id === 'pu2')!.pinned).toBe(true); // later pin kept
    expect(byId(w, 'a1').posts.at(-1)!.text).toBe('Later AHJ rule'); // later AHJ post kept
  });

  it('renders formatted text, not raw markup, and shows "edited"', () => {
    const s = STORE();
    s[0].posts[0] = post('pa1', 'Use *wet stamp* always', { editedAt: '2026-12-02T10:00:00.000Z', editedBy: 'Anas' });
    render(<Harness initial={s} />);
    fireEvent.click(screen.getByText('Harris County'));
    const strong = document.querySelector('.m-post-text strong');
    expect(strong?.textContent).toBe('wet stamp');
    expect(screen.queryByText(/\*wet stamp\*/)).toBeNull();
    expect(document.querySelector('.m-post-edited')?.textContent).toBe(' · edited');
  });
});

describe('editing a post', () => {
  const open = () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('Harris County'));
    fireEvent.click(within(screen.getByText('Wet stamp required').closest('article')!).getByRole('button', { name: 'Edit' }));
  };

  it('unchanged text writes nothing and closes the editor', () => {
    open();
    fireEvent.change(screen.getByRole('textbox', { name: 'Edit requirement' }), { target: { value: '  Wet stamp required ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(writes).toHaveLength(0);
    expect(screen.queryByRole('textbox', { name: 'Edit requirement' })).toBeNull();
  });

  it('empty text is refused with the web message and keeps the editor open', () => {
    open();
    fireEvent.change(screen.getByRole('textbox', { name: 'Edit requirement' }), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(writes).toHaveLength(0);
    expect(toasts.at(-1)!.text).toBe("A post can't be empty. Use Delete instead.");
    expect(screen.getByRole('textbox', { name: 'Edit requirement' })).toBeTruthy();
  });

  it('Cancel changes nothing', () => {
    open();
    fireEvent.change(screen.getByRole('textbox', { name: 'Edit requirement' }), { target: { value: 'something else' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(writes).toHaveLength(0);
  });

  it('a second edit stacks history newest-first with the previous edit stamp', () => {
    open();
    fireEvent.change(screen.getByRole('textbox', { name: 'Edit requirement' }), { target: { value: 'v2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(within(screen.getByText('v2').closest('article')!).getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Edit requirement' }), { target: { value: 'v3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const p = byId(lastWrite(), 'a1').posts.find((x) => x.id === 'pa1')!;
    expect(p.text).toBe('v3');
    expect(p.editedBy).toBe('Omar Rajab');
    expect(p.history.map((h) => h.text)).toEqual(['v2', 'Wet stamp required']);
    expect(p.history[0].by).toBe('Omar Rajab');
    expect(p.history[1]).toMatchObject({ at: T0, by: 'Anas' });
    expect(p.updatedAt > T0).toBe(true);
  });
});

describe('SOW Notes', () => {
  it('first note creates the SOW_NOTES_ID board of kind general; later notes append', () => {
    render(<Harness />);
    fireEvent.click(kindBtn('SOW Notes'));
    expect(screen.getByRole('heading', { name: 'SOW General Notes' })).toBeTruthy();
    expect(screen.getByText('No notes yet — add the first one above.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('New note'), { target: { value: 'First note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    let w = lastWrite();
    const created = boardsOfKind(w, 'general');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ id: SOW_NOTES_ID, name: 'SOW General Notes', kind: 'general', aliases: [], schemaVersion: 1 });
    expect(created[0].posts).toHaveLength(1);
    expect(created[0].posts[0]).toMatchObject({ text: 'First note', by: 'Omar Rajab' });
    expect(w.filter((a) => a.id !== SOW_NOTES_ID).map((a) => a.id).sort()).toEqual(['a1', 'f1', 'legacy', 'u1']);

    fireEvent.change(screen.getByLabelText('New note'), { target: { value: 'Second note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    w = lastWrite();
    expect(boardsOfKind(w, 'general')).toHaveLength(1);
    expect(boardsOfKind(w, 'general')[0].posts.map((p) => p.text)).toEqual(['First note', 'Second note']);
  });

  it('pin, edit and delete+Undo work on notes; the other kinds are untouched', () => {
    const s = [
      ...STORE(),
      board(SOW_NOTES_ID, 'SOW General Notes', 'general', [post('n1', 'Call before drilling'), post('n2', 'Keep invoices')]),
    ];
    render(<Harness initial={s} />);
    fireEvent.click(kindBtn('SOW Notes'));
    const others = s.filter((a) => a.kind !== 'general').map((a) => a.id);

    fireEvent.click(within(screen.getByText('Keep invoices').closest('article')!).getByRole('button', { name: 'Pin to top' }));
    expect(byId(lastWrite(), SOW_NOTES_ID).posts.find((p) => p.id === 'n2')!.pinned).toBe(true);

    fireEvent.click(within(screen.getByText('Keep invoices').closest('article')!).getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Edit note' }), { target: { value: 'Keep all invoices' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const n2 = byId(lastWrite(), SOW_NOTES_ID).posts.find((p) => p.id === 'n2')!;
    expect(n2).toMatchObject({ text: 'Keep all invoices', editedBy: 'Omar Rajab' });
    expect(n2.history[0]).toMatchObject({ text: 'Keep invoices', by: 'Anas' });

    fireEvent.click(within(screen.getByText('Call before drilling').closest('article')!).getByRole('button', { name: 'Delete' }));
    const undo = toasts.find((t) => t.action)!.action!;
    fireEvent.click(within(screen.getByText('Keep all invoices').closest('article')!).getByRole('button', { name: 'Unpin' }));
    act(() => undo.fn());
    const w = lastWrite();
    const notes = byId(w, SOW_NOTES_ID).posts;
    expect(notes.find((p) => p.id === 'n1')!.deleted).toBeUndefined();
    expect(notes.find((p) => p.id === 'n2')!.pinned).toBe(false); // later Unpin survived the Undo
    expect(w.filter((a) => a.id !== SOW_NOTES_ID).map((a) => a.id).sort()).toEqual(others.sort());
    expect(byId(w, 'u1')).toEqual({ ...byId(s, 'u1') });
  });
});

describe('remembered kind', () => {
  it('opens on the last kind for that username, per person', () => {
    const { unmount } = render(<Harness username="omar" />);
    fireEvent.click(kindBtn('Funding'));
    unmount();
    expect(loadReqKind('omar')).toBe('funding');
    expect(loadReqKind('someone-else')).toBe('ahj');
    render(<Harness username="omar" />);
    expect(screen.getByText('Solrite')).toBeTruthy();
    cleanup();
    render(<Harness username="someone-else" />);
    expect(screen.getByRole('heading', { name: 'AHJ Requirements' })).toBeTruthy();
  });

  it('a corrupt remembered value falls back to AHJ', () => {
    localStorage.setItem('sowpost.mobileReqKind.v1.omar', '{"nope":1}');
    render(<Harness username="omar" />);
    expect(screen.getByRole('heading', { name: 'AHJ Requirements' })).toBeTruthy();
  });
});

describe('loading skeletons', () => {
  it('shows a status line and no board rows while loading, for the list and for notes', () => {
    render(<Harness loading />);
    expect(screen.getByRole('status').textContent).toMatch(/Loading AHJs/);
    expect(screen.queryByText('Harris County')).toBeNull();
    expect(document.querySelectorAll('.skel-bone').length).toBeGreaterThan(0);
    fireEvent.click(kindBtn('SOW Notes'));
    expect(screen.getByRole('status').textContent).toMatch(/Loading SOW notes/);
    expect(screen.queryByLabelText('New note')).toBeNull();
  });

  it('is not shown when loaded', () => {
    render(<Harness />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('MobileApp integration', () => {
  const session: Session = { username: 'omar', displayName: 'Omar Rajab', role: 'member' };
  let appWrites: Ahj[][] = [];
  function App() {
    const [ahjs, setAhjs] = useState(STORE());
    const [bd, setBd] = useState<BoardState>(emptyBoard());
    const [records, setRecords] = useState<PostRecord[]>([]);
    const [settings, setSettings] = useState<Settings>(defaultSettings());
    return (
      <MobileApp
        session={session}
        onLogout={() => {}}
        board={bd}
        setBoard={setBd}
        records={records}
        setRecords={setRecords}
        drafts={[]}
        settings={settings}
        setSettings={(u) => setSettings(typeof u === 'function' ? u(settings) : u)}
        ahjs={ahjs}
        setAhjs={(n) => {
          appWrites.push(n);
          setAhjs(n);
        }}
        extraWork={{ entries: [] }}
        setExtraWork={() => {}}
        roster={['Omar Rajab']}
        markPostedById={() => {}}
        duplicateDraft={() => {}}
        deleteRecord={() => {}}
        sync="synced"
        cacheOk
        toast={(text, action) => toasts.push({ text, action })}
      />
    );
  }

  it('the tab is "Reqs", has the switch, and the setter stitches the kinds', () => {
    appWrites = [];
    render(<App />);
    expect(screen.queryByRole('button', { name: 'AHJ' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reqs' }));
    for (const n of ['AHJ', 'Utility', 'Funding', 'SOW Notes']) expect(screen.getByRole('button', { name: n })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Utility' }));
    fireEvent.click(screen.getByText('CenterPoint'));
    fireEvent.change(screen.getByPlaceholderText(/Post a new requirement/), { target: { value: 'From the app' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post' }));
    const w = appWrites.at(-1)!;
    expect(w).toHaveLength(4);
    expect(byId(w, 'u1').posts.at(-1)!.text).toBe('From the app');
    const before = STORE();
    for (const id of ['a1', 'f1']) expect(byId(w, id)).toEqual(byId(before, id));
    expect(byId(w, 'legacy').posts).toEqual(byId(before, 'legacy').posts);
  });

  it('remembers the kind across leaving and returning to the tab', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Reqs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Funding' }));
    fireEvent.click(screen.getByRole('button', { name: 'Board' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reqs' }));
    expect(screen.getByRole('heading', { name: 'Solrite / Funding Requirements' })).toBeTruthy();
  });
});
