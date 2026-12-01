import { describe, test, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const native = vi.hoisted(() => ({
  permission: "granted" as string,
  registration: "idle" as string,
  register: vi.fn(),
}));

vi.mock("../lib/nativePush", () => ({
  isNativePush: () => true,
  nativePermission: async () => native.permission,
  registerNativePush: native.register,
  nativeRegistration: { get: () => native.registration, subscribe: () => () => {} },
}));

import { useNativePushSync } from "../hooks/useNativePushSync";

function returnToApp() {
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  native.permission = "granted";
  native.registration = "idle";
  native.register.mockReset().mockImplementation(async () => {
    native.registration = "registered";
  });
});

describe("useNativePushSync", () => {
  test("registers on sign-in when notifications are allowed", async () => {
    renderHook(() => useNativePushSync(7));
    await waitFor(() => expect(native.register).toHaveBeenCalledTimes(1));
    expect(native.register).toHaveBeenCalledWith("sign_in");
  });

  test("signed out: registers nothing", async () => {
    renderHook(() => useNativePushSync(null));
    returnToApp();
    await new Promise((r) => setTimeout(r, 0));
    expect(native.register).not.toHaveBeenCalled();
  });

  test("allowed in iOS Settings, then back to the app: registers", async () => {
    native.permission = "denied";
    renderHook(() => useNativePushSync(7));
    await new Promise((r) => setTimeout(r, 0));
    expect(native.register).not.toHaveBeenCalled();
    native.permission = "granted";
    returnToApp();
    await waitFor(() => expect(native.register).toHaveBeenCalledTimes(1));
    expect(native.register).toHaveBeenCalledWith("app_return");
  });

  test("already registered: returning doesn't register again", async () => {
    renderHook(() => useNativePushSync(7));
    await waitFor(() => expect(native.register).toHaveBeenCalledTimes(1));
    returnToApp();
    await new Promise((r) => setTimeout(r, 0));
    expect(native.register).toHaveBeenCalledTimes(1);
  });
});
