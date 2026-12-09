import CryptoJS from 'crypto-js';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { resolveDynamicWebDavUrl, parseDynamicUrlPrefix } from '../utils/dynamicUrlResolver';

function logDebug(msg) {
    if (typeof window !== 'undefined' && window.__addDebugLog) {
        window.__addDebugLog(msg);
    }
}

// Safe fetch wrapper with timeout
export async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const combinedSignal = options.signal || controller.signal;

    const isTauri = typeof window !== 'undefined' && (window.__TAURI_INTERNALS__ || window.__TAURI__);

    const method = options.method || 'GET';
    const fileName = url.split('?')[0].split('/').pop();
    logDebug(`[HTTP] ${method} ${fileName}`);

    try {
        let response;
        if (isTauri) {
            try {
                response = await tauriFetch(url, { ...options, signal: combinedSignal });
            } catch (tauriErr) {
                logDebug(`[Tauri Fetch Warning] ${tauriErr.message || tauriErr}, falling back to window.fetch`);
                response = await window.fetch(url, { ...options, signal: combinedSignal });
            }
        } else {
            response = await window.fetch(url, { ...options, signal: combinedSignal });
        }

        clearTimeout(timeoutId);
        logDebug(`[HTTP] ${method} ${fileName} -> Status ${response.status} (${response.statusText || 'OK'})`);
        return response;
    } catch (err) {
        clearTimeout(timeoutId);
        logDebug(`[HTTP FAIL] ${method} ${fileName} -> ${err.message || err}`);
        if (err.name === 'AbortError') {
            throw new Error(`网络请求超时 (${Math.round(timeoutMs / 1000)}秒)`);
        }
        throw err;
    }
}

// XHR PUT upload with inactivity (stall) timeout & real-time byte progress
export function uploadWithXhr(url, headers = {}, body, onProgressBytes, stallTimeoutMs = 60000) {
    return new Promise((resolve, reject) => {
        if (typeof XMLHttpRequest === 'undefined') {
            const err = new Error('XMLHttpRequest unavailable');
            err.isXhrTransportBlocked = true;
            reject(err);
            return;
        }
        const xhr = new XMLHttpRequest();
        const totalSize = body?.size ?? body?.byteLength ?? body?.length ?? 0;
        let lastLoaded = 0;
        let settled = false;
        let stallTimer = null;

        const resetStallTimer = () => {
            if (stallTimer) clearTimeout(stallTimer);
            stallTimer = setTimeout(() => {
                if (settled) return;
                settled = true;
                try { xhr.abort(); } catch (_) {}
                reject(new Error(`上传长时间无响应 (${Math.round(stallTimeoutMs / 1000)}秒无进度)`));
            }, stallTimeoutMs);
        };

        xhr.open('PUT', url, true);
        xhr.timeout = 0; // No total duration limit; rely on stallTimer
        Object.keys(headers || {}).forEach((k) => {
            if (headers[k] !== undefined && headers[k] !== null) {
                xhr.setRequestHeader(k, headers[k]);
            }
        });

        resetStallTimer();

        xhr.upload.onloadstart = () => {
            resetStallTimer();
        };

        xhr.upload.onprogress = (e) => {
            if (settled) return;
            if (e.loaded > lastLoaded) {
                lastLoaded = e.loaded;
                resetStallTimer();
            }
            if (onProgressBytes) {
                const total = e.lengthComputable && e.total > 0 ? e.total : totalSize;
                onProgressBytes(e.loaded, total);
            }
        };

        xhr.onload = () => {
            if (settled) return;
            settled = true;
            if (stallTimer) clearTimeout(stallTimer);
            if (xhr.status >= 200 && xhr.status < 300) {
                resolve(xhr);
            } else {
                reject(new Error(`Upload failed: ${xhr.status} ${xhr.statusText || ''}`));
            }
        };

        xhr.onerror = () => {
            if (settled) return;
            settled = true;
            if (stallTimer) clearTimeout(stallTimer);
            const err = new Error('Network/CORS error during XHR upload');
            // If no bytes were confirmed by server (status === 0), allow fallback to tauriFetch
            if (xhr.status === 0) {
                err.isXhrTransportBlocked = true;
            }
            reject(err);
        };

        xhr.onabort = () => {
            if (settled) return;
            settled = true;
            if (stallTimer) clearTimeout(stallTimer);
            reject(new Error('上传已取消'));
        };

        xhr.send(body);
    });
}

// Download progress helper: reads a fetch Response body with progress callbacks
// Supports pause/cancel via dlState object
export async function readResponseWithProgress(response, onProgress, dlState) {
    const contentLength = parseInt(response.headers.get('Content-Length') || '0', 10);
    const reader = response.body?.getReader();
    
    // Fallback if ReadableStream is not available
    if (!reader) {
        const blob = await response.blob();
        if (onProgress) onProgress(blob.size, blob.size);
        return blob;
    }
    
    const chunks = [];
    let loaded = 0;
    
    while (true) {
        // Wait if paused
        if (dlState && dlState.isPaused) {
            await dlState.waitForResume();
        }
        // Check cancel
        if (dlState && dlState.isCancelled) {
            await reader.cancel();
            throw new DOMException('Download cancelled', 'AbortError');
        }
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.length;
        if (onProgress) onProgress(loaded, contentLength);
    }
    
    return new Blob(chunks);
}

// Creates a download state controller for pause/cancel
export function createDownloadState() {
    const state = {
        controller: new AbortController(),
        isPaused: false,
        isCancelled: false,
        _resumeResolve: null,
        _pausePromise: null,
        pause() {
            this.isPaused = true;
            this._pausePromise = new Promise(resolve => { this._resumeResolve = resolve; });
        },
        resume() {
            this.isPaused = false;
            if (this._resumeResolve) {
                this._resumeResolve();
                this._resumeResolve = null;
                this._pausePromise = null;
            }
        },
        cancel() {
            this.isCancelled = true;
            this.controller.abort();
            this.resume(); // unblock if paused
        },
        async waitForResume() {
            if (this._pausePromise) await this._pausePromise;
        }
    };
    return state;
}

