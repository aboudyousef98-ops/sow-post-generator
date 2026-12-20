// @vitest-environment jsdom
// Detail Library (web): list + skeleton, banners, search/filter, upload ->
// generating -> ready, edit/save with rev, 409, regenerate, approve, delete,
// downloads, failed state, forbidden, polling, and surviving a remount.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../lib/detailApi';
import { clearSession, saveSession } from '../lib/auth';
import { todayIso } from '../lib/dates';
import { isLatchExempt } from '../lib/layoutLatch';
import { detailBaseName, resetDetailMemory } from '../lib/useDetailLibrary';
import { E_BOS, E_EXT, E_GEN, SPEC, makeEntry } from './detailTestKit';
import DetailLibraryTab from './DetailLibraryTab';

vi.mock('../lib/detailApi', async () => (await import('./detailTestKit')).detailApiMock());
vi.mock('../lib/image', async (orig) => ({
  ...(await orig<typeof import('../lib/image')>()),
  prepareDetailPhoto: vi.fn(async () => ({ photoDataUrl: 'data:image/jpeg;base64,AAAA', thumbDataUrl: 'data:image/jpeg;base64,BBBB' })),
}));
const buildDetailDxf = vi.fn<(...a: unknown[]) => string>(() => 'DXF-TEXT');
vi.mock('../lib/detail/dxf', () => ({ buildDetailDxf: (...a: unknown[]) => buildDetailDxf(...a) }));

const m = vi.mocked(api);
const LIVE = { ai: 'live' as const, dailyCap: 30, usedToday: 4 };

function setup(entries = [E_BOS, E_EXT], config: api.DetailConfig = LIVE) {
  m.listDetails.mockResolvedValue(entries);
  m.getDetailConfig.mockResolvedValue(config);
  m.getDetail.mockImplementation(async (id: string) => ({ entry: entries.find((e) => e.id === id) ?? E_BOS, spec: SPEC }));
}
const openFirst = async (name = 'BOS wall with gutter box') => {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(name) }));
  await screen.findByTestId('detail-ready');
};

beforeEach(() => {
  resetDetailMemory();
  Object.values(m).forEach((f) => typeof f === 'function' && 'mockReset' in f && (f as ReturnType<typeof vi.fn>).mockReset());
  buildDetailDxf.mockClear();
  m.getAiKeyStatus.mockResolvedValue({ saved: false, source: 'none', ai: 'live' });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  clearSession();
});

describe('list', () => {
  it('shows the list skeleton (announced once) and then the rows', async () => {
    let release!: (v: typeof E_BOS[]) => void;
    m.listDetails.mockReturnValue(new Promise((r) => (release = r)));
    m.getDetailConfig.mockResolvedValue(LIVE);
    render(<DetailLibraryTab />);
    expect(screen.getByText('Loading the detail library…').getAttribute('role')).toBe('status');
    expect(document.querySelectorAll('.skel-bone').length).toBeGreaterThan(0);
    await act(async () => release([E_BOS, E_EXT]));
    expect(screen.queryByRole('status')).toBeNull();
    const rows = within(screen.getByRole('list', { name: 'Details' })).getAllByRole('button');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('BOS wall with gutter box');
    expect(rows[0].textContent).toContain('Draft');
    expect(rows[0].textContent).toContain('Aboud Yousef');
    expect(rows[0].textContent).toContain('2026-12-19');
    expect(rows[1].textContent).toContain('Approved');
    expect(rows[0].querySelector('img')!.getAttribute('src')).toBe('/thumb/' + E_BOS.id);
  });

  it('tags mock entries and shows Generating / Failed', async () => {
    setup([makeEntry({ mock: true }), E_GEN, makeEntry({ id: 'd_4', title: 'Broken', status: 'failed', error: 'x' })]);
    render(<DetailLibraryTab />);
    await screen.findByText('Mock');
    expect(screen.getByText('Generating')).toBeTruthy();
    expect(screen.getByText('Failed')).toBeTruthy();
  });

  it('searches title/summary/category/project/author and filters by category', async () => {
    setup();
    render(<DetailLibraryTab />);
    await screen.findByText('Exterior conduit run');
    const search = screen.getByLabelText('Search the library') as HTMLInputElement;
    expect(search.type).toBe('search');
    expect(isLatchExempt(search)).toBe(true); // the latch never holds a layout switch for the search box
    fireEvent.change(search, { target: { value: 'lakeview' } });
    expect(screen.queryByText('BOS wall with gutter box')).toBeNull();
    expect(screen.getByText('Exterior conduit run')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'aboud' } });
    expect(screen.getByText('BOS wall with gutter box')).toBeTruthy();
    expect(screen.queryByText('Exterior conduit run')).toBeNull();
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Filter by category'), { target: { value: 'EXTERNAL' } });
    expect(screen.queryByText('BOS wall with gutter box')).toBeNull();
    expect(screen.getByText('Exterior conduit run')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(screen.getByText('No details match.')).toBeTruthy();
  });

  it('says so when the library is empty', async () => {
    setup([]);
    render(<DetailLibraryTab />);
    expect(await screen.findByText(/No details yet/)).toBeTruthy();
  });

  it('shows a plain message (no crash) when the API answers 403 or 401', async () => {
    m.listDetails.mockRejectedValue({ status: 403, message: 'Forbidden' });
    m.getDetailConfig.mockRejectedValue({ status: 403, message: 'Forbidden' });
    render(<DetailLibraryTab />);
    expect((await screen.findByRole('alert')).textContent).toContain('admins only');
    expect(screen.queryByLabelText('Choose a photo')).toBeNull();
  });
});

