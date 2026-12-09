/* localStorage can be blocked by privacy settings or full, and then even
   touching it throws. A preference that cannot be remembered must never turn
   a sign-in, a saved setting or a page render into an error. */

export function readLocal(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeLocal(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Not remembered on this device; the action itself still stands.
  }
}

export function removeLocal(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Nothing to clean up that matters more than the action itself.
  }
}
