import crypto from 'node:crypto';
import { fetchBilibiliCookiesViaBrowser } from './browser.mjs';

export const DEFAULT_USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const BILIBILI_REFERER = 'https://www.bilibili.com/';

const MIXIN_KEY_ENC_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28,
    14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54,
    21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

const WBI_KEY_TTL_MS = 30 * 60 * 1000;
const SESSION_COOKIE_TTL_MS = 6 * 60 * 60 * 1000;
const TICKET_HMAC_KEY = 'XgwSnGZ1p';

let cachedWbiKeys = null;
let cachedSessionCookies = new Map();
let sessionCookiesExpiresAt = 0;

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

export function computeTicketHexSign(timestampSec) {
    return crypto
        .createHmac('sha256', TICKET_HMAC_KEY)
        .update(`ts${timestampSec}`)
        .digest('hex');
}

export function parseSetCookiePairs(setCookieLines) {
    const pairs = {};
    if (!Array.isArray(setCookieLines)) {
        return pairs;
    }
    for (const line of setCookieLines) {
        if (typeof line !== 'string') {
            continue;
        }
        const firstPart = line.split(';')[0]?.trim();
        if (!firstPart) {
            continue;
        }
        const eq = firstPart.indexOf('=');
        if (eq <= 0) {
            continue;
        }
        const name = firstPart.slice(0, eq).trim();
        const value = firstPart.slice(eq + 1).trim();
        if (name && value) {
            pairs[name] = value;
        }
    }
    return pairs;
}

export function extractResponseSetCookies(response) {
    if (!response?.headers) {
        return [];
    }
    if (typeof response.headers.getSetCookie === 'function') {
        return response.headers.getSetCookie();
    }
    const raw = response.headers.get('set-cookie');
    return raw ? [raw] : [];
}

export function mergeSessionCookies(pairs, ttlMs = SESSION_COOKIE_TTL_MS) {
    for (const [name, value] of Object.entries(pairs || {})) {
        if (name && typeof value === 'string' && value.trim()) {
            cachedSessionCookies.set(name, value.trim());
        }
    }
    if (cachedSessionCookies.size > 0) {
        sessionCookiesExpiresAt = Date.now() + ttlMs;
    }
}

export function buildCookieHeader(hostCookies = {}) {
    const merged = new Map(cachedSessionCookies);
    for (const [key, value] of Object.entries(hostCookies || {})) {
        if (!key || key.startsWith('__')) {
            continue;
        }
        if (typeof value === 'string' && value.trim()) {
            merged.set(key, value.trim());
        }
    }
    return [...merged.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

export async function generateBiliTicket(
    fetchImpl = fetch,
    userAgent = DEFAULT_USER_AGENT,
    csrf = '',
) {
    const ts = Math.floor(Date.now() / 1000);
    const hexsign = computeTicketHexSign(ts);
    const query = new URLSearchParams({
        key_id: 'ec02',
        hexsign,
        'context[ts]': String(ts),
        csrf,
    });
    const response = await fetchImpl(
        `https://api.bilibili.com/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket?${query.toString()}`,
        {
            method: 'POST',
            headers: {
                'User-Agent': userAgent,
                Referer: BILIBILI_REFERER,
            },
        },
    );
    if (!response.ok) {
        return null;
    }
    const payload = await response.json();
    const ticket = payload?.data?.ticket;
    const navImg = payload?.data?.nav?.img;
    const navSub = payload?.data?.nav?.sub;
    if (navImg && navSub) {
        const imgKey = extractKeyFromUrl(navImg);
        const subKey = extractKeyFromUrl(navSub);
        if (imgKey && subKey) {
            cachedWbiKeys = { imgKey, subKey, expiresAt: Date.now() + WBI_KEY_TTL_MS };
        }
    }
    if (typeof ticket === 'string' && ticket.trim()) {
        mergeSessionCookies({
            bili_ticket: ticket.trim(),
            bili_ticket_expires: String(ts + 3 * 24 * 3600),
        });
        return ticket.trim();
    }
    return null;
}

export async function ensureAnonymousSession(
    fetchImpl = fetch,
    userAgent = DEFAULT_USER_AGENT,
    { forceRefresh = false, csrf = '' } = {},
) {
    const now = Date.now();
    if (
        !forceRefresh &&
        sessionCookiesExpiresAt > now &&
        cachedSessionCookies.has('buvid3') &&
        cachedSessionCookies.has('bili_ticket')
    ) {
        return;
    }

    const errors = [];
    try {
        const homeRes = await fetchImpl(BILIBILI_REFERER, {
            headers: { 'User-Agent': userAgent },
        });
        mergeSessionCookies(parseSetCookiePairs(extractResponseSetCookies(homeRes)));
    } catch (error) {
        errors.push(error);
    }

    try {
        const spiRes = await fetchImpl('https://api.bilibili.com/x/frontend/finger/spi', {
            headers: {
                'User-Agent': userAgent,
                Referer: BILIBILI_REFERER,
            },
        });
        if (spiRes.ok) {
            const payload = await spiRes.json();
            const updates = {};
            if (payload?.data?.b_3) {
                updates.buvid3 = String(payload.data.b_3);
            }
            if (payload?.data?.b_4) {
                updates.buvid4 = String(payload.data.b_4);
            }
            mergeSessionCookies(updates);
        }
    } catch (error) {
        errors.push(error);
    }

    try {
        await generateBiliTicket(fetchImpl, userAgent, csrf);
    } catch (error) {
        errors.push(error);
    }
    return errors;
}

export async function refreshSessionViaBrowser(
    userAgent = DEFAULT_USER_AGENT,
    browserFetcher = fetchBilibiliCookiesViaBrowser,
    preference = '',
) {
    const cookies = await browserFetcher({
        url: BILIBILI_REFERER,
        userAgent,
        preference,
    });
    if (cookies && Object.keys(cookies).length > 0) {
        mergeSessionCookies(cookies);
        return true;
    }
    return false;
}

export async function getWbiKeys(
    fetchImpl = fetch,
    userAgent = DEFAULT_USER_AGENT,
    hostCookies = {},
) {
    const now = Date.now();
    if (cachedWbiKeys && cachedWbiKeys.expiresAt > now) {
        return cachedWbiKeys;
    }
    const headers = {
        'User-Agent': userAgent,
        Referer: BILIBILI_REFERER,
    };
    const cookieHeader = buildCookieHeader(hostCookies);
    if (cookieHeader) {
        headers.Cookie = cookieHeader;
    }
    const response = await fetchImpl('https://api.bilibili.com/x/web-interface/nav', { headers });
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

export function resetWbiCache() {
    cachedWbiKeys = null;
    cachedSessionCookies = new Map();
    sessionCookiesExpiresAt = 0;
}