describe('banners', () => {
  it('mock mode: says every photo returns the same sample, and shows usage', async () => {
    setup([], { ai: 'mock', dailyCap: 30, usedToday: 4 });
    render(<DetailLibraryTab />);
    const b = await screen.findByTestId('detail-mock-banner');
    expect(b.textContent).toBe('Mock mode: every photo returns the same sample drawing.');
    expect(screen.getByText('4 of 30 generations used today, 26 left.')).toBeTruthy();
  });

  it('off: "AI not configured" and uploads disabled', async () => {
    setup([], { ai: 'off', dailyCap: 30, usedToday: 0 });
    render(<DetailLibraryTab />);
    expect((await screen.findByTestId('detail-off-banner')).textContent).toBe('AI not configured. Uploads are disabled. An admin can add the Anthropic API key below.');
    expect((screen.getByRole('button', { name: 'Choose a photo' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('upload', () => {
  it('uploads a picked photo with the known dimension, shows the generating skeleton, then the ready drawing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    setup([E_BOS]);
    m.createDetail.mockResolvedValue(E_GEN);
    let state: 'gen' | 'ready' = 'gen';
    m.getDetail.mockImplementation(async (id: string) =>
      id === E_GEN.id
        ? state === 'gen'
          ? { entry: E_GEN, spec: null }
          : { entry: { ...E_GEN, status: 'ready' as const, title: 'Fresh detail', rev: 2 }, spec: SPEC }
        : { entry: E_BOS, spec: SPEC },
    );
    render(<DetailLibraryTab />);
    await act(async () => {});
    fireEvent.change(screen.getByLabelText(/Known dimension/), { target: { value: ' gutter box = 48 in ' } });
    fireEvent.change(screen.getByLabelText('What is this detail?'), { target: { value: ' Panel lugs\nand neutral bar ' } });
    const file = new File(['x'], 'p.jpg', { type: 'image/jpeg' });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Choose a photo'), { target: { files: [file] } });
    });
    expect(m.createDetail).toHaveBeenCalledWith({
      photoDataUrl: 'data:image/jpeg;base64,AAAA',
      thumbDataUrl: 'data:image/jpeg;base64,BBBB',
      knownDimension: 'gutter box = 48 in',
      description: 'Panel lugs\nand neutral bar',
    });
    expect(screen.getByTestId('detail-generating')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Generating the drawing');
    // polls while generating, every ~3 s
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.getByTestId('detail-generating')).toBeTruthy();
    state = 'ready';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.getByTestId('detail-ready')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Fresh detail drawing preview' })).toBeTruthy();
    const calls = m.getDetail.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(m.getDetail.mock.calls.length).toBe(calls); // stopped on ready
  });

  it('accepts a dropped image and rejects a non-image', async () => {
    setup([]);
    m.createDetail.mockResolvedValue(E_GEN);
    m.getDetail.mockResolvedValue({ entry: E_GEN, spec: null });
    render(<DetailLibraryTab />);
    const zone = await screen.findByLabelText('Add a photo');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Choose a photo' }) as HTMLButtonElement).disabled).toBe(false)); // settings known
    fireEvent.drop(zone, { dataTransfer: { files: [new File(['x'], 'a.txt', { type: 'text/plain' })] } });
    expect((await screen.findByRole('alert')).textContent).toBe('That file is not an image.');
    expect(m.createDetail).not.toHaveBeenCalled();
    fireEvent.drop(zone, { dataTransfer: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] } });
    await screen.findByTestId('detail-generating');
    expect(m.createDetail).toHaveBeenCalledTimes(1);
  });

  it('accepts a pasted image', async () => {
    setup([]);
    m.createDetail.mockResolvedValue(E_GEN);
    m.getDetail.mockResolvedValue({ entry: E_GEN, spec: null });
    render(<DetailLibraryTab />);
    await screen.findByText(/No details yet/);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Choose a photo' }) as HTMLButtonElement).disabled).toBe(false)); // settings known
    const file = new File(['x'], 'shot.png', { type: 'image/png' });
    const ev = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData?: unknown };
    ev.clipboardData = { items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }] };
    await act(async () => {
      window.dispatchEvent(ev);
    });
    await screen.findByTestId('detail-generating');
    expect(m.createDetail).toHaveBeenCalledTimes(1);
  });

  it('shows the server refusal (daily cap) and stays on the list', async () => {
    setup([]);
    m.createDetail.mockRejectedValue({ status: 429, message: 'Daily limit' });
    render(<DetailLibraryTab />);
    await screen.findByText(/No details yet/);
    fireEvent.change(screen.getByLabelText('Choose a photo'), { target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] } });
    expect((await screen.findByRole('alert')).textContent).toContain('daily generation limit');
    expect(screen.getByRole('heading', { name: 'Detail Library' })).toBeTruthy();
  });
});

