import { registerPlugin } from "@capacitor/core";

/** The iOS share sheet for a text file (FEAT-34, ShareFilePlugin in
 * SceneDelegate.swift). Resolves whether the person picked an action. */
const ShareFile = registerPlugin<{
  share(opts: { filename: string; text: string }): Promise<{ completed: boolean }>;
  shareUrl(opts: { url: string }): Promise<{ completed: boolean }>;
}>("ShareFile");

export async function shareTextFile(filename: string, text: string): Promise<boolean> {
  const { completed } = await ShareFile.share({ filename, text });
  return completed;
}

/** The iOS share sheet for a link (item 18). */
export async function shareUrl(url: string): Promise<boolean> {
  const { completed } = await ShareFile.shareUrl({ url });
  return completed;
}
