// Web Push service worker (11b). Shows pushes and routes clicks — nothing else:
// no fetch handler and no caching, so it can never serve a stale build.
// Registered only when someone presses "Enable push on this device".
//
// The server (netlify/functions/lib/push.ts) decides what to send. `tag`
// matches the open-tab pop-ups, so the two replace each other, not stack.

const windows = async () => {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  return all.filter((w) => !new URL(w.url).pathname.startsWith('/api/'));
};

/**
 * Apple's push service revokes a subscription that receives pushes without
 * showing them, so there the "tab is focused, stay quiet" rule is off.
 */
async function mustAlwaysShow() {
  const sub = await self.registration.pushManager.getSubscription();
  return !!sub && new URL(sub.endpoint).hostname.endsWith('.push.apple.com');
}

async function onPush(event) {
  let data = {};
  try {
    data = event.data.json();
  } catch {
    // A push must still show something.
  }
  // Someone is looking at the tool: that tab shows it.
  const watching = (await windows()).some((w) => w.focused && w.visibilityState === 'visible');
  if (watching && !(await mustAlwaysShow())) return;
  await self.registration.showNotification(data.title || 'SOW Operational Tool', {
    body: data.body || 'You have a new notification.',
    icon: '/dyn-logo.png',
    ...(data.tag ? { tag: data.tag, renotify: true } : {}),
    data: { projectId: data.projectId, target: data.target, itemId: data.itemId },
  });
}

/** Focus the tool if it is open and tell it what to show; else open it there. */
async function onClick(event) {
  const { projectId, target, itemId } = event.notification.data || {};
  event.notification.close();
  const open = await windows();
  const tab = open.find((w) => w.focused) || open.find((w) => w.visibilityState === 'visible') || open[0];
  if (tab) {
    await tab.focus().catch(() => {});
    tab.postMessage({ type: 'sow-open', projectId, target, itemId });
    return;
  }
  const query = new URLSearchParams(
    projectId ? { open: projectId, target: target || 'activity', item: itemId || '' } : { open: 'list' },
  );
  await self.clients.openWindow(`/?${query}`);
}

self.addEventListener('push', (event) => event.waitUntil(onPush(event)));
self.addEventListener('notificationclick', (event) => event.waitUntil(onClick(event)));