// AWS V4 Signer helper using CryptoJS
export function signS3Request(method, urlString, config, headers = {}, payloadHash = null) {
    const url = new URL(urlString);
    const accessKey = config.accessKey;
    const secretKey = config.secretKey;
    const region = config.endpoint.includes('amazonaws.com') 
        ? url.hostname.split('.')[1] 
        : (config.region || 'us-east-1');
    const service = 's3';

    const amzDate = new Date().toISOString().replace(/[:\-]/g, '').substring(0, 15) + 'Z';
    const dateStamp = amzDate.substring(0, 8);

    headers['Host'] = url.host;
    headers['x-amz-date'] = amzDate;
    if (payloadHash === null) {
        payloadHash = 'UNSIGNED-PAYLOAD';
    }
    headers['x-amz-content-sha256'] = payloadHash;

    const canonicalUri = url.pathname;
    // Sort query parameters
    const queryParams = [];
    url.searchParams.forEach((value, key) => {
        queryParams.push(encodeURIComponent(key) + '=' + encodeURIComponent(value));
    });
    queryParams.sort();
    const canonicalQueryString = queryParams.join('&');

    // Canonical headers (lowercase name + sorted)
    const canonicalHeadersArr = [];
    const signedHeadersArr = [];
    Object.keys(headers).forEach(key => {
        const lowerKey = key.toLowerCase();
        canonicalHeadersArr.push(lowerKey + ':' + headers[key].trim());
        signedHeadersArr.push(lowerKey);
    });
    canonicalHeadersArr.sort();
    signedHeadersArr.sort();

    const canonicalHeaders = canonicalHeadersArr.join('\n') + '\n';
    const signedHeaders = signedHeadersArr.join(';');

    const canonicalRequest = [
        method,
        canonicalUri,
        canonicalQueryString,
        canonicalHeaders,
        signedHeaders,
        payloadHash
    ].join('\n');

    const credentialScope = [dateStamp, region, service, 'aws4_request'].join('/');
    const stringToSign = [
        'AWS4-HMAC-SHA256',
        amzDate,
        credentialScope,
        CryptoJS.SHA256(canonicalRequest).toString(CryptoJS.enc.Hex)
    ].join('\n');

    // Cryptographic signature keys
    const kDate = CryptoJS.HmacSHA256(dateStamp, 'AWS4' + secretKey);
    const kRegion = CryptoJS.HmacSHA256(region, kDate);
    const kService = CryptoJS.HmacSHA256(service, kRegion);
    const kSigning = CryptoJS.HmacSHA256('aws4_request', kService);

    const signature = CryptoJS.HmacSHA256(stringToSign, kSigning).toString(CryptoJS.enc.Hex);
    const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    
    headers['Authorization'] = authorization;
    return headers;
}

// Storage Client Implementations

export function isPrivateOrLanIp(host) {
    if (!host) return false;
    const cleanHost = host.trim().toLowerCase();
    if (cleanHost === 'localhost' || cleanHost.endsWith('.local') || cleanHost.endsWith('.lan')) {
        return true;
    }
    const parts = cleanHost.split('.');
    if (parts.length !== 4) return false;
    try {
        const octets = parts.map(n => parseInt(n, 10));
        const p0 = octets[0];
        const p1 = octets[1];
        if (p0 === 127 || p0 === 10) return true;
        if (p0 === 172 && p1 >= 16 && p1 <= 31) return true;
        if (p0 === 192 && p1 === 168) return true;
        return false;
    } catch (_) {
        return false;
    }
}

export function extractHost(rawUrl) {
    if (!rawUrl) return '';
    let url = rawUrl.trim();
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
        url = 'http://' + url;
    }
    try {
        const u = new URL(url);
        return u.hostname || '';
    } catch (_) {
        return '';
    }
}

export async function checkWebLanStatus(profileOrUrl, fallbackUrl) {
    let webDavUrl = '';
    let webDavFallbackUrl = '';
    let user = '';
    let pass = '';

    if (typeof profileOrUrl === 'object' && profileOrUrl !== null) {
        webDavUrl = profileOrUrl.webDavUrl || '';
        webDavFallbackUrl = profileOrUrl.webDavFallbackUrl || '';
        user = profileOrUrl.webDavUser || '';
        pass = profileOrUrl.webDavPass || '';
    } else {
        webDavUrl = profileOrUrl || '';
        webDavFallbackUrl = fallbackUrl || '';
    }

    // 若配置为动态地址 (302: 或 txt:)，跳过固定局域网检测
    if (parseDynamicUrlPrefix(webDavUrl)) {
        return { isServerLan: false, isSameLan: false, debugMessage: `[Web LAN Debug] 主服务为动态地址 (${webDavUrl})，跳过局域网检测` };
    }

    const host = extractHost(webDavUrl);
    if (!host) {
        return { isServerLan: false, isSameLan: false, debugMessage: '[Web LAN Debug] 主服务 URL 为空' };
    }

    const isServerLan = isPrivateOrLanIp(host);
    if (!isServerLan) {
        return { isServerLan: false, isSameLan: false, debugMessage: `[Web LAN Debug] 配置的主服务 (${host}) 为外网域名/公网 IP` };
    }

    const baseUrl = (webDavUrl || '').replace(/\/+$/, '');
    const headers = {};
    if (user || pass) {
        headers['Authorization'] = `Basic ${btoa(`${user}:${pass}`)}`;
    }

    try {
        logDebug(`[Web LAN Debug] 正在对局域网主服务 (${baseUrl}) 进行 1500ms 快速连通性响应测试...`);
        const res = await fetchWithTimeout(baseUrl, { method: 'PROPFIND', headers: { ...headers, Depth: '0' } }, 1500);
        logDebug(`[Web LAN Debug MATCHED] 局域网主服务响应成功 (Status ${res.status}) -> 确认在同一局域网，使用局域网地址 (${webDavUrl})`);
        return { isServerLan: true, isSameLan: true, debugMessage: `[Web LAN Debug MATCHED] 局域网主服务响应成功 (Status ${res.status}) -> 使用局域网地址 (${webDavUrl})` };
    } catch (e) {
        const fallbackTarget = webDavFallbackUrl ? webDavFallbackUrl : '原地址(未配备用)';
        logDebug(`[Web LAN Debug SWITCH] 局域网主服务未在 1500ms 内响应 (${e.message || e}) -> 判定不在同一局域网，瞬间切换至备用地址: ${fallbackTarget}`);
        return { isServerLan: true, isSameLan: false, debugMessage: `[Web LAN Debug SWITCH] 不在同一局域网 -> 瞬间切换至备用地址: ${fallbackTarget}` };
    }
}

class WebDavStorageClient {
    constructor(config) {
        this.config = config;
        this.type = 'WEBDAV';
        this._resolvedBaseUrl = null;
    }

    async resolveEffectiveWebDavUrl(forceRefresh = false) {
        const primary = (this.config.webDavUrl || '').trim();
        const fallback = (this.config.webDavFallbackUrl || '').trim();
        const host = extractHost(primary);
        
        let target = primary;
        if (isPrivateOrLanIp(host) && this.config.isSameLan === false && fallback) {
            logDebug(`[WebDav Client Switch] Same LAN = false -> Instantly using fallback URL: ${fallback}`);
            target = fallback;
        }

        if (parseDynamicUrlPrefix(target)) {
            try {
                const resolved = await resolveDynamicWebDavUrl(target, forceRefresh);
                if (resolved) {
                    this._resolvedBaseUrl = resolved;
                    return resolved;
                }
            } catch (err) {
                logDebug(`[Dynamic URL Resolve Error] ${err.message || err}`);
                if (this._resolvedBaseUrl && !forceRefresh) {
                    return this._resolvedBaseUrl;
                }
            }
        } else {
            this._resolvedBaseUrl = target;
        }
        return target;
    }

