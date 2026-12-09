// WebRTC (WHIP / WHEP) & Online Presence Service for CloudChat Web / Tauri Desktop

const LS_RTC_CONFIG_KEY = 'cloudchat_rtc_config';
const LS_DEVICE_ID_KEY = 'cloudchat_device_id';

export const DEFAULT_RTC_CONFIG = {
  serverUrl: 'https://rtc.yy.nasnas.site:55555',
  username: 'cloudchat',
  password: '0bPucavDW7YC5LLOo8PM',
  allowRemoteCamera: true
};

export function getRtcConfig() {
  try {
    const raw = localStorage.getItem(LS_RTC_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_RTC_CONFIG,
        ...parsed,
        serverUrl: (parsed.serverUrl || DEFAULT_RTC_CONFIG.serverUrl).trim().replace(/\/+$/, '')
      };
    }
  } catch (_) {}
  return { ...DEFAULT_RTC_CONFIG };
}

export function saveRtcConfig(cfg) {
  try {
    const merged = {
      ...DEFAULT_RTC_CONFIG,
      ...(cfg || {}),
      serverUrl: ((cfg?.serverUrl || DEFAULT_RTC_CONFIG.serverUrl) + '').trim().replace(/\/+$/, '')
    };
    localStorage.setItem(LS_RTC_CONFIG_KEY, JSON.stringify(merged));
    return merged;
  } catch (_) {
    return { ...DEFAULT_RTC_CONFIG };
  }
}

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

export function buildStreamPath(profile, deviceId) {
  const dirPart = ((profile?.saveDir || 'default') + '').replace(/[^a-zA-Z0-9_-]/g, '_');
  const devPart = (deviceId || 'dev').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `cam_${dirPart}_${devPart}`;
}

function getRtcAuthHeader(rtcConfig) {
  const user = rtcConfig?.username || '';
  const pass = rtcConfig?.password || '';
  if (!user && !pass) return null;
  try {
    return 'Basic ' + btoa(unescape(encodeURIComponent(`${user}:${pass}`)));
  } catch (_) {
    return 'Basic ' + btoa(`${user}:${pass}`);
  }
}

function waitForIceGatheringComplete(pc, timeoutMs = 350) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') {
      resolve();
      return;
    }
    let settled = false;
    let hasCandidate = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener('icegatheringstatechange', onStateChange);
      pc.removeEventListener('icecandidate', onCandidate);
      clearTimeout(timer);
      resolve();
    };
    const onStateChange = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const onCandidate = (e) => {
      if (e.candidate) {
        hasCandidate = true;
        // 服务端已有固定公网 IP:38324，只要收集到本地候选后稍等 80ms 即可发出 SDP，无需等全部网卡/STUN 超时
        setTimeout(() => { if (hasCandidate) finish(); }, 80);
      } else {
        finish();
      }
    };
    pc.addEventListener('icegatheringstatechange', onStateChange);
    pc.addEventListener('icecandidate', onCandidate);
    const timer = setTimeout(finish, timeoutMs);
  });
}

function resolveResourceUrl(baseUrl, locationHeader) {
  if (!locationHeader) return null;
  if (/^https?:\/\//i.test(locationHeader)) return locationHeader;
  try {
    const u = new URL(baseUrl);
    return new URL(locationHeader, u.origin).toString();
  } catch (_) {
    return null;
  }
}

/**
 * WHIP 推流：将 MediaStream 推送到 MediaMTX 指定路径
 */
export async function startWhipPublish({ stream, streamPath, rtcConfig, onStateChange }) {
  const cfg = rtcConfig || getRtcConfig();
  const baseUrl = (cfg.serverUrl || DEFAULT_RTC_CONFIG.serverUrl).replace(/\/+$/, '');
  const whipUrl = `${baseUrl}/${encodeURIComponent(streamPath)}/whip`;

  const pc = new RTCPeerConnection({
    // 服务端 MediaMTX 已固定广播公网 IP + 38324 端口，无需等待外网 STUN 超时
    iceServers: []
  });

  if (onStateChange) {
    pc.onconnectionstatechange = () => onStateChange(pc.connectionState);
  }

  stream.getTracks().forEach((track) => {
    pc.addTrack(track, stream);
  });

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await waitForIceGatheringComplete(pc, 350);

  const headers = {
    'Content-Type': 'application/sdp'
  };
  const auth = getRtcAuthHeader(cfg);
  if (auth) headers['Authorization'] = auth;

  const res = await fetch(whipUrl, {
    method: 'POST',
    headers,
    body: pc.localDescription.sdp
  });

  if (!res.ok) {
    pc.close();
    if (res.status === 401) throw new Error('RTC 鉴权失败 (401)：请检查设置中的 RTC 账号与密码');
    const txt = await res.text().catch(() => '');
    throw new Error(`WHIP 推流握手失败 (${res.status}): ${txt || res.statusText}`);
  }

  const answerSdp = await res.text();
  const resourceUrl = resolveResourceUrl(whipUrl, res.headers.get('location'));
  await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });

  return {
    pc,
    resourceUrl,
    streamPath,
    stop: async () => {
      try {
        if (resourceUrl) {
          const delHeaders = {};
          if (auth) delHeaders['Authorization'] = auth;
          await fetch(resourceUrl, { method: 'DELETE', headers: delHeaders }).catch(() => {});
        }
      } finally {
        try { pc.close(); } catch (_) {}
      }
    }
  };
}

