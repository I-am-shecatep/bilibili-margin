/**
 * The two storage keys for version-update prompts: UPDATE_PENDING (new version awaiting prompt) and UPDATE_SEEN (version already acknowledged by the user).
 * Written by the background on install/update and read by the content script's update-prompt overlay; shared by both ends to prevent key-name drift.
 */
export const UPDATE_PENDING = 'margin:update-pending';
export const UPDATE_SEEN = 'margin:update-seen';
