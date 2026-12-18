// Notification settings — in the bell (everyone) and on Admin → Settings,
// where an admin also sets the team-wide defaults. Only the keys you actually
// change are stored, so later default changes still reach everything else.

import { useEffect, useRef, useState } from 'react';
import { resolvePrefs } from '../../netlify/functions/lib/notify';
import { askPermission, permission, tellTabs, type Permission } from '../lib/desktopNotify';
import {
  fetchPrefs,
  savePrefs,
  StalePrefsError,
  TYPE_LABEL,
  type NotifyPrefs,
  type NotifyType,
  type StoredPrefs,
} from '../lib/notifications';
import PushControl from './PushControl';
import { Bone, SkeletonStatus } from './Skeleton';

const ROWS: [NotifyType, string][] = [
  ['assigned', 'Someone assigns me to a card'],
  ['status', 'Status changes on my cards'],
  ['mention', 'Someone mentions me'],
  ['comment', 'New comments on my cards'],
  ['card', 'Archive, delete, rename and date changes on my cards'],
];

const PERMISSION_TEXT: Record<Exclude<Permission, 'default'>, string> = {
  granted: 'Desktop notifications are on for this browser. If nothing pops, check Focus Assist / Do Not Disturb.',
  denied: 'This browser is blocking notifications. Allow them in the site settings next to the address bar.',
  unsupported: 'This browser cannot show desktop notifications from an open tab.',
};

function DesktopPermission() {
  const [state, setState] = useState<Permission>(() => permission());
  return state === 'default' ? (
    <button type="button" className="ahj-action" onClick={() => void askPermission().then(setState)}>
      Enable desktop notifications
    </button>
  ) : (
    <p className="muted notif-hint">{PERMISSION_TEXT[state]}</p>
  );
}

