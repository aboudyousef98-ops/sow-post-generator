// @vitest-environment jsdom
// iPhone shell — tab bar, board bottom-sheet edits, hours log flow, drafts
// review gating, admin roster sheet. Mobile components reuse the tested libs;
// these tests pin the glue.

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardState } from '../board/types';
import type { ExtraWorkState } from '../extrawork/types';
import type { Ahj, PostRecord, Session, Settings } from '../types';
import { extraWorkRoster } from '../lib/auth';
import { emptyBoard, newProject } from '../lib/board';
import { defaultSettings } from '../lib/storage';
import { makeRecord } from '../lib/__fixtures__/makeRecord';
import type { SyncIndicator } from '../lib/syncIndicator';
import MobileApp from './MobileApp';

const session: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const memberSession: Session = { username: 'omar', displayName: 'Omar Rajab', role: 'member' };

const toasts: { text: string; action?: { label: string; fn: () => void } }[] = [];
let lastBoard: BoardState | undefined;
let lastExtra: ExtraWorkState | undefined;
let lastSettings: Settings | undefined;

function Harness({
  who = session,
  board: initialBoard,
  drafts = [],
  roster,
  sync = 'synced',
  onLogout = () => {},
  rotationSignal,
}: {
  roster?: string[];
  sync?: SyncIndicator;
  onLogout?: () => void;
  rotationSignal?: number;
  who?: Session;
  board?: BoardState;
  drafts?: PostRecord[];
}) {
  const [board, setBoard] = useState<BoardState>(initialBoard ?? emptyBoard());
  const [records, setRecords] = useState<PostRecord[]>(drafts);
  const [settings, setSettings] = useState<Settings>(defaultSettings());
  const [ahjs, setAhjs] = useState<Ahj[]>([]);
  const [extra, setExtra] = useState<ExtraWorkState>({ entries: [] });
  return (
    <MobileApp
      session={who}
      onLogout={onLogout}
      openRotationSignal={rotationSignal}
      roster={roster ?? extraWorkRoster(who.displayName, settings.authors)}
      board={board}
      setBoard={(b) => {
        lastBoard = b;
        setBoard(b);
      }}
      records={records}
      setRecords={setRecords}
      drafts={records.filter((r) => r.status === 'draft' && !r.deletedAt)}
      settings={settings}
      setSettings={(update) => {
        const s = typeof update === 'function' ? update(lastSettings ?? settings) : update;
        lastSettings = s;
        setSettings(s);
      }}
      ahjs={ahjs}
      setAhjs={setAhjs}
      extraWork={extra}
      setExtraWork={(s) => {
        lastExtra = s;
        setExtra(s);
      }}
      markPostedById={() => {}}
      duplicateDraft={() => {}}
      deleteRecord={() => {}}
      sync={sync}
      cacheOk
      toast={(text, action) => toasts.push({ text, action })}
    />
  );
}

