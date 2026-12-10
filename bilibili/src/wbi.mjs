import crypto from 'node:crypto';

export const DEFAULT_USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const BILIBILI_REFERER = 'https://www.bilibili.com/';

const MIXIN_KEY_ENC_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28,
    14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54,
    21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

const WBI_KEY_TTL_MS = 30 * 60 * 1000;
const BUVID_TTL_MS = 12 * 60 * 60 * 1000;

let cachedWbiKeys = null;
let cachedBuvid = null;

export function getMixinKey(orig) {
    let result = '';
    for (const index of MIXIN_KEY_ENC_TAB) {
        if (index < orig.length) {
            result += orig[index];
        }
    }
    return result.slice(0, 32);
}

export function extractKeyFromUrl(url) {
    if (typeof url !== 'string' || !url) {
        return '';
    }
    const lastSlash = url.lastIndexOf('/');
    const filename = lastSlash >= 0 ? url.slice(lastSlash + 1) : url;
    const dot = filename.indexOf('.');
    return dot >= 0 ? filename.slice(0, dot) : filename;
}

export function signWbiParams(params, imgKey, subKey, timestampSec = Math.floor(Date.now() / 1000)) {
    const mixinKey = getMixinKey(imgKey + subKey);
    const filtered = { ...params, wts: String(timestampSec) };
    const query = Object.keys(filtered)
        .sort()
        .map((key) => {
            const raw = String(filtered[key] ?? '').replace(/[!'()*]/g, '');
            return `${encodeURIComponent(key)}=${encodeURIComponent(raw)}`;
        })
        .join('&');
    const wRid = crypto
        .createHash('md5')
        .update(query + mixinKey)
        .digest('hex');
    return `${query}&w_rid=${wRid}`;
}

export async function getWbiKeys(fetchImpl = fetch, userAgent = DEFAULT_USER_AGENT) {
    const now = Date.now();
    if (cachedWbiKeys && cachedWbiKeys.expiresAt > now) {
        return cachedWbiKeys;
    }
    const response = await fetchImpl('https://api.bilibili.com/x/web-interface/nav', {
        headers: {
            'User-Agent': userAgent,
            Referer: BILIBILI_REFERER,
        },
    });
    if (!response.ok) {
        throw Object.assign(new Error(`获取 WBI 密钥失败: HTTP ${response.status}`), {
            code: response.status,
            upstreamHttpStatus: response.status,
        });
    }
    const payload = await response.json();
    const wbiImg = payload?.data?.wbi_img;
    const imgKey = extractKeyFromUrl(wbiImg?.img_url);
    const subKey = extractKeyFromUrl(wbiImg?.sub_url);
    if (!imgKey || !subKey) {
        throw Object.assign(new Error('WBI 密钥响应缺少 img_url 或 sub_url'), {
            code: 502,
        });
    }
    cachedWbiKeys = { imgKey, subKey, expiresAt: now + WBI_KEY_TTL_MS };
    return cachedWbiKeys;
}

export async function getBuvidCookie(fetchImpl = fetch, userAgent = DEFAULT_USER_AGENT) {
    const now = Date.now();
    if (cachedBuvid && cachedBuvid.expiresAt > now) {
        return cachedBuvid.cookie;
    }
    const response = await fetchImpl('https://api.bilibili.com/x/frontend/finger/spi', {
        headers: {
            'User-Agent': userAgent,
            Referer: BILIBILI_REFERER,
        },
    });
    if (!response.ok) {
        return '';
    }
    const payload = await response.json();
    const b3 = payload?.data?.b_3;
    const b4 = payload?.data?.b_4;
    if (!b3) {
        return '';
    }
    const cookie = b4 ? `buvid3=${b3}; buvid4=${b4}` : `buvid3=${b3}`;
    cachedBuvid = { cookie, expiresAt: now + BUVID_TTL_MS };
    return cookie;
}

export function resetWbiCache() {
    cachedWbiKeys = null;
    cachedBuvid = null;
}
