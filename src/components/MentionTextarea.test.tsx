// @vitest-environment jsdom
// @mentions in the browser (item 10): parsing, autocomplete, highlighting, chip.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import UpdatesPanel from '../board/UpdatesPanel';
import type { BoardActivity, BoardProject, BoardState, ProjectUpdate } from '../board/types';
import { botRequestStates, matchOptions, mentionQuery, mentionRoster, mentionsIn } from '../lib/mentions';
import { DEFAULT_BOTS, type Bot } from '../lib/bots';
import MobileBoard from '../mobile/MobileBoard';
import type { TeamUser } from '../types';
import MentionTextarea from './MentionTextarea';
import RichText from './RichText';

const user = (username: string, displayName: string, over: Partial<TeamUser> = {}) =>
  ({ username, displayName, role: 'member', ...over }) as TeamUser;
const USERS = [
  user('omar', 'Omar'),
  user('orajab', 'Omar Rajab'),
  user('sara', 'سارة علي'),
  user('sow_bot', 'SOW Bot - Aboud'),
  user('gone', 'Gone Person', { deletedAt: 'x' }),
];
const ROSTER = mentionRoster(USERS);
const names = (list: { username: string }[]) => list.map((o) => o.username).sort();

beforeEach(() => localStorage.setItem('sowpost.users', JSON.stringify(USERS)));
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('parsing', () => {
  it('the roster is live people plus every bot by handle (never the bot account); @bot is a hidden alias', () => {
    expect(names(ROSTER.filter((o) => !o.alias))).toEqual(['omar', 'orajab', 'sara', 'sowbot']);
    expect(ROSTER.filter((o) => o.alias).map((o) => [o.label, o.username])).toEqual([['bot', 'sowbot']]);
    expect(names(matchOptions(ROSTER, 'bo'))).toEqual([]); // the alias is never offered
    expect(matchOptions(ROSTER, 'sow').map((o) => [o.username, o.bot])).toEqual([['sowbot', true]]);
  });

  it('finds whole names, longest first, including Arabic; not emails or longer words', () => {
    expect(names(mentionsIn('@Omar Rajab and @سارة علي, ask @sowbot', ROSTER))).toEqual(['orajab', 'sara', 'sowbot']);
    expect(mentionsIn('mail a@bot.com about @Omarion', ROSTER)).toEqual([]);
  });

  it('a typed "@bot" is stored as @sowbot; "@bot @sowbot" is one request', () => {
    expect(mentionsIn('@bot look', ROSTER)).toEqual([{ username: 'sowbot', label: 'bot' }]);
    expect(mentionsIn('@bot and @sowbot', ROSTER)).toHaveLength(1);
  });

  it('on edit, old plain "@name" stays plain; only newly typed names are added; removed ones drop', () => {
    const old = { text: 'ping @Omar', mentions: [] };
    expect(mentionsIn('ping @Omar again', ROSTER, old)).toEqual([]);
    expect(names(mentionsIn('ping @Omar and @sowbot', ROSTER, old))).toEqual(['sowbot']);
    const had = { text: '@bot hi', mentions: [{ username: 'bot', label: 'bot' }] };
    expect(mentionsIn('hi', ROSTER, had)).toEqual([]);
    // A rename keeps the stored label as long as the text still says it.
    const renamed = { text: '@Omar K look', mentions: [{ username: 'omar', label: 'Omar K' }] };
    expect(mentionsIn('@Omar K look!', ROSTER, renamed)).toEqual(renamed.mentions);
  });

  it('detects the query at the caret and matches any word or the username', () => {
    expect(mentionQuery('hi @Ra', 6)).toEqual({ from: 3, query: 'Ra' });
    expect(mentionQuery('a@b', 3)).toBeNull();
    expect(names(matchOptions(ROSTER, 'ra'))).toEqual(['orajab']);
    expect(names(matchOptions(ROSTER, 'عل'))).toEqual(['sara']);
  });

  it('the chip reads waiting until the log holds an answer — per bot, legacy "bot" and untagged answers included', () => {
    const state = (u: ProjectUpdate, log: unknown[], bots?: Bot[]) => botRequestStates(u, log as BoardActivity[], bots).map((s) => [s.bot.handle, s.state]);
    const u = { id: 'u1', at: '2026-12-09', mentions: [{ username: 'bot', label: 'bot' }] } as ProjectUpdate;
    expect(state(u, [])).toEqual([['sowbot', 'waiting']]);
    expect(state(u, [{ action: 'bot-answered', updateId: 'u1', at: 'x' }])).toEqual([['sowbot', 'answered']]);
    expect(state({ ...u, mentions: [] }, [])).toEqual([]);
    const two = [...DEFAULT_BOTS, { handle: 'ragbot', name: 'Rag Bot', username: 'bot_ragbot' }];
    const both = { ...u, mentions: [{ username: 'sowbot', label: 'sowbot' }, { username: 'ragbot', label: 'ragbot' }] } as ProjectUpdate;
    expect(state(both, [{ action: 'bot-answered', updateId: 'u1', bot: 'ragbot', at: 'x' }], two)).toEqual([['sowbot', 'waiting'], ['ragbot', 'answered']]);
  });
});

function Box({ onKeyDown }: { onKeyDown?: () => void }) {
  const [value, setValue] = useState('');
  return <MentionTextarea aria-label="Note" value={value} onValue={setValue} onKeyDown={onKeyDown} />;
}
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value, selectionStart: value.length } });