    getEffectiveWebDavUrl() {
        if (this._resolvedBaseUrl) {
            return this._resolvedBaseUrl;
        }
        const primary = (this.config.webDavUrl || '').trim();
        const fallback = (this.config.webDavFallbackUrl || '').trim();
        const host = extractHost(primary);
        
        if (isPrivateOrLanIp(host) && this.config.isSameLan === false && fallback) {
            return fallback;
        }
        return primary;
    }

    async executeWithDynamicRetry(fn) {
        await this.resolveEffectiveWebDavUrl(false);
        try {
            return await fn();
        } catch (err) {
            const primary = (this.config.webDavUrl || '').trim();
            const fallback = (this.config.webDavFallbackUrl || '').trim();
            const isDynamic = parseDynamicUrlPrefix(primary) || parseDynamicUrlPrefix(fallback);
            if (isDynamic) {
                logDebug(`[WebDAV Dynamic Retry] 请求失败 (${err.message || err})，尝试重新解析动态地址并重试...`);
                try {
                    await this.resolveEffectiveWebDavUrl(true);
                    return await fn();
                } catch (retryErr) {
                    throw retryErr;
                }
            }
            throw err;
        }
    }

    getAuthHeader() {
        const creds = btoa(`${this.config.webDavUser}:${this.config.webDavPass}`);
        return `Basic ${creds}`;
    }

    async ensureDirectoriesExist() {
        await this.resolveEffectiveWebDavUrl(false);
        const baseUrl = this.getEffectiveWebDavUrl().replace(/\/+$/, '');
        const root = (this.config.serverPath || '').replace(/^\/+|\/+$/g, '');
        const userDirClean = (this.config.saveDir || '').replace(/^\/+|\/+$/g, '');

        const parts = [];
        if (root) parts.push(root);
        if (userDirClean) parts.push(userDirClean);

        if (parts.length === 0) return;

        let currentPath = '';
        for (const part of parts) {
            currentPath = currentPath ? `${currentPath}/${part}` : part;
            const folderUrl = `${baseUrl}/${currentPath}`;
            try {
                // Check if directory exists to avoid 405 MKCOL warning
                const propRes = await fetchWithTimeout(folderUrl, {
                    method: 'PROPFIND',
                    headers: { 'Authorization': this.getAuthHeader(), 'Depth': '0' }
                });
                if (propRes.ok) continue;
            } catch(e) {}

            try {
                const res = await fetchWithTimeout(folderUrl, {
                    method: 'MKCOL',
                    headers: { 'Authorization': this.getAuthHeader() }
                });
                if (!res.ok && res.status !== 405 && res.status !== 302) {
                    console.warn(`Failed to create directory level: ${folderUrl}, status: ${res.status}`);
                }
            } catch (e) {
                console.error(`Error ensuring directory: ${folderUrl}`, e);
            }
        }
    }

    async ensureFolderPathExist(subPath) {
        const baseUrl = this.getEffectiveWebDavUrl().replace(/\/+$/, '');
        const root = (this.config.serverPath || '').replace(/^\/+|\/+$/g, '');
        const userDirClean = (this.config.saveDir || '').replace(/^\/+|\/+$/g, '');

        const parts = [];
        if (root) root.split('/').filter(Boolean).forEach(p => parts.push(p));
        if (userDirClean) userDirClean.split('/').filter(Boolean).forEach(p => parts.push(p));
        if (subPath) {
            subPath.split('/').filter(Boolean).forEach(p => parts.push(p));
        }

        if (parts.length === 0) return;

        let currentPath = '';
        for (const part of parts) {
            const encodedPart = encodeURIComponent(part);
            currentPath = currentPath ? `${currentPath}/${encodedPart}` : encodedPart;
            const folderUrl = `${baseUrl}/${currentPath}`;
            try {
                const propRes = await fetchWithTimeout(folderUrl, {
                    method: 'PROPFIND',
                    headers: { 'Authorization': this.getAuthHeader(), 'Depth': '0' }
                });
                if (propRes.ok) continue;
            } catch(e) {}

            try {
                await fetchWithTimeout(folderUrl, {
                    method: 'MKCOL',
                    headers: { 'Authorization': this.getAuthHeader() }
                });
            } catch (e) {}
        }
    }

    getUrl(fileName) {
        if (!fileName) return '';
        if (typeof fileName === 'string' && (fileName.startsWith('http://') || fileName.startsWith('https://'))) {
            return fileName;
        }
        const baseUrl = this.getEffectiveWebDavUrl().replace(/\/+$/, '');
        const root = (this.config.serverPath || '').replace(/^\/+|\/+$/g, '');
        const userDirClean = (this.config.saveDir || '').replace(/^\/+|\/+$/g, '');

        const parts = [];
        if (root) root.split('/').filter(Boolean).forEach(p => parts.push(encodeURIComponent(p)));
        if (userDirClean) userDirClean.split('/').filter(Boolean).forEach(p => parts.push(encodeURIComponent(p)));
        if (fileName) {
            fileName.split('/').filter(Boolean).forEach(p => parts.push(encodeURIComponent(p)));
        }

        return `${baseUrl}/${parts.join('/')}`;
    }

    async uploadFile(file, fileName, contentType, onProgress) {
        return this.executeWithDynamicRetry(async () => {
            await this.ensureDirectoriesExist();
            const url = this.getUrl(fileName);
            const totalBytes = file?.size ?? file?.byteLength ?? file?.length ?? 0;
            const headers = {
                'Authorization': this.getAuthHeader(),
                'Content-Type': contentType || 'application/octet-stream'
            };

            try {
                await uploadWithXhr(url, headers, file, (loaded, total) => {
                    if (onProgress) {
                        const denom = total > 0 ? total : totalBytes;
                        const pct = denom > 0 ? Math.min(99, Math.round((loaded / denom) * 100)) : 0;
                        onProgress(pct, loaded, denom);
                    }
                }, 60000);
            } catch (xhrErr) {
                if (!xhrErr?.isXhrTransportBlocked) {
                    throw xhrErr;
                }
                // Fallback to tauriFetch / fetch with size-aware generous timeout (min 5m, max 2h)
                const fallbackTimeoutMs = Math.min(7200000, Math.max(300000, Math.ceil((totalBytes / 8192) * 1000)));
                logDebug(`[Upload Fallback] XHR受限，切换为 fetch 上传 (超时 ${Math.round(fallbackTimeoutMs / 1000)}s)`);
                if (onProgress) onProgress(1, 0, totalBytes);
                const response = await fetchWithTimeout(url, {
                    method: 'PUT',
                    headers,
                    body: file
                }, fallbackTimeoutMs);

                if (!response.ok) {
                    throw new Error(`Upload failed: ${response.status} ${response.statusText || ''}`);
                }
            }

            if (onProgress) onProgress(100, totalBytes, totalBytes);
            return url;
        });
    }

