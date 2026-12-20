// "Anthropic API key" section of the Detail Library list view, admin only,
// shared by the web tab (section.card) and the phone screen (section.m-card.m-pad).
// The pasted key lives only in this component's state until the server has it
// and is cleared right after a successful save. It is never rendered back,
// stored, logged or put in a URL; the status only shows the last 4 characters.
// The password input is deliberately NOT latch-exempt: typed, unsaved text
// defers a layout switch so a rotation does not wipe a half-typed key.

import { useEffect, useRef, useState } from 'react';
import { useDetailAiKey } from '../lib/useDetailAiKey';
import { formatDate } from '../lib/useDetailLibrary';
import type { DetailAiKeyStatus } from '../lib/detailApi';
import { useConfirm } from './DetailParts';
import { Bone, SkeletonStatus } from './Skeleton';
import './DetailLibrary.css';

function statusText(s: DetailAiKeyStatus): string {
  if (s.readFailed) {
    return `Could not check the saved key just now. Reload to try again.${s.source === 'env' ? ' Using the server environment key meanwhile.' : ''}`;
  }
  if (s.unreadable) {
    return `The saved key can no longer be read. Paste it again.${s.source === 'env' ? ' Using the server environment key meanwhile.' : ''}`;
  }
  if (s.saved && s.source === 'saved') return s.last4 ? `Saved key ending in …${s.last4}` : 'A key is saved.';
  if (s.source === 'env') return 'Using server environment key';
  if (s.saved) return s.last4 ? `Saved key ending in …${s.last4}` : 'A key is saved.';
  return 'No key saved — AI not configured';
}

export default function AiKeySection({ onChanged, idPrefix, className }: { onChanged?: () => void; idPrefix: 'dlib' | 'mdlib'; className: string }) {
  const k = useDetailAiKey(onChanged);
  const [key, setKey] = useState('');
  const [replacing, setReplacing] = useState(false);
  const confirm = useConfirm();
  const input = useRef<HTMLInputElement>(null);
  const wasReplacing = useRef(false);
  const replaceBtn = useRef<HTMLButtonElement>(null);
  const { status } = k;

  useEffect(() => {
    if (replacing) input.current?.focus();
    else if (wasReplacing.current) replaceBtn.current?.focus();
    wasReplacing.current = replacing;
  }, [replacing]);

  const head = <h2 className="dlib-aikey-h">Anthropic API key</h2>;
  const wrap = (body: React.ReactNode) => (
    <section className={`${className} dlib-aikey`} aria-label="Anthropic API key">
      {head}
      {body}
    </section>
  );

  if (!status) {
    if (k.loadError) {
      return wrap(
        <p className="dlib-note dlib-note-warn" role="alert" data-testid="detail-key-error">
          {k.loadError}{' '}
          <button type="button" className="dlib-btn" onClick={() => void k.reload()}>
            Try again
          </button>
        </p>,
      );
    }
    return wrap(
      <SkeletonStatus message="Loading API key status…">
        <div className="dlib-aikey-skel">
          <Bone style={{ inlineSize: '55%', blockSize: 16 }} />
          <Bone style={{ inlineSize: '30%', blockSize: 12 }} />
          <Bone style={{ blockSize: 36 }} />
        </div>
      </SkeletonStatus>,
    );
  }

  const showForm = !status.saved || !!status.unreadable || replacing;
  const canTest = status.source !== 'none';
  const inputId = `${idPrefix}-aikey`;
  const busy = k.saving || k.removing;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const v = key.trim();
    if (!v || busy) return;
    if (await k.save(v)) {
      setKey('');
      setReplacing(false);
    }
  };
  const cancel = () => {
    setKey('');
    setReplacing(false);
    k.clearActionError();
  };
  const doRemove = async () => {
    confirm.setArmed(false);
    if (await k.remove()) {
      setKey('');
      setReplacing(false);
    }
  };

  const by = status.updatedBy && status.updatedAt ? `Saved by ${status.updatedBy} on ${formatDate(status.updatedAt)}` : status.updatedBy ? `Saved by ${status.updatedBy}` : status.updatedAt ? `Saved on ${formatDate(status.updatedAt)}` : '';

  return wrap(
    <>
      <p className="dlib-aikey-status" data-testid="detail-key-status">
        {statusText(status)}
      </p>
      {status.saved && by && <p className="dlib-hint dlib-aikey-by">{by}</p>}
      {status.ai === 'mock' && (
        <p className="dlib-note dlib-note-warn">Mock mode is on for this test site, so the sample drawing is used and no key is called.</p>
      )}

      {showForm && (
        <form className="dlib-aikey-form" onSubmit={(e) => void submit(e)}>
          <label className="dlib-field" htmlFor={inputId}>
            <span>API key</span>
            <input
              ref={input}
              id={inputId}
              type="password"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          <div className="dlib-aikey-btns">
            <button type="submit" className="dlib-btn dlib-btn-primary" disabled={!key.trim() || k.saving}>
              {k.saving ? 'Saving…' : 'Save'}
            </button>
            {replacing && (
              <button type="button" className="dlib-btn" onClick={cancel}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}

      {k.actionError && (
        <p className="dlib-note dlib-note-warn" role="alert">
          {k.actionError}
        </p>
      )}

      {(status.saved || canTest) && !(replacing && !canTest) && (
        <div className="dlib-aikey-btns">
          {status.saved && !status.unreadable && !replacing && (
            <button ref={replaceBtn} type="button" className="dlib-btn" onClick={() => setReplacing(true)}>
              Replace
            </button>
          )}
          {status.saved &&
            (confirm.armed ? (
              <div className="dlib-confirm" role="alertdialog" aria-label="Confirm remove key">
                <span>Remove the saved key?</span>
                <button type="button" className="dlib-btn dlib-btn-danger" disabled={busy} onClick={() => void doRemove()}>
                  Remove key
                </button>
                <button type="button" ref={confirm.cancel} className="dlib-btn" onClick={() => confirm.setArmed(false)}>
                  Cancel
                </button>
              </div>
            ) : (
              <button type="button" ref={confirm.trigger} className="dlib-btn dlib-btn-danger" disabled={busy} onClick={() => confirm.setArmed(true)}>
                Remove
              </button>
            ))}
          {canTest && (
            <button type="button" className="dlib-btn" disabled={k.testing || busy} onClick={() => void k.test()}>
              {k.testing ? 'Testing…' : 'Test connection'}
            </button>
          )}
        </div>
      )}
      {k.testResult && (
        <p className={`dlib-note ${k.testResult.ok ? '' : 'dlib-note-warn'}`} role="status">
          {k.testResult.text}
        </p>
      )}

      <p className="dlib-hint">The key is stored on the server and never shown again. Only admins can change it.</p>
    </>,
  );
}
