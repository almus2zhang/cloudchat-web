// IndexedDB cache helper for attachment blobs
const DB_NAME = 'cloudchat_cache';
const DB_VERSION = 1;
const STORE_NAME = 'files';
let db = null;

export function initDB() {
    return new Promise((resolve) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = (e) => {
            const database = e.target.result;
            if (!database.objectStoreNames.contains(STORE_NAME)) {
                database.createObjectStore(STORE_NAME);
            }
        };
        request.onsuccess = (e) => {
            db = e.target.result;
            resolve();
        };
        request.onerror = (e) => {
            console.error('IndexedDB init error:', e);
            resolve(); // Fallback to memory-only
        };
    });
}

export function cacheFile(id, blob) {
    if (!db) return;
    try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(blob, id);
    } catch (e) {
        console.error('Failed to cache file in DB:', e);
    }
}

export function getCachedFile(id) {
    return new Promise((resolve) => {
        if (!db) return resolve(null);
        try {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const req = tx.objectStore(STORE_NAME).get(id);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        } catch (e) {
            resolve(null);
        }
    });
}

export function clearAllCache() {
    return new Promise((resolve) => {
        if (!db) return resolve();
        try {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).clear();
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        } catch (e) {
            console.warn('Failed to clear IndexedDB cache:', e);
            resolve();
        }
    });
}

// 清理附件媒体缓存，但保留所有已缓存的真实头像 (avatar_*) 以及其他配置账号的本地消息记录
export function clearMediaCacheKeepAvatars(targetProfileId = null) {
    return new Promise((resolve) => {
        if (!db) return resolve();
        try {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            const req = store.openKeyCursor ? store.openKeyCursor() : store.openCursor();
            req.onsuccess = (e) => {
                const cursor = e.target.result;
                if (cursor) {
                    const key = String(cursor.key || '');
                    const isAvatar = key.startsWith('avatar_');
                    const isOtherHistory = key.startsWith('history_array_') && (!targetProfileId || key !== `history_array_${targetProfileId}`);
                    if (!isAvatar && !isOtherHistory) {
                        store.delete(cursor.key);
                    }
                    cursor.continue();
                }
            };
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        } catch (e) {
            console.warn('Failed to selectively clear IndexedDB cache:', e);
            resolve();
        }
    });
}
export function deleteCachedFile(id) {
    return new Promise((resolve) => {
        if (!db) return resolve();
        try {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const req = tx.objectStore(STORE_NAME).delete(id);
            req.onsuccess = () => resolve();
            req.onerror = () => resolve();
        } catch (e) {
            resolve();
        }
    });
}
