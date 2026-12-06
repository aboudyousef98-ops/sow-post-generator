// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Login from './Login';

const SESSION = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };

function reply(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

function fillAndSubmit(username: string, password: string) {
  fireEvent.change(screen.getByLabelText(/Username/), { target: { value: username } });
  fireEvent.change(screen.getByLabelText(/Password/), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: /Sign in/ }));
}

describe('Login (server-verified)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('posts the credentials to the server and hands back the server session', async () => {
    const fetchMock = vi.fn(async () => reply(200, { session: SESSION }));
    vi.stubGlobal('fetch', fetchMock);
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);

    fillAndSubmit('  aboudyousef ', 'pw-test');

    await waitFor(() => expect(onLogin).toHaveBeenCalledWith(SESSION));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/login$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ username: 'aboudyousef', password: 'pw-test' });
  });

  it('never keeps the typed password once submitted', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(200, { session: SESSION })));
    render(<Login onLogin={vi.fn()} />);
    fillAndSubmit('aboudyousef', 'pw-test');
    await waitFor(() => expect(screen.getByLabelText(/Password/)).toHaveProperty('value', ''));
  });

  it('a 401 shows one unspecific message and does not sign in', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(401, { error: 'Wrong username or password.' })));
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);

    fillAndSubmit('who-is-this', 'nope');

    await waitFor(() => expect(screen.getByText('Wrong username or password.')).toBeTruthy());
    expect(onLogin).not.toHaveBeenCalled();
  });

  it('a 429 says how long to wait, from the server', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply(429, { error: 'Too many attempts. Try again later.', retryAfterSeconds: 600 }, { 'Retry-After': '600' })),
    );
    render(<Login onLogin={vi.fn()} />);

    fillAndSubmit('aboudyousef', 'pw-test');

    await waitFor(() => expect(screen.getByText(/Try again in about 10 minutes/)).toBeTruthy());
  });

  it('a network failure says the server cannot be reached, not "wrong password"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);

    fillAndSubmit('aboudyousef', 'pw-test');

    await waitFor(() => expect(screen.getByText(/Can’t reach the server/)).toBeTruthy());
    expect(screen.queryByText('Wrong username or password.')).toBeNull();
    expect(onLogin).not.toHaveBeenCalled();
  });

  it('a 503 tells the user the server is not configured for sign-in', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(503, { error: 'login not configured' })));
    render(<Login onLogin={vi.fn()} />);

    fillAndSubmit('aboudyousef', 'pw-test');

    await waitFor(() => expect(screen.getByText(/not set up on the server/)).toBeTruthy());
  });

  it('the overlay variant explains the session ended and keeps the work safe', () => {
    render(<Login onLogin={vi.fn()} overlay />);
    expect(screen.getByText(/Your session ended/)).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('never writes the roster or the password to localStorage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(200, { session: SESSION })));
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);
    fillAndSubmit('aboudyousef', 'pw-test');
    // Wait for the sign-in to finish, so the check below runs after every write it could make.
    await waitFor(() => expect(onLogin).toHaveBeenCalled());
    expect(localStorage.getItem('sowpost.users')).toBeNull();
    const everything = Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i) ?? '') ?? '').join('\n');
    expect(everything).not.toContain('pw-test');
  });
});
