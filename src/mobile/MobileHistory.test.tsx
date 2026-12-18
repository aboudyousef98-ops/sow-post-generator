// @vitest-environment jsdom
// Phone History (parity 1.8): posted records, newest first, read-only review,
// Copy again (frozen html + plain), incremental list, empty state, skeleton.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeRecord } from '../lib/__fixtures__/makeRecord';
import { defaultSettings } from '../lib/storage';
import type { PostRecord } from '../types';
import MobileHistory, { HISTORY_PAGE } from './MobileHistory';

function posted(id: string, name: string, postedAt: string, over: Partial<PostRecord> = {}): PostRecord {
  const r = makeRecord({
    id,
    status: 'posted',
    postedAt,
    finalText: `FROZEN TEXT ${name}`,
    finalHtml: `<p>FROZEN HTML ${name}</p>`,
    ...over,
  });
  r.sf = { ...r.sf, customerName: name };
  return r;
}

const readBlob = (b: Blob) =>
  new Promise<string>((res) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.readAsText(b);
  });

let writes: Record<string, string>[] = [];
const toasts: string[] = [];

function mount(records: PostRecord[], extra: { loading?: boolean } = {}) {
  render(
    <MobileHistory
      records={records}
      settings={defaultSettings()}
      switcher={<div>SWITCH</div>}
      toast={(t) => toasts.push(t)}
      {...extra}
    />,
  );
}

describe('MobileHistory', () => {
  beforeEach(() => {
    writes = [];
    toasts.length = 0;
    vi.stubGlobal('ClipboardItem', class {
      constructor(public data: Record<string, Blob>) {}
    });
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: {
        write: vi.fn(async (items: { data: Record<string, Blob> }[]) => {
          const out: Record<string, string> = {};
          for (const [k, v] of Object.entries(items[0].data)) out[k] = await readBlob(v);
          writes.push(out);
        }),
        writeText: vi.fn(async () => {}),
      },
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('lists only posted, non-deleted records, newest posted first', () => {
    mount([
      posted('a', 'Alpha Old', '2026-12-01T10:00:00.000Z'),
      posted('b', 'Bravo New', '2026-12-10T10:00:00.000Z'),
      posted('c', 'Charlie Deleted', '2026-12-12T10:00:00.000Z', { deletedAt: '2026-12-13T00:00:00.000Z' }),
      makeRecord({ id: 'd', status: 'draft' }),
    ]);
    const names = [...document.querySelectorAll('.m-draft-name')].map((e) => e.textContent);
    expect(names).toEqual(['Bravo New', 'Alpha Old']);
    expect(screen.queryByText('Charlie Deleted')).toBeNull();
  });

  it('search narrows by customer name', () => {
    mount([posted('a', 'Alpha', '2026-12-01T10:00:00.000Z'), posted('b', 'Bravo', '2026-12-02T10:00:00.000Z')]);
    fireEvent.change(screen.getByLabelText('Search history'), { target: { value: 'brav' } });
    expect(screen.getByText('Bravo')).toBeTruthy();
    expect(screen.queryByText('Alpha')).toBeNull();
    fireEvent.change(screen.getByLabelText('Search history'), { target: { value: 'zzz' } });
    expect(screen.getByText(/matches/)).toBeTruthy();
  });

  it('opens a read-only review of the FROZEN post; Copy again writes html + plain', async () => {
    mount([posted('a', 'Alpha', '2026-12-01T10:00:00.000Z')]);
    fireEvent.click(screen.getByText('Alpha'));
    expect(screen.getByText('FROZEN TEXT Alpha')).toBeTruthy();
    expect(document.querySelector('textarea, input[type="text"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Copy again' }));
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0]).toEqual({ 'text/html': '<p>FROZEN HTML Alpha</p>', 'text/plain': 'FROZEN TEXT Alpha' });
    expect(toasts.some((t) => /^Copied\./.test(t))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Copy plain text' }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith('FROZEN TEXT Alpha'));
  });

  it('Back returns to the list', () => {
    mount([posted('a', 'Alpha', '2026-12-01T10:00:00.000Z')]);
    fireEvent.click(screen.getByText('Alpha'));
    fireEvent.click(screen.getByRole('button', { name: /History/ }));
    expect(screen.getByLabelText('Search history')).toBeTruthy();
  });

  it('renders the first page and "Show older" reveals the rest', () => {
    const many = Array.from({ length: HISTORY_PAGE + 5 }, (_, i) =>
      posted(`p${i}`, `Cust ${String(i).padStart(3, '0')}`, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()),
    );
    mount(many);
    expect(document.querySelectorAll('.m-draft-card').length).toBe(HISTORY_PAGE);
    fireEvent.click(screen.getByRole('button', { name: /Show older \(5 more\)/ }));
    expect(document.querySelectorAll('.m-draft-card').length).toBe(HISTORY_PAGE + 5);
    expect(screen.queryByRole('button', { name: /Show older/ })).toBeNull();
  });

  it('shows an empty state', () => {
    mount([makeRecord({ id: 'd', status: 'draft' })]);
    expect(screen.getByText(/Nothing posted yet/)).toBeTruthy();
  });

  it('loading shows a skeleton with role=status text, and no list', () => {
    mount([posted('a', 'Alpha', '2026-12-01T10:00:00.000Z')], { loading: true });
    expect(within(screen.getByRole('status')).getByText('Loading history…')).toBeTruthy();
    expect(document.querySelectorAll('.skel-bone').length).toBeGreaterThan(0);
    expect(screen.queryByText('Alpha')).toBeNull();
  });
});
