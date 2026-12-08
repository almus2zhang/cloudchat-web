/**
 * OneYes Config Hub Client for CloudChat Web & Desktop
 * Features:
 * - Zero-Knowledge End-to-End Encryption (E2EE)
 * - PBKDF2-HMAC-SHA256 (100,000 iterations) Key Derivation
 * - AES-256-GCM (12-byte IV, 16-byte tag) Authenticated Encryption
 * - Compatible with OneYes Python SDK and Android Client
 */

const ITERATIONS = 100000;
const KEY_LEN_BITS = 256;
const APP_NAME = 'cloudchat';

// 用户昵称 (username) 与头像 (avatar) 均为每个客户端的本地个性化设置，不参与 OneYes 配置同步与差异对比：
// - 推送云端时清空 username 与 avatar，避免某个客户端推送后把所有设备的昵称与头像统一成同一个。
// - 拉取/合并本地已有配置时原样保留本地 username 与本地头像。
// - 云端新增配置落地本地时赋予当前客户端默认昵称（桌面端 Desktop / 网页端 WebUser），不沿用云端旧昵称。
const getDefaultLocalUsername = () => {
  const isTauri = typeof window !== 'undefined' && !!(window.__TAURI_INTERNALS__ || window.__TAURI__);
  return isTauri ? 'Desktop' : 'WebUser';
};

export const stripLocalPersonalFields = (p) => ({
  ...p,
  username: '',
  avatar: '',
  avatarUrl: '',
  avatarDataUrl: ''
});

export const initNewRemoteAccountForLocal = (remote) => ({
  ...stripLocalPersonalFields(remote),
  username: getDefaultLocalUsername()
});

export const keepLocalPersonalFields = (remote, local) => ({
  ...remote,
  username: local?.username || getDefaultLocalUsername(),
  avatar: local?.avatar || '',
  avatarUrl: local?.avatar || local?.avatarUrl || '',
  avatarDataUrl: local?.avatarDataUrl || ''
});

const LS_KEYS = {
  SERVER_URL: 'cloudchat_oneyes_server_url',
  EMAIL: 'cloudchat_oneyes_email',
  PASSWORD: 'cloudchat_oneyes_password',
  REMEMBER_PWD: 'cloudchat_oneyes_remember_pwd',
  LAST_SYNC_VER: 'cloudchat_oneyes_last_sync_ver',
  LAST_SYNC_TIME: 'cloudchat_oneyes_last_sync_time'
};

export function getOneYesStoredConfig() {
  try {
    const remember = localStorage.getItem(LS_KEYS.REMEMBER_PWD) !== 'false';
    return {
      serverUrl: localStorage.getItem(LS_KEYS.SERVER_URL) || 'http://192.168.10.66:8890',
      email: localStorage.getItem(LS_KEYS.EMAIL) || '',
      password: remember ? (localStorage.getItem(LS_KEYS.PASSWORD) || '') : '',
      rememberPassword: remember,
      lastSyncVersion: parseInt(localStorage.getItem(LS_KEYS.LAST_SYNC_VER) || '0', 10),
      lastSyncTime: parseInt(localStorage.getItem(LS_KEYS.LAST_SYNC_TIME) || '0', 10)
    };
  } catch (_) {
    return {
      serverUrl: 'http://192.168.10.66:8890',
      email: '',
      password: '',
      rememberPassword: true,
      lastSyncVersion: 0,
      lastSyncTime: 0
    };
  }
}

