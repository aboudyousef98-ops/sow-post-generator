// @vitest-environment jsdom
// The Updates drawer's layout and disclosure behaviour (Aboud 2026-12-01).
//
// First test harness this panel has had — it was only ever reachable through
// BoardTab, which is why five layout defects shipped in it unnoticed. Mounts
// the real component directly, with a fixture shaped like the production data
// that exposed them: one long SOW Bot note that the bot EDITED in place, plus
// several human updates.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import UpdatesPanel from './UpdatesPanel';
import type { BoardProject, ProjectRequest, ProjectUpdate } from './types';

const POSTED = '2026-11-30T08:12:00.000Z';
const EDITED = '2026-12-01T09:30:00.000Z';
const SLACK_URL =
  'https://dynamicecohome.slack.com/archives/C09ABCDEFGH/p1764500000123456?thread_ts=1764499999.000100&cid=C09ABCDEFGH';

const project: BoardProject = {
  id: 'p1',
  name: 'Steven R Taylor',
  coordinator: 'Anas Yaghmour',
  statusId: 'status-wip',
  phaseId: null,
  designedDate: null,
  rating: null,
  position: 1,
  createdAt: POSTED,
  createdBy: 'SOW Bot - Aboud',
  updatedAt: EDITED,
  updatedBy: 'SOW Bot - Aboud',
  schemaVersion: 1,
};

// A real-shaped bot note: the header, then `*Label*: value` bullets, with a
// bare Slack permalink line as its supporting evidence.
const BOT_NOTE = [
  '*SOW Bot notes*',
  '• *Status*: Working on it',
  '• *Install date*: 2026-12-11',
  '• *Blockers*: None',
  '• *Production / shade*: Tree trim at 12% on the south face, panel count held at 24',
  '• *Survey / SVT*: Completed 2026-11-24, no exceptions',
  '• *Pre-Design Analysis*: Not posted yet',
  '• *Solrite verification*: Passed',
  '• *AHJ / utility*: Harris County / CenterPoint',
  '• *Latest Slack activity*: Designer confirmed the layout',
  SLACK_URL,
].join('\n');

const upd = (o: Partial<ProjectUpdate> & { id: string; text: string; by: string; at: string }): ProjectUpdate => ({
  projectId: 'p1',
  kind: 'note',
  updatedAt: o.at,
  ...o,
});

const updates: ProjectUpdate[] = [
  upd({ id: 'u-bot', text: BOT_NOTE, by: 'SOW Bot - Aboud', at: POSTED, editedAt: EDITED, editedBy: 'SOW Bot - Aboud' }),
  upd({ id: 'u-h1', text: 'Called the AHJ, waiting on the signed SOW.', by: 'Aboud Yousef', at: '2026-12-01T10:00:00.000Z' }),
  upd({ id: 'u-h2', text: `Designer thread is here: ${SLACK_URL}`, by: 'Omar Rajab', at: '2026-12-01T11:00:00.000Z' }),
  upd({ id: 'u-h3', text: 'Survey came back clean.', by: 'Mohammad Refai', at: '2026-12-01T12:00:00.000Z' }),
];

const req = (o: Partial<ProjectRequest> & { id: string; text: string }): ProjectRequest => ({
  projectId: 'p1',
  addedBy: 'Omar Rajab',
  addedAt: POSTED,
  updatedAt: POSTED,
  ...o,
});

