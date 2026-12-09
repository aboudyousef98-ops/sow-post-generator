// Scheduled Web Push flush (11b): sends what a board write could not — items
// quiet hours were holding, and the daily digest. Netlify runs scheduled
// functions on published deploys only; there is no redirect and no public URL.

import type { NotifyStore } from './lib/notify';
import { flushPush, pushConfig } from './lib/push';
import { getSowpostStoreStrong } from './lib/store';

export default async (): Promise<Response> => {
  // Unconfigured: don't even open the store.
  if (pushConfig()) await flushPush(getSowpostStoreStrong() as unknown as NotifyStore);
  return new Response(null, { status: 204 });
};

export const config = { schedule: '*/5 * * * *' };
