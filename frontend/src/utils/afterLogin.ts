/** Where to go once signed in (set by pages that need sign-in first, like the Claude consent page). */
const KEY = 'meetasco_after_login';
const TTL = 15 * 60 * 1000;

export const rememberAfterLogin = (path: string) => sessionStorage.setItem(KEY, JSON.stringify({ path, at: Date.now() }));

/** The saved page (only paths on this site, for 15 minutes), otherwise home. Read-only: the page itself clears it. */
export function afterLoginPath(): string {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) || 'null') as { path?: string; at?: number } | null;
    if (v?.path && v.path.startsWith('/') && !v.path.startsWith('//') && Date.now() - (v.at ?? 0) < TTL) return v.path;
  } catch { /* ignore */ }
  return '/';
}

export const clearAfterLogin = () => sessionStorage.removeItem(KEY);