describe('detail view', () => {
  it('shows photo, preview, questions, scale basis; the edit fields are not autosaved (they hold the layout latch)', async () => {
    setup();
    render(<DetailLibraryTab />);
    await openFirst();
    expect(screen.getByAltText('Original photo').getAttribute('src')).toBe('/photo/' + E_BOS.id);
    expect(screen.getByRole('img', { name: 'BOS wall with gutter box drawing preview' })).toBeTruthy();
    expect(screen.getByText(SPEC.questions[0])).toBeTruthy();
    expect(document.querySelector('.dlib-scale')!.textContent).toContain('Gutter box taken as 48 in wide');
    // The layout latch's own rule: edit fields hold a layout switch, they are not exempt.
    expect(isLatchExempt(screen.getByLabelText('Title'))).toBe(false);
    expect(isLatchExempt(screen.getByLabelText('Summary'))).toBe(false);
    expect(isLatchExempt(screen.getByLabelText('Leader label 1'))).toBe(false);
    expect(screen.getAllByLabelText(/^Leader label/)).toHaveLength(SPEC.leaders.length);
  });

  it('Save sends the rev and the edited fields, and the edited label goes into the spec', async () => {
    setup();
    m.updateDetail.mockResolvedValue({ entry: { ...E_BOS, title: 'New title', rev: 4 }, spec: SPEC });
    render(<DetailLibraryTab />);
    await openFirst();
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'New title' } });
    fireEvent.change(screen.getByLabelText('Leader label 1'), { target: { value: 'Main meter' } });
    // the preview follows the typing
    expect(document.body.textContent).toContain('Main meter');
    fireEvent.click(save);
    await screen.findByText('Saved.');
    const [id, patch] = m.updateDetail.mock.calls[0];
    expect(id).toBe(E_BOS.id);
    expect(patch).toMatchObject({ rev: 3, title: 'New title', category: 'BOS' });
    expect(patch.spec!.leaders[0].text).toBe('Main meter');
    expect(patch.spec!.leaders[1].text).toBe(SPEC.leaders[1].text);
  });

  it('409 rev-conflict: tells the admin, reloads, keeps what they typed, and the next save uses the new rev', async () => {
    setup();
    m.updateDetail.mockRejectedValueOnce({ status: 409, code: 'rev-conflict', message: 'conflict', entry: { ...E_BOS, rev: 7 } });
    render(<DetailLibraryTab />);
    await openFirst();
    m.getDetail.mockResolvedValue({ entry: { ...E_BOS, rev: 7, summary: 'Someone else wrote this' }, spec: SPEC });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My typed title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByText(/Someone else changed this detail/);
    expect(alert).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText('Summary') as HTMLTextAreaElement).value).toBe('Someone else wrote this'));
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('My typed title');
    m.updateDetail.mockResolvedValueOnce({ entry: { ...E_BOS, rev: 8 }, spec: SPEC });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.updateDetail).toHaveBeenCalledTimes(2));
    expect(m.updateDetail.mock.calls[1][1].rev).toBe(7);
  });

  it('Approve / remove approval sends approved with the rev', async () => {
    setup();
    m.updateDetail.mockResolvedValue({ entry: { ...E_BOS, approved: true, rev: 4 }, spec: SPEC });
    render(<DetailLibraryTab />);
    await openFirst();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await screen.findByRole('button', { name: 'Remove approval' });
    expect(m.updateDetail.mock.calls[0][1]).toMatchObject({ rev: 3, approved: true });
  });

  it('Regenerate sends the known dimension and goes back to the generating skeleton', async () => {
    setup();
    m.regenerateDetail.mockResolvedValue({ ...E_BOS, status: 'generating', rev: 4 });
    render(<DetailLibraryTab />);
    await openFirst();
    fireEvent.change(screen.getByLabelText('Known dimension'), { target: { value: 'gutter box = 48 in' } });
    fireEvent.change(screen.getByLabelText('What is this detail?'), { target: { value: ' Panel lugs ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    await screen.findByTestId('detail-generating');
    expect(m.regenerateDetail).toHaveBeenCalledWith(E_BOS.id, 'gutter box = 48 in', 'Panel lugs');
  });

  it('Delete asks first (no browser confirm), then removes and returns to the list', async () => {
    setup();
    const nativeConfirm = vi.fn();
    vi.stubGlobal('confirm', nativeConfirm);
    m.removeDetail.mockResolvedValue(undefined);
    render(<DetailLibraryTab />);
    await openFirst();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(m.removeDetail).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await screen.findByRole('heading', { name: 'Detail Library' });
    expect(m.removeDetail).toHaveBeenCalledWith(E_BOS.id);
    expect(nativeConfirm).not.toHaveBeenCalled();
    expect(screen.queryByText('BOS wall with gutter box')).toBeNull();
    expect(screen.getByText('Exterior conduit run')).toBeTruthy();
  });

  it('Download DXF loads the writer on demand, passes the photo file name and date, and saves a .dxf blob', async () => {
    setup();
    const blobs: Blob[] = [];
    vi.stubGlobal('URL', { ...URL, createObjectURL: (b: Blob) => (blobs.push(b), 'blob:x'), revokeObjectURL: vi.fn() });
    const names: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    render(<DetailLibraryTab />);
    await openFirst();
    expect(buildDetailDxf).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Download DXF' }));
    await waitFor(() => expect(names).toEqual(['bos-wall-with-gutter-box.dxf']));
    const [spec, opts] = buildDetailDxf.mock.calls[0] as [typeof SPEC, { photoFileName: string; date: string }];
    expect(spec.title).toBe('BOS wall with gutter box');
    expect(opts.photoFileName).toBe('bos-wall-with-gutter-box.jpg');
    expect(opts.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await blobs[0].text()).toBe('DXF-TEXT');
    click.mockRestore();
  });

  it('Download photo saves it under the same base name', async () => {
    setup();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('jpgbytes', { status: 200 })));
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:p', revokeObjectURL: vi.fn() });
    const names: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    render(<DetailLibraryTab />);
    await openFirst();
    fireEvent.click(screen.getByRole('button', { name: 'Download photo' }));
    await waitFor(() => expect(names).toEqual(['bos-wall-with-gutter-box.jpg']));
    click.mockRestore();
  });

  it('failed entry: shows the error and Try again regenerates', async () => {
    const failed = makeEntry({ status: 'failed', error: 'The model could not read the photo.' });
    setup([failed]);
    m.getDetail.mockResolvedValue({ entry: failed, spec: null });
    m.regenerateDetail.mockResolvedValue({ ...failed, status: 'generating', error: undefined, rev: 4 });
    render(<DetailLibraryTab />);
    fireEvent.click(await screen.findByRole('button', { name: /BOS wall/ }));
    await screen.findByTestId('detail-failed');
    expect(screen.getByText('The model could not read the photo.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByTestId('detail-generating');
    expect(m.regenerateDetail).toHaveBeenCalledWith(failed.id, '', '');
  });

  it('a 403 while loading one entry shows the admins-only message', async () => {
    setup();
    render(<DetailLibraryTab />);
    await screen.findByText('Exterior conduit run');
    m.getDetail.mockRejectedValue({ status: 403, message: 'Forbidden' });
    fireEvent.click(screen.getByRole('button', { name: /Exterior conduit run/ }));
    expect((await screen.findByRole('alert')).textContent).toContain('admins only');
  });

  it('shows the detail skeleton while one entry loads', async () => {
    setup();
    render(<DetailLibraryTab />);
    await screen.findByText('Exterior conduit run');
    m.getDetail.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: /Exterior conduit run/ }));
    expect(screen.getByRole('status').textContent).toBe('Loading the detail…');
    expect(document.querySelector('.dlib-pair .skel-bone')).toBeTruthy();
  });

  it('stops polling on unmount', async () => {
    vi.useFakeTimers();
    setup([E_GEN]);
    m.getDetail.mockResolvedValue({ entry: E_GEN, spec: null });
    const { unmount } = render(<DetailLibraryTab />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: /Untitled detail/ }));
    await act(async () => {});
    const before = m.getDetail.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(m.getDetail.mock.calls.length).toBeGreaterThan(before); // it WAS polling
    const polled = m.getDetail.mock.calls.length;
    unmount();
    await vi.advanceTimersByTimeAsync(20000);
    expect(m.getDetail.mock.calls.length).toBe(polled);
  });

  it('typed edits and the open entry survive a layout switch (remount)', async () => {
    setup();
    const first = render(<DetailLibraryTab />);
    await openFirst();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Half typed' } });
    first.unmount();
    render(<DetailLibraryTab />);
    await screen.findByTestId('detail-ready');
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Half typed');
  });
});


