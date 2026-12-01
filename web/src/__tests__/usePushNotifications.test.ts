import { describe, test, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";

const native = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    permission: "granted" as string,
    registration: "idle" as string,
    listeners,
    set(r: string) {
      this.registration = r;
      for (const l of listeners) l();
    },
    request: vi.fn(),
  };
});

vi.mock("../lib/nativePush", () => ({
  isNativePush: () => true,
  nativePermission: async () => native.permission,
  requestNativePush: native.request,
  unregisterNativePush: vi.fn(),
  nativeRegistration: {
    get: () => native.registration,
    subscribe: (l: () => void) => {
      native.listeners.add(l);
      return () => native.listeners.delete(l);
    },
  },
}));
vi.mock("../api", () => ({
  getVapidKey: vi.fn(),
  subscribePush: vi.fn(),
  unsubscribePush: vi.fn(),
  track: vi.fn(),
}));

import { nativeAlerts, usePushNotifications } from "../hooks/usePushNotifications";

beforeEach(() => {
  native.permission = "granted";
  native.registration = "idle";
  native.listeners.clear();
  native.request.mockReset();
});

describe("nativeAlerts", () => {
  test.each([
    ["denied", "registered", "off"],
    ["default", "idle", "ask"],
    ["granted", "registered", "on"],
    ["granted", "failed", "failed"],
    ["granted", "pending", "setting-up"],
    ["granted", "idle", "setting-up"],
  ] as const)("%s + %s → %s", (permission, registration, expected) => {
    expect(nativeAlerts(permission, registration)).toBe(expected);
  });
});

describe("usePushNotifications in the iOS app", () => {
  test("granted but registration failed: not subscribed", async () => {
    native.registration = "failed";
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.permission).toBe("granted"));
    expect(result.current.subscribed).toBe(false);
    expect(result.current.alerts).toBe("failed");
  });

  test("subscribed only once the token registered", async () => {
    native.registration = "pending";
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.permission).toBe("granted"));
    expect(result.current.subscribed).toBe(false);
    act(() => native.set("registered"));
    expect(result.current.subscribed).toBe(true);
    expect(result.current.alerts).toBe("on");
  });

  test("a failed retry leaves it failed and returns false", async () => {
    native.registration = "failed";
    native.request.mockImplementation(async () => {
      native.set("pending");
      native.set("failed");
      throw new Error("APNs registration failed");
    });
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.permission).toBe("granted"));
    let ok = true;
    await act(async () => { ok = await result.current.subscribe(); });
    expect(ok).toBe(false);
    expect(result.current.alerts).toBe("failed");
  });
});