describe('MobileApp shell', () => {
  beforeEach(() => {
    toasts.length = 0;
    lastBoard = undefined;
    lastExtra = undefined;
    lastSettings = undefined;
    localStorage.clear();
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async () => {}) } });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the tab bar; Admin only for admins', () => {
    render(<Harness />);
    expect(screen.getByRole('button', { name: /Hours/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Admin/ })).toBeTruthy();
    cleanup();
    render(<Harness who={memberSession} />);
    expect(screen.queryByRole('button', { name: /Admin/ })).toBeNull();
  });

  // Extra Work (Hours on a phone) is SOW-team only (Aboud 2026-12-07/08 —
  // lib/teamPerms.canSeeExtraWork): svt/designer/lead don't see it, even as
  // admin. See src/lib/teamPerms.test.ts for the pure matrix and
  // src/App.extrawork.test.tsx for the desktop counterpart.
  it('hides the Hours tab for an svt team member', () => {
    const svtMember: Session = { username: 'svtuser', displayName: 'Svt Person', role: 'member', team: 'svt' };
    render(<Harness who={svtMember} />);
    expect(screen.queryByRole('button', { name: /Hours/ })).toBeNull();
  });

  it('hides the Hours tab for a designer team member', () => {
    const designer: Session = { username: 'designer1', displayName: 'Designer Person', role: 'member', team: 'designer' };
    render(<Harness who={designer} />);
    expect(screen.queryByRole('button', { name: /Hours/ })).toBeNull();
  });

  it('hides the Hours tab for an svt admin — team wins over role', () => {
    const svtAdmin: Session = { username: 'svtadmin', displayName: 'Svt Admin', role: 'admin', team: 'svt' };
    render(<Harness who={svtAdmin} />);
    expect(screen.queryByRole('button', { name: /Hours/ })).toBeNull();
    // Admin tab still shows — only Hours is team-gated.
    expect(screen.getByRole('button', { name: /Admin/ })).toBeTruthy();
  });

  it('keeps showing Hours for a session with no team key (the no-migration default)', () => {
    render(<Harness who={memberSession} />);
    expect(screen.getByRole('button', { name: /Hours/ })).toBeTruthy();
  });

  it('board: tapping the status cell opens a sheet; picking a label patches + logs activity', () => {
    const board = emptyBoard();
    const p = { ...newProject('Patrick Lingwall', 'Aboud Yousef', board.labels, '2026-10-01T00:00:00.000Z'), id: 'p1' };
    render(<Harness board={{ ...board, projects: [p] }} />);
    // The status cell shows the default label name; tap it.
    const row = screen.getByText('Patrick Lingwall').closest('tr')!;
    fireEvent.click(within(row).getAllByRole('cell')[2]);
    const sheet = screen.getByRole('dialog', { name: 'Status' });
    const working = within(sheet).getByRole('button', { name: 'Working on it' });
    fireEvent.click(working);
    const updated = lastBoard!.projects.find((x) => x.id === 'p1')!;
    expect(updated.statusId).toBe(lastBoard!.labels.find((l) => l.name === 'Working on it')!.id);
    expect(lastBoard!.activity.length).toBe(1);
  });

  // The gate reads the same label flag the desktop board reads, so a status
  // the team marks "needs a note" cannot be slipped from a phone either
  // (Aboud 2026-11-05 — "Pending Update" is gated by name).
  it('board: a gated status is blocked on mobile until an update is written', () => {
    const board = emptyBoard();
    board.labels = [
      ...board.labels,
      {
        id: 's-pu',
        columnKey: 'status',
        name: 'Pending Update',
        color: '#FDAB3D',
        sortOrder: 160,
        isDefault: false,
        isDone: false,
        isSystem: false,
        archived: false,
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
    ];
    const p = { ...newProject('Patrick Lingwall', 'Aboud Yousef', board.labels, '2026-10-01T00:00:00.000Z'), id: 'p1' };
    render(<Harness board={{ ...board, projects: [p] }} />);

    const row = screen.getByText('Patrick Lingwall').closest('tr')!;
    fireEvent.click(within(row).getAllByRole('cell')[2]);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Status' })).getByRole('button', { name: 'Pending Update' }));

    // Nothing written yet — the patch is held by the gate.
    expect(lastBoard).toBeUndefined();
    const reason = screen.getByLabelText('Reason');
    fireEvent.change(reason, { target: { value: 'waiting on the AHJ to confirm' } });
    fireEvent.click(screen.getByRole('button', { name: /Set status and post/ }));

    expect(lastBoard!.projects.find((x) => x.id === 'p1')!.statusId).toBe('s-pu');
    expect(lastBoard!.updates).toHaveLength(1);
    expect(lastBoard!.updates[0].kind).toBe('status');
    expect(lastBoard!.updates[0].text).toBe('waiting on the AHJ to confirm');
  });

  // The reason prompt on a phone (Aboud 2026-12-09): same rules as the desktop
  // modal — a real reason is required, "waiting on" is optional, dismissing
  // changes nothing, and confirming is one write.
  it('board: the mobile reason sheet requires a real reason, takes an optional "waiting on", and writes it all at once', () => {
    const board = emptyBoard();
    board.labels = [
      ...board.labels,
      {
        id: 's-pp',
        columnKey: 'status',
        name: 'Pending Permit',
        color: '#FDAB3D',
        sortOrder: 160,
        isDefault: false,
        isDone: false,
        isSystem: false,
        archived: false,
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
    ];
    const p = { ...newProject('Patrick Lingwall', 'Aboud Yousef', board.labels, '2026-10-01T00:00:00.000Z'), id: 'p1' };
    render(<Harness board={{ ...board, projects: [p] }} />);
    const openGate = () => {
      const row = screen.getByText('Patrick Lingwall').closest('tr')!;
      fireEvent.click(within(row).getAllByRole('cell')[2]);
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Status' })).getByRole('button', { name: 'Pending Permit' }));
    };

    // Dismissing the sheet abandons the change.
    openGate();
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'waiting on the city' } });
    fireEvent.click(document.querySelector('.m-scrim')!);
    expect(screen.queryByLabelText('Reason')).toBeNull();
    expect(lastBoard).toBeUndefined();

    // Reopened clean; weak answers keep the button disabled.
    openGate();
    const reason = screen.getByLabelText('Reason') as HTMLTextAreaElement;
    expect(reason.value).toBe('');
    const go = screen.getByRole('button', { name: /Set status and post/ }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    for (const weak of ['....', 'ok', '?! ?!']) {
      fireEvent.change(reason, { target: { value: weak } });
      expect(go.disabled, weak).toBe(true);
    }
    expect(screen.getByText(/needs at least 5 letters or numbers/)).toBeTruthy();

    fireEvent.change(reason, { target: { value: 'waiting on the city to issue it' } });
    fireEvent.change(screen.getByLabelText('Waiting on'), { target: { value: ' the city ' } });
    fireEvent.click(go);

    const row = lastBoard!.projects.find((x) => x.id === 'p1')!;
    expect(row).toMatchObject({ statusId: 's-pp', waitingOn: 'the city' });
    expect(row.waitingSince).toBeTruthy();
    expect(lastBoard!.updates).toMatchObject([{ projectId: 'p1', text: 'waiting on the city to issue it', kind: 'status' }]);
  });

  it('board: add project creates an unassigned row with a create activity', () => {
    render(<Harness />);
    const input = screen.getByPlaceholderText('Add project');
    fireEvent.change(input, { target: { value: 'New Customer' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(lastBoard!.projects).toHaveLength(1);
    // Adding a project is not claiming it (Aboud 2026-11-26).
    expect(lastBoard!.projects[0].coordinator).toBe('');
    expect(lastBoard!.projects[0].createdBy).toBe('Aboud Yousef');
    expect(lastBoard!.activity[0].action).toBe('create');
  });

  it('hours: full-screen log flow — quick pick, description gating, submit', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /^Hours/ }));
    fireEvent.click(screen.getByRole('button', { name: '+ Log hours' }));
    // Submit disabled until a description exists.
    const submit = screen.getByRole('button', { name: 'Add a description to log' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '4h' }));
    fireEvent.change(screen.getByLabelText('What you worked on'), { target: { value: 'BOS tool' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log 4 hours' }));
    expect(lastExtra!.entries).toHaveLength(1);
    expect(lastExtra!.entries[0].hours).toBe(4);
    expect(lastExtra!.entries[0].username).toBe('aboudyousef');
  });

  // Regression (review, 2026-10-08): an admin who drilled into a teammate's
  // log and tapped "+ Log hours" had the entry recorded on their OWN log —
  // the submit hardcoded the signed-in user instead of the selected person.
  it('hours: an admin logging from a teammate’s log records it for that teammate', () => {
    localStorage.setItem(
      'sowpost.users',
      JSON.stringify([
        { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin', salt: 's', passHash: 'h', createdAt: '2026-10-02T00:00:00.000Z', updatedAt: '2026-10-02T00:00:00.000Z', schemaVersion: 1 },
        { username: 'orajab', displayName: 'Omar Rajab', role: 'member', salt: 's', passHash: 'h', createdAt: '2026-10-02T00:00:00.000Z', updatedAt: '2026-10-02T00:00:00.000Z', schemaVersion: 1 },
      ]),
    );
    render(<Harness />); // signed in as Aboud Yousef, admin
    fireEvent.click(screen.getByRole('button', { name: /^Hours/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Team' }));
    fireEvent.click(screen.getByText('Omar Rajab')); // drill into his log
    fireEvent.click(screen.getByRole('button', { name: '+ Log hours' }));
    fireEvent.click(screen.getByRole('button', { name: '4h' }));
    fireEvent.change(screen.getByLabelText('What you worked on'), { target: { value: 'Night cutover' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log 4 hours' }));

    expect(lastExtra!.entries).toHaveLength(1);
    expect(lastExtra!.entries[0].person).toBe('Omar Rajab');
    expect(lastExtra!.entries[0].username).toBe('orajab');
  });

  // Regression (2026-10-08): Anas opened Hours and saw nothing. The roster came
  // from Settings.authors — device-local, shipped with only 3 names — so the
  // two people added later were absent from their own screen. It now comes
  // from the synced users blob.
  it('hours: a member missing from Settings.authors still appears on their own Team list', () => {
    const anas: Session = { username: 'ayaghmour', displayName: 'Anas Yaghmour', role: 'member' };
    expect(defaultSettings().authors).not.toContain('Anas Yaghmour'); // the trap that caused it
    localStorage.setItem(
      'sowpost.users',
      JSON.stringify([
        {
          username: 'ayaghmour',
          displayName: 'Anas Yaghmour',
          role: 'member',
          salt: 's',
          passHash: 'h',
          createdAt: '2026-10-02T00:00:00.000Z',
          updatedAt: '2026-10-02T00:00:00.000Z',
          schemaVersion: 1,
        },
      ]),
    );
    render(<Harness who={anas} />);
    fireEvent.click(screen.getByRole('button', { name: /^Hours/ }));
    // Members lost the Team segment on 2026-12-06 (they were reading the whole
    // team's hours through it) — their own log must still work roster or not.
    expect(screen.queryByRole('button', { name: 'Team' })).toBeNull();
    expect(screen.getByText('My hours')).toBeTruthy();
  });

  it('drafts: review blocks Copy for Slack while fields are missing', async () => {
    const draft = makeRecord({
      id: 'd1',
      status: 'draft',
      sf: { ...makeRecord().sf, jurisdiction: '' },
    });
    render(<Harness drafts={[draft]} />);
    fireEvent.click(screen.getByRole('button', { name: /Drafts/ }));
    fireEvent.click(screen.getByText(/Missing jurisdiction/i));
    fireEvent.click(screen.getByRole('button', { name: 'Copy for Slack' }));
    expect(toasts.some((t) => /Fill in: Jurisdiction/.test(t.text))).toBe(true);
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  });

  it('admin: roster sheet adds a name into settings', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /Admin/ }));
    fireEvent.click(screen.getByText('Authors (Posting as)'));
    const sheet = screen.getByRole('dialog', { name: 'Authors (Posting as)' });
    fireEvent.change(within(sheet).getByPlaceholderText('Add a name'), { target: { value: 'Anas Yaghmour' } });
    fireEvent.keyDown(within(sheet).getByPlaceholderText('Add a name'), { key: 'Enter' });
    expect(lastSettings!.authors).toContain('Anas Yaghmour');
  });

  // Review fix 2026-12-18 (same as the web SettingsTab): Undo restores the
  // removed name into the settings as they are NOW, not the whole copy from
  // the moment of the remove.
  it('admin: Undo after removing a name keeps what changed since (a poll, another edit)', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /Admin/ }));
    fireEvent.click(screen.getByText('Authors (Posting as)'));
    const sheet = screen.getByRole('dialog', { name: 'Authors (Posting as)' });
    const chip = within(sheet).getByText('Omar Rajab').closest('.m-roster-chip') as HTMLElement;
    fireEvent.click(within(chip).getByRole('button', { name: 'Remove' }));
    expect(lastSettings!.authors).not.toContain('Omar Rajab');
    // Meanwhile the team copy brought a new HOU lead.
    lastSettings = { ...lastSettings!, regionLead: { ...lastSettings!.regionLead, HOU: 'Khaled Mattar' } };
    toasts.find((t) => t.action?.label === 'Undo')!.action!.fn();
    expect(lastSettings!.authors).toContain('Omar Rajab');
    expect(lastSettings!.regionLead.HOU).toBe('Khaled Mattar');
  });
});