    async uploadFileRange(fileChunk, fileName, contentType, startByte, endByte, totalLength, onProgress) {
        return this.executeWithDynamicRetry(async () => {
            await this.ensureDirectoriesExist();
            const url = this.getUrl(fileName);
            const chunkBytes = fileChunk?.size ?? fileChunk?.byteLength ?? fileChunk?.length ?? 0;
            const headers = {
                'Authorization': this.getAuthHeader(),
                'Content-Type': contentType || 'application/octet-stream',
                'Content-Range': `bytes ${startByte}-${endByte}/${totalLength}`
            };

            try {
                await uploadWithXhr(url, headers, fileChunk, (loaded, total) => {
                    if (onProgress) {
                        const denom = total > 0 ? total : chunkBytes;
                        const pct = denom > 0 ? Math.min(99, Math.round((loaded / denom) * 100)) : 0;
                        onProgress(pct, loaded, denom);
                    }
                }, 60000);
            } catch (xhrErr) {
                if (!xhrErr?.isXhrTransportBlocked) {
                    throw xhrErr;
                }
                const fallbackTimeoutMs = Math.min(7200000, Math.max(300000, Math.ceil((chunkBytes / 8192) * 1000)));
                logDebug(`[Range Upload Fallback] XHR受限，切换为 fetch 上传 (超时 ${Math.round(fallbackTimeoutMs / 1000)}s)`);
                if (onProgress) onProgress(1, 0, chunkBytes);
                const response = await fetchWithTimeout(url, {
                    method: 'PUT',
                    headers,
                    body: fileChunk
                }, fallbackTimeoutMs);

                if (!response.ok) {
                    throw new Error(`Range upload failed: ${response.status} ${response.statusText || ''}`);
                }
            }

            if (onProgress) onProgress(100, chunkBytes, chunkBytes);
            return url;
        });
    }

    async uploadText(content, fileName) {
        return this.executeWithDynamicRetry(async () => {
            const url = this.getUrl(fileName);
            const response = await fetchWithTimeout(url, {
                method: 'PUT',
                headers: {
                    'Authorization': this.getAuthHeader(),
                    'Content-Type': 'application/json'
                },
                body: content
            }, 12000);
            if (!response.ok) throw new Error(`Upload text failed: ${response.status}`);
            return url;
        });
    }

    async downloadFile(fileName) {
        return this.executeWithDynamicRetry(async () => {
            const url = this.getUrl(fileName);
            const response = await fetchWithTimeout(url, {
                headers: { 'Authorization': this.getAuthHeader() }
            }, 20000);
            if (!response.ok) throw new Error(`Download failed: ${response.status}`);
            return await response.blob();
        });
    }

    async downloadText(fileName) {
        return this.executeWithDynamicRetry(async () => {
            const url = this.getUrl(fileName);
            const response = await fetchWithTimeout(url, {
                headers: { 'Authorization': this.getAuthHeader() }
            }, 20000);
            if (!response.ok) throw new Error(`Download text failed: ${response.status}`);
            return await response.text();
        });
    }

    async downloadFileWithProgress(fileName, onProgress, dlState) {
        return this.executeWithDynamicRetry(async () => {
            const url = this.getUrl(fileName);
            const response = await fetchWithTimeout(url, {
                headers: { 'Authorization': this.getAuthHeader() },
                signal: dlState?.controller?.signal
            }, 60000);
            if (!response.ok) throw new Error(`Download failed: ${response.status}`);
            return await readResponseWithProgress(response, onProgress, dlState);
        });
    }

