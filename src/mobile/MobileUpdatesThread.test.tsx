// @vitest-environment jsdom
// Phone Updates thread body (parity item 1.4, 2026-12-18): post, edit own,
// reply, delete, web formatting, read-only, skeleton.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardProject, ProjectUpdate } from '../board/types';
import { putUpdate } from '../lib/updates';
import MobileUpdatesThread from './MobileUpdatesThread';

const project = { id: 'p1', name: 'Aaron Dorger' } as BoardProject;
const ME = 'Omar Rajab';
const upd = (o: Partial<ProjectUpdate>): ProjectUpdate => ({
  id: 'u1',
  projectId: 'p1',
  text: 'hello',
  by: ME,
  at: new Date().toISOString(),
  kind: 'note',
  updatedAt: '2026-12-18T10:00:00.000Z',
  ...o,
});

const puts: ProjectUpdate[] = [];
const toast = vi.fn();

function Harness({ initial, isAdmin = false, readOnly = false, loading = false }: { initial: ProjectUpdate[]; isAdmin?: boolean; readOnly?: boolean; loading?: boolean }) {
  const [updates, setUpdates] = useState(initial);
  return (
    <MobileUpdatesThread
      project={project}
      board={{ updates, activity: [] }}
      onPutUpdate={(u) => {
        puts.push(u);
        setUpdates((x) => putUpdate(x, u));
      }}
      me={ME}
      isAdmin={isAdmin}
      mentionRoster={[{ username: 'glenda', label: 'Glenda' }]}
      readOnly={readOnly}
      loading={loading}
      toast={toast}
    />
  );
}

afterEach(() => {
  cleanup();
  puts.length = 0;
  toast.mockClear();
});

describe('MobileUpdatesThread', () => {
  it('posts a new update with its mentions', () => {
    render(<Harness initial={[]} />);
    fireEvent.change(screen.getByLabelText('New update', { selector: 'textarea' }), { target: { value: 'hi @Glenda' } });
    fireEvent.click(screen.getByText('Post update'));
    expect(puts).toHaveLength(1);
    expect(puts[0].text).toBe('hi @Glenda');
    expect(puts[0].mentions?.map((m) => m.username)).toEqual(['glenda']);
    expect(screen.getByText(/hi/)).toBeTruthy();
  });

  it('edits your own update, marks it edited, and offers no Edit on others', () => {
    render(<Harness initial={[upd({}), upd({ id: 'u2', by: 'Someone Else', text: 'theirs' })]} />);
    expect(screen.getAllByText('Edit')).toHaveLength(1);
    fireEvent.click(screen.getByText('Edit'));
    fireEvent.change(screen.getByLabelText('Edit update', { selector: 'textarea' }), { target: { value: 'changed text' } });
    fireEvent.click(screen.getByText('Save'));
    expect(puts[0].id).toBe('u1');
    expect(puts[0].text).toBe('changed text');
    expect(puts[0].editedBy).toBe(ME);
    expect(screen.getByText('changed text')).toBeTruthy();
    expect(screen.getByText(/edited/)).toBeTruthy();
  });

  it('an admin may delete others updates but not edit them', () => {
    render(<Harness isAdmin initial={[upd({ id: 'u2', by: 'Someone Else', text: 'theirs' })]} />);
    expect(screen.queryByText('Edit')).toBeNull();
    fireEvent.click(screen.getByText('Delete'));
    expect(puts[0].deleted?.by).toBe(ME);
    expect(screen.queryByText('theirs')).toBeNull();
  });

  it('a non-admin cannot delete someone elses update', () => {
    render(<Harness initial={[upd({ by: 'Someone Else' })]} />);
    expect(screen.queryByText('Delete')).toBeNull();
  });

  it('replies nest under the parent and post with parentId', () => {
    const { container } = render(<Harness initial={[upd({ by: 'Someone Else' }), upd({ id: 'r1', parentId: 'u1', text: 'a reply' })]} />);
    const replies = container.querySelector('.m-upd-replies') as HTMLElement;
    expect(within(replies).getByText('a reply')).toBeTruthy();
    fireEvent.click(screen.getByText(/Reply$/));
    fireEvent.change(screen.getByLabelText('Reply'), { target: { value: 'second' } });
    fireEvent.click(screen.getByText('Post reply'));
    expect(puts[0].parentId).toBe('u1');
    expect(within(container.querySelector('.m-upd-replies') as HTMLElement).getByText('second')).toBeTruthy();
  });

  it('renders web formatting: bold, link, mention', () => {
    const { container } = render(
      <Harness initial={[upd({ text: '*strong* and <https://example.com|the site> @Glenda', mentions: [{ username: 'glenda', label: 'Glenda' }] })]} />,
    );
    expect(container.querySelector('.m-upd-item strong:not(.m-upd-head strong)')?.textContent).toBe('strong');
    expect((container.querySelector('a[href="https://example.com"]') as HTMLAnchorElement).textContent).toBe('the site');
    expect(container.querySelector('.mention')?.textContent).toBe('@Glenda');
  });

  it('readOnly hides composer and every action', () => {
    render(<Harness readOnly isAdmin initial={[upd({})]} />);
    expect(screen.queryByLabelText('New update', { selector: 'textarea' })).toBeNull();
    for (const t of ['Edit', 'Delete', 'Post update']) expect(screen.queryByText(t)).toBeNull();
    expect(screen.queryByText(/Reply$/)).toBeNull();
    expect(screen.getByText('hello')).toBeTruthy();
  });

  it('shows the skeleton while loading', () => {
    const { container } = render(<Harness loading initial={[upd({})]} />);
    expect(screen.getByRole('status').textContent).toBe('Loading updates…');
    expect(container.querySelector('.skel-bone')).toBeTruthy();
    expect(screen.queryByText('hello')).toBeNull();
  });
});
