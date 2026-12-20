/**
 * Pass files and a workflow from the home page to the editor ("Open in editor").
 * Files are too large for localStorage, so they wait in IndexedDB for one read.
 */
const DB = 'forkframe', STORE = 'handoff', KEY = 'next';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then((db) => new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = work(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(req.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  }));
}

export interface Handoff { graph: unknown; files: File[] }

export const giveHandoff = (value: Handoff) => transact('readwrite', (s) => s.put(value, KEY));

/** The waiting handoff, removed as it is read. */
export async function takeHandoff(): Promise<Handoff | null> {
  try {
    const value = await transact<Handoff | undefined>('readonly', (s) => s.get(KEY));
    await transact('readwrite', (s) => s.delete(KEY));
    return value ?? null;
  } catch {
    return null;
  }
}
