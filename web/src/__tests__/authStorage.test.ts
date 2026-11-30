import { describe, expect, test, vi } from "vitest";
import { migratingStorage, type KeyValueStore } from "../lib/authStorage";

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const store: KeyValueStore & { data: Map<string, string> } = {
    data,
    getItem: vi.fn(async (key: string) => data.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      data.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      data.delete(key);
    }),
  };
  return store;
}

const KEY = "sb-ref-auth-token";

describe("migratingStorage", () => {
  test("reads from the primary store", async () => {
    const keychain = memoryStore({ [KEY]: "session" });
    const prefs = memoryStore();
    const storage = migratingStorage(keychain, [prefs]);
    expect(await storage.getItem(KEY)).toBe("session");
    expect(prefs.getItem).not.toHaveBeenCalled();
  });

  test("moves a legacy session into the primary store on first read", async () => {
    const keychain = memoryStore();
    const prefs = memoryStore({ [KEY]: "old-session" });
    const storage = migratingStorage(keychain, [prefs]);

    expect(await storage.getItem(KEY)).toBe("old-session");
    expect(keychain.data.get(KEY)).toBe("old-session");
    expect(prefs.data.has(KEY)).toBe(false);

    // Second read comes from the primary only.
    vi.mocked(prefs.getItem).mockClear();
    expect(await storage.getItem(KEY)).toBe("old-session");
    expect(prefs.getItem).not.toHaveBeenCalled();
  });

  test("checks legacy stores in order and takes the first hit", async () => {
    const keychain = memoryStore();
    const prefs = memoryStore();
    const local = memoryStore({ [KEY]: "from-localstorage" });
    const storage = migratingStorage(keychain, [prefs, local]);

    expect(await storage.getItem(KEY)).toBe("from-localstorage");
    expect(keychain.data.get(KEY)).toBe("from-localstorage");
    expect(local.data.has(KEY)).toBe(false);
  });

  test("returns null when no store has the key", async () => {
    const storage = migratingStorage(memoryStore(), [memoryStore(), memoryStore()]);
    expect(await storage.getItem(KEY)).toBeNull();
  });

  test("keeps the legacy copy when the primary write fails", async () => {
    const keychain = memoryStore();
    vi.mocked(keychain.setItem).mockRejectedValue(new Error("errSecInteractionNotAllowed"));
    const prefs = memoryStore({ [KEY]: "old-session" });
    const storage = migratingStorage(keychain, [prefs]);

    await expect(storage.getItem(KEY)).rejects.toThrow();
    expect(prefs.data.get(KEY)).toBe("old-session");
  });

  test("a failing primary read throws rather than reading as signed out", async () => {
    // Supabase treats a throwing getItem as an error and keeps the session;
    // a null would look like signed-out. Legacy is left alone.
    const keychain = memoryStore();
    vi.mocked(keychain.getItem).mockRejectedValue(new Error("locked"));
    const prefs = memoryStore({ [KEY]: "old-session" });
    const storage = migratingStorage(keychain, [prefs]);

    await expect(storage.getItem(KEY)).rejects.toThrow("locked");
    expect(prefs.data.get(KEY)).toBe("old-session");
  });

  test("an unreadable legacy store is skipped", async () => {
    const prefs = memoryStore();
    vi.mocked(prefs.getItem).mockRejectedValue(new Error("boom"));
    const local = memoryStore({ [KEY]: "from-localstorage" });
    const storage = migratingStorage(memoryStore(), [prefs, local]);
    expect(await storage.getItem(KEY)).toBe("from-localstorage");
  });

  test("setItem writes the primary and clears legacy copies", async () => {
    const keychain = memoryStore();
    const prefs = memoryStore({ [KEY]: "stale" });
    const local = memoryStore({ [KEY]: "stale" });
    const storage = migratingStorage(keychain, [prefs, local]);

    await storage.setItem(KEY, "fresh");
    expect(keychain.data.get(KEY)).toBe("fresh");
    expect(prefs.data.has(KEY)).toBe(false);
    expect(local.data.has(KEY)).toBe(false);
  });

  test("removeItem (sign-out) clears every store", async () => {
    const keychain = memoryStore({ [KEY]: "s" });
    const prefs = memoryStore({ [KEY]: "s" });
    const storage = migratingStorage(keychain, [prefs]);

    await storage.removeItem(KEY);
    expect(keychain.data.has(KEY)).toBe(false);
    expect(prefs.data.has(KEY)).toBe(false);
  });

  test("a failing legacy cleanup doesn't fail the write", async () => {
    const keychain = memoryStore();
    const prefs = memoryStore();
    vi.mocked(prefs.removeItem).mockRejectedValue(new Error("boom"));
    const storage = migratingStorage(keychain, [prefs]);

    await expect(storage.setItem(KEY, "v")).resolves.toBeUndefined();
    expect(keychain.data.get(KEY)).toBe("v");
  });

  test("works with a synchronous legacy store (localStorage)", async () => {
    localStorage.setItem(KEY, "sync-session");
    const keychain = memoryStore();
    const storage = migratingStorage(keychain, [localStorage]);

    expect(await storage.getItem(KEY)).toBe("sync-session");
    expect(keychain.data.get(KEY)).toBe("sync-session");
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});
