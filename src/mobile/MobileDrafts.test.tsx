// @vitest-environment jsdom
// Phone Drafts: Copy for Slack runs the pre-post note check and copies rich +
// plain text (phone parity 1.7); the Drafts | History switch (parity 1.8).

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeRecord } from '../lib/__fixtures__/makeRecord';
import { defaultSettings } from '../lib/storage';
import { buildPostHtml, buildPostText } from '../lib/template';
import type { Ahj, AhjPost, PostRecord } from '../types';
import MobileDrafts from './MobileDrafts';

const T = '2026-10-08T09:00:00.000Z';
const noteCheckMock = vi.fn();
vi.mock('../lib/api', () => ({ noteCheck: (...a: unknown[]) => noteCheckMock(...a) }));

function note(id: string, text: string): AhjPost {
  return { id, text, by: 'Aboud Yousef', at: T, history: [], pinned: false, updatedAt: T };
}
const harris: Ahj = {
  id: 'a1',
  name: 'Harris County',
  aliases: [],
  kind: 'ahj',
  posts: [note('n-trench', 'Trench depth minimum 24 inches.')],
  updatedAt: T,
  schemaVersion: 1,
};
const TRENCH_HIT = { hits: [{ lineId: 'n-trench#0', why: 'post mentions trenching', trigger: 'trench along the fence' }], model: 'm', ms: 1 };

function draft(over: Partial<PostRecord> = {}): PostRecord {
  const r = makeRecord({
    id: 'd1',
    notes: { layout: '', siteSurvey: 'We will trench along the fence.', design: '', homeowner: '' },
    ...over,
  });
  r.sf = { ...r.sf, jurisdiction: 'Harris County' };
  return r;
}

const readBlob = (b: Blob) =>
  new Promise<string>((res) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.readAsText(b);
  });

let writes: Record<string, string>[] = [];
let order: string[] = [];
const toasts: string[] = [];
const stamp = vi.fn();

function mount(rec: PostRecord, ahjs: Ahj[] = [harris], extra: Partial<React.ComponentProps<typeof MobileDrafts>> = {}) {
  render(
    <MobileDrafts
      drafts={[rec]}
      settings={defaultSettings()}
      ahjs={ahjs}
      openId={rec.id}
      onOpenConsumed={() => {}}
      markPostedById={() => {}}
      duplicateDraft={() => {}}
      deleteRecord={() => {}}
      toast={(t) => toasts.push(t)}
      stampNoteCheck={stamp}
      {...extra}
    />,
  );
}
const tapCopy = () => fireEvent.click(screen.getByRole('button', { name: /Copy for Slack|Checking notes/ }));

