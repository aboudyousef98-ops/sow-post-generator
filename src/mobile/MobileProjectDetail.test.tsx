// @vitest-environment jsdom
// Phase 1 items 1.3 + 1.6 on the phone board (2026-12-18): the project detail
// sheet (Reviewer, Install date, team columns, Requested by, Source link), the
// Archived card with Restore, search by coordinator, and the remembered view.
// Rendered through MobileBoard, because what matters is that the sheet's
// writes go through the board's guard + lib/boardEdit path, not around it.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AutomationRule, BoardLabel, BoardState } from '../board/types';
import type { PostRecord, Team } from '../types';
import { ACTOR, newRule } from '../lib/automations';
import { emptyBoard, newProject } from '../lib/board';
import type { BoardField } from '../lib/boardFields';
import { MOBILE_PREFS_PREFIX, saveMobileBoardPrefs, defaultMobileBoardPrefs } from '../lib/mobilePrefs';
import MobileBoard from './MobileBoard';
import { safeHref } from './MobileProjectDetail';

const ME = 'Omar Rajab';
const T0 = '2026-12-01T10:00:00.000Z';

let toasts: string[] = [];
let lastBoard: BoardState | undefined;

function Harness({
  board: initial,
  isAdmin = true,
  username = 'omar',
  me = ME,
  team,
  records = [],
  loading,
}: {
  board: BoardState;
  isAdmin?: boolean;
  username?: string;
  me?: string;
  team?: Team;
  records?: PostRecord[];
  loading?: boolean;
}) {
  const [board, setBoard] = useState(initial);
  return (
    <MobileBoard
      board={board}
      setBoard={(b) => {
        lastBoard = b;
        setBoard(b);
      }}
      records={records}
      me={me}
      meUsername={username}
      isAdmin={isAdmin}
      team={team}
      authors={[ME, 'Aboud Yousef', 'Sara Al Najjar']}
      toast={(t) => toasts.push(t)}
      onOpenDraft={() => {}}
      loading={loading}
    />
  );
}

const status = (id: string, name: string): BoardLabel => ({
  id,
  columnKey: 'status',
  name,
  color: '#FDAB3D',
  sortOrder: 100,
  isDefault: false,
  isDone: false,
  isSystem: false,
  archived: false,
  updatedAt: T0,
});

const FIELDS: BoardField[] = [
  { id: 'f_permit', label: 'Permit no.', type: 'text', createdBy: 'x', createdAt: T0, updatedAt: T0 },
  { id: 'f_kw', label: 'System size', type: 'number', unit: 'kW', createdBy: 'x', createdAt: T0, updatedAt: T0 },
  {
    id: 'f_util',
    label: 'Utility',
    type: 'select',
    options: [
      { id: 'o_duke', label: 'Duke', tone: 'teal' },
      { id: 'o_fpl', label: 'FPL', tone: 'amber' },
    ],
    createdBy: 'x',
    createdAt: T0,
    updatedAt: T0,
  },
  {
    id: 'f_tags',
    label: 'Tags',
    type: 'multiSelect',
    options: [
      { id: 't_roof', label: 'Roof', tone: 'red' },
      { id: 't_trench', label: 'Trench', tone: 'navy' },
    ],
    createdBy: 'x',
    createdAt: T0,
    updatedAt: T0,
  },
  { id: 'f_hoa', label: 'HOA approved', type: 'checkbox', createdBy: 'x', createdAt: T0, updatedAt: T0 },
  { id: 'f_site', label: 'Site visit', type: 'date', createdBy: 'x', createdAt: T0, updatedAt: T0 },
  { id: 'f_lead', label: 'Field lead', type: 'people', createdBy: 'x', createdAt: T0, updatedAt: T0 },
  { id: 'f_notes', label: 'Long notes', type: 'longText', createdBy: 'x', createdAt: T0, updatedAt: T0 },
  { id: 'f_gone', label: 'Removed col', type: 'text', createdBy: 'x', createdAt: T0, updatedAt: T0, deletedAt: T0 },
];