/**
 * WHEP 拉流：从 MediaMTX 播放指定路径的实时音视频流
 */
export async function startWhepPlay({ streamPath, rtcConfig, onStream, onStateChange }) {
  const cfg = rtcConfig || getRtcConfig();
  const baseUrl = (cfg.serverUrl || DEFAULT_RTC_CONFIG.serverUrl).replace(/\/+$/, '');
  const whepUrl = `${baseUrl}/${encodeURIComponent(streamPath)}/whep`;

  const pc = new RTCPeerConnection({
    iceServers: []
  });

  const remoteStream = new MediaStream();
  pc.ontrack = (event) => {
    if (event.streams && event.streams[0]) {
      event.streams[0].getTracks().forEach(t => {
        if (!remoteStream.getTracks().some(rt => rt.id === t.id)) {
          remoteStream.addTrack(t);
        }
      });
    } else if (event.track) {
      if (!remoteStream.getTracks().some(rt => rt.id === event.track.id)) {
        remoteStream.addTrack(event.track);
      }
    }
    if (onStream) onStream(remoteStream);
  };

  if (onStateChange) {
    pc.onconnectionstatechange = () => onStateChange(pc.connectionState);
  }

  pc.addTransceiver('video', { direction: 'recvonly' });
  pc.addTransceiver('audio', { direction: 'recvonly' });

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await waitForIceGatheringComplete(pc, 350);

  const headers = {
    'Content-Type': 'application/sdp'
  };
  const auth = getRtcAuthHeader(cfg);
  if (auth) headers['Authorization'] = auth;

  const res = await fetch(whepUrl, {
    method: 'POST',
    headers,
    body: pc.localDescription.sdp
  });

  if (!res.ok) {
    pc.close();
    if (res.status === 401) throw new Error('RTC 鉴权失败 (401)');
    if (res.status === 404) throw new Error('对方尚未开始推流或已停止推流 (404)');
    const txt = await res.text().catch(() => '');
    throw new Error(`WHEP 拉流失败 (${res.status}): ${txt || res.statusText}`);
  }

  const answerSdp = await res.text();
  const resourceUrl = resolveResourceUrl(whepUrl, res.headers.get('location'));
  await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });

  return {
    pc,
    remoteStream,
    resourceUrl,
    stop: async () => {
      try {
        if (resourceUrl) {
          const delHeaders = {};
          if (auth) delHeaders['Authorization'] = auth;
          await fetch(resourceUrl, { method: 'DELETE', headers: delHeaders }).catch(() => {});
        }
      } finally {
        try { pc.close(); } catch (_) {}
      }
    }
  };
}

// ===== 在线列表心跳 & 远程唤醒信令（基于现有 WebDAV / S3 共享目录） =====
const PRESENCE_FILE = 'rtc_presence.json';
const PRESENCE_TTL_MS = 50000; // 50 秒无心跳视为离线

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

export async function sendRemoteCameraCommand({ client, targetDeviceId, action, fromDeviceId, fromName, streamPath }) {
  if (!client || !targetDeviceId) throw new Error('存储客户端或目标设备无效');
  const cmd = {
    cmdId: `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    action: action || 'start_camera',
    fromDeviceId,
    fromName: fromName || '在线成员',
    streamPath,
    ts: Date.now()
  };
  await client.uploadText(JSON.stringify(cmd), `rtc_cmd_${targetDeviceId}.json`);
  return cmd;
}

const handledCmdIds = new Set();

export async function pollRemoteCameraCommand({ client, myDeviceId }) {
  if (!client || !myDeviceId) return null;
  const fileName = `rtc_cmd_${myDeviceId}.json`;
  try {
    const raw = await client.downloadText(fileName);
    if (!raw || raw.trim() === '{}' || raw.trim() === '') return null;
    const cmd = JSON.parse(raw);
    if (!cmd || !cmd.cmdId || !cmd.action) return null;
    if (handledCmdIds.has(cmd.cmdId)) return null;
    // 超过 35 秒的过期指令丢弃
    if (Date.now() - (cmd.ts || 0) > 35000) {
      await client.uploadText('{}', fileName).catch(() => {});
      return null;
    }
    handledCmdIds.add(cmd.cmdId);
    // 立即清空指令文件防止重复触发
    await client.uploadText('{}', fileName).catch(() => {});
    return cmd;
  } catch (_) {
    return null;
  }
}
