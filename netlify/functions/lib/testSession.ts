// Test-only helpers: a signed session cookie and a users blob to match it.
// Not a test file (no .test.) and not a function (lives in lib/), so it is
// neither run as a suite nor deployed as an endpoint.

import { SESSION_COOKIE, signSession } from './session';

export const TEST_SESSION_SECRET = 'test-session-secret-0123456789-abcdefghijklmnop';

export const TEST_ADMIN = 'aboudyousef';
export const TEST_MEMBER = 'omar';

/** A users blob with one live admin and one live member. Credentials are placeholders. */
export function testUsers() {
  const base = { createdAt: '2026-10-02T00:00:00.000Z', updatedAt: '2026-10-02T00:00:00.000Z', schemaVersion: 1 };
  return [
    { username: TEST_ADMIN, displayName: 'Aboud Yousef', role: 'admin', pw: 'scrypt$placeholder', ...base },
    { username: TEST_MEMBER, displayName: 'Omar Rajab', role: 'member', pw: 'scrypt$placeholder', ...base },
  ];
}

/** Set the signing key the guard reads. Call from beforeEach. */
export function useTestSessionEnv(): void {
  process.env.SESSION_SECRET = TEST_SESSION_SECRET;
}

/** A `Cookie` header value that the guard accepts for `username`. */
export function sessionCookie(username: string = TEST_MEMBER): string {
  return `${SESSION_COOKIE}=${signSession(username, TEST_SESSION_SECRET)}`;
}