function boardWith(rules: AutomationRule[] = []): BoardState {
  const base = emptyBoard();
  const labels = [...base.labels, status('s-installed', 'Installed'), status('s-review', 'Installation Review')];
  const p = {
    ...newProject('Patrick Lingwall', 'Aboud Yousef', labels, T0),
    id: 'p1',
    reviewer: 'Sara Al Najjar',
    requestedBy: 'CLR Jamie',
    sourceUrl: 'https://example.slack.com/archives/C1/p1',
    f_permit: 'BP-2291',
    f_kw: 8.2,
    f_util: 'o_duke',
    f_tags: ['t_roof'],
    f_hoa: true,
  };
  const q = { ...newProject('Martha Ruiz', ME, labels, T0), id: 'p2', coordinator: ME };
  return { ...base, labels, projects: [p, q], automations: rules, fields: FIELDS };
}

const record = (projectId: string, install: string) =>
  ({
    id: 'r1',
    status: 'draft',
    projectId,
    author: ME,
    sf: { installScheduledDate: install },
    updatedAt: T0,
  }) as unknown as PostRecord;

/** Tap the name cell → row menu → "Project details". */
function openDetail(name = 'Patrick Lingwall') {
  const row = screen.getByText(name).closest('tr')!;
  fireEvent.click(within(row).getAllByRole('cell')[0]);
  fireEvent.click(within(screen.getByRole('dialog', { name })).getByRole('button', { name: 'Project details' }));
  return screen.getByRole('dialog', { name: 'Project details' });
}

const rowFor = (sheet: HTMLElement, label: string) =>
  [...sheet.querySelectorAll('.m-detail-row')].find((r) => r.querySelector('.m-detail-label')?.textContent === label) as HTMLElement;

beforeEach(() => {
  toasts = [];
  lastBoard = undefined;
  localStorage.clear();
});
afterEach(cleanup);

