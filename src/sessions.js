const storeName = "sessions";
let database;

function openDatabase() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("daturnalia", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        database = undefined;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    database = undefined;
    throw error;
  });
  return database;
}

async function sessionRequest(mode, action) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const request = action(transaction.objectStore(storeName));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

export function readSession(filename) {
  return sessionRequest("readonly", (store) => store.get(filename));
}

export function writeSession(filename, session) {
  return sessionRequest("readwrite", (store) => store.put(session, filename));
}

export function stlFingerprint(buffer) {
  // The filename picks the save slot. Check the bytes before reusing mesh indices.
  const words = new Uint32Array(buffer, 0, Math.floor(buffer.byteLength / 4));
  let hash = 2166136261;
  for (let i = 0; i < words.length; i++) hash = Math.imul(hash ^ words[i], 16777619);
  const tail = new Uint8Array(buffer, words.byteLength);
  for (const byte of tail) hash = Math.imul(hash ^ byte, 16777619);
  return buffer.byteLength + ":" + (hash >>> 0).toString(16);
}