    // 校验文件名安全：拒绝空、绝对路径、路径穿越(..)、保留名及非法字符。
    // 允许单层子路径（如 "subDir/index.html"），但每段都必须是合法单段名。
    validateSafeName(name) {
        if (!name || typeof name !== 'string') return false;
        const trimmed = name.trim();
        if (!trimmed || trimmed.length > 255) return false;
        if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return false;
        const segs = trimmed.split('/');
        for (const seg of segs) {
            if (seg === '' || seg === '.' || seg === '..') return false;
            if (/[\\?#%\u0000]/.test(seg)) return false;
        }
        return true;
    }

    // 校验「设定的用户目录」（serverPath 各段 + saveDir 各段）是否安全：
    // 仅允许数字、字母、下划线、连字符，不能有其他字符。
    isValidUserDir() {
        const root = (this.config.serverPath || '').replace(/^\/+|\/+$/g, '');
        const userDir = (this.config.saveDir || '').replace(/^\/+|\/+$/g, '');
        const segs = [];
        if (root) root.split('/').filter(Boolean).forEach(s => segs.push(s));
        if (userDir) userDir.split('/').filter(Boolean).forEach(s => segs.push(s));
        if (segs.length === 0) return false;
        const valid = /^[a-zA-Z0-9_-]+$/;
        return segs.every(s => s.length <= 255 && valid.test(s) && s !== '.' && s !== '..');
    }

    async deleteFile(fileName) {
        return this.executeWithDynamicRetry(async () => {
            if (!this.isValidUserDir()) {
                console.error('WebDAV deleteFile: refusing, user directory is invalid (must be alphanumeric/_- only)');
                return;
            }
            if (!this.validateSafeName(fileName)) {
                console.error('WebDAV deleteFile: refusing unsafe fileName:', fileName);
                return;
            }
            const url = this.getUrl(fileName);
            const response = await fetchWithTimeout(url, {
                method: 'DELETE',
                headers: { 'Authorization': this.getAuthHeader() }
            }, 15000);
            if (!response.ok && response.status !== 404) {
                throw new Error(`Delete failed: ${response.status}`);
            }
        });
    }

    // 删除 diary 目录下的日记文件。fileName 可能为 "subDir/index.html" 或 "xxx.html"
    // 安全策略：永不物理删除，只移动到 recycle_bin 回收站（目录连同内容一并移入）。
    async deleteDiaryFile(fileName) {
        await this.resolveEffectiveWebDavUrl(false);
        // 移动/删除仅限设定的用户目录内
        if (!this.isValidUserDir()) {
            console.error('WebDAV deleteDiaryFile: refusing, user directory is invalid (must be alphanumeric/_- only)');
            throw new Error('非法的用户目录名');
        }
        // 安全校验：拒绝空、路径穿越、绝对路径、非法字符
        if (!this.validateSafeName(fileName)) {
            console.error('WebDAV deleteDiaryFile: refusing unsafe fileName:', fileName);
            throw new Error('非法的日记文件名');
        }
        const baseUrl = this.getEffectiveWebDavUrl().replace(/\/+$/, '');
        const root = (this.config.serverPath || '').replace(/^\/+|\/+$/g, '');
        const userDirClean = (this.config.saveDir || '').replace(/^\/+|\/+$/g, '');

        const parts = [];
        if (root) root.split('/').filter(Boolean).forEach(p => parts.push(encodeURIComponent(p)));
        if (userDirClean) userDirClean.split('/').filter(Boolean).forEach(p => parts.push(encodeURIComponent(p)));
        const currentBaseUrl = `${baseUrl}/${parts.join('/')}/`.replace(/\/+$/, '/');
        const recycleBinUrl = `${currentBaseUrl}recycle_bin`;

        // 1. 确保 recycle_bin 存在
        try {
            const propRes = await fetch(recycleBinUrl, {
                method: 'PROPFIND',
                headers: { 'Authorization': this.getAuthHeader(), 'Depth': '0' }
            });
            if (!propRes.ok) {
                await fetch(recycleBinUrl, {
                    method: 'MKCOL',
                    headers: { 'Authorization': this.getAuthHeader() }
                });
            }
        } catch (e) {
            // ignore
        }

        // 2. 取第一段：子目录形式删除整个子目录，单文件形式删除单文件
        const segs = fileName.trim().split('/').filter(Boolean);
        if (segs.length === 0) return;
        const targetName = encodeURIComponent(segs[0]);
        // 源 URL：diary/<targetName>（目录或文件）
        const sourceUrl = `${currentBaseUrl}diary/${targetName}`;
        const recycledName = `${Date.now()}_${segs[0]}`;
        const destUrl = `${recycleBinUrl}/${encodeURIComponent(recycledName)}`;

        // 3. MOVE 到回收站（目录连同内容一并移动，不区分是否为空）
        try {
            const response = await fetch(sourceUrl, {
                method: 'MOVE',
                headers: {
                    'Authorization': this.getAuthHeader(),
                    'Destination': destUrl
                }
            });
            if (!response.ok && response.status !== 404) {
                throw new Error(`MOVE diary to recycle_bin failed: ${response.status}`);
            }
        } catch (e) {
            console.error('WebDAV deleteDiaryFile MOVE failed:', e);
            throw e;
        }
    }

    async recycleFile(fileName) {
        await this.resolveEffectiveWebDavUrl(false);
        if (!this.isValidUserDir()) {
            console.error('WebDAV recycleFile: refusing, user directory is invalid (must be alphanumeric/_- only)');
            return;
        }
        if (!this.validateSafeName(fileName)) {
            console.error('WebDAV recycleFile: refusing unsafe fileName:', fileName);
            return;
        }
        const baseUrl = this.getEffectiveWebDavUrl().replace(/\/+$/, '');
        const root = (this.config.serverPath || '').replace(/^\/+|\/+$/g, '');
        const userDirClean = (this.config.saveDir || '').replace(/^\/+|\/+$/g, '');

        const parts = [];
        if (root) parts.push(root);
        if (userDirClean) parts.push(userDirClean);

        const currentBaseUrl = `${baseUrl}/${parts.join('/')}/`.replace(/\/+$/, '/');
        const recycleBinUrl = `${currentBaseUrl}recycle_bin`;

        // 1. Establish recycle_bin folder (MKCOL)
        try {
            const propRes = await fetch(recycleBinUrl, {
                method: 'PROPFIND',
                headers: { 'Authorization': this.getAuthHeader(), 'Depth': '0' }
            });
            if (!propRes.ok) {
                await fetch(recycleBinUrl, {
                    method: 'MKCOL',
                    headers: { 'Authorization': this.getAuthHeader() }
                });
            }
        } catch (e) {
            // ignore
        }

        // 2. MOVE deleted file into recycle bin
        const baseName = fileName.split('/').pop();
        const sourceUrl = this.getUrl(fileName);
        const recycledFileName = `${Date.now()}_${baseName}`;
        const destUrl = `${currentBaseUrl}recycle_bin/${encodeURIComponent(recycledFileName)}`;

        try {
            const response = await fetch(sourceUrl, {
                method: 'MOVE',
                headers: {
                    'Authorization': this.getAuthHeader(),
                    'Destination': destUrl
                }
            });
            if (!response.ok && response.status !== 404) {
                await this.deleteFile(fileName);
            }
        } catch (e) {
            await this.deleteFile(fileName);
        }
    }

    async copyFile(sourceFileName, destSubPath) {
        await this.resolveEffectiveWebDavUrl(false);
        const sourceUrl = this.getUrl(sourceFileName);
        const destUrl = this.getUrl(destSubPath);
        try {
            const response = await fetch(sourceUrl, {
                method: 'COPY',
                headers: {
                    'Authorization': this.getAuthHeader(),
                    'Destination': destUrl,
                    'Overwrite': 'T'
                }
            });
            if (response.ok) return true;
        } catch (e) {
            console.warn('WebDAV COPY failed:', e);
        }
        return false;
    }

    async copyToShare(fileName, textContent) {
        await this.resolveEffectiveWebDavUrl(false);
        if (!this.isValidUserDir()) {
            throw new Error('非法的用户目录名');
        }
        await this.ensureFolderPathExist('share');

        if (fileName && typeof fileName === 'string' && fileName.trim()) {
            const cleanName = fileName.trim();
            if (!this.validateSafeName(cleanName)) {
                throw new Error('非法的文件名');
            }
            const baseName = cleanName.split('/').pop();
            const sourceUrl = this.getUrl(cleanName);
            const destUrl = this.getUrl('share/' + baseName);

            const response = await fetch(sourceUrl, {
                method: 'COPY',
                headers: {
                    'Authorization': this.getAuthHeader(),
                    'Destination': destUrl,
                    'Overwrite': 'T'
                }
            });
            if (response.ok || response.status === 201 || response.status === 204) {
                return baseName;
            }
            throw new Error(`WebDAV COPY failed: ${response.status}`);
        } else if (textContent) {
            const timestamp = Date.now();
            const textFileName = `text_${timestamp}.txt`;
            await this.uploadText(textContent, 'share/' + textFileName);
            return textFileName;
        }
        return null;
    }

    async deleteShareFile(fileName) {
        await this.resolveEffectiveWebDavUrl(false);
        if (!this.isValidUserDir()) {
            console.error('WebDAV deleteShareFile: refusing, user directory is invalid');
            return false;
        }
        if (!fileName || typeof fileName !== 'string') return false;
        const cleanName = fileName.trim().replace(/^\/+/, '');
        if (!cleanName || cleanName.includes('..')) return false;
        const baseName = cleanName.split('/').pop().split('?')[0].split('#')[0].trim();
        if (!baseName) return false;
        const sharePath = 'share/' + baseName;
        if (!this.validateSafeName(sharePath)) return false;
        try {
            const url = this.getUrl(sharePath);
            const response = await fetch(url, {
                method: 'DELETE',
                headers: { 'Authorization': this.getAuthHeader() }
            });
            return response.ok || response.status === 404;
        } catch (e) {
            console.warn('WebDAV deleteShareFile failed:', e);
            return false;
        }
    }

    async getFileSize(fileName) {
        await this.resolveEffectiveWebDavUrl(false);
        const url = this.getUrl(fileName);
        try {
            const response = await fetchWithTimeout(url, {
                method: 'HEAD',
                headers: { 'Authorization': this.getAuthHeader() }
            }, 8000);
            if (response.ok) {
                return parseInt(response.headers.get('Content-Length') || '-1');
            }
        } catch (e) {}
        return -1;
    }

    async getLastModified(fileName) {
        await this.resolveEffectiveWebDavUrl(false);
        const url = this.getUrl(fileName);

        const parseDate = (val) => {
            if (!val) return 0;
            const t = new Date(val).getTime();
            return (t > 0 && !isNaN(t)) ? t : 0;
        };

        const getHeaderVal = (hObj, key) => {
            if (!hObj) return null;
            try {
                if (typeof hObj.get === 'function') {
                    return hObj.get(key) || hObj.get(key.toLowerCase()) || hObj.get(key.toUpperCase());
                }
                return hObj[key] || hObj[key.toLowerCase()] || hObj[key.toUpperCase()] || null;
            } catch (_) {
                return null;
            }
        };

        // 1. 首选 PROPFIND XML 属性查询 (权威 RFC 4918 方法，完全避开 CORS Header 剥离问题)
        try {
            const propBody = '<?xml version="1.0" encoding="utf-8" ?><D:propfind xmlns:D="DAV:"><D:prop><D:getlastmodified/></D:prop></D:propfind>';
            const response = await fetchWithTimeout(url, {
                method: 'PROPFIND',
                headers: { 
                    'Authorization': this.getAuthHeader(), 
                    'Depth': '0',
                    'Content-Type': 'application/xml; charset=utf-8'
                },
                body: propBody
            }, 8000);

            if (response.ok || response.status === 207) {
                const text = await response.text();
                const match = text.match(/<[a-zA-Z0-9:]*getlastmodified[^>]*>(.*?)<\/[a-zA-Z0-9:]*getlastmodified>/i);
                if (match && match[1]) {
                    const tXml = parseDate(match[1].trim());
                    if (tXml > 0) return tXml;
                }
                const lmHeader = getHeaderVal(response.headers, 'Last-Modified');
                const tHeader = parseDate(lmHeader);
                if (tHeader > 0) return tHeader;
            }
        } catch (e) {}

        // 2. 备用 HEAD 请求
        try {
            const headRes = await fetchWithTimeout(url, {
                method: 'HEAD',
                headers: { 'Authorization': this.getAuthHeader() }
            }, 6000);
            if (headRes.ok) {
                const lm = getHeaderVal(headRes.headers, 'Last-Modified');
                const t = parseDate(lm);
                if (t > 0) return t;
            }
        } catch (e) {}

        return 0;
    }

    async listDiaryFiles() {
        await this.resolveEffectiveWebDavUrl(false);
        const baseUrl = this.getEffectiveWebDavUrl().replace(/\/+$/, '');
        const root = (this.config.serverPath || '').replace(/^\/+|\/+$/g, '');
        const userDirClean = (this.config.saveDir || '').replace(/^\/+|\/+$/g, '');

        const parts = [];
        if (root) root.split('/').filter(Boolean).forEach(p => parts.push(encodeURIComponent(p)));
        if (userDirClean) userDirClean.split('/').filter(Boolean).forEach(p => parts.push(encodeURIComponent(p)));
        parts.push('diary');

        const diaryDirUrl = `${baseUrl}/${parts.join('/')}`;
        const fallbackDiaryDirUrl = `${baseUrl}/${root ? encodeURIComponent(root) + '/' : ''}diary`;

        const diaryDirUrls = [diaryDirUrl, fallbackDiaryDirUrl];
        const items = [];
        const seenNames = new Set();
        const diaryBaseUrl = (this.config.diaryBaseUrl || '').trim().replace(/\/+$/, '');

        for (const targetUrl of diaryDirUrls) {
            try {
                const response = await fetchWithTimeout(targetUrl, {
                    method: 'PROPFIND',
                    headers: { 
                        'Authorization': this.getAuthHeader(), 
                        'Depth': '1' 
                    }
                });
                if (!response.ok) continue;

                const xmlText = await response.text();
                const parser = new DOMParser();
                const doc = parser.parseFromString(xmlText, 'text/xml');
                const responses = doc.querySelectorAll('response, d\\:response');

                for (const node of responses) {
                    const hrefNode = node.querySelector('href, d\\:href');
                    const href = hrefNode ? hrefNode.textContent : '';
                    if (!href) continue;

                    const cleanHref = href.replace(/\/+$/, '');
                    const cleanTarget = targetUrl.replace(/\/+$/, '');
                    if (cleanHref.endsWith('/diary') || cleanHref.endsWith('/diary/') || cleanHref === cleanTarget) continue;

                    const isCollection = node.querySelector('collection, d\\:collection') !== null;
                    const itemName = decodeURIComponent(cleanHref.split('/').pop());
                    if (!itemName || seenNames.has(itemName)) continue;

                    const contentLengthNode = node.querySelector('getcontentlength, d\\:getcontentlength');
                    const lastModifiedNode = node.querySelector('getlastmodified, d\\:getlastmodified');
                    
                    const size = contentLengthNode ? parseInt(contentLengthNode.textContent || '0', 10) : 0;
                    const lastModifiedStr = lastModifiedNode ? lastModifiedNode.textContent : '';
                    const lastModified = lastModifiedStr ? new Date(lastModifiedStr).getTime() : Date.now();

                    if (isCollection) {
                        // Subdirectory under diary/ (e.g. 2026-08-11_日记)
                        const subDirUrl = `${cleanTarget}/${encodeURIComponent(itemName)}`;
                        let indexFileName = 'index.html';
                        let subLastModified = lastModified;
                        let subSize = size;
                        let foundIndex = false;

                        try {
                            const subRes = await fetchWithTimeout(subDirUrl, {
                                method: 'PROPFIND',
                                headers: { 'Authorization': this.getAuthHeader(), 'Depth': '1' }
                            });
                            if (subRes.ok) {
                                const subXml = await subRes.text();
                                const subDoc = parser.parseFromString(subXml, 'text/xml');
                                const subNodes = subDoc.querySelectorAll('response, d\\:response');

                                subNodes.forEach(subNode => {
                                    const subHrefNode = subNode.querySelector('href, d\\:href');
                                    const subHref = subHrefNode ? subHrefNode.textContent : '';
                                    const subName = decodeURIComponent(subHref.replace(/\/+$/, '').split('/').pop());
                                    if (subName.toLowerCase().startsWith('index.htm')) {
                                        foundIndex = true;
                                        indexFileName = subName;
                                        const lmNode = subNode.querySelector('getlastmodified, d\\:getlastmodified');
                                        if (lmNode && lmNode.textContent) subLastModified = new Date(lmNode.textContent).getTime();
                                        const szNode = subNode.querySelector('getcontentlength, d\\:getcontentlength');
                                        if (szNode && szNode.textContent) subSize = parseInt(szNode.textContent, 10);
                                    }
                                });
                            }
                        } catch (e) {}

                        if (foundIndex) {
                            seenNames.add(itemName);
                            let webUrl = '';
                            if (diaryBaseUrl) {
                                // If diaryBaseUrl is set, do not append diary/ since base URL is mapped directly to diary dir
                                webUrl = `${diaryBaseUrl}/${encodeURIComponent(itemName)}/${indexFileName}`;
                            } else {
                                // If diaryBaseUrl is empty, use WebDAV direct path (which includes /diary/)
                                webUrl = `${subDirUrl}/${indexFileName}`;
                            }

                            items.push({
                                name: `${itemName}/${indexFileName}`,
                                subDir: itemName,
                                href,
                                webUrl,
                                size: subSize,
                                lastModified: subLastModified
                            });
                        }
                    } else if (itemName.toLowerCase().endsWith('.html') || itemName.toLowerCase().endsWith('.htm')) {
                        seenNames.add(itemName);
                        let webUrl = '';
                        if (diaryBaseUrl) {
                            webUrl = `${diaryBaseUrl}/${encodeURIComponent(itemName)}`;
                        } else {
                            webUrl = href.startsWith('http') ? href : `${baseUrl}${href.startsWith('/') ? '' : '/'}${href}`;
                        }

                        items.push({
                            name: itemName,
                            subDir: '',
                            href,
                            webUrl,
                            size,
                            lastModified
                        });
                    }
                }
                if (items.length > 0) break;
            } catch (e) {
                console.warn('WebDAV listDiaryFiles error:', e);
            }
        }

        items.sort((a, b) => b.lastModified - a.lastModified);
        return items;
    }

    async testConnection() {
        const type = (this.config && this.config.type) || this.type || 'WEBDAV';
        if (type === 'WEBDAV') {
            const buildUrl = (webDavBaseUrl) => {
                const baseUrl = (webDavBaseUrl || '').trim().replace(/\/+$/, '');
                if (!baseUrl) return '';
                const root = (this.config.serverPath || '').replace(/^\/+|\/+$/g, '');
                const userDirClean = (this.config.saveDir || '').replace(/^\/+|\/+$/g, '');

                const parts = [];
                if (root) root.split('/').filter(Boolean).forEach(p => parts.push(encodeURIComponent(p)));
                if (userDirClean) userDirClean.split('/').filter(Boolean).forEach(p => parts.push(encodeURIComponent(p)));

                return parts.length > 0 ? `${baseUrl}/${parts.join('/')}` : baseUrl;
            };

            const testSingleUrl = async (rawUrl) => {
                if (!rawUrl) return { ok: false, message: 'URL 不能为空' };
                let resolved = rawUrl;
                const isDynamic = parseDynamicUrlPrefix(rawUrl);
                if (isDynamic) {
                    try {
                        resolved = await resolveDynamicWebDavUrl(rawUrl, true);
                    } catch (e) {
                        return { ok: false, message: `动态地址解析失败: ${e.message || e}` };
                    }
                }
                const targetUrl = buildUrl(resolved);
                if (!targetUrl) return { ok: false, message: 'URL 路径构建失败' };
                const dynamicTip = isDynamic ? ` [动态解析至: ${resolved}]` : '';
                const xmlBody = '<?xml version="1.0" encoding="utf-8" ?><D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/></D:prop></D:propfind>';
                
                try {
                    let response = await fetchWithTimeout(targetUrl, {
                        method: 'PROPFIND',
                        headers: {
                            'Authorization': this.getAuthHeader(),
                            'Depth': '1',
                            'Content-Type': 'application/xml; charset=utf-8'
                        },
                        body: xmlBody
                    });

                    let createdDir = false;
                    if (response.status === 404) {
                        try {
                            await this.ensureFolderPathExist();
                            createdDir = true;
                            response = await fetchWithTimeout(targetUrl, {
                                method: 'PROPFIND',
                                headers: {
                                    'Authorization': this.getAuthHeader(),
                                    'Depth': '1',
                                    'Content-Type': 'application/xml; charset=utf-8'
                                },
                                body: xmlBody
                            });
                        } catch (e) {}
                    }

                    if (response.status === 207 || (response.status >= 200 && response.status < 300)) {
                        const text = await response.text();
                        const count = (text.match(/<(?:\w+:)?response\b/gi) || []).length;
                        const tip = createdDir ? `(目录已自动创建，已列出 ${count} 项)` : `(已成功列出 ${count} 项)`;
                        return { ok: true, message: `HTTP ${response.status} ${tip}${dynamicTip}` };
                    } else if (response.status === 401 || response.status === 403) {
                        return { ok: false, message: `HTTP ${response.status} (认证失败，账号或密码错误)${dynamicTip}` };
                    } else {
                        return { ok: false, message: `HTTP ${response.status} (${response.statusText || '连接异常'})${dynamicTip}` };
                    }
                } catch (e) {
                    return { ok: false, message: `网络连接失败 (${e.message || '无法访问'})${dynamicTip}` };
                }
            };

            const primaryResult = await testSingleUrl(this.config.webDavUrl);
            const report = [];
            
            if (primaryResult.ok) {
                report.push(`主地址: ${primaryResult.message}`);
            } else {
                report.push(`主地址: 连接失败 - ${primaryResult.message}`);
            }

            if (this.config.webDavFallbackUrl && this.config.webDavFallbackUrl.trim()) {
                const fallbackResult = await testSingleUrl(this.config.webDavFallbackUrl);
                if (fallbackResult.ok) {
                    report.push(`备用地址: ${fallbackResult.message}`);
                } else {
                    report.push(`备用地址: 连接失败 - ${fallbackResult.message}`);
                }
            }

            const fullReport = report.join('\n');
            if (primaryResult.ok) {
                return { ok: true, status: 200, message: fullReport };
            } else {
                throw new Error(fullReport);
            }
        } else if (this.type === 'S3') {
            const endpoint = (this.config.endpoint || '').replace(/\/+$/, '');
            if (!endpoint) throw new Error('S3 Endpoint 不能为空');
            const response = await fetchWithTimeout(endpoint, { method: 'HEAD' });
            return { ok: true, status: response.status, message: 'S3 服务器连通正常！' };
        }
        return { ok: true, message: '连接配置有效' };
    }
}

class S3StorageClient {
    constructor(config) {
        this.config = config;
        this.type = 'S3';
    }

    getKey(fileName) {
        const root = (this.config.serverPath || '').replace(/^\/+|\/+$/g, '');
        const userDirClean = (this.config.saveDir || '').replace(/^\/+|\/+$/g, '');

        const parts = [];
        if (root) parts.push(root);
        if (userDirClean) parts.push(userDirClean);
        parts.push(fileName);

        return parts.join('/');
    }

    getUrl(fileName) {
        if (!fileName) return '';
        if (typeof fileName === 'string' && (fileName.startsWith('http://') || fileName.startsWith('https://'))) {
            return fileName;
        }
        const endpoint = this.config.endpoint.replace(/\/+$/, '');
        const bucket = this.config.bucket;
        const key = this.getKey(fileName);

        return `${endpoint}/${bucket}/${key}`;
    }

    async uploadFile(file, fileName, contentType, onProgress) {
        const url = this.getUrl(fileName);
        const headers = { 'Content-Type': contentType };
        signS3Request('PUT', url, this.config, headers);
        const totalBytes = file?.size ?? file?.byteLength ?? file?.length ?? 0;

        await uploadWithXhr(url, headers, file, (loaded, total) => {
            if (onProgress) {
                const denom = total > 0 ? total : totalBytes;
                const progress = denom > 0 ? Math.min(99, Math.round((loaded / denom) * 100)) : 0;
                onProgress(progress, loaded, denom);
            }
        }, 60000);
        if (onProgress) onProgress(100, totalBytes, totalBytes);
        return url;
    }

    async copyFile(sourceFileName, destSubPath) {
        const sourceKey = this.getKey(sourceFileName);
        const destKey = this.getKey(destSubPath);
        const bucket = this.config.bucketName || '';
        const url = this.getUrl(destSubPath);

        const headers = {
            'x-amz-copy-source': `/${bucket}/${sourceKey}`
        };
        signS3Request('PUT', url, this.config, headers);

        try {
            const response = await fetch(url, { method: 'PUT', headers });
            if (response.ok) return true;
        } catch (e) {
            console.warn('S3 COPY failed:', e);
        }
        return false;
    }

    async copyToShare(fileName, textContent) {
        if (fileName && typeof fileName === 'string' && fileName.trim()) {
            const cleanName = fileName.trim();
            const baseName = cleanName.split('/').pop();
            const success = await this.copyFile(cleanName, 'share/' + baseName);
            if (!success) throw new Error('S3 COPY failed');
            return baseName;
        } else if (textContent) {
            const timestamp = Date.now();
            const textFileName = `text_${timestamp}.txt`;
            await this.uploadText(textContent, 'share/' + textFileName);
            return textFileName;
        }
        return null;
    }

    async deleteShareFile(fileName) {
        if (!this.isValidUserDir()) {
            console.error('S3 deleteShareFile: refusing, user directory is invalid');
            return false;
        }
        if (!fileName || typeof fileName !== 'string') return false;
        const cleanName = fileName.trim().replace(/^\/+/, '');
        if (!cleanName || cleanName.includes('..')) return false;
        const baseName = cleanName.split('/').pop().split('?')[0].split('#')[0].trim();
        if (!baseName) return false;
        const sharePath = 'share/' + baseName;
        if (!this.validateSafeName(sharePath)) return false;
        try {
            const url = this.getUrl(sharePath);
            const headers = {};
            signS3Request('DELETE', url, this.config, headers);
            const response = await fetch(url, { method: 'DELETE', headers });
            return response.ok || response.status === 404;
        } catch (e) {
            console.warn('S3 deleteShareFile failed:', e);
            return false;
        }
    }

    async uploadText(content, fileName) {
        const url = this.getUrl(fileName);
        const headers = { 'Content-Type': 'application/json' };
        
        const payloadHash = CryptoJS.SHA256(content).toString(CryptoJS.enc.Hex);
        signS3Request('PUT', url, this.config, headers, payloadHash);

        const response = await fetch(url, {
            method: 'PUT',
            headers: headers,
            body: content
        });
        if (!response.ok) throw new Error(`S3 upload text failed: ${response.status}`);
        return url;
    }

    async downloadFile(fileName) {
        const url = this.getUrl(fileName);
        const headers = {};
        signS3Request('GET', url, this.config, headers);

        const response = await fetchWithTimeout(url, { headers }, 20000);
        if (!response.ok) throw new Error(`S3 download failed: ${response.status}`);
        return await response.blob();
    }

    async downloadText(fileName) {
        const url = this.getUrl(fileName);
        const headers = {};
        signS3Request('GET', url, this.config, headers);

        const response = await fetchWithTimeout(url, { headers }, 20000);
        if (!response.ok) throw new Error(`S3 download text failed: ${response.status}`);
        return await response.text();
    }

    async downloadFileWithProgress(fileName, onProgress, dlState) {
        const url = this.getUrl(fileName);
        const headers = {};
        signS3Request('GET', url, this.config, headers);

        const response = await fetch(url, { headers, signal: dlState?.controller?.signal });
        if (!response.ok) throw new Error(`S3 download failed: ${response.status}`);
        return await readResponseWithProgress(response, onProgress, dlState);
    }

    validateSafeName(name) {
        if (!name || typeof name !== 'string') return false;
        const trimmed = name.trim();
        if (!trimmed || trimmed.length > 255) return false;
        if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return false;
        const segs = trimmed.split('/');
        for (const seg of segs) {
            if (seg === '' || seg === '.' || seg === '..') return false;
            if (/[\\?#%\u0000]/.test(seg)) return false;
        }
        return true;
    }

    isValidUserDir() {
        const root = (this.config.serverPath || '').replace(/^\/+|\/+$/g, '');
        const userDir = (this.config.saveDir || '').replace(/^\/+|\/+$/g, '');
        const segs = [];
        if (root) root.split('/').filter(Boolean).forEach(s => segs.push(s));
        if (userDir) userDir.split('/').filter(Boolean).forEach(s => segs.push(s));
        if (segs.length === 0) return false;
        const valid = /^[a-zA-Z0-9_-]+$/;
        return segs.every(s => s.length <= 255 && valid.test(s) && s !== '.' && s !== '..');
    }

    async deleteFile(fileName) {
        if (!this.isValidUserDir()) {
            console.error('S3 deleteFile: refusing, user directory is invalid (must be alphanumeric/_- only)');
            return;
        }
        if (!this.validateSafeName(fileName)) {
            console.error('S3 deleteFile: refusing unsafe fileName:', fileName);
            return;
        }
        const url = this.getUrl(fileName);
        const headers = {};
        signS3Request('DELETE', url, this.config, headers);

        const response = await fetch(url, { method: 'DELETE', headers });
        if (!response.ok && response.status !== 404) {
            throw new Error(`S3 Delete failed: ${response.status}`);
        }
    }

    async recycleFile(fileName) {
        await this.deleteFile(fileName);
    }

    async testConnection() {
        if (!this.config.endpoint || !this.config.bucket) {
            throw new Error('S3 Endpoint 与 Bucket 不能为空');
        }
        const url = `${this.config.endpoint.replace(/\/+$/, '')}/${this.config.bucket}`;
        const headers = {};
        signS3Request('HEAD', url, this.config, headers);
        const res = await fetchWithTimeout(url, { method: 'HEAD', headers }, 10000);
        if (res.ok || res.status === 404 || res.status === 403) {
            return { success: true, message: `S3 存储桶连接测试成功！(HTTP Status ${res.status})` };
        } else {
            throw new Error(`S3 连接失败 (HTTP Status ${res.status})`);
        }
    }

    async getFileSize(fileName) {
        const url = this.getUrl(fileName);
        const headers = {};
        signS3Request('HEAD', url, this.config, headers);
        try {
            const response = await fetch(url, { method: 'HEAD', headers });
            if (response.ok) {
                return parseInt(response.headers.get('Content-Length') || '-1');
            }
        } catch (e) {}
        return -1;
    }

    async getLastModified(fileName) {
        const url = this.getUrl(fileName);
        const headers = {};
        signS3Request('HEAD', url, this.config, headers);
        try {
            const response = await fetch(url, { method: 'HEAD', headers });
            if (response.ok) {
                const dateStr = response.headers.get('Last-Modified');
                return dateStr ? new Date(dateStr).getTime() : 0;
            }
        } catch (e) {}
        return 0;
    }
}

export class StorageClient {
    static create(config) {
        if (config.type === 'WEBDAV') {
            return new WebDavStorageClient(config);
        } else {
            return new S3StorageClient(config);
        }
    }
}