describe('phone Copy for Slack', () => {
  beforeEach(() => {
    writes = [];
    order = [];
    toasts.length = 0;
    stamp.mockReset();
    noteCheckMock.mockReset();
    noteCheckMock.mockImplementation(async (...a: unknown[]) => {
      order.push('check');
      void a;
      return { hits: [], model: 'm', ms: 1 };
    });
    // A ClipboardItem that accepts promise-valued parts, like Safari's.
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(public data: Record<string, Promise<Blob> | Blob>) {}
      },
    );
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: {
        write: vi.fn(async (items: { data: Record<string, Promise<Blob> | Blob> }[]) => {
          const out: Record<string, string> = {};
          for (const [k, v] of Object.entries(items[0].data)) out[k] = await readBlob(await v);
          order.push('write');
          writes.push(out);
        }),
        writeText: vi.fn(async () => {
          order.push('writeText');
        }),
      },
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('a clear check copies from the one tap, rich + plain equal to the web builders', async () => {
    const rec = draft();
    mount(rec);
    tapCopy();
    await waitFor(() => expect(writes.length).toBe(1));
    expect(noteCheckMock).toHaveBeenCalledTimes(1);
    expect(writes[0]['text/plain']).toBe(buildPostText(rec, defaultSettings(), [harris]));
    expect(writes[0]['text/html']).toBe(buildPostHtml(rec, defaultSettings(), [harris]));
    expect(toasts.some((t) => /^Copied\./.test(t))).toBe(true);
  });

  it('the clipboard write is started synchronously in the tap, before the check answers (iOS)', async () => {
    let release!: (v: unknown) => void;
    noteCheckMock.mockImplementation(() => new Promise((r) => (release = r)));
    mount(draft());
    tapCopy();
    // check still pending, yet write() has already been called with the item
    expect(navigator.clipboard.write).toHaveBeenCalledTimes(1);
    expect(writes.length).toBe(0);
    release({ hits: [], model: 'm', ms: 1 });
    await waitFor(() => expect(writes.length).toBe(1));
  });

  it('a warning holds the copy, shows the note, and Confirm copies + stamps the record', async () => {
    noteCheckMock.mockResolvedValue(TRENCH_HIT);
    const rec = draft();
    mount(rec);
    tapCopy();
    expect(await screen.findByText(/1 note may apply/)).toBeTruthy();
    expect(screen.getByText('Trench depth minimum 24 inches.')).toBeTruthy();
    expect(screen.getByText('post mentions trenching')).toBeTruthy();
    expect(writes).toEqual([]);
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm and copy to Slack' }));
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0]['text/html']).toBe(buildPostHtml(rec, defaultSettings(), [harris]));
    expect(stamp).toHaveBeenCalledTimes(1);
    expect(stamp.mock.calls[0][0]).toBe('d1');
    expect(stamp.mock.calls[0][1]).toMatchObject({ source: 'ai', items: [{ noteId: 'n-trench#0' }] });
    expect(screen.queryByText(/may apply/)).toBeNull();
  });

  it('Go back and fix copies nothing', async () => {
    noteCheckMock.mockResolvedValue(TRENCH_HIT);
    mount(draft());
    tapCopy();
    await screen.findByText(/may apply/);
    fireEvent.click(screen.getByRole('button', { name: 'Go back and fix' }));
    expect(screen.queryByText(/may apply/)).toBeNull();
    expect(writes).toEqual([]);
  });

  it('an AI failure falls back to keyword matches, labelled, and never blocks', async () => {
    noteCheckMock.mockRejectedValue(new Error('offline'));
    // "trench" appears in the post, so the keyword pass finds the note
    mount(draft());
    tapCopy();
    expect(await screen.findByText(/AI unavailable/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and copy to Slack' }));
    await waitFor(() => expect(writes.length).toBe(1));
    expect(stamp.mock.calls[0][1].source).toBe('keyword');
  });

  it('an AI failure with no keyword match copies straight through', async () => {
    noteCheckMock.mockRejectedValue(new Error('offline'));
    mount(draft({ notes: { layout: '', siteSurvey: '', design: '', homeowner: '' } }));
    tapCopy();
    await waitFor(() => expect(writes.length).toBe(1));
  });

  it('no notes on file: the AI is never called', async () => {
    mount(draft(), []);
    tapCopy();
    await waitFor(() => expect(writes.length).toBe(1));
    expect(noteCheckMock).not.toHaveBeenCalled();
  });

  it('an already-confirmed post is not checked again', async () => {
    const rec = draft();
    const text = buildPostText(rec, defaultSettings(), [harris]);
    const { postHash } = await import('../lib/noteMatch');
    rec.noteCheck = { at: T, by: 'x', postHash: postHash(text), source: 'ai', items: [] };
    mount(rec);
    tapCopy();
    await waitFor(() => expect(writes.length).toBe(1));
    expect(noteCheckMock).not.toHaveBeenCalled();
  });

  it('falls back to plain text when ClipboardItem is unavailable', async () => {
    vi.stubGlobal('ClipboardItem', undefined);
    mount(draft(), []);
    tapCopy();
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1));
    expect(toasts.some((t) => /^Copied\./.test(t))).toBe(true);
  });

  it('drops an in-flight note check if the user switches to another draft', async () => {
    let resolveCheck!: (v: unknown) => void;
    noteCheckMock.mockImplementation(() => new Promise((r) => { resolveCheck = r; }));
    const dA = draft({ id: 'dA', sf: { ...draft().sf, customerName: 'Alpha Home' } });
    const dB = draft({ id: 'dB', sf: { ...draft().sf, customerName: 'Beta Home' } });
    render(
      <MobileDrafts
        drafts={[dA, dB]}
        settings={defaultSettings()}
        ahjs={[harris]}
        openId={null}
        onOpenConsumed={() => {}}
        markPostedById={() => {}}
        duplicateDraft={() => {}}
        deleteRecord={() => {}}
        toast={(m) => toasts.push(m)}
        stampNoteCheck={stamp}
      />,
    );
    fireEvent.click(screen.getByText('Alpha Home'));
    tapCopy();
    // Navigate back to list and open draft B while draft A's check is still in flight
    fireEvent.click(screen.getByRole('button', { name: /Drafts/ }));
    fireEvent.click(screen.getByText('Beta Home'));
    resolveCheck({ flagged: [{ id: 'n1', reason: 'Draft A note' }] });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/Draft A note/)).toBeNull();
    expect(stamp).not.toHaveBeenCalled();
  });

  it('does not fall back to plain-text copy if clipboard.write rejects before note check resolves', async () => {
    const { copyRichGated } = await import('../lib/slackCopy');
    (navigator.clipboard.write as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Document is not focused'));
    const res = await copyRichGated('<p>x</p>', 'x', Promise.resolve(false));
    expect(res).toBe('held');
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  });

  it('still blocks while a required field is missing', () => {
    const rec = draft();
    rec.sf = { ...rec.sf, jurisdiction: '' };
    mount(rec);
    tapCopy();
    expect(toasts.some((t) => /Fill in: Jurisdiction/.test(t))).toBe(true);
    expect(noteCheckMock).not.toHaveBeenCalled();
    expect(navigator.clipboard.write).not.toHaveBeenCalled();
  });
});
