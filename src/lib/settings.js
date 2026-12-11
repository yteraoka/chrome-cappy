// Settings in chrome.storage.local (the service worker, popup and options page read them;
// the offscreen document gets them from the service worker).

export const DEFAULT_SETTINGS = {
  // Record the microphone as the "mic" track (you).
  recordMic: true,
  // Input device ID ('' = the default device).
  micDeviceId: '',
  micDeviceLabel: '',
  // Start with the microphone muted.
  startMuted: false,
  // Audio processing of the microphone. Echo cancellation removes the meeting audio that the
  // microphone picks up from the speakers (with headphones it changes nothing).
  echoCancellation: true,
  noiseSuppression: false,
  autoGainControl: false,
  // Capture the tab's video too, so screenshots work while the tab is in the background.
  captureVideo: true,
  // Path of the output directory as your shell sees it, for the command shown after saving
  // ('' = the default for the OS).
  cliBase: '',
};

export async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings ?? {}) };
}

export async function saveSettings(patch) {
  const current = await loadSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}