describe('Phone project detail sheet (1.3)', () => {
  it('shows Reviewer, Install date, every live team column, Requested by and Source', () => {
    render(<Harness board={boardWith()} records={[record('p1', '2026-12-20')]} />);
    const sheet = openDetail();

    expect(within(rowFor(sheet, 'Reviewer')).getByText('Sara Al Najjar')).toBeTruthy();
    expect(rowFor(sheet, 'Install date').textContent).toMatch(/12\/20\/2026/);
    // Install date is read-only, as on the web: a div, not a button.
    expect(rowFor(sheet, 'Install date').tagName).toBe('DIV');
    expect(within(rowFor(sheet, 'Permit no.')).getByText('BP-2291')).toBeTruthy();
    expect(within(rowFor(sheet, 'System size')).getByText('8.2 kW')).toBeTruthy();
    expect(within(rowFor(sheet, 'Utility')).getByText('Duke')).toBeTruthy();
    expect(within(rowFor(sheet, 'Tags')).getByText('Roof')).toBeTruthy();
    expect(rowFor(sheet, 'HOA approved').textContent).toMatch(/Yes/);
    for (const l of ['Site visit', 'Field lead', 'Long notes']) expect(rowFor(sheet, l)).toBeTruthy();
    // A removed (tombstoned) column is not shown — the web's liveFields.
    expect(rowFor(sheet, 'Removed col')).toBeUndefined();
    expect(within(rowFor(sheet, 'Requested by')).getByText('CLR Jamie')).toBeTruthy();
    const link = within(sheet.querySelector('[data-testid="detail-source"]') as HTMLElement).getByRole('link');
    expect(link.getAttribute('href')).toBe('https://example.slack.com/archives/C1/p1');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('an unsafe (javascript:) source link is shown as text, never as a link', () => {
    const b = boardWith();
    b.projects[0] = { ...b.projects[0], sourceUrl: 'javascript:alert(1)' };
    render(<Harness board={b} />);
    const sheet = openDetail();
    const src = sheet.querySelector('[data-testid="detail-source"]') as HTMLElement;
    expect(within(src).queryByRole('link')).toBeNull();
    expect(within(src).getByText('javascript:alert(1)')).toBeTruthy();
    expect(safeHref('JAVASCRIPT:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,x')).toBeNull();
    expect(safeHref(' https://x.test/a ')).toBe('https://x.test/a');
  });

  it('editing the reviewer writes through the board and logs the change', () => {
    render(<Harness board={boardWith()} />);
    const sheet = openDetail();
    fireEvent.click(rowFor(sheet, 'Reviewer'));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Reviewer' })).getByRole('button', { name: /Aboud Yousef/ }));

    expect(lastBoard!.projects[0].reviewer).toBe('Aboud Yousef');
    expect(lastBoard!.activity[0]).toMatchObject({
      projectId: 'p1',
      actor: ME,
      action: 'update',
      changes: { reviewer: { old: 'Sara Al Najjar', new: 'Aboud Yousef' } },
    });
    // Back on the overview, showing the new value.
    expect(within(rowFor(screen.getByRole('dialog', { name: 'Project details' }), 'Reviewer')).getByText('Aboud Yousef')).toBeTruthy();
  });

  it('a reviewer no longer on the roster still shows in the picker', () => {
    const b = boardWith();
    b.projects[0] = { ...b.projects[0], reviewer: 'Former Person' };
    render(<Harness board={b} />);
    fireEvent.click(rowFor(openDetail(), 'Reviewer'));
    expect(within(screen.getByRole('dialog', { name: 'Reviewer' })).getByRole('button', { name: /Former Person/ })).toBeTruthy();
  });

  it('editing team columns writes the value and the web’s labelled activity entry', () => {
    render(<Harness board={boardWith()} />);
    let sheet = openDetail();
    fireEvent.click(rowFor(sheet, 'Utility'));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Utility' })).getByRole('option', { name: 'FPL' }));
    expect(lastBoard!.projects[0].f_util).toBe('o_fpl');
    expect(lastBoard!.activity[0]).toMatchObject({ action: 'update', changes: { Utility: { old: 'Duke', new: 'FPL' } } });

    sheet = screen.getByRole('dialog', { name: 'Project details' });
    fireEvent.click(rowFor(sheet, 'System size'));
    const kw = screen.getByRole('dialog', { name: 'System size' });
    // The raw number is edited, never "8.2 kW".
    expect((within(kw).getByLabelText('System size') as HTMLInputElement).value).toBe('8.2');
    fireEvent.change(within(kw).getByLabelText('System size'), { target: { value: 'abc' } });
    expect((within(kw).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(kw).getByLabelText('System size'), { target: { value: '9.6' } });
    fireEvent.click(within(kw).getByRole('button', { name: 'Save' }));
    expect(lastBoard!.projects[0].f_kw).toBe(9.6);

    sheet = screen.getByRole('dialog', { name: 'Project details' });
    fireEvent.click(rowFor(sheet, 'HOA approved'));
    expect(lastBoard!.projects[0].f_hoa).toBe(false);
    expect(lastBoard!.activity[0].changes).toEqual({ 'HOA approved': { old: 'Yes', new: 'No' } });
  });

  it('editing Requested by goes through the board, trimmed, logged', () => {
    render(<Harness board={boardWith()} />);
    fireEvent.click(rowFor(openDetail(), 'Requested by'));
    const s = screen.getByRole('dialog', { name: 'Requested by' });
    fireEvent.change(within(s).getByLabelText('Requested by'), { target: { value: '  CLR Dana  ' } });
    fireEvent.click(within(s).getByRole('button', { name: 'Save' }));
    expect(lastBoard!.projects[0].requestedBy).toBe('CLR Dana');
    expect(lastBoard!.activity[0].changes).toEqual({ requestedBy: { old: 'CLR Jamie', new: 'CLR Dana' } });
  });

  it('an automation rule fires from the detail sheet: status → Installation Review sets the reviewer and posts', () => {
    // No rule TRIGGER keys on reviewer / install date / team columns (lib/
    // automations: status-to, rating-at-least, project-created only), so the
    // rule path these fields take part in is a rule that WRITES the reviewer.
    // Reached from the detail sheet's Status row — the same funnel.
    const b = boardWith([
      { ...newRule('Aboud Yousef', T0), id: 'rv', trigger: { kind: 'status-to', statusId: 's-review' }, action: { kind: 'set-reviewer', person: ACTOR } },
      { ...newRule('Aboud Yousef', T0), id: 'po', trigger: { kind: 'status-to', statusId: 's-review' }, action: { kind: 'post-update', text: 'Ready for review' } },
    ]);
    render(<Harness board={b} />);
    fireEvent.click(rowFor(openDetail(), 'Status'));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Status' })).getByRole('button', { name: 'Installation Review' }));

    expect(lastBoard!.projects[0]).toMatchObject({ statusId: 's-review', reviewer: ME });
    expect(lastBoard!.updates).toMatchObject([{ projectId: 'p1', text: 'Ready for review' }]);
    expect(lastBoard!.activity.map((a) => a.action)).toEqual(['update', 'update-post']);
  });

  it('a user denied by a column permission sees the value, read-only, and is refused before any editor opens', () => {
    const b = boardWith();
    b.columnPerms = [
      { id: 'reviewer', columnKey: 'reviewer', editors: ['someone-else'], updatedAt: T0, updatedBy: 'x' },
      { id: 'f_util', columnKey: 'f_util', editors: ['someone-else'], updatedAt: T0, updatedBy: 'x' },
    ];
    render(<Harness board={b} isAdmin={false} />);
    const sheet = openDetail();
    expect(within(rowFor(sheet, 'Reviewer')).getByText('Sara Al Najjar')).toBeTruthy();
    expect(within(rowFor(sheet, 'Reviewer')).getByText('View only')).toBeTruthy();

    fireEvent.click(rowFor(sheet, 'Reviewer'));
    expect(screen.queryByRole('dialog', { name: 'Reviewer' })).toBeNull();
    expect(toasts.at(-1)).toMatch(/View only — the Reviewer column is restricted/);

    fireEvent.click(rowFor(screen.getByRole('dialog', { name: 'Project details' }), 'Utility'));
    expect(screen.queryByRole('dialog', { name: 'Utility' })).toBeNull();
    expect(toasts.at(-1)).toMatch(/View only — the Utility column is restricted/);
    expect(lastBoard).toBeUndefined();

    // A column they MAY edit still works.
    fireEvent.click(rowFor(screen.getByRole('dialog', { name: 'Project details' }), 'HOA approved'));
    expect(lastBoard!.projects[0].f_hoa).toBe(false);
  });

  it('a column hidden from this user (column permissions) is not shown', () => {
    const b = boardWith();
    b.columnPerms = [{ id: 'reviewer', columnKey: 'reviewer', hiddenFor: ['omar'], updatedAt: T0, updatedBy: 'x' }];
    render(<Harness board={b} isAdmin={false} />);
    expect(rowFor(openDetail(), 'Reviewer')).toBeUndefined();
  });

  it('an SVT session is read-only: every field refuses, nothing is written', () => {
    render(<Harness board={boardWith()} isAdmin={false} team="svt" username="sara" me="Sara Al Najjar" />);
    const sheet = openDetail();
    for (const label of ['Reviewer', 'Permit no.', 'HOA approved', 'Requested by']) {
      expect(within(rowFor(sheet, label)).getByText('View only')).toBeTruthy();
      fireEvent.click(rowFor(screen.getByRole('dialog', { name: 'Project details' }), label));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Edit source link' }));
    expect(lastBoard).toBeUndefined();
    expect(toasts.length).toBe(5);
    expect(toasts.every((t) => /SVT edits the Pre-Design analysis/.test(t))).toBe(true);
    expect(screen.getByRole('dialog', { name: 'Project details' })).toBeTruthy();
  });

  it('the Activity log row opens the activity sheet (Phase 1.5 entry point)', () => {
    render(<Harness board={boardWith()} />);
    fireEvent.click(rowFor(openDetail(), 'Activity log'));
    expect(screen.getByRole('dialog', { name: 'Activity' })).toBeTruthy();
  });

  it('while the board is loading, the sheet shows its skeleton with a status message', () => {
    render(<Harness board={boardWith()} loading />);
    openDetail();
    const s = screen.getByRole('dialog', { name: 'Project details' });
    expect(within(s).getByRole('status').textContent).toBe('Loading project details…');
    expect(s.querySelectorAll('.skel-bone').length).toBeGreaterThan(0);
  });
});

describe('Archived view + restore (1.6)', () => {
  const archivedBoard = () => {
    const b = boardWith([
      // Must NOT fire on restore (boardEdit's rules: [] convention).
      { ...newRule('Aboud Yousef', T0), id: 'x', trigger: { kind: 'status-to', statusId: 's-installed' }, action: { kind: 'post-update', text: 'nope' } },
    ]);
    b.projects[0] = { ...b.projects[0], archivedAt: T0 };
    return b;
  };
  const archivedCard = () => screen.getByRole('button', { name: /^▸\s*Archived/ }).closest('.m-card') as HTMLElement;

  it('lists archived rows in their own card, never in the live sections, and restores them', () => {
    render(<Harness board={archivedBoard()} />);
    const table = document.querySelector('.m-board-table') as HTMLElement;
    expect(within(table).queryByText('Patrick Lingwall')).toBeNull();
    expect(screen.getByText('1 active')).toBeTruthy();

    const toggle = screen.getByRole('button', { name: /^▸\s*Archived/ });
    expect(toggle.textContent).toMatch(/Archived\s*1/);
    // Collapsed by default.
    expect(within(archivedCard()).queryByText('Patrick Lingwall')).toBeNull();
    fireEvent.click(toggle);
    expect(within(archivedCard()).getByText('Patrick Lingwall')).toBeTruthy();

    fireEvent.click(within(archivedCard()).getByRole('button', { name: 'Restore Patrick Lingwall' }));
    expect(lastBoard!.projects[0].archivedAt).toBeUndefined();
    expect(lastBoard!.activity[0]).toMatchObject({ projectId: 'p1', actor: ME, action: 'restore' });
    expect(lastBoard!.activity).toHaveLength(1);
    expect(lastBoard!.updates).toEqual([]);
    expect(toasts.at(-1)).toBe('Restored — Patrick Lingwall.');
    expect(within(table).getByText('Patrick Lingwall')).toBeTruthy();
  });

  it('an archived row’s detail sheet is read-only, with Restore at the top', () => {
    render(<Harness board={archivedBoard()} />);
    fireEvent.click(screen.getByRole('button', { name: /^▸\s*Archived/ }));
    fireEvent.click(within(archivedCard()).getByRole('button', { name: 'Patrick Lingwall' }));
    const sheet = screen.getByRole('dialog', { name: 'Project details' });
    fireEvent.click(rowFor(sheet, 'Reviewer'));
    expect(screen.queryByRole('dialog', { name: 'Reviewer' })).toBeNull();
    expect(toasts.at(-1)).toBe('Archived — restore it to edit.');
    fireEvent.click(rowFor(sheet, 'Status'));
    expect(screen.queryByRole('dialog', { name: 'Status' })).toBeNull();
    expect(lastBoard).toBeUndefined();

    fireEvent.click(within(sheet).getByRole('button', { name: 'Restore' }));
    expect(lastBoard!.projects[0].archivedAt).toBeUndefined();
  });

  it('archiving from the row menu logs "archive", and Undo logs "restore"', () => {
    const undo: { fn?: () => void } = {};
    function H() {
      const [board, setBoard] = useState(boardWith());
      return (
        <MobileBoard
          board={board}
          setBoard={(b) => {
            lastBoard = b;
            setBoard(b);
          }}
          records={[]}
          me={ME}
          meUsername="omar"
          isAdmin
          authors={[ME]}
          toast={(t, a) => {
            toasts.push(t);
            if (a) undo.fn = a.fn;
          }}
          onOpenDraft={() => {}}
        />
      );
    }
    render(<H />);
    const row = screen.getByText('Patrick Lingwall').closest('tr')!;
    fireEvent.click(within(row).getAllByRole('cell')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    expect(lastBoard!.activity[0].action).toBe('archive');
    undo.fn!();
    expect(lastBoard!.projects[0].archivedAt).toBeUndefined();
    expect(lastBoard!.activity.map((a) => a.action)).toEqual(['restore', 'archive']);
  });

  it('an SVT session sees archived rows but is not offered Restore (the web hides it too)', () => {
    render(<Harness board={archivedBoard()} isAdmin={false} team="svt" username="sara" me="Sara Al Najjar" />);
    fireEvent.click(screen.getByRole('button', { name: /^▸\s*Archived/ }));
    expect(within(archivedCard()).getByText('Patrick Lingwall')).toBeTruthy();
    expect(within(archivedCard()).queryByRole('button', { name: /Restore/ })).toBeNull();
  });

  it('shows a skeleton in the Archived card while the board is loading', () => {
    render(<Harness board={archivedBoard()} loading />);
    fireEvent.click(screen.getByRole('button', { name: /^▸\s*Archived/ }));
    expect(within(archivedCard()).getByRole('status').textContent).toBe('Loading archived projects…');
    expect(within(archivedCard()).queryByText('Patrick Lingwall')).toBeNull();
  });
});

describe('Search by coordinator (1.6)', () => {
  it('matches the coordinator as well as the name, punctuation-folded — the web predicate', () => {
    const b = boardWith();
    b.projects[0] = { ...b.projects[0], coordinator: "Ya'rob Alnabelsi" };
    render(<Harness board={b} />);
    const table = document.querySelector('.m-board-table') as HTMLElement;
    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'yarob' } });
    expect(within(table).getByText('Patrick Lingwall')).toBeTruthy();
    expect(within(table).queryByText('Martha Ruiz')).toBeNull();
    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'martha' } });
    expect(within(table).getByText('Martha Ruiz')).toBeTruthy();
    expect(within(table).queryByText('Patrick Lingwall')).toBeNull();
  });
});