// ---- audit fixes -------------------------------------------------------------------------

const ALICE = { username: 'alice', displayName: 'Alice', role: 'admin' as const };
const BOB = { username: 'bob', displayName: 'Bob', role: 'admin' as const };

describe('kept drafts and who can see them', () => {
  it('a kept draft does not revert another admin\'s newer save: only the fields really changed survive', async () => {
    setup();
    m.updateDetail.mockResolvedValue({ entry: { ...E_BOS, rev: 5 }, spec: SPEC });
    render(<DetailLibraryTab />);
    await openFirst();
    fireEvent.change(screen.getByLabelText('Leader label 1'), { target: { value: 'my label edit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to library' }));
    await screen.findByRole('heading', { name: 'Detail Library' });
    // another admin renames it meanwhile -> rev 4
    m.getDetail.mockResolvedValue({ entry: { ...E_BOS, rev: 4, title: 'Renamed by B' }, spec: SPEC });
    fireEvent.click(await screen.findByRole('button', { name: /BOS wall/ }));
    await screen.findByTestId('detail-ready');
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Renamed by B');
    expect((screen.getByLabelText('Leader label 1') as HTMLInputElement).value).toBe('my label edit');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.updateDetail).toHaveBeenCalled());
    const patch = m.updateDetail.mock.calls[0][1];
    expect(patch).toMatchObject({ rev: 4, title: 'Renamed by B' });
    expect(patch.spec!.leaders[0].text).toBe('my label edit');
  });

  it('a kept draft whose leader count changed meanwhile says the label edits were dropped', async () => {
    setup();
    render(<DetailLibraryTab />);
    await openFirst();
    fireEvent.change(screen.getByLabelText('Leader label 1'), { target: { value: 'lost label' } });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Kept title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to library' }));
    await screen.findByRole('heading', { name: 'Detail Library' });
    m.getDetail.mockResolvedValue({ entry: { ...E_BOS, rev: 4 }, spec: { ...SPEC, leaders: SPEC.leaders.slice(1) } });
    fireEvent.click(await screen.findByRole('button', { name: /BOS wall/ }));
    await screen.findByTestId('detail-ready');
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Kept title');
    expect(screen.getByText(/label edits could not be kept/)).toBeTruthy();
  });

  it('409 after the leader count changed says the label edits were dropped (not "still hold your text")', async () => {
    setup();
    m.updateDetail.mockRejectedValueOnce({ status: 409, code: 'rev-conflict', message: 'conflict' });
    render(<DetailLibraryTab />);
    await openFirst();
    m.getDetail.mockResolvedValue({ entry: { ...E_BOS, rev: 7 }, spec: { ...SPEC, leaders: SPEC.leaders.slice(1) } });
    fireEvent.change(screen.getByLabelText('Leader label 1'), { target: { value: 'will be dropped' } });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My typed title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/label edits could not be kept/);
    expect(screen.queryByText(/still hold your text/)).toBeNull();
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('My typed title');
  });

  it('the open entry and typed text do not leak to the next user after logout/login in the same tab', async () => {
    setup();
    saveSession(ALICE);
    const a = render(<DetailLibraryTab />);
    await openFirst();
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'A typed this, never saved' } });
    a.unmount();
    // A different person signs in WITHOUT anything calling resetDetailMemory (a missed path): memory is keyed by username
    saveSession(BOB);
    render(<DetailLibraryTab />);
    expect(await screen.findByRole('heading', { name: 'Detail Library' })).toBeTruthy();
    expect(screen.queryByTestId('detail-ready')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /BOS wall/ }));
    await screen.findByTestId('detail-ready');
    expect((screen.getByLabelText('Summary') as HTMLTextAreaElement).value).toBe(E_BOS.summary);
    cleanup();
    // and the logout path itself forgets everything, even for the same username
    saveSession(ALICE);
    render(<DetailLibraryTab />);
    await screen.findByTestId('detail-ready'); // Alice's own memory is intact until a logout
    cleanup();
    resetDetailMemory();
    render(<DetailLibraryTab />);
    expect(await screen.findByRole('heading', { name: 'Detail Library' })).toBeTruthy();
  });
});

