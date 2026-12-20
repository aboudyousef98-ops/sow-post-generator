// @vitest-environment jsdom
// Detail Library on the phone: the "Details" segment is admin-only, both
// capture buttons exist with the right input attributes, and the same actions
// work (list, search, open, edit + save with rev, regenerate, approve,
// delete, DXF + photo download).

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { E_BOS, E_EXT, E_GEN, SPEC } from '../components/detailTestKit';
import * as api from '../lib/detailApi';
import { emptyBoard } from '../lib/board';
import { defaultSettings } from '../lib/storage';
import { todayIso } from '../lib/dates';
import { resetDetailMemory } from '../lib/useDetailLibrary';
import type { Session } from '../types';
import MobileAdmin from './MobileAdmin';
import MobileDetails from './MobileDetails';

vi.mock('../lib/detailApi', async () => (await import('../components/detailTestKit')).detailApiMock());
vi.mock('../lib/image', async (orig) => ({
  ...(await orig<typeof import('../lib/image')>()),
  prepareDetailPhoto: vi.fn(async () => ({ photoDataUrl: 'data:image/jpeg;base64,AAAA', thumbDataUrl: 'data:image/jpeg;base64,BBBB' })),
}));
const buildDetailDxf = vi.fn<(...a: unknown[]) => string>(() => 'DXF-TEXT');
vi.mock('../lib/detail/dxf', () => ({ buildDetailDxf: (...a: unknown[]) => buildDetailDxf(...a) }));

const m = vi.mocked(api);
const ADMIN: Session = { username: 'aboudyousef', displayName: 'Aboud Yousef', role: 'admin' };
const MEMBER: Session = { username: 'omar', displayName: 'Omar Rajab', role: 'member' };

function admin(session: Session) {
  return (
    <MobileAdmin
      session={session}
      onLogout={() => {}}
      settings={defaultSettings()}
      setSettings={() => {}}
      records={[]}
      setRecords={() => {}}
      ahjs={[]}
      setAhjs={() => {}}
      board={emptyBoard()}
      sync={{ state: 'synced' } as never}
      toast={() => {}}
    />
  );
}

