// @vitest-environment jsdom
// Detail Library (web): list + skeleton, banners, search/filter, upload ->
// generating -> ready, edit/save with rev, 409, regenerate, approve, delete,
// downloads, failed state, forbidden, polling, and surviving a remount.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../lib/detailApi';
import { resetDetailMemory } from '../lib/useDetailLibrary';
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
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('list', () => {
  it('shows the list skeleton (announced once) and then the rows', async () => {
    let release!: (v: typeof E_BOS[]) => void;
    m.listDetails.mockReturnValue(new Promise((r) => (release = r)));
    m.getDetailConfig.mockResolvedValue(LIVE);
    render(<DetailLibraryTab />);
    expect(screen.getByRole('status').textContent).toBe('Loading the detail library…');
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
    expect(search.type).toBe('search'); // the layout latch never holds a switch for it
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
    expect(b.textContent).toBe('Mock mode: no AI key is set, so every photo returns the same sample drawing.');
    expect(screen.getByText('4 of 30 generations used today, 26 left.')).toBeTruthy();
  });

  it('off: "AI not configured" and uploads disabled', async () => {
    setup([], { ai: 'off', dailyCap: 30, usedToday: 0 });
    render(<DetailLibraryTab />);
    expect((await screen.findByTestId('detail-off-banner')).textContent).toContain('AI not configured');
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
    const file = new File(['x'], 'p.jpg', { type: 'image/jpeg' });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Choose a photo'), { target: { files: [file] } });
    });
    expect(m.createDetail).toHaveBeenCalledWith({
      photoDataUrl: 'data:image/jpeg;base64,AAAA',
      thumbDataUrl: 'data:image/jpeg;base64,BBBB',
      knownDimension: 'gutter box = 48 in',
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
    expect(screen.getByLabelText('Title').closest('[data-autosaved]')).toBeNull();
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
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    await screen.findByTestId('detail-generating');
    expect(m.regenerateDetail).toHaveBeenCalledWith(E_BOS.id, 'gutter box = 48 in');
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
    expect(m.regenerateDetail).toHaveBeenCalledWith(failed.id, '');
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
    unmount();
    await vi.advanceTimersByTimeAsync(20000);
    expect(m.getDetail.mock.calls.length).toBe(before);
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
