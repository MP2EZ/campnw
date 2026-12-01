import { describe, test, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";

const native = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    isNative: true,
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
  isNativePush: () => native.isNative,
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
const api = vi.hoisted(() => ({
  getVapidKey: vi.fn(),
  subscribePush: vi.fn(),
  unsubscribePush: vi.fn(),
  track: vi.fn(),
}));
vi.mock("../api", () => api);

import { nativeAlerts, usePushNotifications } from "../hooks/usePushNotifications";

const permissionEvents = () =>
  api.track.mock.calls.filter(([name]) => name === "push_permission_result");

beforeEach(() => {
  native.isNative = true;
  api.track.mockReset();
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

describe("push_permission_result in the iOS app", () => {
  test("Retry with permission already granted: no permission result", async () => {
    native.registration = "failed";
    native.request.mockImplementation(async () => {
      native.set("registered");
      return "granted";
    });
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.permission).toBe("granted"));
    let ok = false;
    await act(async () => { ok = await result.current.subscribe(); });
    expect(ok).toBe(true);
    expect(permissionEvents()).toEqual([]);
    expect(native.request).toHaveBeenCalledWith("retry");
  });

  test("first allow: one granted result from default", async () => {
    native.permission = "default";
    native.request.mockImplementation(async () => {
      native.permission = "granted";
      return "granted";
    });
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.alerts).toBe("ask"));
    await act(async () => { await result.current.subscribe(); });
    expect(permissionEvents()).toEqual([
      ["push_permission_result", { result: "granted", prior_permission: "default", platform: "ios_native" }],
    ]);
    expect(native.request).toHaveBeenCalledWith("prompt");
  });

  test("first allow but registration failed: the grant still counts", async () => {
    native.permission = "default";
    native.request.mockImplementation(async () => {
      native.permission = "granted";
      native.set("failed");
      throw new Error("APNs registration failed");
    });
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.alerts).toBe("ask"));
    let ok = true;
    await act(async () => { ok = await result.current.subscribe(); });
    expect(ok).toBe(false);
    expect(permissionEvents()).toEqual([
      ["push_permission_result", { result: "granted", prior_permission: "default", platform: "ios_native" }],
    ]);
  });

  test("declined at the prompt: one denied result", async () => {
    native.permission = "default";
    native.request.mockImplementation(async () => {
      native.permission = "denied";
      return "denied";
    });
    const { result } = renderHook(() => usePushNotifications());
    await waitFor(() => expect(result.current.alerts).toBe("ask"));
    await act(async () => { await result.current.subscribe(); });
    expect(permissionEvents()).toEqual([
      ["push_permission_result", { result: "denied", prior_permission: "default", platform: "ios_native" }],
    ]);
  });
});

describe("push_permission_result on the web", () => {
  let browserPermission: NotificationPermission;

  beforeEach(() => {
    native.isNative = false;
    browserPermission = "default";
    const requestPermission = vi.fn(async () => {
      if (browserPermission === "default") browserPermission = "granted";
      return browserPermission;
    });
    vi.stubGlobal("Notification", {
      get permission() { return browserPermission; },
      requestPermission,
    });
    const sub = {
      endpoint: "https://push.example/1",
      getKey: () => new Uint8Array([1, 2, 3]).buffer,
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { ready: Promise.resolve({ pushManager: { subscribe: vi.fn(async () => sub) } }) },
    });
    vi.stubGlobal("PushManager", function PushManager() {});
    api.getVapidKey.mockResolvedValue("AAAA");
    api.subscribePush.mockResolvedValue(undefined);
  });

  test("first allow: one granted result", async () => {
    const { result } = renderHook(() => usePushNotifications());
    await act(async () => { await result.current.subscribe(); });
    expect(permissionEvents()).toEqual([
      ["push_permission_result", { result: "granted", prior_permission: "default" }],
    ]);
  });

  test("already granted, subscribing again: no permission result", async () => {
    browserPermission = "granted";
    const { result } = renderHook(() => usePushNotifications());
    let ok = false;
    await act(async () => { ok = await result.current.subscribe(); });
    expect(ok).toBe(true);
    expect(permissionEvents()).toEqual([]);
  });
});
