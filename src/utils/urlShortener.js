import { fetch as tauriFetch } from '@tauri-apps/plugin-http';

/**
 * 使用 x.gd 将长链接自动缩短为短链接（如 https://x.gd/xxxxx）
 * 失败或超时时自动回退返回原长链接，不影响正常分享流程。
 */
export async function shortenUrlWithXgd(longUrl, timeoutMs = 8000) {
  if (!longUrl || !/^https?:\/\//i.test(longUrl)) return longUrl;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const isTauri = typeof window !== 'undefined' && (window.__TAURI_INTERNALS__ || window.__TAURI__);

  let tz = 'Asia/Shanghai';
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
  } catch (_) {}

  const payload = JSON.stringify({
    customId: null,
    expire: null,
    start: null,
    passwd: null,
    url: longUrl,
    analytics: 0,
    timezone: tz
  });

  const reqOpts = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: payload,
    signal: controller.signal
  };

  try {
    let resp;
    if (isTauri) {
      try {
        resp = await tauriFetch('https://x.gd/api/v1/shorten', reqOpts);
      } catch (_) {
        resp = await window.fetch('https://x.gd/api/v1/shorten', reqOpts);
      }
    } else {
      resp = await window.fetch('https://x.gd/api/v1/shorten', reqOpts);
    }
    clearTimeout(timer);

    if (!resp.ok) return longUrl;
    const data = await resp.json();
    const code = data?.status?.code;
    const id = data?.results?.id;
    if (code === 200 && id) {
      return `https://x.gd/${id}`;
    }
  } catch (err) {
    clearTimeout(timer);
    console.warn('[x.gd] shortenUrlWithXgd failed, fallback to original URL:', err?.message || err);
  }
  return longUrl;
}
