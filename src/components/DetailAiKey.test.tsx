// @vitest-environment jsdom
// The admin-only "Anthropic API key" section, on the web tab and on the phone
// screen (one shared component + hook): loading skeleton, every status text,
// save / replace / remove / test, errors, and that the key itself is never
// left in the DOM or in web storage.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../lib/detailApi';
import { resetDetailMemory } from '../lib/useDetailLibrary';
import MobileDetails from '../mobile/MobileDetails';
import { FAKE_KEY, E_BOS } from './detailTestKit';
import DetailLibraryTab from './DetailLibraryTab';

vi.mock('../lib/detailApi', async () => (await import('./detailTestKit')).detailApiMock());

const m = vi.mocked(api);
const LIVE = { ai: 'live' as const, dailyCap: 30, usedToday: 4 };
const NONE: api.DetailAiKeyStatus = { saved: false, source: 'none', ai: 'off' };
const saved = (last4 = 'wxyz', over: Partial<api.DetailAiKeyStatus> = {}): api.DetailAiKeyStatus => ({
  saved: true,
  last4,
  source: 'saved',
  ai: 'live',
  updatedAt: '2026-12-19T10:00:00.000Z',
  updatedBy: 'Aboud Yousef',
  ...over,
});

beforeEach(() => {
  resetDetailMemory();
  Object.values(m).forEach((f) => typeof f === 'function' && 'mockReset' in f && (f as ReturnType<typeof vi.fn>).mockReset());
  m.listDetails.mockResolvedValue([E_BOS]);
  m.getDetailConfig.mockResolvedValue(LIVE);
  m.getAiKeyStatus.mockResolvedValue(NONE);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

const status = async () => (await screen.findByTestId('detail-key-status')).textContent;
const type = (v: string) => fireEvent.change(screen.getByLabelText('API key'), { target: { value: v } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe.each([
  ['web tab', DetailLibraryTab, 'dlib-aikey'],
  ['phone screen', MobileDetails, 'mdlib-aikey'],
])('API key section on the %s', (_n, Screen, inputId) => {
  it('shows a skeleton (announced once) and then the status', async () => {
    let done: (s: api.DetailAiKeyStatus) => void = () => {};
    m.getAiKeyStatus.mockReturnValue(new Promise((r) => (done = r)));
    const { container } = render(<Screen />);
    expect(await screen.findByText('Loading API key status…')).toBeTruthy();
    expect(screen.getByText('Loading API key status…').getAttribute('role')).toBe('status');
    expect(container.querySelector('.dlib-aikey .skel-bone')).toBeTruthy();
    expect(screen.queryByTestId('detail-key-status')).toBeNull();
    done(NONE);
    expect(await status()).toBe('No key saved — AI not configured');
    expect(screen.queryByText('Loading API key status…')).toBeNull();
  });

  it('sits directly under the config banner, in the right card', async () => {
    const { container } = render(<Screen />);
    await status();
    const sec = container.querySelector('section.dlib-aikey') as HTMLElement;
    expect(sec.getAttribute('aria-label')).toBe('Anthropic API key');
    expect(sec.classList.contains(Screen === DetailLibraryTab ? 'card' : 'm-card')).toBe(true);
    expect(sec.previousElementSibling?.classList.contains('dlib-config')).toBe(true);
    expect(within(sec).getByRole('heading', { name: 'Anthropic API key' })).toBeTruthy();
    expect(screen.getByText('The key is stored on the server and never shown again. Only admins can change it.')).toBeTruthy();
  });

  it('no key: password input; Save trims, clears the input, shows the new status and reloads the config; the key is nowhere', async () => {
    m.saveAiKey.mockResolvedValue(saved());
    const { container } = render(<Screen />);
    expect(await status()).toBe('No key saved — AI not configured');
    const input = screen.getByLabelText('API key') as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(input.id).toBe(inputId);
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(input.getAttribute('name')).toBeNull();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(m.getDetailConfig).toHaveBeenCalledTimes(1));
    type(`  ${FAKE_KEY}  `);
    press('Save');
    expect(await screen.findByText('Saved key ending in …wxyz')).toBeTruthy();
    expect(m.saveAiKey).toHaveBeenCalledWith(FAKE_KEY);
    expect(screen.queryByLabelText('API key')).toBeNull();
    await waitFor(() => expect(m.getDetailConfig).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Saved by Aboud Yousef on 2026-12-19')).toBeTruthy();
    expect(container.innerHTML).not.toContain(FAKE_KEY);
    expect(container.textContent).not.toContain(FAKE_KEY);
    expect(JSON.stringify({ ...localStorage })).not.toContain(FAKE_KEY);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(FAKE_KEY);
    // Replacing again starts from an empty box.
    press('Replace');
    expect((screen.getByLabelText('API key') as HTMLInputElement).value).toBe('');
  });

  it('save failure: the server words in an alert and the form stays open with the typed text', async () => {
    m.saveAiKey.mockRejectedValue({ status: 400, message: 'That does not look like an Anthropic API key.' });
    render(<Screen />);
    await status();
    type(FAKE_KEY);
    press('Save');
    const alert = await screen.findByText('That does not look like an Anthropic API key.');
    expect(alert.getAttribute('role')).toBe('alert');
    expect((screen.getByLabelText('API key') as HTMLInputElement).value).toBe(FAKE_KEY);
    expect(m.getDetailConfig).toHaveBeenCalledTimes(1);
  });

  it('503 shows the server words, not the generic AI-off text', async () => {
    m.saveAiKey.mockRejectedValue({ status: 503, message: 'The server cannot store keys right now.' });
    render(<Screen />);
    await status();
    type(FAKE_KEY);
    press('Save');
    expect(await screen.findByText('The server cannot store keys right now.')).toBeTruthy();
  });

  it('replace: Replace opens the input, Save shows the new last4; Cancel collapses without calling the API', async () => {
    m.getAiKeyStatus.mockResolvedValue(saved('abcd'));
    m.saveAiKey.mockResolvedValue(saved('wxyz'));
    render(<Screen />);
    expect(await status()).toBe('Saved key ending in …abcd');
    expect(screen.queryByLabelText('API key')).toBeNull();
    press('Replace');
    type('typed');
    press('Cancel');
    expect(screen.queryByLabelText('API key')).toBeNull();
    expect(m.saveAiKey).not.toHaveBeenCalled();
    press('Replace');
    expect((screen.getByLabelText('API key') as HTMLInputElement).value).toBe('');
    type(FAKE_KEY);
    press('Save');
    expect(await screen.findByText('Saved key ending in …wxyz')).toBeTruthy();
    expect(screen.queryByLabelText('API key')).toBeNull();
  });

  it('remove: confirm dialog; Cancel does nothing, "Remove key" removes and reloads the config', async () => {
    m.getAiKeyStatus.mockResolvedValue(saved());
    m.removeAiKey.mockResolvedValue(NONE);
    render(<Screen />);
    await status();
    press('Remove');
    expect(screen.getByRole('alertdialog', { name: 'Confirm remove key' })).toBeTruthy();
    press('Cancel');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(m.removeAiKey).not.toHaveBeenCalled();
    press('Remove');
    press('Remove key');
    await waitFor(() => expect(screen.getByTestId('detail-key-status').textContent).toBe('No key saved — AI not configured'));
    expect(m.removeAiKey).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(m.getDetailConfig).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('API key')).toBeTruthy();
  });

  it('removing a saved key while the server environment key exists falls back to it', async () => {
    m.getAiKeyStatus.mockResolvedValue(saved());
    m.removeAiKey.mockResolvedValue({ saved: false, source: 'env', ai: 'live' });
    render(<Screen />);
    await status();
    press('Remove');
    press('Remove key');
    await waitFor(() => expect(screen.getByTestId('detail-key-status').textContent).toBe('Using server environment key'));
  });

  it('env source: says so, still offers Test connection', async () => {
    m.getAiKeyStatus.mockResolvedValue({ saved: false, source: 'env', ai: 'live' });
    render(<Screen />);
    expect(await status()).toBe('Using server environment key');
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeTruthy();
    expect(screen.getByLabelText('API key')).toBeTruthy();
  });

  it('none: no Test connection button', async () => {
    render(<Screen />);
    await status();
    expect(screen.queryByRole('button', { name: 'Test connection' })).toBeNull();
  });

  it('unreadable: asks for the key again', async () => {
    m.getAiKeyStatus.mockResolvedValue(saved('wxyz', { unreadable: true, source: 'none', ai: 'off' }));
    render(<Screen />);
    expect(await status()).toBe('The saved key can no longer be read. Paste it again.');
    expect(screen.getByLabelText('API key')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
  });

  it('readFailed: does not claim that no key is saved', async () => {
    m.getAiKeyStatus.mockResolvedValue({ saved: false, source: 'none', ai: 'off', readFailed: true });
    render(<Screen />);
    const line = await screen.findByTestId('detail-key-status');
    expect(line.textContent).toContain('Could not check the saved key just now');
    expect(line.textContent).not.toContain('No key saved');
  });

  it('unreadable with the environment key in use says so', async () => {
    m.getAiKeyStatus.mockResolvedValue(saved('wxyz', { unreadable: true, source: 'env' }));
    render(<Screen />);
    expect(await status()).toBe('The saved key can no longer be read. Paste it again. Using the server environment key meanwhile.');
  });

  it('saved without last4: "A key is saved."; mock mode adds its note', async () => {
    m.getAiKeyStatus.mockResolvedValue({ saved: true, source: 'saved', ai: 'mock' });
    render(<Screen />);
    expect(await status()).toBe('A key is saved.');
    expect(screen.getByText('Mock mode is on for this test site, so the sample drawing is used and no key is called.')).toBeTruthy();
  });

  it('test connection: works, and the server error text', async () => {
    m.getAiKeyStatus.mockResolvedValue(saved());
    m.testAiKey.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, error: 'Anthropic refused the key.' });
    render(<Screen />);
    await status();
    press('Test connection');
    const ok = await screen.findByText('Connection works.');
    expect(ok.getAttribute('role')).toBe('status');
    press('Test connection');
    expect(await screen.findByText('Anthropic refused the key.')).toBeTruthy();
    expect(screen.queryByText('Connection works.')).toBeNull();
  });

  it('a status load error shows a note with Try again', async () => {
    m.getAiKeyStatus.mockRejectedValueOnce({ status: 500, message: 'boom' });
    render(<Screen />);
    expect((await screen.findByTestId('detail-key-error')).textContent).toContain('Could not check the API key');
    m.getAiKeyStatus.mockResolvedValue(NONE);
    fireEvent.click(within(screen.getByTestId('detail-key-error')).getByRole('button', { name: 'Try again' }));
    expect(await status()).toBe('No key saved — AI not configured');
  });

  it.each([403, 401])('is absent on the %s view', async (code) => {
    m.listDetails.mockRejectedValue({ status: code, message: 'no' });
    m.getDetailConfig.mockRejectedValue({ status: code, message: 'no' });
    m.getAiKeyStatus.mockRejectedValue({ status: code, message: 'no' });
    const { container } = render(<Screen />);
    await screen.findByTestId(code === 403 ? 'detail-forbidden' : 'detail-signin');
    expect(container.querySelector('.dlib-aikey')).toBeNull();
    expect(screen.queryByText('Anthropic API key')).toBeNull();
  });

  it('is absent inside an open detail', async () => {
    m.getDetail.mockResolvedValue({ entry: E_BOS, spec: (await import('./detailTestKit')).SPEC });
    const { container } = render(<Screen />);
    await status();
    fireEvent.click(await screen.findByRole('button', { name: /BOS wall with gutter box/ }));
    await screen.findByTestId('detail-ready');
    expect(container.querySelector('.dlib-aikey')).toBeNull();
  });
});