describe('gone, forbidden and signed out', () => {
  it('an entry deleted elsewhere while generating: says so, stops polling, offers Back to the library', async () => {
    vi.useFakeTimers();
    m.listDetails.mockResolvedValue([E_GEN]);
    m.getDetailConfig.mockResolvedValue(LIVE);
    m.getDetail.mockResolvedValueOnce({ entry: E_GEN, spec: null });
    render(<DetailLibraryTab />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: /Untitled detail/ }));
    await act(async () => {});
    expect(screen.getByTestId('detail-generating')).toBeTruthy();
    m.getDetail.mockRejectedValue({ status: 404, message: 'not found' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.getByRole('alert').textContent).toBe('This detail no longer exists.');
    expect(screen.queryByTestId('detail-generating')).toBeNull();
    const calls = m.getDetail.mock.calls.length;
    const listCalls = m.listDetails.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(m.getDetail.mock.calls.length).toBe(calls);
    expect(m.listDetails.mock.calls.length).toBe(listCalls);
    m.listDetails.mockResolvedValue([]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Back to library' }));
    });
    expect(screen.getByRole('heading', { name: 'Detail Library' })).toBeTruthy();
    expect(screen.queryByText(/Untitled detail/)).toBeNull();
  });

  it('403 while a row is generating: the admins-only note shows and list polling stops; a Try again that works clears it', async () => {
    vi.useFakeTimers();
    m.listDetails.mockResolvedValueOnce([E_GEN]);
    m.getDetailConfig.mockResolvedValue(LIVE);
    render(<DetailLibraryTab />);
    await act(async () => {});
    m.listDetails.mockRejectedValue({ status: 403, message: 'Forbidden' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.getByRole('alert').textContent).toContain('admins only');
    const n = m.listDetails.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(m.listDetails.mock.calls.length).toBe(n);
    m.listDetails.mockResolvedValue([E_BOS]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    expect(screen.queryByText(/admins only/)).toBeNull();
    expect(screen.getByText('BOS wall with gutter box')).toBeTruthy();
  });

  it('401 (expired session) is not the admins-only text, is not sticky, and recovers by itself after sign-in', async () => {
    vi.useFakeTimers();
    m.listDetails.mockRejectedValue({ status: 401, message: 'Unauthorized' });
    m.getDetailConfig.mockRejectedValue({ status: 401, message: 'Unauthorized' });
    render(<DetailLibraryTab />);
    await act(async () => {});
    const note = screen.getByRole('alert').textContent!;
    expect(note).toContain('session has expired');
    expect(note).not.toContain('admins only');
    // they sign in again (the overlay closes); the next check works
    m.listDetails.mockResolvedValue([E_BOS]);
    m.getDetailConfig.mockResolvedValue(LIVE);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.queryByText(/session has expired/)).toBeNull();
    expect(screen.getByText('BOS wall with gutter box')).toBeTruthy();
  });

  it('a 401 while loading one entry is the sign-in message too', async () => {
    setup();
    render(<DetailLibraryTab />);
    await screen.findByText('Exterior conduit run');
    m.getDetail.mockRejectedValue({ status: 401, message: 'Unauthorized' });
    fireEvent.click(screen.getByRole('button', { name: /Exterior conduit run/ }));
    const note = (await screen.findByRole('alert')).textContent!;
    expect(note).toContain('session has expired');
    expect(note).not.toContain('admins only');
  });
});