beforeEach(() => {
  resetDetailMemory();
  Object.values(m).forEach((f) => typeof f === 'function' && 'mockReset' in f && (f as ReturnType<typeof vi.fn>).mockReset());
  buildDetailDxf.mockClear();
  m.listDetails.mockResolvedValue([E_BOS, E_EXT]);
  m.getAiKeyStatus.mockResolvedValue({ saved: false, source: 'none', ai: 'live' });
  m.getDetailConfig.mockResolvedValue({ ai: 'live', dailyCap: 30, usedToday: 2 });
  m.getDetail.mockImplementation(async (id: string) => ({ entry: [E_BOS, E_EXT].find((e) => e.id === id) ?? E_BOS, spec: SPEC }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Admin › Details segment', () => {
  it('an admin gets the Details segment; a member does not', async () => {
    render(admin(ADMIN));
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(await screen.findByText('Exterior conduit run')).toBeTruthy();
    cleanup();
    render(admin(MEMBER));
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
    // give any (wrongly) started fetch time to happen, then check: only the admin's visit loaded anything
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(m.listDetails).toHaveBeenCalledTimes(1);
    expect(m.getDetailConfig).toHaveBeenCalledTimes(1);
  });
});

describe('MobileDetails', () => {
  it('has two capture inputs: camera (capture=environment) and gallery (no capture)', async () => {
    render(<MobileDetails />);
    await screen.findByText('Exterior conduit run');
    expect(screen.getByRole('button', { name: 'Take photo' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Choose from gallery' })).toBeTruthy();
    const cam = screen.getByLabelText('Take photo input') as HTMLInputElement;
    const gal = screen.getByLabelText('Choose from gallery input') as HTMLInputElement;
    expect(cam.type).toBe('file');
    expect(cam.getAttribute('accept')).toBe('image/*');
    expect(cam.getAttribute('capture')).toBe('environment');
    expect(gal.getAttribute('accept')).toBe('image/*');
    expect(gal.hasAttribute('capture')).toBe(false);
  });

  it('shows the list skeleton first, then rows; search is type=search', async () => {
    let release!: (v: (typeof E_BOS)[]) => void;
    m.listDetails.mockReturnValue(new Promise((r) => (release = r)));
    render(<MobileDetails />);
    expect(screen.getByText('Loading the detail library…').getAttribute('role')).toBe('status');
    await act(async () => release([E_BOS, E_EXT]));
    expect(screen.queryByRole('status')).toBeNull();
    const search = screen.getByLabelText('Search the library') as HTMLInputElement;
    expect(search.type).toBe('search');
    fireEvent.change(search, { target: { value: 'lakeview' } });
    expect(screen.queryByText('BOS wall with gutter box')).toBeNull();
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Filter by category'), { target: { value: 'BOS' } });
    expect(screen.queryByText('Exterior conduit run')).toBeNull();
  });

  it('mock and off banners; off disables both capture buttons', async () => {
    m.getDetailConfig.mockResolvedValue({ ai: 'mock', dailyCap: 30, usedToday: 0 });
    render(<MobileDetails />);
    expect((await screen.findByTestId('detail-mock-banner')).textContent).toContain('every photo returns the same sample drawing');
    cleanup();
    m.getDetailConfig.mockResolvedValue({ ai: 'off', dailyCap: 30, usedToday: 0 });
    render(<MobileDetails />);
    await screen.findByTestId('detail-off-banner');
    expect((screen.getByRole('button', { name: 'Take photo' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Choose from gallery' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a photo from the camera input uploads with the known dimension and opens the generating view', async () => {
    m.createDetail.mockResolvedValue(E_GEN);
    m.getDetail.mockResolvedValue({ entry: E_GEN, spec: null });
    render(<MobileDetails />);
    await screen.findByText('Exterior conduit run');
    fireEvent.change(screen.getByLabelText(/Known dimension/), { target: { value: 'door = 36 in' } });
    const box = screen.getByLabelText('What is this detail?') as HTMLTextAreaElement;
    expect(box.maxLength).toBe(500);
    fireEvent.change(box, { target: { value: 'Main panel lugs' } });
    fireEvent.change(screen.getByLabelText('Take photo input'), { target: { files: [new File(['x'], 'c.jpg', { type: 'image/jpeg' })] } });
    await screen.findByTestId('detail-generating');
    expect(m.createDetail).toHaveBeenCalledWith(expect.objectContaining({ knownDimension: 'door = 36 in', description: 'Main panel lugs', photoDataUrl: 'data:image/jpeg;base64,AAAA' }));
    expect(screen.getByRole('status').textContent).toContain('Generating the drawing');
  });

  it('a photo from the gallery input uploads too', async () => {
    m.createDetail.mockResolvedValue(E_GEN);
    m.getDetail.mockResolvedValue({ entry: E_GEN, spec: null });
    render(<MobileDetails />);
    await screen.findByText('Exterior conduit run');
    fireEvent.change(screen.getByLabelText('Choose from gallery input'), { target: { files: [new File(['x'], 'g.jpg', { type: 'image/jpeg' })] } });
    await screen.findByTestId('detail-generating');
    expect(m.createDetail).toHaveBeenCalledTimes(1);
  });

  it('opens an entry: preview, edit + save with rev, approve, regenerate, delete', async () => {
    m.updateDetail.mockResolvedValue({ entry: { ...E_BOS, title: 'Phone title', rev: 4 }, spec: SPEC });
    m.regenerateDetail.mockResolvedValue({ ...E_BOS, status: 'generating', rev: 5 });
    render(<MobileDetails />);
    fireEvent.click(await screen.findByRole('button', { name: /BOS wall with gutter box/ }));
    await screen.findByTestId('detail-ready');
    expect(screen.getByRole('img', { name: 'BOS wall with gutter box drawing preview' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Phone title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    expect(m.updateDetail.mock.calls[0][1]).toMatchObject({ rev: 3, title: 'Phone title' });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(m.updateDetail).toHaveBeenCalledTimes(2));
    expect(m.updateDetail.mock.calls[1][1]).toMatchObject({ approved: true });
    fireEvent.change(screen.getByLabelText('Known dimension'), { target: { value: 'x = 1 in' } });
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    await screen.findByTestId('detail-generating');
    expect(m.regenerateDetail).toHaveBeenCalledWith(E_BOS.id, 'x = 1 in', '');
  });

  it('delete asks first, then removes', async () => {
    m.removeDetail.mockResolvedValue(undefined);
    render(<MobileDetails />);
    fireEvent.click(await screen.findByRole('button', { name: /BOS wall with gutter box/ }));
    await screen.findByTestId('detail-ready');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(m.removeDetail).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await screen.findByLabelText('Search the library');
    expect(m.removeDetail).toHaveBeenCalledWith(E_BOS.id);
    expect(screen.queryByText('BOS wall with gutter box')).toBeNull();
  });

  it('downloads the DXF (writer loaded on demand) and the photo', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('jpg', { status: 200 })));
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() });
    const names: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    render(<MobileDetails />);
    fireEvent.click(await screen.findByRole('button', { name: /BOS wall with gutter box/ }));
    await screen.findByTestId('detail-ready');
    fireEvent.click(screen.getByRole('button', { name: 'Download DXF' }));
    await waitFor(() => expect(names).toContain('bos-wall-with-gutter-box.dxf'));
    fireEvent.click(screen.getByRole('button', { name: 'Download photo' }));
    await waitFor(() => expect(names).toContain('bos-wall-with-gutter-box.jpg'));
    expect(buildDetailDxf).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });

  it('a 403 shows the admins-only message', async () => {
    m.listDetails.mockRejectedValue({ status: 403, message: 'no' });
    render(<MobileDetails />);
    expect((await screen.findByRole('alert')).textContent).toContain('admins only');
  });
});

describe('MobileDetails: audit fixes (same behaviour as the web tab)', () => {
  it('a kept draft does not revert another admin\'s newer save', async () => {
    m.updateDetail.mockResolvedValue({ entry: { ...E_BOS, rev: 5 }, spec: SPEC });
    render(<MobileDetails />);
    fireEvent.click(await screen.findByRole('button', { name: /BOS wall/ }));
    await screen.findByTestId('detail-ready');
    fireEvent.change(screen.getByLabelText('Leader label 1'), { target: { value: 'phone label edit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to library' }));
    await screen.findByLabelText('Search the library');
    m.getDetail.mockResolvedValue({ entry: { ...E_BOS, rev: 4, title: 'Renamed by B' }, spec: SPEC });
    fireEvent.click(await screen.findByRole('button', { name: /BOS wall/ }));
    await screen.findByTestId('detail-ready');
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Renamed by B');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.updateDetail).toHaveBeenCalled());
    expect(m.updateDetail.mock.calls[0][1]).toMatchObject({ rev: 4, title: 'Renamed by B' });
  });

  it('an entry deleted elsewhere while generating says so and stops polling', async () => {
    vi.useFakeTimers();
    try {
      m.listDetails.mockResolvedValue([E_GEN]);
      m.getDetail.mockResolvedValueOnce({ entry: E_GEN, spec: null });
      render(<MobileDetails />);
      await act(async () => {});
      fireEvent.click(screen.getByRole('button', { name: /Untitled detail/ }));
      await act(async () => {});
      m.getDetail.mockRejectedValue({ status: 404, message: 'gone' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(screen.getByRole('alert').textContent).toBe('This detail no longer exists.');
      const n = m.getDetail.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30000);
      });
      expect(m.getDetail.mock.calls.length).toBe(n);
      expect(screen.getByRole('button', { name: 'Back to library' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('403 stops list polling; 401 gets its own message', async () => {
    vi.useFakeTimers();
    try {
      m.listDetails.mockResolvedValueOnce([E_GEN]);
      render(<MobileDetails />);
      await act(async () => {});
      m.listDetails.mockRejectedValue({ status: 403, message: 'no' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(screen.getByRole('alert').textContent).toContain('admins only');
      const n = m.listDetails.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60000);
      });
      expect(m.listDetails.mock.calls.length).toBe(n);
      cleanup();
      m.listDetails.mockRejectedValue({ status: 401, message: 'no' });
      render(<MobileDetails />);
      await act(async () => {});
      expect(screen.getByRole('alert').textContent).toContain('session has expired');
    } finally {
      vi.useRealTimers();
    }
  });

  it('capture buttons are off until the settings load, and when they fail a retryable message shows', async () => {
    m.getDetailConfig.mockRejectedValue({ status: 500, message: 'x' });
    render(<MobileDetails />);
    const msg = await screen.findByTestId('detail-config-error');
    expect((screen.getByRole('button', { name: 'Take photo' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Choose from gallery' }) as HTMLButtonElement).disabled).toBe(true);
    m.getDetailConfig.mockResolvedValue({ ai: 'live', dailyCap: 30, usedToday: 2 });
    await act(async () => {
      fireEvent.click(within(msg).getByRole('button', { name: 'Try again' }));
    });
    expect((screen.getByRole('button', { name: 'Take photo' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('Regenerate asks first on an approved entry; the drawing opens full screen; the preview date matches the DXF', async () => {
    const approved = { ...E_BOS, approved: true };
    m.getDetail.mockResolvedValue({ entry: approved, spec: SPEC });
    m.listDetails.mockResolvedValue([approved]);
    m.regenerateDetail.mockResolvedValue({ ...approved, approved: false, status: 'generating', rev: 4 });
    render(<MobileDetails />);
    fireEvent.click(await screen.findByRole('button', { name: /BOS wall/ }));
    await screen.findByTestId('detail-ready');
    expect(document.querySelector('svg.dpv')!.textContent).toContain(todayIso());
    expect(document.querySelector('svg.dpv')!.getAttribute('direction')).toBe('ltr');
    fireEvent.click(screen.getByRole('button', { name: 'Enlarge drawing' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    expect(m.regenerateDetail).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Confirm regenerate' })).getByRole('button', { name: 'Regenerate' }));
    await screen.findByTestId('detail-generating');
    expect(m.regenerateDetail).toHaveBeenCalledTimes(1);
  });
});
