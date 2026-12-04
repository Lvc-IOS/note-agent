const DB_NAME = 'note-agent';
const STORE = 'kv';

function canUseIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

async function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbGet(key: string): Promise<string | null> {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, 'readonly');
    const store = tx.objectStore(STORE);
    const request = store.get(key);
    return await new Promise<string | null>((resolve, reject) => {
      request.onsuccess = () => {
        const value = request.result;
        resolve(typeof value === 'string' ? value : null);
      };
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function idbSet(key: string, value: string): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    store.put(value, key);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function idbDel(key: string): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    store.delete(key);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

function lsGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function lsSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

function lsDel(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

export async function kvGet(key: string): Promise<string | null> {
  if (!canUseIndexedDb()) return lsGet(key);
  try {
    return await idbGet(key);
  } catch {
    return lsGet(key);
  }
}

export async function kvSet(key: string, value: string): Promise<void> {
  if (!canUseIndexedDb()) {
    lsSet(key, value);
    return;
  }
  try {
    await idbSet(key, value);
  } catch {
    lsSet(key, value);
  }
}

export async function kvDel(key: string): Promise<void> {
  if (!canUseIndexedDb()) {
    lsDel(key);
    return;
  }
  try {
    await idbDel(key);
  } catch {
    lsDel(key);
  }
}