export function saveOneYesStoredConfig({ serverUrl, email, password, rememberPassword, lastSyncVersion, lastSyncTime }) {
  try {
    if (serverUrl !== undefined) localStorage.setItem(LS_KEYS.SERVER_URL, serverUrl.trim().replace(/\/+$/, ''));
    if (email !== undefined) localStorage.setItem(LS_KEYS.EMAIL, email.trim().toLowerCase());
    if (rememberPassword !== undefined) {
      localStorage.setItem(LS_KEYS.REMEMBER_PWD, rememberPassword ? 'true' : 'false');
      if (rememberPassword && password !== undefined) {
        localStorage.setItem(LS_KEYS.PASSWORD, password);
      } else if (!rememberPassword) {
        localStorage.removeItem(LS_KEYS.PASSWORD);
      }
    } else if (password !== undefined && localStorage.getItem(LS_KEYS.REMEMBER_PWD) !== 'false') {
      localStorage.setItem(LS_KEYS.PASSWORD, password);
    }
    if (lastSyncVersion !== undefined) localStorage.setItem(LS_KEYS.LAST_SYNC_VER, String(lastSyncVersion));
    if (lastSyncTime !== undefined) localStorage.setItem(LS_KEYS.LAST_SYNC_TIME, String(lastSyncTime));
  } catch (e) {
    console.error('Failed to save OneYes settings to localStorage:', e);
  }
}

// Uint8Array to Base64
function bufferToBase64(buffer) {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

// Base64 to Uint8Array
function base64ToBuffer(b64) {
  const binary = window.atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * 派生 Auth Key (Base64) 与 Data Key (CryptoKey for AES-GCM)
 */
export async function deriveKeys(email, password) {
  const cleanEmail = email.trim().toLowerCase();
  const enc = new TextEncoder();
  const passwordKey = await window.crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits', 'deriveKey']
  );

  // 1. Auth Key: salt = "oneyes_auth_" + email
  const authSalt = enc.encode(`oneyes_auth_${cleanEmail}`);
  const authBits = await window.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: authSalt,
      iterations: ITERATIONS,
      hash: 'SHA-256'
    },
    passwordKey,
    KEY_LEN_BITS
  );
  const authKeyB64 = bufferToBase64(authBits);

  // 2. Data Key: salt = "oneyes_data_" + email
  const dataSalt = enc.encode(`oneyes_data_${cleanEmail}`);
  const dataCryptoKey = await window.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: dataSalt,
      iterations: ITERATIONS,
      hash: 'SHA-256'
    },
    passwordKey,
    { name: 'AES-GCM', length: KEY_LEN_BITS },
    false,
    ['encrypt', 'decrypt']
  );

  return { authKeyB64, dataCryptoKey };
}

/**
 * AES-256-GCM 加密 (12字节随机IV + 16字节Tag)
 */
export async function encryptData(plainText, dataCryptoKey) {
  const enc = new TextEncoder();
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const encodedPlain = enc.encode(plainText);

  // subtle.encrypt with AES-GCM appends 16-byte tag to the ciphertext
  const cipherBuffer = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    dataCryptoKey,
    encodedPlain
  );

  const cipherBytes = new Uint8Array(cipherBuffer);
  const packaged = new Uint8Array(iv.byteLength + cipherBytes.byteLength);
  packaged.set(iv, 0);
  packaged.set(cipherBytes, iv.byteLength);

  return bufferToBase64(packaged);
}

/**
 * AES-256-GCM 解密
 */
export async function decryptData(encryptedB64, dataCryptoKey) {
  const rawBytes = base64ToBuffer(encryptedB64);
  if (rawBytes.byteLength < 12) {
    throw new Error('加密数据格式异常，长度不足 12 字节');
  }

  const iv = rawBytes.slice(0, 12);
  const cipherWithTag = rawBytes.slice(12);

  const plainBuffer = await window.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    dataCryptoKey,
    cipherWithTag
  );

  return new TextDecoder().decode(plainBuffer);
}

/**
 * 校验登录
 */
export async function login(serverUrl, email, password) {
  const cleanUrl = serverUrl.trim().replace(/\/+$/, '');
  const cleanEmail = email.trim().toLowerCase();
  const { authKeyB64 } = await deriveKeys(cleanEmail, password);

  const res = await fetch(`${cleanUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: cleanEmail, auth_key: authKeyB64 })
  });

  if (res.status === 401) {
    throw new Error('OneYes 账号邮箱或密码错误');
  }
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`登录验证失败 [HTTP ${res.status}]: ${errText}`);
  }
  return true;
}

/**
 * 注册新账号
 */
export async function register(serverUrl, email, password) {
  const cleanUrl = serverUrl.trim().replace(/\/+$/, '');
  const cleanEmail = email.trim().toLowerCase();
  const { authKeyB64 } = await deriveKeys(cleanEmail, password);

  const res = await fetch(`${cleanUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: cleanEmail, auth_key: authKeyB64 })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`注册失败 [HTTP ${res.status}]: ${errText}`);
  }
  return true;
}

