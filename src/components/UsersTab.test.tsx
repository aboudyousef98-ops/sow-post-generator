// @vitest-environment jsdom
// Admin › Users as a management screen (Aboud 2026-11-15): the roster shows
// each account's email (contact info only), and an admin can EDIT an existing
// account — display name + email — inline. Password management (reset / change
// my own) predates this and stays as it was.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, TeamUser } from '../types';
import UsersTab from './UsersTab';

const put = vi.fn(async (users: TeamUser[]) => users);
const create = vi.fn(async (input: { username: string; displayName: string; role: 'admin' | 'member'; email?: string; team?: TeamUser['team'] }) => ({
  username: input.username,
  displayName: input.displayName,
  role: input.role,
  ...(input.email ? { email: input.email } : {}),
  ...(input.team ? { team: input.team } : {}),
  createdAt: '2026-12-06T00:00:00.000Z',
  updatedAt: '2026-12-06T00:00:00.000Z',
  schemaVersion: 1,
}));
const setPw = vi.fn<(username: string, password: string) => Promise<void>>(async () => undefined);

vi.mock('../lib/api', () => ({
  fetchSharedUsers: () => Promise.resolve(ROSTER),
  putSharedUsers: (users: TeamUser[]) => put(users),
  createTeamUser: (input: Parameters<typeof create>[0]) => create(input),
  setTeamUserPassword: (username: string, password: string) => setPw(username, password),
}));

const user = (over: Partial<TeamUser>): TeamUser => ({
  username: 'aboudyousef',
  displayName: 'Aboud Yousef',
  role: 'admin',
  createdAt: '2026-10-02T00:00:00.000Z',
  updatedAt: '2026-10-02T00:00:00.000Z',
  schemaVersion: 1,
  ...over,
});

const ROSTER: TeamUser[] = [
  user({}),
  user({ username: 'khaled', displayName: 'Khaled Mattar', role: 'member', email: 'kmattar@dynamicecohome.com' }),
];

const SESSION: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };

const toasts: string[] = [];