// ---- the SVT/Pre-Design collab on a phone (Aboud 2026-12-07/08) ------------
//
// Since Phase 2.4 (2026-12-18) the phone edits the pre-design analysis
// (sub-status, flag reasons, the pairing) in the detail sheet of a Pre-Design
// row, under the web's rules — see MobileBoard.svt.test.tsx. Everything else
// stays read-only for an SVT session: the phone must not be the one surface
// where a guest team can move a SOW row.

describe('MobileBoard — the SVT pairing', () => {
  const SARA: Session = { username: 'snajjar', displayName: 'Sara Al Najjar', role: 'member', team: 'svt' };
  const OMAR = 'Omar Rajab';

  /** A board with one pre-design row, paired, and one ordinary active row. */
  function predesignBoard(): BoardState {
    const base = emptyBoard();
    const pre = base.labels.find((l) => l.name === 'Pre-Design')!;
    const paired = {
      ...newProject('Paired Customer', OMAR, base.labels, '2026-12-01T00:00:00.000Z'),
      id: 'pd1',
      coordinator: OMAR,
      statusId: pre.id,
      svtPartner: 'Sara Al Najjar',
      preDesignStatusId: base.labels.find((l) => l.columnKey === 'predesign')!.id,
    };
    const active = {
      ...newProject('Active Customer', OMAR, base.labels, '2026-12-01T00:00:00.000Z'),
      id: 'a1',
      coordinator: OMAR,
    };
    return { ...base, projects: [paired, active] };
  }

  beforeEach(() => {
    toasts.length = 0;
    lastBoard = undefined;
    localStorage.clear();
  });
  afterEach(cleanup);

  const openPredesign = () => fireEvent.click(screen.getByRole('button', { name: /Pre-Design/ }));

  it('a pre-design card shows BOTH owners — coordinator + SVT partner', () => {
    render(<Harness board={predesignBoard()} />);
    openPredesign();

    // One line, "coordinator + partner": the + is what says these two are a
    // pair. Before this the card showed only the coordinator, so the SVT
    // member could not find their own work on their own phone.
    expect(screen.getByText(`${OMAR} + Sara Al Najjar`)).toBeTruthy();
  });

  it('an unpaired pre-design card still reads cleanly — no trailing "+"', () => {
    const b = predesignBoard();
    b.projects[0] = { ...b.projects[0], svtPartner: '' };
    render(<Harness board={b} />);
    openPredesign();

    // Scoped to the Pre-Design card: Omar coordinates the active row too.
    const card = document.querySelector('.m-predesign') as HTMLElement;
    expect(within(card).getByText(OMAR)).toBeTruthy();
    expect(within(card).queryByText(new RegExp(`${OMAR} \\+`))).toBeNull();
  });

  it('an svt session cannot change a status from a phone, and is told why', () => {
    render(<Harness who={SARA} board={predesignBoard()} />);
    const row = screen.getByText('Active Customer').closest('tr')!;
    fireEvent.click(within(row).getAllByRole('cell')[2]);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Status' })).getByRole('button', { name: 'Working on it' }));

    expect(lastBoard).toBeUndefined();
    // The web's refusal wording since Phase 2.4 (BoardTab.refuseIfTeamBlocked).
    expect(toasts.some((t) => /SVT edits the Pre-Design analysis on projects you are paired on/.test(t.text))).toBe(true);
  });

  it('the pre-design card has no inline editing — the name opens the read-only-where-forbidden details', () => {
    // Phone parity 1.3 (2026-12-18): the name now opens the detail sheet so
    // Reviewer / install date / team columns are readable on Pre-Design rows.
    // Still no inline cell editing on the card (the analysis is edited in the
    // details sheet, Phase 2.4; a paired row offers no Pick up).
    render(<Harness who={SARA} board={predesignBoard()} />);
    openPredesign();
    const card = document.querySelector('.m-predesign') as HTMLElement;

    expect(within(card).getByText('Paired Customer')).toBeTruthy();
    // Two buttons: the collapse toggle and the name (details).
    expect(within(card).getAllByRole('button')).toHaveLength(2);
    fireEvent.click(within(card).getByRole('button', { name: 'Paired Customer' }));
    expect(screen.getByRole('dialog', { name: 'Project details' })).toBeTruthy();
  });

  it('refuses a coordinator change from a phone for an svt session', () => {
    render(<Harness who={SARA} board={predesignBoard()} />);
    const row = screen.getByText('Active Customer').closest('tr')!;
    fireEvent.click(within(row).getAllByRole('cell')[1]); // coordinator
    fireEvent.click(screen.getByRole('button', { name: 'Assign to me' }));

    expect(lastBoard).toBeUndefined();
    expect(toasts.some((t) => /View only/.test(t.text))).toBe(true);
  });

  it('hides + New and the add row for an svt session', () => {
    render(<Harness who={SARA} board={predesignBoard()} />);
    expect(screen.queryByRole('button', { name: '+ New' })).toBeNull();
    expect(screen.queryByPlaceholderText('Add project')).toBeNull();
  });

  it('hides Archive and Delete permanently in the row sheet for an svt session', () => {
    render(<Harness who={SARA} board={predesignBoard()} />);
    fireEvent.click(screen.getByText('Active Customer'));
    const sheet = screen.getByRole('dialog', { name: 'Active Customer' });

    expect(within(sheet).queryByText('Archive')).toBeNull();
    expect(within(sheet).queryByText('Delete permanently')).toBeNull();
    // The read items stay — scoping, not a gutted sheet.
    expect(within(sheet).getByText('Copy name')).toBeTruthy();
  });

  it('a session with NO team keeps every mobile write, exactly as before', () => {
    render(<Harness board={predesignBoard()} />);
    expect(screen.getByRole('button', { name: '+ New' })).toBeTruthy();
    expect(screen.getByPlaceholderText('Add project')).toBeTruthy();

    fireEvent.click(screen.getByText('Active Customer'));
    const sheet = screen.getByRole('dialog', { name: 'Active Customer' });
    expect(within(sheet).getByText('Archive')).toBeTruthy();
    expect(within(sheet).getByText('Delete permanently')).toBeTruthy();
  });

  // ---- Phase 0 (2026-12-18) ------------------------------------------------

  it('lists the account roster, not settings.authors, in the coordinator picker and filter', () => {
    const roster = ['Aboud Yousef', 'Omar Rajab', 'Hisham Refai', 'Anas Yaghmour', 'Yarob Alnabelsi'];
    const board = emptyBoard();
    board.projects = [{ ...newProject('Smith', '', board.labels, '2026-10-01T00:00:00.000Z'), id: 'p1' }];
    render(<Harness board={board} roster={roster} />);
    // settings.authors holds the three shipped defaults; the roster has five.
    fireEvent.click(screen.getByRole('button', { name: /Coordinator/ }));
    const filter = screen.getByRole('dialog', { name: 'Coordinator' });
    for (const n of roster) expect(within(filter).getByText(n)).toBeTruthy();
    fireEvent.click(within(filter).getByText('Everyone'));

    fireEvent.click(screen.getByText('Unassigned'));
    const picker = screen.getByRole('dialog', { name: 'SOW coordinator' });
    for (const n of roster) expect(within(picker).getByText(n)).toBeTruthy();
  });

  it('gives a member an account button; its sheet logs out', () => {
    const onLogout = vi.fn();
    render(<Harness who={memberSession} onLogout={onLogout} />);
    expect(screen.queryByRole('button', { name: /Admin/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Account/ }));
    const sheet = screen.getByRole('dialog');
    expect(within(sheet).getByText(/@omar · member/)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Log out' }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('shows "Not saved" on the Board for a member, with the detail in the sheet', () => {
    render(<Harness who={memberSession} sync="not-saved" />);
    expect(screen.getAllByText(/Not saved/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /^Account/ }));
    expect(within(screen.getByRole('dialog')).getByText(/NOT SAVED/)).toBeTruthy();
  });

  it('shows "No offline copy" for that state and nothing for a healthy one', () => {
    render(<Harness who={memberSession} sync="no-offline-copy" />);
    expect(screen.getAllByText(/No offline copy/).length).toBeGreaterThan(0);
    cleanup();
    render(<Harness who={memberSession} sync="synced" />);
    expect(screen.queryByText(/Not saved/)).toBeNull();
    expect(screen.queryByText(/No offline copy/)).toBeNull();
  });

  it('warns on a sub-page too (the strip above every screen)', () => {
    render(<Harness who={memberSession} sync="not-saved" />);
    fireEvent.click(screen.getByRole('button', { name: /Drafts/ }));
    expect(screen.getAllByText(/Not saved/).length).toBeGreaterThan(0);
  });

  it('the Open Rotation request switches to the Board and opens the sheet', () => {
    const board = emptyBoard();
    board.rotation = {
      order: ['Anas Yaghmour', 'Aboud Yousef'],
      startDate: '2026-12-07',
      hour: '10:00',
      updatedAt: '2026-12-09T08:00:00.000Z',
      updatedBy: 'Aboud Yousef',
    };
    const { rerender } = render(<Harness board={board} rotationSignal={0} />);
    fireEvent.click(screen.getByRole('button', { name: /Drafts/ }));
    expect(screen.queryByTestId('m-rot-strip')).toBeNull();
    rerender(<Harness board={board} rotationSignal={1} />);
    expect(screen.getByRole('dialog', { name: 'Channel rotation' })).toBeTruthy();
  });

  // Phone History (2026-12-18, parity 1.8).
  it('drafts: the Drafts | History switch shows posted records and opens a read-only review', () => {
    const posted = makeRecord({
      id: 'p1',
      status: 'posted',
      postedAt: '2026-12-10T10:00:00.000Z',
      finalText: 'FROZEN POST BODY',
      finalHtml: '<p>FROZEN POST BODY</p>',
    });
    posted.sf = { ...posted.sf, customerName: 'Posted Customer' };
    const draft = makeRecord({ id: 'd1', status: 'draft' });
    draft.sf = { ...draft.sf, customerName: 'Draft Customer' };
    render(<Harness drafts={[draft, posted]} />);
    fireEvent.click(screen.getByRole('button', { name: /Drafts/ }));
    expect(screen.getByText('Draft Customer')).toBeTruthy();
    expect(screen.queryByText('Posted Customer')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'History' }));
    expect(screen.getByText('Posted Customer')).toBeTruthy();
    expect(screen.queryByText('Draft Customer')).toBeNull();
    fireEvent.click(screen.getByText('Posted Customer'));
    expect(screen.getByText('FROZEN POST BODY')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy again' })).toBeTruthy();
  });

  it('a "lives in History" board toast gets an Open History action that switches the segment', () => {
    const board = emptyBoard();
    const p = { ...newProject('Done Customer', 'Aboud Yousef', board.labels, '2026-10-01T00:00:00.000Z'), id: 'p1' };
    board.projects = [p];
    const posted = makeRecord({
      id: 'p1',
      status: 'posted',
      projectId: p.id,
      postedAt: '2026-12-10T10:00:00.000Z',
      finalText: 'DONE BODY',
      finalHtml: '<p>DONE BODY</p>',
    });
    posted.sf = { ...posted.sf, customerName: 'Done Customer' };
    render(<Harness board={board} drafts={[posted]} />);
    fireEvent.click(screen.getByText(/^Posted .* ✓$/));
    const t = toasts.find((x) => /lives in History/.test(x.text));
    expect(t?.action?.label).toBe('Open History');
    act(() => t!.action!.fn());
    expect(screen.getByRole('tab', { name: 'History', selected: true })).toBeTruthy();
    expect(screen.getByText('Done Customer')).toBeTruthy();
  });
});
