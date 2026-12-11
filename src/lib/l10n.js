// English / Japanese messages, chosen by the browser's UI language (like cappy's l10n.T).

function uiLanguage() {
  try {
    if (globalThis.chrome?.i18n?.getUILanguage) return chrome.i18n.getUILanguage();
  } catch {
    // not in an extension page
  }
  return globalThis.navigator?.language ?? 'en';
}

export const japanese = /^ja\b/i.test(uiLanguage());

/** t('Recording', '録音中') */
export function t(en, ja) {
  return japanese ? ja : en;
}

/** Replaces text of elements with data-en / data-ja attributes. */
export function localize(root = document) {
  for (const el of root.querySelectorAll('[data-en]')) {
    const text = japanese ? el.dataset.ja ?? el.dataset.en : el.dataset.en;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') el.placeholder = text;
    else el.textContent = text;
  }
  document.documentElement.lang = japanese ? 'ja' : 'en';
}