describe('Admin › Users management', () => {
  beforeEach(() => {
    localStorage.clear();
    toasts.length = 0;
    put.mockClear();
    create.mockClear();
  });
  afterEach(cleanup);

  const renderTab = async () => {
    render(<UsersTab session={SESSION} toast={(t) => toasts.push(t)} />);
    await waitFor(() => expect(screen.getByText('Khaled Mattar')).toBeTruthy());
  };

  it('shows each account email, and a dash when none is stored', async () => {
    await renderTab();
    expect(screen.getByText('kmattar@dynamicecohome.com')).toBeTruthy();
    const mine = screen.getByText('aboudyousef').closest('tr')!;
    expect(within(mine).getByText('—')).toBeTruthy();
  });

  it('Edit opens the row inline; Save writes the new name and normalised email', async () => {
    await renderTab();
    const row = screen.getByText('Khaled Mattar').closest('tr')!;
    // Edit now lives behind the row's ··· menu (2026-12-01) — open it first.
    fireEvent.click(within(row).getByRole('button', { name: /Actions for/ }));
    fireEvent.click(within(row).getByRole('menuitem', { name: 'Edit' }));
    fireEvent.change(within(row).getByLabelText('Display name'), { target: { value: 'Khaled M. Mattar' } });
    fireEvent.change(within(row).getByLabelText('Email'), { target: { value: '  KM@Dynamicecohome.COM ' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }));

    expect(screen.getByText('Khaled M. Mattar')).toBeTruthy();
    expect(screen.getByText('km@dynamicecohome.com')).toBeTruthy();
    const pushed = put.mock.calls.at(-1)![0].find((u: TeamUser) => u.username === 'khaled')!;
    expect(pushed.displayName).toBe('Khaled M. Mattar');
    expect(pushed.email).toBe('km@dynamicecohome.com');
    expect(pushed.updatedAt > ROSTER[1].updatedAt).toBe(true); // merge key moved
  });

  it('refuses a malformed email with a toast, writing nothing', async () => {
    await renderTab();
    const row = screen.getByText('Khaled Mattar').closest('tr')!;
    // Edit now lives behind the row's ··· menu (2026-12-01) — open it first.
    fireEvent.click(within(row).getByRole('button', { name: /Actions for/ }));
    fireEvent.click(within(row).getByRole('menuitem', { name: 'Edit' }));
    fireEvent.change(within(row).getByLabelText('Email'), { target: { value: 'not-an-email' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }));
    expect(toasts.some((t) => t.includes('email'))).toBe(true);
    expect(put).not.toHaveBeenCalled();
  });

  it('clearing the email removes it from the account', async () => {
    await renderTab();
    const row = screen.getByText('Khaled Mattar').closest('tr')!;
    // Edit now lives behind the row's ··· menu (2026-12-01) — open it first.
    fireEvent.click(within(row).getByRole('button', { name: /Actions for/ }));
    fireEvent.click(within(row).getByRole('menuitem', { name: 'Edit' }));
    fireEvent.change(within(row).getByLabelText('Email'), { target: { value: '' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }));
    const pushed = put.mock.calls.at(-1)![0].find((u: TeamUser) => u.username === 'khaled')!;
    expect(pushed.email).toBeUndefined();
  });

  // Team (Aboud 2026-12-07, the SVT collab). An account with NO team is on
  // SOW — the column must say so rather than leave a gap, because "unset"
  // would read as a missing setting instead of the default it is.
  it('shows SOW for an account with no team stored', async () => {
    await renderTab();
    const row = screen.getByText('Khaled Mattar').closest('tr')!;
    expect(within(row).getByText('SOW')).toBeTruthy();
  });

  it('Edit can move an account to SVT, and back to SOW by removing the key', async () => {
    await renderTab();
    const open = () => {
      const row = screen.getByText('Khaled Mattar').closest('tr')!;
      fireEvent.click(within(row).getByRole('button', { name: /Actions for/ }));
      fireEvent.click(within(row).getByRole('menuitem', { name: 'Edit' }));
      return row;
    };
    let row = open();
    fireEvent.change(within(row).getByLabelText('Team'), { target: { value: 'svt' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }));
    expect(put.mock.calls.at(-1)![0].find((u: TeamUser) => u.username === 'khaled')!.team).toBe('svt');
    expect(within(screen.getByText('Khaled Mattar').closest('tr')!).getByText('SVT')).toBeTruthy();

    row = open();
    fireEvent.change(within(row).getByLabelText('Team'), { target: { value: 'sow' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }));
    const back = put.mock.calls.at(-1)![0].find((u: TeamUser) => u.username === 'khaled')!;
    expect('team' in back).toBe(false);
  });

  it('the add-user form offers the four teams and defaults to SOW', async () => {
    await renderTab();
    const form = screen.getByText('Add a team member').closest('.card')! as HTMLElement;
    const select = within(form).getByLabelText('Team') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['sow', 'svt', 'designer', 'lead']);
    expect(select.value).toBe('sow');

    fireEvent.change(within(form).getByLabelText('Username'), { target: { value: 'sara' } });
    fireEvent.change(within(form).getByLabelText('Display name (appears on posts)'), {
      target: { value: 'Sara Al Najjar' },
    });
    fireEvent.change(select, { target: { value: 'svt' } });
    fireEvent.change(within(form).getByLabelText('Password'), { target: { value: 'pw1234' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add user' }));
    // Creation goes to the server (it hashes the password) — the team rides on
    // that call, and the new row shows it without waiting for a roster pull.
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls.at(-1)![0]).toMatchObject({ username: 'sara', team: 'svt' });
    await waitFor(() =>
      expect(within(screen.getByText('Sara Al Najjar').closest('tr')!).getByText('SVT')).toBeTruthy(),
    );
    // The form goes back to the default for the next person.
    expect(select.value).toBe('sow');
  });

  it('a new SOW member is written with NO team key — absent is the default', async () => {
    await renderTab();
    const form = screen.getByText('Add a team member').closest('.card')! as HTMLElement;
    fireEvent.change(within(form).getByLabelText('Username'), { target: { value: 'omar' } });
    fireEvent.change(within(form).getByLabelText('Display name (appears on posts)'), {
      target: { value: 'Omar Rajab' },
    });
    fireEvent.change(within(form).getByLabelText('Password'), { target: { value: 'pw1234' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add user' }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect('team' in create.mock.calls.at(-1)![0]).toBe(false);
  });

  it('the add-user form takes an optional email', async () => {
    await renderTab();
    const form = screen.getByText('Add a team member').closest('.card')!;
    fireEvent.change(within(form as HTMLElement).getByLabelText('Username'), { target: { value: 'omar' } });
    fireEvent.change(within(form as HTMLElement).getByLabelText('Display name (appears on posts)'), {
      target: { value: 'Omar Rajab' },
    });
    fireEvent.change(within(form as HTMLElement).getByLabelText('Email (optional)'), {
      target: { value: 'ORajab@dynamicecohome.com' },
    });
    fireEvent.change(within(form as HTMLElement).getByLabelText('Password'), { target: { value: 'pw1234' } });
    fireEvent.click(within(form as HTMLElement).getByRole('button', { name: 'Add user' }));
    // Creation goes to the server (it hashes the password); the roster push is not used for it.
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls.at(-1)![0]).toMatchObject({
      username: 'omar',
      displayName: 'Omar Rajab',
      email: 'orajab@dynamicecohome.com',
      password: 'pw1234',
    });
    expect(put).not.toHaveBeenCalled();
  });

  it('reset password goes to the server, not the roster push', async () => {
    await renderTab();
    const row = screen.getByText('Khaled Mattar').closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: /Actions for/ }));
    fireEvent.click(within(row).getByRole('menuitem', { name: 'Reset password' }));
    fireEvent.change(within(row).getByPlaceholderText('New password'), { target: { value: 'newpw1' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Set' }));
    await waitFor(() => expect(setPw).toHaveBeenCalledWith('khaled', 'newpw1'));
    expect(put).not.toHaveBeenCalled();
  });

  it('has no self-service password change for members', async () => {
    await renderTab();
    expect(screen.queryByText('Change my password')).toBeNull();
  });
});
