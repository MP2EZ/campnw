import { describe, test, expect, vi, beforeEach } from "vitest";

vi.mock("../lib/supabase", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => false } }));

import { createShareLink } from "../api";

function respond(status: number, body: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
}

describe("createShareLink", () => {
  beforeEach(() => vi.unstubAllGlobals());

  test("returns the link", async () => {
    respond(200, { uuid: "u1", expires_at: "x" });
    await expect(createShareLink({ watch_id: 1 })).resolves.toEqual({ uuid: "u1", expires_at: "x" });
  });

  test("an expired session asks to sign in again", async () => {
    respond(401, { detail: "Not authenticated" });
    await expect(createShareLink({ watch_id: 1 })).rejects.toThrow("Sign in again to share.");
  });

  test.each([404, 500])("other failures (%i) don't return a uuid", async (status) => {
    respond(status, { detail: "nope" });
    await expect(createShareLink({ watch_id: 1 })).rejects.toThrow("Couldn't create a share link.");
  });

  test("offline: a readable message, not the WebView's \"Load failed\"", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Load failed"); }));
    await expect(createShareLink({ watch_id: 1 })).rejects.toThrow(
      "Couldn't reach Campable. Check your connection and try again.",
    );
  });
});
