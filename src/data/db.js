// @ts-check

export const DB_NAME = 'PharmTrainerDB';
export const SCHEMA_VERSION = 2;

const STORES = [
  { name: 'brands', keyPath: 'id', indexes: [{ name: 'nameKey', keyPath: 'nameKey', unique: true }, { name: 'brandCode', keyPath: 'brandCode', unique: false }] },
  { name: 'variants', keyPath: 'id', indexes: [{ name: 'brandId', keyPath: 'brandId', unique: false }, { name: 'activeDedupeKey', keyPath: 'activeDedupeKey', unique: true }] },
  { name: 'drugs', keyPath: 'id', indexes: [{ name: 'brandId', keyPath: 'brandId', unique: false }, { name: 'activeDedupeKey', keyPath: 'activeDedupeKey', unique: true }, { name: 'imageFilename', keyPath: 'imageFilename', unique: false }] },
  { name: 'drugClasses', keyPath: 'id', indexes: [{ name: 'labelKey', keyPath: 'labelKey', unique: true }] },
  { name: 'indications', keyPath: 'id', indexes: [{ name: 'labelKey', keyPath: 'labelKey', unique: true }] },
  { name: 'images', keyPath: 'id', indexes: [{ name: 'sha256', keyPath: 'sha256', unique: true }, { name: 'filenameKey', keyPath: 'filenameKey', unique: false }] },
  { name: 'lasaCache', keyPath: 'id', indexes: [] },
  { name: 'mistakes', keyPath: 'id', indexes: [{ name: 'dueAt', keyPath: 'dueAt', unique: false }] },
  { name: 'attempts', keyPath: 'id', indexes: [{ name: 'ts', keyPath: 'ts', unique: false }, { name: 'brandId', keyPath: 'brandId', unique: false }] },
  { name: 'cards', keyPath: 'id', indexes: [{ name: 'due', keyPath: 'due', unique: false }] },
  { name: 'sessions', keyPath: 'id', indexes: [] },
  { name: 'settings', keyPath: 'key', indexes: [] },
  { name: 'aiConfig', keyPath: 'key', indexes: [] },
  { name: 'auditLog', keyPath: 'id', indexes: [{ name: 'ts', keyPath: 'ts', unique: false }] }
];

export const STORE_NAMES = STORES.map((s) => s.name);
const KEY_PATHS = Object.fromEntries(STORES.map((s) => [s.name, s.keyPath]));
const INDEX_KEY_PATHS = Object.fromEntries(
  STORES.map((s) => [s.name, Object.fromEntries(s.indexes.map((i) => [i.name, i.keyPath]))])
);

/** @type {IDBDatabase | null} */
let idbInstance = null;
/** @type {boolean} */
let memoryMode = false;
/** Incremented after every store mutation for zero-dependency cache invalidation. */
let dbGeneration = 0;
/** @type {Record<string, Map<string, any>>} */
const memStores = Object.fromEntries(STORES.map((s) => [s.name, new Map()]));

export function isMemoryMode() { return memoryMode; }
export function getDbGeneration() { return dbGeneration; }

/**
 * Initialize IndexedDB with schema guard and safe in-memory fallback.
 * @returns {Promise<{ ok: true, mode: 'idb' | 'memory' } | { ok: false, error: string }>}
 */
export async function initDatabase() {
  if (idbInstance) return { ok: true, mode: 'idb' };
  if (typeof indexedDB === 'undefined') {
    memoryMode = true;
    return { ok: true, mode: 'memory' };
  }

  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(() => {});
    }

    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, SCHEMA_VERSION);
      req.onupgradeneeded = (ev) => {
        const database = req.result;
        if (ev.oldVersion > SCHEMA_VERSION) {
          reject(new Error('NEWER_SCHEMA'));
          return;
        }
        for (const def of STORES) {
          if (!database.objectStoreNames.contains(def.name)) {
            const store = database.createObjectStore(def.name, { keyPath: def.keyPath });
            for (const idx of def.indexes) {
              store.createIndex(idx.name, idx.keyPath, { unique: idx.unique });
            }
          } else if (req.transaction) {
            const store = req.transaction.objectStore(def.name);
            for (const idx of def.indexes) {
              if (!store.indexNames.contains(idx.name)) {
                store.createIndex(idx.name, idx.keyPath, { unique: idx.unique });
              }
            }
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IDB_OPEN_FAILED'));
    });

    idbInstance = db;
    memoryMode = false;
    return { ok: true, mode: 'idb' };
  } catch (err) {
    if (err && err.message === 'NEWER_SCHEMA') {
      return { ok: false, error: 'قاعدة البيانات محفوظة بإصدار أحدث من هذا التطبيق.' };
    }
    memoryMode = true;
    return { ok: true, mode: 'memory' };
  }
}

/**
 * Get a single record by primary key (avoids loading a whole store).
 * @param {string} storeName
 * @param {string} key
 * @returns {Promise<any | undefined>}
 */
