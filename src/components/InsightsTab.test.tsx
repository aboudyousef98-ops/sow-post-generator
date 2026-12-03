// @vitest-environment jsdom
// Admin › Insights — the tab renders both views off the board it is handed,
// with no fetch and no snapshot. Timestamps are built from the REAL clock
// because the tab's "today" is the device's today by design; "yesterday" is
// exactly 24 h back, so the Today view has something to compare against.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { BoardProject, BoardState } from '../board/types';
import { emptyBoard, seedLabels } from '../lib/board';
import { todayIso, weekdayName } from '../lib/dates';
import InsightsTab from './InsightsTab';

const NOW_ISO = new Date().toISOString();
const YESTERDAY_ISO = new Date(Date.now() - 86_400_000).toISOString();
const LAST_MONTH_ISO = new Date(Date.now() - 30 * 86_400_000).toISOString();

function proj(over: Partial<BoardProject> & { id: string; name: string }): BoardProject {
  return {
    coordinator: '',
    statusId: null,
    phaseId: null,
    designedDate: null,
    rating: null,
    position: 0,
    createdAt: NOW_ISO,
    createdBy: 'Aboud Yousef',
    updatedAt: NOW_ISO,
    updatedBy: 'Aboud Yousef',
    schemaVersion: 1,
    ...over,
  };
}

function fixture(): BoardState {
  const hold = {
    ...seedLabels()[0],
    id: 'l-hold',
    name: 'Hold',
    isSystem: false,
    isDefault: false,
  };
  return {
    ...emptyBoard(),
    labels: [...seedLabels(), hold],
    projects: [
      proj({ id: 'p1', name: 'Robert Cook', statusId: 'status-working', coordinator: 'Omar Rajab' }),
      proj({
        id: 'p2',
        name: 'Caitlin Goodman',
        statusId: 'status-predesign',
        preDesignStatusId: 'predesign-working',
        coordinator: 'Omar Rajab',
        createdAt: LAST_MONTH_ISO,
      }),
      proj({ id: 'p3', name: 'Tina Smith', statusId: 'status-done', coordinator: 'Aboud Yousef' }),
      proj({ id: 'p4', name: 'Parked Project', statusId: 'l-hold', createdAt: LAST_MONTH_ISO }),
      // The bulk-import signature: bot-created, archived, never left "New project".
      proj({
        id: 'p5',
        name: 'Imported Row',
        statusId: 'status-new',
        createdAt: NOW_ISO,
        createdBy: 'SOW Bot - Aboud',
        archivedAt: NOW_ISO,
      }),
    ],
    activity: [
      {
        id: 'a1',
        projectId: 'p3',
        actor: 'Omar Rajab',
        action: 'update',
        at: NOW_ISO,
        changes: { statusId: { old: 'Working on it', new: 'Done' } },
      },
      {
        id: 'a2',
        projectId: 'p1',
        actor: 'Omar Rajab',
        action: 'update',
        at: YESTERDAY_ISO,
        changes: { statusId: { old: 'New project', new: 'Working on it' } },
      },
      { id: 'a3', projectId: 'p5', actor: 'SOW Bot - Aboud', action: 'create', at: NOW_ISO },
    ],
    updates: [
      {
        id: 'u1',
        projectId: 'p1',
        text: '*SOW Bot notes*\n• *Status*: Pending: with the CLR\n• *Blockers*: roof decking questionable',
        by: 'SOW Bot - Aboud',
        at: NOW_ISO,
        kind: 'note',
        updatedAt: NOW_ISO,
      },
      {
        id: 'u2',
        projectId: 'p4',
        text: '*SOW Bot notes*\n• *SF check*: matches the board',
        by: 'SOW Bot - Aboud',
        at: NOW_ISO,
        kind: 'note',
        updatedAt: NOW_ISO,
      },
    ],
  };
}

const ROSTER = ['Omar Rajab', 'Aboud Yousef'];

/** The big number inside the KPI tile whose label is `label`. Scoped to the
 *  tile's own label class — "Finished" is also a chart-legend word. */
function tileValue(label: string): string {
  const el = screen.getByText(label, { selector: '.ins-lbl' }).parentElement!.querySelector('.ins-val');
  return el?.textContent ?? '';
}