describe('uploads need known settings', () => {
  it('stay off while the settings are loading, and once they failed (plain retryable message)', async () => {
    m.listDetails.mockResolvedValue([]);
    let release!: (c: api.DetailConfig) => void;
    m.getDetailConfig.mockReturnValue(new Promise((r) => (release = r)));
    render(<DetailLibraryTab />);
    await screen.findByText(/No details yet/);
    expect((screen.getByRole('button', { name: 'Choose a photo' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => release(LIVE));
    expect((screen.getByRole('button', { name: 'Choose a photo' }) as HTMLButtonElement).disabled).toBe(false);
    cleanup();

    m.getDetailConfig.mockRejectedValue({ status: 500, message: 'boom' });
    render(<DetailLibraryTab />);
    const msg = await screen.findByTestId('detail-config-error');
    expect(msg.textContent).toContain('Could not check the AI settings');
    expect((screen.getByRole('button', { name: 'Choose a photo' }) as HTMLButtonElement).disabled).toBe(true);
    m.getDetailConfig.mockResolvedValue(LIVE);
    await act(async () => {
      fireEvent.click(within(msg).getByRole('button', { name: 'Try again' }));
    });
    expect(screen.queryByTestId('detail-config-error')).toBeNull();
    expect((screen.getByRole('button', { name: 'Choose a photo' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('the usage line is refreshed after Regenerate and after the list reloads', async () => {
    setup();
    m.regenerateDetail.mockResolvedValue({ ...E_BOS, status: 'generating', rev: 4 });
    render(<DetailLibraryTab />);
    await openFirst();
    const before = m.getDetailConfig.mock.calls.length;
    m.getDetailConfig.mockResolvedValue({ ...LIVE, usedToday: 5 });
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    await screen.findByTestId('detail-generating');
    await waitFor(() => expect(m.getDetailConfig.mock.calls.length).toBe(before + 1));
    m.getDetail.mockResolvedValue({ entry: { ...E_BOS, status: 'generating', rev: 4 }, spec: null });
    fireEvent.click(screen.getByRole('button', { name: 'Back to library' }));
    expect(await screen.findByText('5 of 30 generations used today, 25 left.')).toBeTruthy();
  });
});

describe('polling', () => {
  it('never overlaps: a slow list request is awaited before the next one is scheduled', async () => {
    vi.useFakeTimers();
    m.getDetailConfig.mockResolvedValue(LIVE);
    m.listDetails.mockResolvedValueOnce([E_GEN]);
    render(<DetailLibraryTab />);
    await act(async () => {});
    let release!: (v: (typeof E_GEN)[]) => void;
    m.listDetails.mockReturnValueOnce(new Promise((r) => (release = r)));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000);
    });
    expect(m.listDetails).toHaveBeenCalledTimes(2); // initial + the one still in flight
    m.listDetails.mockResolvedValue([E_GEN]);
    await act(async () => release([E_GEN]));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(m.listDetails).toHaveBeenCalledTimes(3);
  });

  it('does not poll the list while a detail is open, and does not poll at all while the page is hidden; one refresh on return', async () => {
    vi.useFakeTimers();
    setup([E_GEN]);
    m.getDetail.mockResolvedValue({ entry: E_GEN, spec: null });
    render(<DetailLibraryTab />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: /Untitled detail/ }));
    await act(async () => {});
    const list = m.listDetails.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(m.listDetails.mock.calls.length).toBe(list); // only the detail polls
    let hidden = true;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    try {
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(0);
      });
      const calls = m.getDetail.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120000);
      });
      expect(m.getDetail.mock.calls.length).toBe(calls); // stopped, not slowed
      hidden = false;
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(m.getDetail.mock.calls.length).toBe(calls + 1);
    } finally {
      delete (document as unknown as { hidden?: boolean }).hidden;
    }
  });
});