/**
 * 从云端拉取配置
 */
export async function pullConfig(serverUrl, email, password, appName = APP_NAME) {
  const cleanUrl = serverUrl.trim().replace(/\/+$/, '');
  const cleanEmail = email.trim().toLowerCase();
  const { authKeyB64, dataCryptoKey } = await deriveKeys(cleanEmail, password);

  const res = await fetch(`${cleanUrl}/api/config/${appName}`, {
    method: 'GET',
    headers: {
      'X-Email': cleanEmail,
      'X-Auth-Key': authKeyB64
    }
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`拉取云端配置失败 [HTTP ${res.status}]: ${errText}`);
  }

  const data = await res.json();
  if (!data.exists || !data.encrypted_data) {
    return { content: null, version: 0 };
  }

  const plainJson = await decryptData(data.encrypted_data, dataCryptoKey);
  const parsed = JSON.parse(plainJson);
  return { content: parsed, version: data.version || 1 };
}

/**
 * 推送配置到云端
 */
export async function pushConfig(serverUrl, email, password, configContent, remark = 'Update from Web/Desktop', appName = APP_NAME) {
  const cleanUrl = serverUrl.trim().replace(/\/+$/, '');
  const cleanEmail = email.trim().toLowerCase();
  const { authKeyB64, dataCryptoKey } = await deriveKeys(cleanEmail, password);

  const plainJson = JSON.stringify(configContent);
  const encryptedData = await encryptData(plainJson, dataCryptoKey);

  const res = await fetch(`${cleanUrl}/api/config/${appName}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Email': cleanEmail,
      'X-Auth-Key': authKeyB64
    },
    body: JSON.stringify({
      encrypted_data: encryptedData,
      remark
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`推送配置失败 [HTTP ${res.status}]: ${errText}`);
  }

  const data = await res.json();
  return data.version || 1;
}

/**
 * 双向智能合并同步
 */
export async function syncConfig({
  serverUrl,
  email,
  password,
  localProfiles = [],
  localCategories = [],
  localAiConfig = null,
  mergeStrategy = 'remote_first',
  appName = APP_NAME
}) {
  const { content: remoteContent, version: remoteVer } = await pullConfig(serverUrl, email, password, appName);

  if (!remoteContent) {
    // 云端无配置
    if (localProfiles.length === 0) {
      return {
        profiles: [],
        categories: localCategories,
        aiConfig: localAiConfig,
        version: 0,
        pushedToCloud: false,
        message: '本地与云端均无配置'
      };
    }

    const initialContent = {
      app: 'cloudchat',
      version: 1,
      updatedAt: Date.now(),
      // 用户昵称与头像均为客户端本地设置，不上传云端
      accounts: localProfiles.map(stripLocalPersonalFields),
      categories: localCategories,
      aiConfig: localAiConfig
    };

    const newVer = await pushConfig(serverUrl, email, password, initialContent, `首次从 Web/Desktop 同步 (${localProfiles.length} 个配置)`, appName);
    return {
      profiles: localProfiles,
      categories: localCategories,
      aiConfig: localAiConfig,
      version: newVer,
      pushedToCloud: true,
      message: `已将本地 ${localProfiles.length} 个配置初始化上传至 OneYes 云端 (v${newVer})`
    };
  }

  // 双向智能合并
  const remoteAccounts = remoteContent.accounts || remoteContent.profiles || [];
  const mergedProfiles = [...localProfiles];

  remoteAccounts.forEach(rAcc => {
    // 云端昵称与头像不带入：均按各客户端本地保留
    const safeRemote = stripLocalPersonalFields(rAcc);

    const idx = mergedProfiles.findIndex(p =>
      p.id === safeRemote.id ||
      (p.name && p.name === safeRemote.name) ||
      (p.webDavUrl && p.webDavUrl === safeRemote.webDavUrl) ||
      (p.endpoint && p.endpoint === safeRemote.endpoint)
    );

    if (idx >= 0) {
      if (mergeStrategy === 'remote_first') {
        const localProfile = mergedProfiles[idx];
        // 云端覆盖其它字段，但保留本地昵称、本地头像与本地主键
        mergedProfiles[idx] = keepLocalPersonalFields(safeRemote, localProfile);
        mergedProfiles[idx].id = localProfile.id;
      }
    } else {
      // 云端新增项赋予本机默认昵称且不带头像
      mergedProfiles.push(initNewRemoteAccountForLocal(safeRemote));
    }
  });

  // 检查本地是否有云端不存在的独有项
  const hasLocalOnly = localProfiles.some(lAcc =>
    !remoteAccounts.some(rAcc =>
      lAcc.id === rAcc.id ||
      (lAcc.name && lAcc.name === rAcc.name) ||
      (lAcc.webDavUrl && lAcc.webDavUrl === rAcc.webDavUrl) ||
      (lAcc.endpoint && lAcc.endpoint === rAcc.endpoint)
    )
  );

  // 合并分类
  const mergedCategories = [...(localCategories || [])];
  (remoteContent.categories || []).forEach(rCat => {
    if (!mergedCategories.some(c => c.id === rCat.id || c.name === rCat.name)) {
      mergedCategories.push(rCat);
    }
  });

  // 合并 AI 配置
  const remoteAi = remoteContent.aiConfig;
  const mergedAiConfig = (mergeStrategy === 'remote_first' && remoteAi && (remoteAi.geminiApiKey || remoteAi.openaiApiKey))
    ? { ...(localAiConfig || {}), ...remoteAi }
    : (localAiConfig || remoteAi);

  let finalVer = remoteVer;
  let pushed = false;

  if (hasLocalOnly) {
    const finalContent = {
      app: 'cloudchat',
      version: 1,
      updatedAt: Date.now(),
      // 用户昵称与头像均为客户端本地设置，不上传云端
      accounts: mergedProfiles.map(stripLocalPersonalFields),
      categories: mergedCategories,
      aiConfig: mergedAiConfig
    };
    finalVer = await pushConfig(serverUrl, email, password, finalContent, `Web/Desktop 双向合并同步 (${mergedProfiles.length} 个配置)`, appName);
    pushed = true;
  }

  const desc = pushed
    ? `同步成功！本地合并更新，并回推云端新版本 (v${finalVer}，共 ${mergedProfiles.length} 个配置)`
    : `同步成功！已同步至最新云端配置 (v${finalVer}，共 ${mergedProfiles.length} 个配置)`;

  return {
    profiles: mergedProfiles,
    categories: mergedCategories,
    aiConfig: mergedAiConfig,
    version: finalVer,
    pushedToCloud: pushed,
    message: desc
  };
}

const ACCOUNT_COMPARE_FIELDS = [
  { key: 'name', label: '配置名称' },
  { key: 'type', label: '存储类型' },
  // 用户昵称 (username) 与头像 (avatar) 为各客户端本地个性化设置，不参与对比与同步
  { key: 'webDavUrl', label: 'WebDAV 地址' },
  { key: 'webDavUser', label: 'WebDAV 用户' },
  { key: 'webDavPass', label: 'WebDAV 密码', isSecret: true },
  { key: 'webDavFallbackUrl', label: '备用地址' },
  { key: 'serverPath', label: '根路径' },
  { key: 'saveDir', label: '存储目录' },
  { key: 'endpoint', label: 'S3 Endpoint' },
  { key: 'bucket', label: 'S3 Bucket' },
  { key: 'accessKey', label: 'S3 AccessKey' },
  { key: 'secretKey', label: 'S3 SecretKey', isSecret: true },
  { key: 'diaryBaseUrl', label: '日记根地址' },
  { key: 'shareBaseUrl', label: '分享根地址' },
  // 头像为各客户端本地设置，不参与对比与同步
  { key: 'messageTemplate', label: '消息模板' }
];

const AI_COMPARE_FIELDS = [
  { key: 'provider', label: '大模型平台' },
  { key: 'geminiApiKey', label: 'Gemini Key', isSecret: true },
  { key: 'geminiBaseUrl', label: 'Gemini URL' },
  { key: 'geminiModel', label: 'Gemini 模型' },
  { key: 'openaiApiKey', label: 'OpenAI Key', isSecret: true },
  { key: 'openaiBaseUrl', label: 'OpenAI URL' },
  { key: 'openaiWhisperModel', label: 'Whisper 模型' },
  { key: 'openaiChatModel', label: 'Chat 模型' },
  { key: 'summaryPrompt', label: '提示词' }
];

/**
 * 执行多端配置 Diff 对比
 */
export function diffConfigs({
  localProfiles = [],
  localAiConfig = null,
  localCategories = [],
  remoteContent = null
}) {
  if (!remoteContent) {
    return null;
  }

  const remoteAccounts = remoteContent.accounts || remoteContent.profiles || [];
  const accountDiffs = [];
  const matchedLocalIndices = new Set();

  // 1. 遍历云端账户，比对本地对应项
  remoteAccounts.forEach((rAcc, rIdx) => {
    const rKey = rAcc.id || `remote_${rIdx}`;
    // 用户昵称与头像按各客户端本地保留，不纳入对比
    const normRemote = stripLocalPersonalFields(rAcc);

    const lIdx = localProfiles.findIndex((lAcc, idx) => {
      if (matchedLocalIndices.has(idx)) return false;
      return (
        (lAcc.id && lAcc.id === normRemote.id) ||
        (lAcc.name && normRemote.name && lAcc.name === normRemote.name) ||
        (lAcc.webDavUrl && normRemote.webDavUrl && lAcc.webDavUrl === normRemote.webDavUrl) ||
        (lAcc.endpoint && normRemote.endpoint && lAcc.endpoint === normRemote.endpoint)
      );
    });

    if (lIdx === -1) {
      // 云端新增 (本地无)
      accountDiffs.push({
        key: rKey,
        title: normRemote.name || normRemote.saveDir || normRemote.webDavUrl || normRemote.endpoint || '未命名配置',
        status: 'REMOTE_NEW',
        remote: normRemote,
        local: null,
        changes: []
      });
    } else {
      matchedLocalIndices.add(lIdx);
      const lAcc = localProfiles[lIdx];
      const changes = [];

      ACCOUNT_COMPARE_FIELDS.forEach(f => {
        const isSame = f.customCompare
          ? f.customCompare(lAcc, normRemote)
          : String(lAcc[f.key] || '').trim() === String(normRemote[f.key] || '').trim();

        if (!isSame) {
          const lVal = lAcc[f.key] || '';
          const rVal = normRemote[f.key] || '';
          changes.push({
            field: f.key,
            label: f.label,
            isSecret: !!f.isSecret,
            localVal: lVal,
            remoteVal: rVal
          });
        }
      });

      accountDiffs.push({
        key: rKey,
        matchedLocalId: lAcc.id,
        title: normRemote.name || lAcc.name || normRemote.saveDir || '未命名配置',
        status: changes.length > 0 ? 'MODIFIED' : 'IDENTICAL',
        remote: normRemote,
        local: lAcc,
        changes
      });
    }
  });

  // 2. 本地独有项 (云端无)
  localProfiles.forEach((lAcc, idx) => {
    if (!matchedLocalIndices.has(idx)) {
      accountDiffs.push({
        key: lAcc.id || `local_${idx}`,
        title: lAcc.name || lAcc.username || lAcc.webDavUrl || '本地配置',
        status: 'LOCAL_ONLY',
        remote: null,
        local: lAcc,
        changes: []
      });
    }
  });

  // 3. 对比 AI 配置
  let aiConfigDiff = null;
  const remoteAi = remoteContent.aiConfig;
  if (remoteAi || localAiConfig) {
    if (!localAiConfig && remoteAi) {
      aiConfigDiff = {
        status: 'REMOTE_NEW',
        remote: remoteAi,
        local: null,
        changes: []
      };
    } else if (localAiConfig && !remoteAi) {
      aiConfigDiff = {
        status: 'LOCAL_ONLY',
        remote: null,
        local: localAiConfig,
        changes: []
      };
    } else {
      const changes = [];
      AI_COMPARE_FIELDS.forEach(f => {
        const lVal = String(localAiConfig[f.key] || '').trim();
        const rVal = String(remoteAi[f.key] || '').trim();
        if (lVal !== rVal) {
          changes.push({
            field: f.key,
            label: f.label,
            isSecret: !!f.isSecret,
            localVal: lVal,
            remoteVal: rVal
          });
        }
      });
      aiConfigDiff = {
        status: changes.length > 0 ? 'MODIFIED' : 'IDENTICAL',
        remote: remoteAi,
        local: localAiConfig,
        changes
      };
    }
  }

  // 4. 对比分类
  const remoteCats = remoteContent.categories || [];
  const categoryDiffs = [];
  remoteCats.forEach(rc => {
    const existsLocally = (localCategories || []).some(lc => lc.id === rc.id || lc.name === rc.name);
    categoryDiffs.push({
      key: rc.id || rc.name,
      status: existsLocally ? 'IDENTICAL' : 'REMOTE_NEW',
      category: rc
    });
  });

  const remoteNewCount = accountDiffs.filter(a => a.status === 'REMOTE_NEW').length;
  const modifiedCount = accountDiffs.filter(a => a.status === 'MODIFIED').length;
  const identicalCount = accountDiffs.filter(a => a.status === 'IDENTICAL').length;
  const localOnlyCount = accountDiffs.filter(a => a.status === 'LOCAL_ONLY').length;

  return {
    version: remoteContent.version || 1,
    accounts: accountDiffs,
    aiConfig: aiConfigDiff,
    categories: categoryDiffs,
    summary: {
      remoteNewCount,
      modifiedCount,
      identicalCount,
      localOnlyCount,
      hasChanges: remoteNewCount > 0 || modifiedCount > 0 || (aiConfigDiff && aiConfigDiff.status !== 'IDENTICAL')
    }
  };
}

/**
 * 将用户选中的云端条目按需应用合并到本地
 */
export function applySelectedDiff({
  localProfiles = [],
  localAiConfig = null,
  localCategories = [],
  diffResult = null,
  selectedAccountKeys = new Set(),
  syncAi = false,
  syncCategories = false
}) {
  if (!diffResult) {
    return { profiles: localProfiles, aiConfig: localAiConfig, categories: localCategories, appliedCount: 0 };
  }

  const mergedProfiles = [...localProfiles];
  let appliedCount = 0;

  // 针对被选中的账户条目
  diffResult.accounts.forEach(item => {
    if (!selectedAccountKeys.has(item.key)) return;
    if (!item.remote) return; // 只能取云端存在的条目

    if (item.status === 'REMOTE_NEW') {
      // 云端新增项赋予本机默认昵称且不带头像
      mergedProfiles.push(initNewRemoteAccountForLocal(item.remote));
      appliedCount++;
    } else if (item.status === 'MODIFIED' || item.status === 'IDENTICAL') {
      const idx = mergedProfiles.findIndex(p => p.id === item.matchedLocalId || p.id === item.key);
      if (idx >= 0) {
        const localProfile = mergedProfiles[idx];
        // 保留本地主键、本地昵称与本地头像
        mergedProfiles[idx] = {
          ...keepLocalPersonalFields(item.remote, localProfile),
          id: localProfile.id
        };
        appliedCount++;
      } else {
        mergedProfiles.push(initNewRemoteAccountForLocal(item.remote));
        appliedCount++;
      }
    }
  });

  // AI 配置
  let mergedAi = localAiConfig;
  if (syncAi && diffResult.aiConfig?.remote) {
    mergedAi = {
      ...(localAiConfig || {}),
      ...diffResult.aiConfig.remote
    };
  }

  // 分类
  const mergedCategories = [...(localCategories || [])];
  if (syncCategories && diffResult.categories) {
    diffResult.categories.forEach(cd => {
      if (cd.status === 'REMOTE_NEW') {
        mergedCategories.push(cd.category);
      }
    });
  }

  return {
    profiles: mergedProfiles,
    aiConfig: mergedAi,
    categories: mergedCategories,
    appliedCount
  };
}

