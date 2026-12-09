// "Enable push on this device" (11b), inside notification settings.

import { useEffect, useState } from 'react';
import { disablePush, enablePush, fetchPushConfig, needsHomeScreen, pushDevice, pushSupported } from '../lib/webPush';
import { Bone, SkeletonStatus } from './Skeleton';

type Config = { configured: boolean; publicKey: string | null } | 'error' | null;

export default function PushControl({ user }: { user: string }) {
  const [config, setConfig] = useState<Config>(null);
  const [on, setOn] = useState(() => !!pushDevice(user) && 'Notification' in window && Notification.permission === 'granted');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let live = true;
    // Fetched up front so the click can ask for permission immediately.
    fetchPushConfig(user)
      .then((c) => live && setConfig(c))
      .catch(() => live && setConfig('error'));
    return () => {
      live = false;
    };
  }, [user]);

  if (!config) {
    return (
      <SkeletonStatus message="Checking push notifications…">
        <Bone style={{ display: 'block', inlineSize: '55%', blockSize: 14 }} />
      </SkeletonStatus>
    );
  }
  if (config === 'error') return <p className="muted notif-hint">Could not check push on this device.</p>;
  if (!config.configured || !config.publicKey) return <p className="muted notif-hint">Push not configured.</p>;

  const hint = needsHomeScreen() && (
    <p className="muted notif-hint">
      On iPhone and iPad, push needs the tool on your Home Screen: Share → Add to Home Screen, then open it from there and
      enable push.
    </p>
  );
  if (!pushSupported()) {
    return hint || <p className="muted notif-hint">This browser does not support push notifications.</p>;
  }

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch {
      setMessage('That did not work — try again.');
    }
    setBusy(false);
  };
  const enable = (publicKey: string) =>
    run(async () => {
      const result = await enablePush(user, publicKey);
      setOn(result === 'on');
      if (result === 'denied') setMessage('Notifications are blocked for this site.');
    });
  const disable = () =>
    run(async () => {
      setOn(false);
      await disablePush(user);
    });

  return (
    <div>
      {on ? (
        <>
          <p className="muted notif-hint">Push is on for this device: notifications arrive with the tool closed.</p>
          <button type="button" className="ahj-action" disabled={busy} onClick={() => void disable()}>
            Turn off push on this device
          </button>
        </>
      ) : (
        <button type="button" className="ahj-action" disabled={busy} onClick={() => void enable(config.publicKey!)}>
          Enable push on this device
        </button>
      )}
      {hint}
      {message && (
        <p className="notif-hint" role="alert">
          {message}
        </p>
      )}
    </div>
  );
}
