/** Where the web build keeps the file handles it was given, so that a file can be reopened later. */
export interface HandleStore {
  put(id: string, handle: unknown): Promise<void>;
  get(id: string): Promise<unknown | undefined>;
  delete(id: string): Promise<void>;
  keys(): Promise<string[]>;
}

const DB_NAME = "bleterm";
const STORE = "fileHandles";

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("IndexedDB request failed"));
  });
}

/**
 * Handles are structured-cloneable, so IndexedDB (not localStorage) can hold them. Null when the
 * browser has no IndexedDB or refuses it, in which case files simply cannot be reopened.
 */
export function createIndexedDbHandleStore(factory: IDBFactory | undefined = globalThis.indexedDB): HandleStore | null {
  if (!factory) return null;
  let db: Promise<IDBDatabase> | null = null;
  const open = () =>
    (db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const opening = factory.open(DB_NAME, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error ?? new Error("Cannot open IndexedDB"));
      opening.onblocked = () => reject(new Error("IndexedDB is blocked"));
    }));
  const store = async (mode: IDBTransactionMode) => (await open()).transaction(STORE, mode).objectStore(STORE);
  return {
    put: async (id, handle) => void (await request((await store("readwrite")).put(handle, id))),
    get: async (id) => (await request((await store("readonly")).get(id))) as unknown,
    delete: async (id) => void (await request((await store("readwrite")).delete(id))),
    keys: async () => (await request((await store("readonly")).getAllKeys())).map(String),
  };
}