export async function getOne(storeName, key) {
  if (memoryMode) {
    const v = memStores[storeName].get(key);
    return v === undefined ? undefined : structuredClone(v);
  }
  const db = /** @type {IDBDatabase} */ (idbInstance);
  return new Promise((resolve, reject) => {
    const req = db.transaction(storeName, 'readonly').objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Find the first record whose indexed field equals `value` (uses the real index in IndexedDB).
 * @param {string} storeName
 * @param {string} indexName
 * @param {any} value
 * @returns {Promise<any | undefined>}
 */
export async function getByIndex(storeName, indexName, value) {
  if (memoryMode) {
    const kp = INDEX_KEY_PATHS[storeName]?.[indexName] || indexName;
    for (const row of memStores[storeName].values()) if (row[kp] === value) return structuredClone(row);
    return undefined;
  }
  const db = /** @type {IDBDatabase} */ (idbInstance);
  return new Promise((resolve, reject) => {
    const req = db.transaction(storeName, 'readonly').objectStore(storeName).index(indexName).get(value);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Get all primary keys from a store without reading record values (safe for Blob stores).
 * @param {string} storeName
 * @returns {Promise<string[]>}
 */
export async function getAllKeys(storeName) {
  if (memoryMode) return Array.from(memStores[storeName].keys()).map(String);
  const db = /** @type {IDBDatabase} */ (idbInstance);
  return new Promise((resolve, reject) => {
    const req = db.transaction(storeName, 'readonly').objectStore(storeName).getAllKeys();
    req.onsuccess = () => resolve((req.result || []).map(String));
    req.onerror = () => reject(req.error);
  });
}

/**
 * Read `{ primaryKey, indexKey }` pairs via an index key cursor without deserializing Blobs.
 * @param {string} storeName
 * @param {string} indexName
 * @returns {Promise<Array<{ primaryKey: string, indexKey: any }>>}
 */
export async function getIndexEntries(storeName, indexName) {
  if (memoryMode) {
    const kp = INDEX_KEY_PATHS[storeName]?.[indexName] || indexName;
    const out = [];
    for (const [pk, row] of memStores[storeName].entries()) {
      const iv = row?.[kp];
      if (iv !== undefined && iv !== null) out.push({ primaryKey: String(pk), indexKey: iv });
    }
    return out;
  }
  const db = /** @type {IDBDatabase} */ (idbInstance);
  return new Promise((resolve, reject) => {
    const out = [];
    const req = db.transaction(storeName, 'readonly').objectStore(storeName).index(indexName).openKeyCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        out.push({ primaryKey: String(cursor.primaryKey), indexKey: cursor.key });
        cursor.continue();
      } else {
        resolve(out);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Get all records from a store.
 * @param {string} storeName
 * @returns {Promise<any[]>}
 */
export async function getAll(storeName) {
  if (memoryMode) return Array.from(memStores[storeName].values());
  const db = /** @type {IDBDatabase} */ (idbInstance);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Put a single record into a store.
 * @param {string} storeName
 * @param {any} value
 */
export async function putOne(storeName, value) {
  if (memoryMode) {
    const key = value[KEY_PATHS[storeName] || 'id'];
    memStores[storeName].set(key, structuredClone(value));
    dbGeneration++;
    return;
  }
  const db = /** @type {IDBDatabase} */ (idbInstance);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => { dbGeneration++; resolve(); };
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Run an atomic multi-store write batch.
 * @param {string[]} storeNames
 * @param {Array<{ store: string, op: 'put' | 'delete', value?: any, key?: string }>} ops
 */
export async function runAtomicBatch(storeNames, ops) {
  if (!ops || ops.length === 0) return;
  if (memoryMode) {
    for (const item of ops) {
      if (item.op === 'put') {
        const k = item.value[KEY_PATHS[item.store] || 'id'];
        memStores[item.store].set(k, structuredClone(item.value));
      } else if (item.op === 'delete' && item.key) {
        memStores[item.store].delete(item.key);
      }
    }
    dbGeneration++;
    return;
  }
  const db = /** @type {IDBDatabase} */ (idbInstance);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeNames, 'readwrite');
    for (const item of ops) {
      const store = tx.objectStore(item.store);
      if (item.op === 'put') store.put(item.value);
      else if (item.op === 'delete' && item.key) store.delete(item.key);
    }
    tx.oncomplete = () => { dbGeneration++; resolve(); };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('TX_ABORTED'));
  });
}

/**
 * Clear all records from the listed stores in one atomic transaction.
 * @param {string[]} [storeNames]
 */
export async function clearStores(storeNames = STORE_NAMES) {
  if (memoryMode) {
    for (const s of storeNames) memStores[s]?.clear();
    dbGeneration++;
    return;
  }
  const db = /** @type {IDBDatabase} */ (idbInstance);
  const valid = storeNames.filter((s) => db.objectStoreNames.contains(s));
  if (valid.length === 0) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(valid, 'readwrite');
    for (const s of valid) tx.objectStore(s).clear();
    tx.oncomplete = () => { dbGeneration++; resolve(); };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('CLEAR_ABORTED'));
  });
}