export default function NotificationSettings({
  user,
  scope = 'prefs',
  projects = [],
}: {
  user: string;
  /** 'defaults' edits the team-wide layer (admins). */
  scope?: 'prefs' | 'defaults';
  projects?: { id: string; name: string }[];
}) {
  const [base, setBase] = useState<NotifyPrefs | null>(null);
  const [draft, setDraft] = useState<StoredPrefs>({});
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  // The server's version of what this sheet loaded or last saved; sent back
  // with Save so a copy that went stale on another device is refused. Both
  // scopes (own prefs, admin team defaults) share this path.
  const [version, setVersion] = useState<string | null | undefined>(undefined);
  // One save at a time (2026-12-18). A quick double tap used to send the SAME
  // `version` twice: the first save moves the server on, so the second is
  // refused as "changed on another device" although nobody else touched it.
  // The ref blocks a second submit in the same tick (before the re-render
  // that disables the button lands); the state disables the button.
  const saveInFlight = useRef(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    fetchPrefs(user, scope)
      .then((a) => {
        if (!live) return;
        setBase(a.prefs);
        setDraft(a.stored ?? {});
        setVersion(a.version);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [user, scope]);

  if (failed) return <p className="muted notif-empty">Could not load notification settings.</p>;
  if (!base) {
    return (
      <div className="notif-settings">
        <SkeletonStatus message="Loading notification settings…">
          {[0, 1, 2, 3, 4].map((i) => (
            <Bone key={i} style={{ display: 'block', inlineSize: i % 2 ? '60%' : '80%', blockSize: 14, marginBlockEnd: 12 }} />
          ))}
        </SkeletonStatus>
      </div>
    );
  }

  const view = resolvePrefs(base, draft);
  const change = (patch: StoredPrefs) => {
    setDraft((d) => ({ ...d, ...patch }));
    setMessage('');
  };
  const changeType = (type: NotifyType, patch: Partial<NotifyPrefs['types'][NotifyType]>) =>
    change({ types: { ...draft.types, [type]: { ...draft.types?.[type], ...patch } } });
  const quiet = (patch: Partial<NotifyPrefs['quietHours']>) =>
    change({ quietHours: { ...view.quietHours, ...patch }, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });

  const save = async () => {
    if (saveInFlight.current) return;
    saveInFlight.current = true;
    setSaving(true);
    setMessage('Saving…');
    try {
      const a = await savePrefs(user, scope, draft, version);
      setBase(a.prefs);
      setDraft(a.stored ?? {});
      setVersion(a.version);
      setMessage('Saved.');
      window.dispatchEvent(new Event('sowpost:prefs'));
      tellTabs('prefs');
    } catch (e) {
      if (e instanceof StalePrefsError) {
        // Another device saved first. Show its values, keep the sheet open,
        // and let the person decide — no auto-merge of the two edits.
        setBase(e.current.prefs);
        setDraft(e.current.stored ?? {});
        setVersion(e.current.version);
        setMessage('These settings were changed on another device. The latest version is shown — make your change again.');
        return;
      }
      setMessage('Not saved — try again.');
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };

  const title = scope === 'defaults' ? 'Team defaults' : 'My notifications';
  const muted = view.mutedProjects;
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? id;

  return (
    <form
      className="notif-settings"
      aria-label={title}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <strong>{title}</strong>
      {scope === 'prefs' && <DesktopPermission />}
      {scope === 'prefs' && <PushControl user={user} />}

      {ROWS.map(([type, text]) => (
        <fieldset key={type}>
          <legend>{text}</legend>
          <label>
            <input type="checkbox" checked={view.types[type].inbox} onChange={(e) => changeType(type, { inbox: e.target.checked })} />{' '}
            In inbox
          </label>
          <label>
            Pop-up{' '}
            <select
              aria-label={`${TYPE_LABEL[type]} pop-up`}
              value={view.types[type].popup}
              disabled={!view.types[type].inbox}
              onChange={(e) => changeType(type, { popup: e.target.value as NotifyPrefs['types'][NotifyType]['popup'] })}
            >
              <option value="instant">Instant</option>
              {type !== 'assigned' && type !== 'status' && <option value="digest">Daily digest</option>}
              <option value="off">Off</option>
            </select>
          </label>
        </fieldset>
      ))}

      <label>
        <input type="checkbox" checked={view.botChanges} onChange={(e) => change({ botChanges: e.target.checked })} /> Pop up for
        SOW Bot changes too (bot assignments always do)
      </label>

      <fieldset>
        <legend>Quiet hours</legend>
        <label>
          <input type="checkbox" checked={view.quietHours.enabled} onChange={(e) => quiet({ enabled: e.target.checked })} /> Hold
          every pop-up
        </label>
        <label>
          From <input type="time" aria-label="Quiet from" value={view.quietHours.start} disabled={!view.quietHours.enabled} onChange={(e) => e.target.value && quiet({ start: e.target.value })} />
        </label>
        <label>
          To <input type="time" aria-label="Quiet to" value={view.quietHours.end} disabled={!view.quietHours.enabled} onChange={(e) => e.target.value && quiet({ end: e.target.value })} />
        </label>
      </fieldset>

      <label>
        Daily digest after{' '}
        <select aria-label="Digest hour" value={view.digestHour} onChange={(e) => change({ digestHour: Number(e.target.value) })}>
          {Array.from({ length: 24 }, (_, h) => (
            <option key={h} value={h}>
              {String(h).padStart(2, '0')}:00
            </option>
          ))}
        </select>
      </label>

      {scope === 'prefs' && (
        <fieldset>
          <legend>Muted projects</legend>
          <select
            aria-label="Mute a project"
            value=""
            onChange={(e) => e.target.value && change({ mutedProjects: [...muted, e.target.value] })}
          >
            <option value="">Mute a project…</option>
            {projects
              .filter((p) => !muted.includes(p.id))
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
          {muted.map((id) => (
            <button
              key={id}
              type="button"
              className="ahj-action"
              aria-label={`Unmute ${nameOf(id)}`}
              onClick={() => change({ mutedProjects: muted.filter((m) => m !== id) })}
            >
              <bdi>{nameOf(id)}</bdi> ✕
            </button>
          ))}
        </fieldset>
      )}

      <div className="notif-settings-save">
        <button type="submit" className="ahj-action" disabled={saving}>
          Save
        </button>
        <span role="status">{message}</span>
      </div>
    </form>
  );
}