describe('InsightsTab', () => {
  afterEach(cleanup);

  it('opens on Today and computes the KPIs from the board it was handed', () => {
    render(<InsightsTab board={fixture()} roster={ROSTER} />);

    const today = todayIso();
    expect(screen.getByRole('heading', { name: new RegExp(`Today — ${weekdayName(today)}`) })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Today' }).getAttribute('aria-pressed')).toBe('true');

    // One →Done move today, none yesterday.
    expect(tileValue('Finished today')).toBe('1');
    // Three rows created today, one of them the bulk-import artifact.
    expect(tileValue('Received today')).toBe('2');
    expect(tileValue('Status moves')).toBe('1');
    expect(tileValue('Bot notes')).toBe('2');
    // Omar acted today; Aboud did not. Both are on the roster.
    expect(tileValue('Active members')).toBe('1 of 2');

    // Team today: Omar first with his moves, Aboud listed at zero, bot apart.
    expect(screen.getByText('no activity yet today')).toBeTruthy();
    expect(screen.getByText(/1 moves · 1 → Done/)).toBeTruthy();
    expect(screen.getByText(/1 creates · 0 updates · 0 edits/)).toBeTruthy();

    // Needs attention: open rows only, parked Hold excluded.
    expect(screen.getByText('Robert Cook')).toBeTruthy();
    expect(screen.getByText('Caitlin Goodman')).toBeTruthy();
    expect(screen.queryByText('Parked Project')).toBeNull();
    expect(screen.queryByText('Tina Smith')).toBeNull(); // done is not stuck

    // Board pulse donut — the active board, archived row excluded.
    expect(screen.getByRole('img', { name: /active donut chart/ })).toBeTruthy();
  });

  it('switches to Analytics, where the stage trend is replaced by its note', () => {
    render(<InsightsTab board={fixture()} roster={ROSTER} />);
    fireEvent.click(screen.getByRole('button', { name: 'Analytics' }));

    expect(tileValue('Active projects')).toBe('4'); // 5 rows, 1 archived
    expect(tileValue('In pipeline')).toBe('3'); // done is out
    expect(tileValue('Unassigned open')).toBe('1');
    expect(tileValue('Archived backlog')).toBe('1');
    expect(screen.getByText(/incl\. 1 bulk-imported rows never worked/)).toBeTruthy();

    // The one card that could NOT be ported says so where it used to be.
    expect(screen.getByText('Stage trend needs daily snapshot logging — Phase 2.')).toBeTruthy();

    // Flow band, from the activity log.
    expect(tileValue('Received')).toBe('4'); // 5 rows created, 1 of them imported
    expect(tileValue('Finished')).toBe('1');
    expect(tileValue('Finish rate')).toBe('25%');

    // Blockers: one roof signal, and the Hold note counted as NOT assessed.
    expect(screen.getByText(/Not assessed \(no Blockers bullet — Hold SF-check notes\)/)).toBeTruthy();
    expect(screen.getByRole('img', { name: /signals flagged donut chart/ })).toBeTruthy();

    // Pre-Design sub-status chips come from the predesign label column.
    expect(screen.getByText('Working on it', { selector: '.ins-chip' })).toBeTruthy();
  });

  it('a card can be read as a table instead of a chart', () => {
    render(<InsightsTab board={fixture()} roster={ROSTER} />);
    fireEvent.click(screen.getByRole('button', { name: 'Analytics' }));

    expect(screen.queryByRole('columnheader', { name: 'Stage' })).toBeNull();
    // The first "Table" button is the stage card's; the Team card already
    // offers "Chart", so count the toggles rather than matching one by name.
    const chartsBefore = screen.getAllByRole('button', { name: 'Chart' }).length;
    fireEvent.click(screen.getAllByRole('button', { name: 'Table' })[0]);
    expect(screen.getByRole('columnheader', { name: 'Stage' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Chart' }).length).toBe(chartsBefore + 1);
  });

  it('shows the skeleton, announced, while the first board pull is in flight', () => {
    render(<InsightsTab board={emptyBoard()} roster={ROSTER} loading />);
    expect(screen.getByRole('status').textContent).toBe('Loading insights…');
    expect(screen.queryByRole('button', { name: 'Analytics' })).toBeNull();
  });

  it('an empty board renders without throwing', () => {
    render(<InsightsTab board={emptyBoard()} roster={[]} />);
    expect(screen.getByRole('heading', { name: 'SOW Insights' })).toBeTruthy();
    expect(screen.getByText('Nothing needs attention 🎉')).toBeTruthy();
  });
});
