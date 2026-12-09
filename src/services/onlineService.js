// Online Presence Service for CloudChat Web / Tauri Desktop

const LS_DEVICE_ID_KEY = 'cloudchat_device_id';
const PRESENCE_FILE = 'rtc_presence.json';
const PRESENCE_TTL_MS = 50000; // 50 秒无心跳视为离线

export function getDevicePlatform() {
  if (typeof window !== 'undefined' && (window.__TAURI_INTERNALS__ || window.__TAURI__)) {
    return 'desktop';
  }
  return 'web';
}

export function getDeviceId() {
  try {
    let id = localStorage.getItem(LS_DEVICE_ID_KEY);
    if (!id) {
      const prefix = getDevicePlatform() === 'desktop' ? 'win' : 'web';
      const rand = Math.random().toString(36).substring(2, 8);
      id = `${prefix}_${Date.now().toString(36)}_${rand}`;
      localStorage.setItem(LS_DEVICE_ID_KEY, id);
    }
    return id;
  } catch (_) {
    return `web_${Date.now().toString(36)}`;
  }
}

export async function syncPresenceHeartbeat({ client, myEntry }) {
  if (!client || !myEntry?.deviceId) return [];
  const now = Date.now();
  let list = [];
  try {
    const raw = await client.downloadText(PRESENCE_FILE);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    }
  } catch (_) {}

  const alive = list.filter(
    (item) => item && item.deviceId && item.deviceId !== myEntry.deviceId && (now - (item.lastSeen || 0) < PRESENCE_TTL_MS)
  );
  const updatedList = [{ ...myEntry, lastSeen: now }, ...alive];

  try {
    await client.uploadText(JSON.stringify(updatedList), PRESENCE_FILE);
  } catch (e) {
    console.warn('[Presence] upload heartbeat failed:', e?.message || e);
  }
  return updatedList;
}

export async function fetchOnlineClients(client) {
  if (!client) return [];
  const now = Date.now();
  try {
    const raw = await client.downloadText(PRESENCE_FILE);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && item.deviceId && (now - (item.lastSeen || 0) < PRESENCE_TTL_MS));
  } catch (_) {
    return [];
  }
}
