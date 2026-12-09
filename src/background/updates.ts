/**
 * Install/version bookkeeping (service worker side, called via sw.ts's serial queue on onInstalled):
 * first install marks the current version "seen", an upgrade to a different version "pending". The in-page
 * "MARGIN updated" notice layer consumes this: on confirmation it writes back "seen" and clears "pending".
 */
import { UPDATE_PENDING, UPDATE_SEEN } from '../shared/updates';

export async function recordVersionInstall(reason: string, previousVersion?: string): Promise<void> {
  const version = chrome.runtime.getManifest().version;
  if (reason === 'install') await chrome.storage.local.set({ [UPDATE_SEEN]: version });
  else if (reason === 'update' && previousVersion && previousVersion !== version) await chrome.storage.local.set({ [UPDATE_PENDING]: version });
}