function mount(over: { updates?: ProjectUpdate[]; requests?: ProjectRequest[] } = {}) {
  const onPut = vi.fn();
  const utils = render(
    <UpdatesPanel
      project={project}
      updates={over.updates ?? updates}
      requests={over.requests ?? []}
      installFeedback={null}
      me="Aboud Yousef"
      isAdmin
      onPut={onPut}
      onPutRequests={vi.fn()}
      onPatchProject={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  return { ...utils, onPut };
}

const panel = () => screen.getByTestId('updates-panel');
const scroller = () => panel().querySelector('.upd-panel-scroll') as HTMLElement;

afterEach(() => {
  // cleanup() first: unmounting is what releases the scroll lock, and a panel
  // left mounted would hold the reference count above zero for every test
  // after it.
  cleanup();
  // Belt and braces — the lock restores these itself on unmount.
  document.documentElement.style.overflow = '';
  document.documentElement.style.paddingInlineEnd = '';
});

// 1 + 4. One scroll container, composer in the footer.
describe('drawer layout', () => {
  it('has exactly ONE scroll container, and the thread is not it', () => {
    mount();
    expect(panel().querySelectorAll('.upd-panel-scroll')).toHaveLength(1);
    const thread = panel().querySelector('.upd-thread') as HTMLElement;
    expect(thread).toBeTruthy();
    // The inner scroller is gone: the thread no longer declares its own
    // overflow, so the body scrolls as a single unit.
    expect(thread.className).not.toContain('pane-body');
    expect(scroller().contains(thread)).toBe(true);
  });

  it('puts the composer in the footer, OUTSIDE the scroll container', () => {
    mount();
    const composer = panel().querySelector('.upd-composer') as HTMLElement;
    const foot = panel().querySelector('.upd-panel-foot') as HTMLElement;
    expect(composer).toBeTruthy();
    expect(foot).toBeTruthy();
    expect(foot.contains(composer)).toBe(true);
    // The whole point: scrolling the thread can never scroll it away.
    expect(scroller().contains(composer)).toBe(false);
    // Reuses the app's existing always-reachable footer geometry.
    expect(foot.classList.contains('pane-foot')).toBe(true);
  });

  it('still posts from the footer composer', () => {
    const { onPut } = mount();
    fireEvent.change(screen.getByLabelText('New update'), { target: { value: 'Posted from the footer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post update' }));
    expect(onPut).toHaveBeenCalledTimes(1);
    expect(onPut.mock.calls[0][0]).toMatchObject({ text: 'Posted from the footer', by: 'Aboud Yousef' });
  });
});

// 2. Body scroll lock.
describe('body scroll lock', () => {
  it('locks the page while open and restores it on close', () => {
    expect(document.documentElement.style.overflow).toBe('');
    const { unmount } = mount();
    expect(document.documentElement.style.overflow).toBe('hidden');
    unmount();
    expect(document.documentElement.style.overflow).toBe('');
  });

  it('is reference-counted — the first of two overlays to close does not unlock', () => {
    const a = mount();
    const b = mount();
    expect(document.documentElement.style.overflow).toBe('hidden');
    a.unmount();
    expect(document.documentElement.style.overflow).toBe('hidden');
    b.unmount();
    expect(document.documentElement.style.overflow).toBe('');
  });
});

// 3. The pinned card and the thread copy.
describe('pinned SOW Bot note', () => {
  it('stamps the LAST EDIT, not the original post date', () => {
    mount();
    const card = screen.getByLabelText('SOW Bot notes');
    // The bug: at=Nov 30, editedAt=Dec 1, and the card said "Updated Nov 30"
    // beside the Dec 1 text. 48 production projects looked like this.
    expect(within(card).getByText(/Updated Dec 1, 2026/)).toBeTruthy();
    expect(within(card).queryByText(/Updated Nov 30/)).toBeNull();
  });

  it('the card body is a collapsed region, not a silently clipped card', () => {
    mount();
    const card = screen.getByLabelText('SOW Bot notes');
    const body = card.querySelector('.sowbot-body') as HTMLElement;
    expect(body).toBeTruthy();
    // The status strip stays OUTSIDE the collapse, so a red Blockers chip is
    // visible whatever the body is doing.
    expect(body.contains(card.querySelector('.sowbot-strip')!)).toBe(false);
  });

  it('puts the callout FIRST inside the collapsed body, above the detail fields', () => {
    // Measured, not stylistic: with the callout outside the collapse the card
    // ran 428px on a real project at 1280x800 and pushed every update off the
    // drawer. Inside-but-first keeps the alarm in the visible few lines.
    mount();
    const body = screen.getByLabelText('SOW Bot notes').querySelector('.sowbot-body') as HTMLElement;
    const callout = body.querySelector('.sowbot-callout');
    const fields = body.querySelector('.sowbot-fields');
    expect(callout).toBeTruthy();
    expect(fields).toBeTruthy();
    expect(callout!.compareDocumentPosition(fields!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('offers Show more only when the body really overflows, and it expands', () => {
    // jsdom has no layout, so clipping is simulated the only way it can be.
    const spy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    try {
      mount();
      const card = screen.getByLabelText('SOW Bot notes');
      const more = within(card).getByRole('button', { name: 'Show more' });
      expect(more.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(more);
      expect(card.querySelector('.sowbot-body')!.classList.contains('open')).toBe(true);
      expect(within(card).getByRole('button', { name: 'Show less' })).toBeTruthy();
    } finally {
      spy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('shows no toggle when the note fits', () => {
    mount();
    const card = screen.getByLabelText('SOW Bot notes');
    expect(within(card).queryByRole('button', { name: /Show (more|less)/ })).toBeNull();
  });

  it('collapses the thread copy to a stub, keeping Edit/Delete and the raw text one click away', () => {
    mount();
    expect(screen.getByText(/SOW Bot notes — shown in full above/)).toBeTruthy();

    const thread = panel().querySelector('.upd-thread') as HTMLElement;
    const card = screen.getByLabelText('SOW Bot notes');
    // The note's text appears ONCE: in the pinned card, not a second time as
    // ~2,000 raw characters in the thread.
    expect(within(card).getByText(/Tree trim at 12% on the south face/)).toBeTruthy();
    expect(within(thread).queryByText(/Tree trim at 12% on the south face/)).toBeNull();

    const stub = screen.getByText(/SOW Bot notes — shown in full above/).closest('article') as HTMLElement;
    // ...but it is still a real post: an admin keeps Delete on it (rule 7).
    expect(within(stub).getByRole('button', { name: 'Delete' })).toBeTruthy();

    fireEvent.click(within(stub).getByRole('button', { name: 'Show raw note' }));
    expect(within(stub).getByText(/Tree trim at 12% on the south face/)).toBeTruthy();
    expect(within(stub).getByRole('button', { name: 'Hide raw note' })).toBeTruthy();
  });

  it('a human update is never collapsed to a stub', () => {
    mount();
    expect(screen.getByText('Called the AHJ, waiting on the signed SOW.')).toBeTruthy();
    expect(screen.getAllByText(/shown in full above/)).toHaveLength(1);
  });

  it('the thread names WHEN an edited post was edited, so it agrees with the card', () => {
    mount();
    const stub = screen.getByText(/SOW Bot notes — shown in full above/).closest('article') as HTMLElement;
    expect(within(stub).getByText(/· edited/)).toBeTruthy();
    // Both timestamps on the hover, so the card's "Updated Dec 1" and the
    // thread's post date are reconcilable rather than contradictory.
    const title = within(stub).getByText(/· edited/).getAttribute('title') ?? '';
    expect(title).toMatch(/^Edited /);
    expect(title).toContain('Posted ');
  });
});

// 4. Slack requests disclosure.
describe('Slack requests disclosure', () => {
  it('is a collapsed <details> when nothing is open', () => {
    mount({ requests: [req({ id: 'r1', text: 'ordered the CU SER wire', resolvedBy: 'Omar Rajab', resolvedAt: POSTED })] });
    const details = panel().querySelector('details.upd-req-block') as HTMLDetailsElement;
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
    expect(within(details).getByText('Slack requests')).toBeTruthy();
    expect(within(details).getByText('1 resolved')).toBeTruthy();
  });

  it('starts OPEN when a request is still unresolved — a submission gate must not hide', () => {
    mount({ requests: [req({ id: 'r2', text: 'call me before you start this one' })] });
    const details = panel().querySelector('details.upd-req-block') as HTMLDetailsElement;
    expect(details.open).toBe(true);
    expect(within(details).getByText(/1 open/)).toBeTruthy();
  });

  it('says "none" rather than nothing when a project has no requests', () => {
    mount();
    const details = panel().querySelector('details.upd-req-block') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(within(details).getByText('none')).toBeTruthy();
  });
});

// The avatar reaching the real surfaces (2026-12-01) — the unit tests cover
// the component; these check it is actually wired into the thread and the
// pinned card, and that humans are untouched.
describe('SOW Bot avatar in the drawer', () => {
  it('replaces the initials bubble on the bot\'s thread post, and only the bot\'s', () => {
    mount();
    const thread = panel().querySelector('.upd-thread') as HTMLElement;
    const botPost = screen.getByText(/SOW Bot notes — shown in full above/).closest('article') as HTMLElement;
    expect(botPost.querySelector('.sb-avatar')).toBeTruthy();
    expect(botPost.querySelector('.upd-avatar')).toBeNull();

    // The three human updates keep their initials.
    const humanBubbles = [...thread.querySelectorAll('.upd-avatar')].map((e) => e.textContent);
    expect(humanBubbles).toEqual(expect.arrayContaining(['AY', 'OR', 'MR']));
    expect(thread.querySelectorAll('.sb-avatar')).toHaveLength(1);
  });

  it('shows it on the pinned note card, with the tooltip', () => {
    mount();
    const card = screen.getByLabelText('SOW Bot notes');
    const avatar = card.querySelector('.sb-avatar') as HTMLElement;
    expect(avatar).toBeTruthy();
    expect(avatar.getAttribute('title')).toBe('SOW Bot · SOW helper');
    expect(avatar.querySelector('img')!.getAttribute('src')).toBe('/sow-bot-avatar.png');
  });

  it('is idle, not thinking, when nothing is running', () => {
    mount();
    const avatars = [...panel().querySelectorAll('.sb-avatar')];
    expect(avatars.length).toBeGreaterThan(0);
    expect(avatars.every((a) => !a.classList.contains('thinking'))).toBe(true);
  });
});

// 5. Long URLs.
describe('long Slack URLs', () => {
  it('renders as a destination label, with the real URL still on the link', () => {
    mount();
    const link = screen.getByRole('link', { name: 'Slack thread' });
    expect(link.getAttribute('href')).toBe(SLACK_URL);
    expect(link.getAttribute('title')).toBe(SLACK_URL);
    // The 100-character URL is not printed as text anywhere.
    expect(screen.queryByText(SLACK_URL)).toBeNull();
  });

  it('leaves a short URL exactly as written', () => {
    mount({
      updates: [upd({ id: 'u-s', text: 'See https://slack.com/x for details', by: 'Omar Rajab', at: POSTED })],
    });
    expect(screen.getByRole('link', { name: 'https://slack.com/x' })).toBeTruthy();
  });
});