describe('Remembered filters (1.6)', () => {
  it('filters, open cards and widths survive a remount; search does not', () => {
    const first = render(<Harness board={boardWith()} />);
    fireEvent.click(screen.getByRole('button', { name: 'My projects' }));
    fireEvent.click(screen.getByRole('button', { name: /^▸\s*Completed projects/ }));
    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'martha' } });
    first.unmount();

    render(<Harness board={boardWith()} />);
    // Visibly active on return, with a way out.
    expect(screen.getByRole('button', { name: 'My projects' }).className).toMatch(/\bon\b/);
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeTruthy();
    expect((screen.getByLabelText('Search projects') as HTMLInputElement).value).toBe('');
    const table = document.querySelector('.m-board-table') as HTMLElement;
    expect(within(table).queryByText('Patrick Lingwall')).toBeNull();
    expect(within(table).getByText('Martha Ruiz')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(`${MOBILE_PREFS_PREFIX}omar`)!).open.done).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(within(table).getByText('Patrick Lingwall')).toBeTruthy();
  });

  it('is per person: another username on the same device starts clean', () => {
    saveMobileBoardPrefs('omar', { ...defaultMobileBoardPrefs(), mine: true });
    render(<Harness board={boardWith()} username="aboud" me="Aboud Yousef" />);
    expect(screen.getByRole('button', { name: 'My projects' }).className).not.toMatch(/\bon\b/);
  });

  it('a remembered status that no longer exists is dropped, not left as an invisible filter', () => {
    saveMobileBoardPrefs('omar', { ...defaultMobileBoardPrefs(), statusId: 'gone-label', coordinator: 'Nobody Anymore', widths: { name: 222 } });
    render(<Harness board={boardWith()} />);
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    const table = document.querySelector('.m-board-table') as HTMLElement;
    expect(within(table).getByText('Patrick Lingwall')).toBeTruthy();
    expect(within(table).getByText('Martha Ruiz')).toBeTruthy();
    // Widths are kept.
    expect((table.querySelector('th') as HTMLElement).style.width).toBe('222px');
  });

  it('corrupt storage does not break the board', () => {
    localStorage.setItem(`${MOBILE_PREFS_PREFIX}omar`, '{oops');
    render(<Harness board={boardWith()} />);
    expect(screen.getByText('2 active')).toBeTruthy();
  });
});

describe('Phone board — entry points and the full column guard (2026-12-18)', () => {
  it('an "activity" notification opens the Activity sheet, not the row menu', () => {
    render(
      <MobileBoard
        board={boardWith()}
        setBoard={() => {}}
        records={[]}
        me={ME}
        meUsername="omar"
        isAdmin
        authors={[ME]}
        toast={() => {}}
        onOpenDraft={() => {}}
        openRequest={{ id: 'p1', target: 'activity' }}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Activity' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Patrick Lingwall' })).toBeNull();
  });

  it('a restricted Designed date is refused on the phone too (the web’s full PATCH_COLUMN)', () => {
    const b = boardWith();
    b.columnPerms = [{ id: 'designedDate', columnKey: 'designedDate', editors: ['someone-else'], updatedAt: T0, updatedBy: 'x' }];
    render(<Harness board={b} isAdmin={false} />);
    const row = screen.getByText('Patrick Lingwall').closest('tr')!;
    fireEvent.click(within(row).getAllByRole('cell')[3]);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Designed date' })).getByRole('button', { name: 'Today' }));
    expect(lastBoard).toBeUndefined();
    expect(toasts.at(-1)).toMatch(/View only — the Designed date column/);
  });
});