describe('autocomplete', () => {
  it('opens on "@", moves with the arrows, picks with Enter, and keeps other keys for the caller', () => {
    const onKeyDown = vi.fn();
    render(<Box onKeyDown={onKeyDown} />);
    const box = screen.getByLabelText('Note') as HTMLTextAreaElement;
    type(box, 'hi @om');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['@Omar', '@Omar Rajab']);
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(box.value).toBe('hi @Omar Rajab ');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onKeyDown).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it('Escape closes the list only; a click picks; RTL names are isolated', () => {
    const onKeyDown = vi.fn();
    render(<Box onKeyDown={onKeyDown} />);
    const box = screen.getByLabelText('Note') as HTMLTextAreaElement;
    type(box, '@');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onKeyDown).not.toHaveBeenCalled();
    type(box, 'مرحبا @سا');
    const option = screen.getByRole('option');
    expect(option.querySelector('bdi')?.textContent).toBe('@سارة علي');
    fireEvent.mouseDown(option);
    expect(box.value).toBe('مرحبا @سارة علي ');
  });

  it('highlights stored mentions only', () => {
    const { container } = render(<RichText text="@Omar Rajab told @Omar" mentions={['Omar Rajab']} />);
    expect([...container.querySelectorAll('bdi.mention')].map((n) => n.textContent)).toEqual(['@Omar Rajab']);
    expect(container.textContent).toBe('@Omar Rajab told @Omar');
  });

  it('a bot mention (its handle or the old @bot) is drawn differently from a person', () => {
    const { container } = render(<RichText text="@Omar Rajab, @sowbot and @bot" mentions={['Omar Rajab', 'sowbot', 'bot']} />);
    expect([...container.querySelectorAll('bdi.mention-bot')].map((n) => n.textContent)).toEqual(['@sowbot', '@bot']);
    expect(container.querySelectorAll('bdi.mention:not(.mention-bot)')).toHaveLength(1);
  });

  it('the autocomplete badges a bot; people get no badge; the badge is logical-CSS only', () => {
    render(<Box />);
    const box = screen.getByLabelText('Note') as HTMLTextAreaElement;
    type(box, '@s');
    const options = screen.getAllByRole('option');
    expect(options.map((o) => o.querySelector('.mention-badge')?.textContent ?? null)).toEqual([null, 'bot']);
    expect(options[1].querySelector('bdi')?.textContent).toBe('@sowbot');
    const css = readFileSync(resolve(process.cwd(), 'src/theme.css'), 'utf8');
    const block = css.slice(css.indexOf('.mention-badge {'), css.indexOf('}', css.indexOf('.mention-badge {')));
    expect(block).not.toMatch(/\b(margin|padding)-(left|right)\b|(?<![-\w])(left|right):/);
  });
});

const PROJECT = { id: 'p1', name: 'Smith', coordinator: '', statusId: null, phaseId: null, rating: 0, position: 0, updatedAt: 'x' } as unknown as BoardProject;

describe('in the comment boxes', () => {
  it('desktop: posting stores the mention; the chip shows on an @bot comment', () => {
    const onPut = vi.fn();
    const asked = {
      id: 'u1', projectId: 'p1', by: 'Omar', text: '@bot permit?', kind: 'note', at: '2026-12-09T10:00:00.000Z',
      updatedAt: 'x', mentions: [{ username: 'bot', label: 'bot' }],
    } as ProjectUpdate;
    render(
      <UpdatesPanel
        project={PROJECT}
        updates={[asked]}
        activity={[{ id: 'a', projectId: 'p1', actor: 'SOW Bot - Aboud', action: 'bot-answered', updateId: 'u1', at: 'x' }]}
        requests={[]}
        installFeedback={null}
        me="Omar"
        isAdmin={false}
        onPut={onPut}
        onPutRequests={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Answered · see SOW Bot note' })).toBeTruthy();
    const box = screen.getByLabelText('New update');
    type(box, '@Raj'); // by surname

    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Post update' }));
    expect(onPut.mock.calls[0][0]).toMatchObject({ text: '@Omar Rajab', mentions: [{ username: 'orajab', label: 'Omar Rajab' }] });
    // Reply and edit boxes are the same component.
    fireEvent.click(screen.getByRole('button', { name: /Reply/ }));
    type(screen.getByLabelText('Reply'), '@sa');
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('mobile composer: autocomplete and a stored mention', () => {
    const setBoard = vi.fn();
    const board = { projects: [PROJECT], labels: [], activity: [], updates: [] } as unknown as BoardState;
    render(
      <MobileBoard
        board={board}
        setBoard={setBoard}
        records={[]}
        me="Omar"
        meUsername="omar"
        isAdmin
        authors={[]}
        toast={vi.fn()}
        onOpenDraft={vi.fn()}
        openRequest={{ id: 'p1', target: 'thread' }}
      />,
    );
    const box = screen.getByLabelText('New update');
    type(box, '@sow');
    const option = screen.getByRole('option');
    expect(option.querySelector('.mention-badge')?.textContent).toBe('bot'); // a bot is badged on the phone too
    fireEvent.mouseDown(option);
    fireEvent.click(screen.getByRole('button', { name: 'Post update' }));
    const saved = (setBoard.mock.calls.at(-1)![0] as BoardState).updates![0];
    expect(saved.mentions).toEqual([{ username: 'sowbot', label: 'sowbot' }]);
  });
});
