/** The subset of Storage that Supabase's `auth.storage` option uses. */
export interface KeyValueStore {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem(key: string): Promise<void> | void;
}

/**
 * Session storage that lives in `primary` and drains `legacy` stores into it.
 *
 * A key missing from `primary` is looked up in each legacy store in order; the
 * first hit is copied into `primary` and only then deleted from every legacy
 * store, so a failed copy leaves the user signed in on the next launch.
 * Writes and removals also clear legacy copies, so sign-out and every token
 * refresh leave nothing behind in the old stores.
 *
 * Errors from `primary` propagate: Supabase treats a throwing read as an error
 * and keeps the session, where a null would read as signed out.
 */
export function migratingStorage(primary: KeyValueStore, legacy: KeyValueStore[]) {
  async function clearLegacy(key: string) {
    for (const store of legacy) {
      try {
        await store.removeItem(key);
      } catch {
        // Best effort: a stale legacy copy is never read once primary has the key.
      }
    }
  }

  return {
    async getItem(key: string): Promise<string | null> {
      const current = await primary.getItem(key);
      if (current != null) return current;
      for (const store of legacy) {
        let old: string | null;
        try {
          old = await store.getItem(key);
        } catch {
          continue;
        }
        if (old == null) continue;
        await primary.setItem(key, old);
        await clearLegacy(key);
        return old;
      }
      return null;
    },
    async setItem(key: string, value: string): Promise<void> {
      await primary.setItem(key, value);
      await clearLegacy(key);
    },
    async removeItem(key: string): Promise<void> {
      await primary.removeItem(key);
      await clearLegacy(key);
    },
  };
}