describe('enlarge, focus, confirms', () => {
  it('Enlarge opens a full-screen, zoomable, closable drawing and returns focus to where it was', async () => {
    setup();
    render(<DetailLibraryTab />);
    await openFirst();
    const trigger = screen.getByRole('button', { name: 'Enlarge drawing' });
    fireEvent.click(trigger);
    const dlg = screen.getByRole('dialog');
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(within(dlg).getByRole('img', { name: /drawing preview/ })).toBeTruthy();
    expect(document.activeElement).toBe(within(dlg).getByRole('button', { name: 'Close' }));
    const body = dlg.querySelector('.dlib-zoom-body') as HTMLElement;
    expect(body.style.getPropertyValue('--dlib-z')).toBe('1');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Zoom in' }));
    expect(body.style.getPropertyValue('--dlib-z')).toBe('2');
    fireEvent.keyDown(dlg, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    // tapping the drawing itself opens it too
    fireEvent.click(document.querySelector('.dlib-preview')!);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('focus goes to the heading when a detail opens and back to its row when it closes', async () => {
    setup();
    render(<DetailLibraryTab />);
    await openFirst();
    await waitFor(() => expect(document.activeElement?.tagName).toBe('H2'));
    expect(document.activeElement?.textContent).toBe('BOS wall with gutter box');
    fireEvent.click(screen.getByRole('button', { name: 'Back to library' }));
    await screen.findByRole('heading', { name: 'Detail Library' });
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.dlibRow).toBe(E_BOS.id));
  });

  it('the Delete confirm takes focus on Cancel; cancelling gives focus back to Delete', async () => {
    setup();
    render(<DetailLibraryTab />);
    await openFirst();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dlg = screen.getByRole('alertdialog');
    expect(document.activeElement).toBe(within(dlg).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' }));
  });
});

describe('regenerate and the failed state', () => {
  it('asks first (inline, no browser confirm) when approved or edited; the answer from the server shows approval cleared', async () => {
    const approved = makeEntry({ approved: true });
    setup([approved]);
    const nativeConfirm = vi.fn();
    vi.stubGlobal('confirm', nativeConfirm);
    m.regenerateDetail.mockResolvedValue({ ...approved, approved: false, status: 'ready', rev: 4 });
    m.getDetail.mockResolvedValue({ entry: approved, spec: SPEC });
    render(<DetailLibraryTab />);
    await openFirst();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    expect(m.regenerateDetail).not.toHaveBeenCalled();
    const dlg = screen.getByRole('alertdialog', { name: 'Confirm regenerate' });
    expect(dlg.textContent).toContain('removes the approval');
    expect(dlg.textContent).not.toContain('unsaved edits');
    expect(document.activeElement).toBe(within(dlg).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    expect(m.regenerateDetail).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'edited' } });
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    expect(screen.getByRole('alertdialog', { name: 'Confirm regenerate' }).textContent).toContain('removes the approval and drops your unsaved edits');
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(m.regenerateDetail).toHaveBeenCalledTimes(1));
    expect(nativeConfirm).not.toHaveBeenCalled();
    // the server's answer (approval cleared) is what the screen shows
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(screen.getByText('Draft')).toBeTruthy();
  });

  it('a plain draft with no edits regenerates straight away', async () => {
    setup();
    m.regenerateDetail.mockResolvedValue({ ...E_BOS, status: 'generating', rev: 4 });
    render(<DetailLibraryTab />);
    await openFirst();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    await screen.findByTestId('detail-generating');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('the failed state has a Known dimension field and Try again carries it', async () => {
    const failed = makeEntry({ status: 'failed', error: 'The model could not read the photo.' });
    setup([failed]);
    m.getDetail.mockResolvedValue({ entry: failed, spec: null });
    m.regenerateDetail.mockResolvedValue({ ...failed, status: 'generating', error: undefined, rev: 4 });
    render(<DetailLibraryTab />);
    fireEvent.click(await screen.findByRole('button', { name: /BOS wall/ }));
    await screen.findByTestId('detail-failed');
    fireEvent.change(screen.getByLabelText('Known dimension'), { target: { value: 'door = 80 in' } });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByTestId('detail-generating');
    expect(m.regenerateDetail).toHaveBeenCalledWith(failed.id, 'door = 80 in', '');
  });
});

describe('preview and downloads', () => {
  it('the preview shows the same date the DXF gets', async () => {
    setup();
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<DetailLibraryTab />);
    await openFirst();
    expect(document.querySelector('svg.dpv')!.textContent).toContain(todayIso());
    fireEvent.click(screen.getByRole('button', { name: 'Download DXF' }));
    await waitFor(() => expect(buildDetailDxf).toHaveBeenCalled());
    expect((buildDetailDxf.mock.calls[0][1] as { date: string }).date).toBe(todayIso());
    click.mockRestore();
  });

  it('file names keep unicode letters and digits instead of collapsing to detail', () => {
    expect(detailBaseName('تفصيل لوحة الكهرباء 12')).toBe('تفصيل-لوحة-الكهرباء-12');
    expect(detailBaseName('BOS wall: 48" box')).toBe('bos-wall-48-box');
    expect(detailBaseName('Détail façade')).toBe('détail-façade');
    expect(detailBaseName('***')).toBe('detail');
  });

  it('blob URLs are revoked no sooner than 30 s after the download starts', async () => {
    setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const revoke = vi.fn();
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:x', revokeObjectURL: revoke });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('jpg', { status: 200 })));
    const { downloadPhoto } = await import('../lib/useDetailLibrary');
    await downloadPhoto('d_1', 'x');
    await vi.advanceTimersByTimeAsync(29000);
    expect(revoke).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(revoke).toHaveBeenCalledWith('blob:x');
    click.mockRestore();
  });

  it('on a phone with file sharing, the file goes through the share sheet (not an anchor download)', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(max-width: 480px)', media: q, addEventListener() {}, removeEventListener() {} }));
    const share = vi.fn(async () => {});
    const nav = navigator as unknown as Record<string, unknown>;
    nav.share = share;
    nav.canShare = () => true;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('jpg', { status: 200 })));
    try {
      const { downloadPhoto } = await import('../lib/useDetailLibrary');
      await downloadPhoto('d_1', 'Wall box');
      expect(share).toHaveBeenCalledTimes(1);
      const arg = (share.mock.calls[0] as unknown as [{ files: File[] }])[0];
      expect(arg.files[0].name).toBe('wall-box.jpg');
      expect(click).not.toHaveBeenCalled();
      // a browser that cannot share files falls back to the download
      nav.canShare = () => false;
      vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() });
      await downloadPhoto('d_1', 'Wall box');
      expect(click).toHaveBeenCalledTimes(1);
    } finally {
      delete nav.share;
      delete nav.canShare;
      click.mockRestore();
    }
  });
});
