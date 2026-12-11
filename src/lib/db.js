// A small key-value store in IndexedDB, shared by every page of the extension.
// The offscreen document cannot use chrome.storage, and directory handles of the File System
// Access API can only be kept in IndexedDB, so both live here.
//
// Keys:
//   outputDir  FileSystemDirectoryHandle of the output directory (~/Recordings/cappy)
//   active     the recording in progress (to recover it if Chrome or the extension stops)
//   last       { dirName, savedAt } of the last saved session

const DB_NAME = 'chrome-cappy';
const STORE = 'kv';

let opening;

function open() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        opening = undefined;
        reject(req.error);
      };
    });
  }
  return opening;
}

async function tx(mode, body) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = body(t.objectStore(STORE));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const dbGet = (key) => tx('readonly', (s) => s.get(key));
export const dbSet = (key, value) => tx('readwrite', (s) => s.put(value, key));
export const dbDelete = (key) => tx('readwrite', (s) => s.delete(key));

/** The output directory handle and its permission (granted, prompt, denied or none). */
export async function outputDirStatus() {
  const handle = await dbGet('outputDir');
  if (!handle) return { handle: null, permission: 'none' };
  let permission = 'prompt';
  try {
    permission = await handle.queryPermission({ mode: 'readwrite' });
  } catch {
    permission = 'prompt';
  }
  return { handle, permission };
}
