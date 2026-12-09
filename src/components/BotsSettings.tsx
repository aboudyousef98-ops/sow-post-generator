// Admin → Settings → Bots: the @handles people can ask, each with its own
// account and API token. Admin-only by the server (and shown to admins only).
//
// A new bot's token is displayed ONCE, here, straight from the create response.
// It is held in this component's state only — not in storage, not in a log,
// and the server cannot return it again.

import { useEffect, useState } from 'react';
import { createBot, fetchBots, removeBot, type Bot } from '../lib/bots';
import { Bone, SkeletonStatus } from './Skeleton';

const HANDLE = /^[a-z0-9_-]{2,30}$/;

export default function BotsSettings({ user }: { user: string }) {
  const [bots, setBots] = useState<Bot[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [created, setCreated] = useState<{ bot: Bot; token: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchBots()
      .then((list) => live && setBots(list))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  if (failed) return <p className="muted notif-empty">Could not load the bots.</p>;
  if (!bots) {
    return (
      <div className="bots-settings">
        <SkeletonStatus message="Loading bots…">
          {[0, 1].map((i) => (
            <Bone key={i} style={{ display: 'block', inlineSize: i ? '55%' : '75%', blockSize: 14, marginBlockEnd: 12 }} />
          ))}
        </SkeletonStatus>
      </div>
    );
  }

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = handle.trim().toLowerCase().replace(/^@/, '');
    if (!name.trim() || !HANDLE.test(clean)) {
      setMessage('Give it a name and a handle: 2–30 characters, a–z 0–9 _ - only.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const out = await createBot(user, { name: name.trim(), handle: clean });
      setCreated(out);
      setBots(await fetchBots());
      setName('');
      setHandle('');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not add the bot.');
    }
    setBusy(false);
  };

  const remove = async (b: Bot) => {
    setBusy(true);
    setMessage('');
    try {
      await removeBot(user, b.handle);
      setBots(await fetchBots());
      setConfirming(null);
      setMessage(`Removed @${b.handle}. Its token no longer works and its open requests are withdrawn.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not remove the bot.');
    }
    setBusy(false);
  };

  return (
    <section className="bots-settings" aria-label="Bots">
      <h3>Bots</h3>
      <p className="muted notif-hint">
        People ask a bot by writing its @handle in a comment. <bdi>@bot</bdi> still works as another name for @sowbot.
      </p>

      <ul>
        {bots.map((b) => (
          <li key={b.handle}>
            <span>
              <bdi>@{b.handle}</bdi> <span className="mention-badge">bot</span> <bdi className="muted">{b.name}</bdi>
            </span>
            {b.createdAt ? (
              confirming === b.handle ? (
                <>
                  <span>Remove @{b.handle}?</span>
                  <button type="button" className="ahj-action" disabled={busy} onClick={() => void remove(b)}>
                    Yes, remove
                  </button>
                  <button type="button" className="ahj-action" onClick={() => setConfirming(null)}>
                    Cancel
                  </button>
                </>
              ) : (
                <button type="button" className="ahj-action" aria-label={`Remove @${b.handle}`} onClick={() => setConfirming(b.handle)}>
                  Remove
                </button>
              )
            ) : (
              <span className="muted">built in</span>
            )}
          </li>
        ))}
      </ul>

      <form onSubmit={(e) => void add(e)} aria-label="Add a bot">
        <label>
          Name <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Rag Bot" />
        </label>
        <label>
          Handle <input value={handle} maxLength={31} dir="ltr" onChange={(e) => setHandle(e.target.value)} placeholder="ragbot" />
        </label>
        <button type="submit" className="ahj-action" disabled={busy}>
          Add bot
        </button>
      </form>
      <span role="status">{message}</span>

      {created && (
        <div className="bots-token" role="alert">
          <strong>
            Token for <bdi>@{created.bot.handle}</bdi> — copy it now.
          </strong>
          <code dir="ltr">{created.token}</code>
          <span className="muted">It is shown only this once and cannot be retrieved later.</span>
          <button type="button" className="ahj-action" onClick={() => setCreated(null)}>
            I have copied it
          </button>
        </div>
      )}
    </section>
  );
}
