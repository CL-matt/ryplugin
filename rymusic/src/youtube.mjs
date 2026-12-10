import crypto from 'node:crypto';
import puppeteer from 'puppeteer-core';
import { ProxyAgent, fetch as undiciFetch } from 'undici';
import { Innertube } from 'youtubei.js';
import { findBrowserExecutable } from './bilibili/browser.mjs';

const PROVIDER = 'rymusic';
const YT_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const PO_TOKEN_TTL_MS = 6 * 60 * 60 * 1000;

let cachedProxyUrl = '';
let cachedInnertube = null;
let cachedPoSession = null;
let inFlightPoToken = null;
let signedInLoaded = false;
const pendingDeviceAuths = new Map();

export function extractYoutubeVideoId(text) {
    if (typeof text !== 'string' || !text.trim()) {
        return '';
    }
    const trimmed = text.trim();
    const patterns = [
        /(?:youtube\.com|music\.youtube\.com)\/watch\?[^#\s]*v=([A-Za-z0-9_-]{11})/,
        /youtu\.be\/([A-Za-z0-9_-]{11})/,
        /(?:youtube\.com|music\.youtube\.com)\/shorts\/([A-Za-z0-9_-]{11})/,
        /youtube\.com\/embed\/([A-Za-z0-9_-]{11})/,
    ];
    for (const pattern of patterns) {
        const match = pattern.exec(trimmed);
        if (match) {
            return match[1];
        }
    }
    return '';
}

export function resolveYoutubeLink(text) {
    if (typeof text !== 'string' || !text.trim()) {
        return null;
    }
    const videoId = extractYoutubeVideoId(text);
    if (videoId) {
        return { provider: PROVIDER, kind: 'song', id: `yt_${videoId}` };
    }
    const playlistMatch = /(?:youtube\.com|music\.youtube\.com)\/playlist\?[^#\s]*list=([A-Za-z0-9_-]+)/.exec(
        text,
    );
    if (playlistMatch) {
        return { provider: PROVIDER, kind: 'playlist', id: `yt_pl_${playlistMatch[1]}` };
    }
    const channelMatch = /youtube\.com\/channel\/(UC[A-Za-z0-9_-]+)/.exec(text);
    if (channelMatch) {
        return { provider: PROVIDER, kind: 'artist', id: `yt_ch_${channelMatch[1]}` };
    }
    return null;
}

export function parseYoutubeDurationMs(value) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        return Math.round(value * 1000);
    }
    if (typeof value === 'object' && value !== null) {
        if (Number.isFinite(value.seconds) && value.seconds >= 0) {
            return Math.round(value.seconds * 1000);
        }
        if (typeof value.text === 'string') {
            return parseYoutubeDurationMs(value.text);
        }
    }
    if (typeof value !== 'string' || !value.trim()) {
        return 0;
    }
    const parts = value
        .trim()
        .split(':')
        .map((part) => Number.parseInt(part, 10));
    if (parts.some((num) => !Number.isInteger(num) || num < 0)) {
        return 0;
    }
    if (parts.length === 2) {
        return (parts[0] * 60 + parts[1]) * 1000;
    }
    if (parts.length === 3) {
        return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
    }
    return 0;
}

function readText(value) {
    if (typeof value === 'string') {
        return value.trim();
    }
    if (value && typeof value.toString === 'function') {
        const text = value.toString();
        if (text && text !== '[object Object]') {
            return text.trim();
        }
    }
    if (typeof value?.text === 'string') {
        return value.text.trim();
    }
    return '';
}

function pickBestThumbnail(thumbnails, videoId = '') {
    if (Array.isArray(thumbnails) && thumbnails.length > 0) {
        const sorted = thumbnails
            .filter((item) => typeof item?.url === 'string' && item.url.trim())
            .slice()
            .sort((a, b) => (b.width || 0) - (a.width || 0));
        if (sorted[0]?.url) {
            const raw = sorted[0].url.trim();
            return raw.startsWith('//') ? `https:${raw}` : raw;
        }
    }
    return videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : '';
}

export function mapYoutubeVideoToTrack(item) {
    const videoId = String(item?.id || item?.video_id || '').trim();
    if (!YT_VIDEO_ID_RE.test(videoId)) {
        return null;
    }
    const title = readText(item?.title) || videoId;
    const artistsList = Array.isArray(item?.artists)
        ? item.artists
              .map((artist) => ({
                  id: artist?.channel_id ? `yt_ch_${artist.channel_id}` : '',
                  name: readText(artist?.name),
              }))
              .filter((artist) => artist.name)
        : [];
    const authorName =
        artistsList.map((artist) => artist.name).join(' / ') ||
        readText(item?.author?.name) ||
        readText(item?.author) ||
        'YouTube';
    const authorId = item?.author?.id ? `yt_ch_${item.author.id}` : artistsList[0]?.id || '';
    const artists =
        artistsList.length > 0 ? artistsList : [{ id: authorId, name: authorName.slice(0, 240) }];
    const albumName = readText(item?.album?.name) || title;
    const id = `yt_${videoId}`;
    return {
        provider: PROVIDER,
        kind: 'song',
        id,
        key: `${PROVIDER}:song:${id}`,
        title: title.slice(0, 500),
        artist: authorName.slice(0, 500),
        artists,
        creatorID: authorId,
        albumID: item?.album?.id ? `yt_pl_${item.album.id}` : id,
        album: albumName.slice(0, 500),
        cover: pickBestThumbnail(item?.thumbnails || item?.thumbnail?.contents, videoId),
        duration: parseYoutubeDurationMs(item?.duration),
        mvID: id.slice(0, 40),
        extensions: {
            platform: 'youtube',
            videoId,
        },
    };
}

export async function resolveProxyUrl(host) {
    const envProxy =
        process.env.HTTPS_PROXY ||
        process.env.https_proxy ||
        process.env.HTTP_PROXY ||
        process.env.http_proxy ||
        '';
    if (envProxy.trim()) {
        return envProxy.trim();
    }
    if (typeof host?.resolveSystemProxy === 'function') {
        try {
            const resolved = await host.resolveSystemProxy('https://www.youtube.com/');
            if (typeof resolved === 'string' && resolved.trim()) {
                return resolved.trim();
            }
        } catch (error) {
            if (error?.name === 'AbortError') {
                throw error;
            }
            return '';
        }
    }
    return '';
}

function createProxiedFetch(proxyUrl) {
    if (!proxyUrl) {
        return fetch;
    }
    const dispatcher = new ProxyAgent(proxyUrl);
    return (input, init = {}) => undiciFetch(input, { ...init, dispatcher });
}

export async function fetchYoutubePoTokenViaBrowser({
    proxyUrl = '',
    timeoutMs = 15000,
    env = process.env,
    preference = '',
} = {}) {
    if (cachedPoSession && cachedPoSession.expiresAt > Date.now()) {
        return cachedPoSession;
    }
    if (inFlightPoToken) {
        return inFlightPoToken;
    }
    const executablePath = findBrowserExecutable(env, process.platform, preference);
    if (!executablePath) {
        return null;
    }

    inFlightPoToken = (async () => {
        let browser = null;
        try {
            const args = [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-gpu',
                '--disable-dev-shm-usage',
                '--disable-blink-features=AutomationControlled',
            ];
            if (proxyUrl) {
                args.push(`--proxy-server=${proxyUrl}`);
            }
            browser = await puppeteer.launch({
                executablePath,
                headless: true,
                args,
                timeout: timeoutMs,
            });
            const page = await browser.newPage();
            let poToken = '';
            let visitorData = '';

            await page.setRequestInterception(true);
            page.on('request', (req) => {
                try {
                    if (req.url().includes('/youtubei/v1/player') && req.postData()) {
                        const body = JSON.parse(req.postData());
                        if (body?.serviceIntegrityDimensions?.poToken) {
                            poToken = String(body.serviceIntegrityDimensions.poToken);
                        }
                        if (body?.context?.client?.visitorData) {
                            visitorData = String(body.context.client.visitorData);
                        }
                    }
                } catch (parseError) {
                    if (!(parseError instanceof SyntaxError)) {
                        throw parseError;
                    }
                }
                req.continue().catch((continueError) => continueError);
            });

            await page.goto('https://www.youtube.com/embed/jNQXAC9IVRw?autoplay=0', {
                waitUntil: 'domcontentloaded',
                timeout: timeoutMs,
            });
            await new Promise((resolve) => setTimeout(resolve, 1500));

            if (!visitorData) {
                visitorData = await page
                    .evaluate(() => window.ytcfg?.get?.('VISITOR_DATA') || '')
                    .catch(() => '');
            }
            if (poToken || visitorData) {
                cachedPoSession = {
                    poToken,
                    visitorData,
                    expiresAt: Date.now() + PO_TOKEN_TTL_MS,
                };
                return cachedPoSession;
            }
            return null;
        } catch (error) {
            if (error?.name === 'AbortError') {
                throw error;
            }
            return null;
        } finally {
            if (browser) {
                await browser.close().catch((closeError) => closeError);
            }
            inFlightPoToken = null;
        }
    })();

    return inFlightPoToken;
}

export async function getYoutubeClient(host, { withPoToken = false, store = null } = {}) {
    const proxyUrl = await resolveProxyUrl(host);
    const hostEnv = typeof host?.env === 'function' ? host.env() : {};
    const preference = hostEnv?.RHINE_BROWSER_PREFERENCE || '';
    const poSession = withPoToken
        ? await fetchYoutubePoTokenViaBrowser({ proxyUrl, preference })
        : cachedPoSession;

    const needsCreate =
        !cachedInnertube || cachedProxyUrl !== proxyUrl || (withPoToken && Boolean(poSession?.poToken));
    if (needsCreate) {
        const customFetch = createProxiedFetch(proxyUrl);
        const options = {
            fetch: customFetch,
            generate_session_locally: true,
        };
        if (poSession?.poToken) {
            options.po_token = poSession.poToken;
        }
        if (poSession?.visitorData) {
            options.visitor_data = poSession.visitorData;
        }
        cachedInnertube = await Innertube.create(options);
        cachedProxyUrl = proxyUrl;
        signedInLoaded = false;
    }

    if (store && !signedInLoaded) {
        const savedTokens = store.readYtOAuthTokens?.();
        if (savedTokens) {
            signedInLoaded = true;
            cachedInnertube.session.on('update-credentials', ({ credentials }) => {
                if (credentials) {
                    store.writeYtOAuthTokens(credentials);
                }
            });
            try {
                await cachedInnertube.session.signIn(savedTokens);
            } catch (authError) {
                if (authError?.name === 'TypeError') {
                    throw authError;
                }
                signedInLoaded = false;
            }
        }
    }

    return cachedInnertube;
}

export async function beginYoutubeDeviceAuth(host, store) {
    const yt = await getYoutubeClient(host);
    const token = `yt_dev_${crypto.randomBytes(12).toString('hex')}`;
    const state = {
        status: 'waiting',
        userCode: '',
        verificationUrl: 'https://www.google.com/device',
        errorMessage: '',
        expiresAt: Date.now() + 5 * 60 * 1000,
    };
    pendingDeviceAuths.set(token, state);

    const pendingInfo = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(Object.assign(new Error('获取 YouTube 设备授权码超时'), { code: 504 }));
        }, 15000);

        const onPending = (data) => {
            clearTimeout(timer);
            state.userCode = String(data?.user_code || '');
            state.verificationUrl = String(data?.verification_url || 'https://www.google.com/device');
            if (Number.isFinite(data?.expires_in) && data.expires_in > 0) {
                state.expiresAt = Date.now() + data.expires_in * 1000;
            }
            resolve(data);
        };
        const onAuth = ({ credentials }) => {
            if (credentials && store) {
                store.writeYtOAuthTokens(credentials);
                signedInLoaded = true;
            }
            state.status = 'confirmed';
        };
        const onUpdate = ({ credentials }) => {
            if (credentials && store) {
                store.writeYtOAuthTokens(credentials);
            }
        };
        const onError = (err) => {
            clearTimeout(timer);
            state.status = 'expired';
            state.errorMessage = err?.message || 'YouTube 设备授权失败';
            reject(Object.assign(new Error(state.errorMessage), { code: 502 }));
        };

        yt.session.once('auth-pending', onPending);
        yt.session.once('auth', onAuth);
        yt.session.on('update-credentials', onUpdate);
        yt.session.once('auth-error', onError);

        yt.session.signIn().catch((err) => {
            clearTimeout(timer);
            state.status = 'expired';
            state.errorMessage = err?.message || 'YouTube 设备授权初始化失败';
            reject(Object.assign(new Error(state.errorMessage), { code: 502 }));
        });
    });

    const baseUrl = String(pendingInfo?.verification_url || 'https://www.google.com/device');
    const userCode = String(pendingInfo?.user_code || '');
    const qrText = userCode
        ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}user_code=${encodeURIComponent(userCode)}`
        : baseUrl;

    return {
        token,
        qrText,
        userCode,
        pollIntervalMs: Math.max(2000, (Number(pendingInfo?.interval) || 3) * 1000),
    };
}

export function pollYoutubeDeviceAuth(token) {
    const state = pendingDeviceAuths.get(String(token || ''));
    if (!state) {
        return { code: 800, status: 'expired', message: '授权会话不存在或已取消' };
    }
    if (state.status === 'confirmed') {
        pendingDeviceAuths.delete(token);
        return { code: 200, status: 'confirmed' };
    }
    if (state.status === 'expired' || Date.now() >= state.expiresAt) {
        pendingDeviceAuths.delete(token);
        return { code: 800, status: 'expired', message: state.errorMessage || 'YouTube 设备授权已过期' };
    }
    return {
        code: 86101,
        status: 'waiting',
        message: state.userCode
            ? `请扫码或在浏览器确认 YouTube 授权码: ${state.userCode}`
            : '等待 YouTube 设备授权确认',
    };
}

export function cancelYoutubeDeviceAuth(token) {
    pendingDeviceAuths.delete(String(token || ''));
}

export function signOutYoutube(store) {
    store?.clearYtOAuthTokens?.();
    cachedInnertube = null;
    signedInLoaded = false;
}

export async function searchYoutube(query, kind = 'song', host) {
    const yt = await getYoutubeClient(host);
    const tracks = [];
    try {
        const musicType = kind === 'playlist' ? 'playlist' : kind === 'artist' ? 'artist' : 'song';
        const res = await yt.music.search(query, { type: musicType });
        const shelves = Array.isArray(res?.contents) ? res.contents : [];
        for (const shelf of shelves) {
            const contents = Array.isArray(shelf?.contents) ? shelf.contents : [];
            for (const item of contents) {
                if (musicType === 'song') {
                    const mapped = mapYoutubeVideoToTrack(item);
                    if (mapped) {
                        tracks.push(mapped);
                    }
                } else if (musicType === 'playlist' && item?.id) {
                    const id = `yt_pl_${item.id}`;
                    const title = readText(item.title) || id;
                    const author = readText(item.author?.name) || 'YouTube Music';
                    tracks.push({
                        provider: PROVIDER,
                        kind: 'playlist',
                        id,
                        key: `${PROVIDER}:playlist:${id}`,
                        title: title.slice(0, 500),
                        artist: author.slice(0, 500),
                        artists: [{ id: '', name: author.slice(0, 240) }],
                        cover: pickBestThumbnail(item.thumbnails),
                        trackCount: Number(item.item_count) || 0,
                    });
                } else if (musicType === 'artist' && item?.id) {
                    const id = `yt_ch_${item.id}`;
                    const name = readText(item.name || item.title) || id;
                    tracks.push({
                        provider: PROVIDER,
                        kind: 'artist',
                        id,
                        key: `${PROVIDER}:artist:${id}`,
                        title: name.slice(0, 500),
                        artist: name.slice(0, 500),
                        artists: [{ id, name: name.slice(0, 240) }],
                        cover: pickBestThumbnail(item.thumbnails),
                    });
                }
            }
        }
    } catch (musicSearchError) {
        if (musicSearchError?.name === 'AbortError') {
            throw musicSearchError;
        }
    }

    if (tracks.length === 0 && (kind === 'song' || kind === 'album')) {
        const res = await yt.search(query, { type: 'video' });
        const videos = Array.isArray(res?.videos) ? res.videos : [];
        for (const item of videos) {
            const mapped = mapYoutubeVideoToTrack(item);
            if (mapped) {
                tracks.push(mapped);
            }
        }
    }

    return tracks;
}

export async function getYoutubeTrack(videoId, host) {
    const yt = await getYoutubeClient(host);
    const info = await yt.getBasicInfo(videoId);
    const basic = info?.basic_info || {};
    return mapYoutubeVideoToTrack({
        id: videoId,
        title: basic.title,
        author: { name: basic.author, id: basic.channel_id },
        duration: basic.duration,
        thumbnails: basic.thumbnail,
    });
}

export async function getYoutubePlaylistDetail(playlistId, host) {
    const yt = await getYoutubeClient(host);
    const playlist = await yt.getPlaylist(playlistId);
    const videos = Array.isArray(playlist?.videos) ? playlist.videos : [];
    const tracks = videos.map(mapYoutubeVideoToTrack).filter(Boolean);
    const id = `yt_pl_${playlistId}`;
    const title = readText(playlist?.info?.title) || `YouTube 歌单 ${playlistId}`;
    const author = readText(playlist?.info?.author?.name) || 'YouTube';
    const entity = {
        provider: PROVIDER,
        kind: 'playlist',
        id,
        key: `${PROVIDER}:playlist:${id}`,
        title: title.slice(0, 500),
        artist: author.slice(0, 500),
        artists: [{ id: '', name: author.slice(0, 240) }],
        cover: pickBestThumbnail(playlist?.info?.thumbnails) || tracks[0]?.cover || '',
        trackCount: tracks.length,
    };
    return [entity, tracks, tracks.map((track) => track.id)];
}

export async function resolveYoutubePlayback(videoId, qualityId = 'hq', host, store = null) {
    const platform = host?.context?.platform || process.platform;
    const preferMp4 = platform === 'macos' || platform === 'darwin' || platform === 'ios';
    const qualityPref = qualityId === 'standard' ? 'worst' : 'best';
    const clients = preferMp4 ? ['IOS', 'TV', 'ANDROID', 'WEB'] : ['TV', 'IOS', 'ANDROID', 'WEB'];

    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const yt = await getYoutubeClient(host, { withPoToken: attempt === 1, store });
        for (const client of clients) {
            try {
                const info = await yt.getBasicInfo(videoId, { client });
                const formatOptions = preferMp4
                    ? { type: 'audio', quality: qualityPref, format: 'mp4' }
                    : { type: 'audio', quality: qualityPref, format: 'any' };
                let format;
                try {
                    format = info.chooseFormat(formatOptions);
                } catch (formatError) {
                    lastError = formatError;
                    format = info.chooseFormat({ type: 'audio', quality: qualityPref, format: 'any' });
                }
                const url = format?.decipher ? await format.decipher(yt.session.player) : format?.url;
                if (typeof url === 'string' && url.startsWith('http')) {
                    const isMp4 = /mp4|m4a|aac/i.test(format?.mime_type || '');
                    return {
                        url,
                        tier: qualityId === 'standard' ? 'standard' : 'hq',
                        qualityId: qualityId === 'standard' ? 'standard' : 'hq',
                        providerTier: isMp4 ? 'aac' : 'opus',
                        format: isMp4 ? 'm4a' : 'webm',
                        ...(Number.isFinite(format?.bitrate) ? { bitrate: format.bitrate } : {}),
                    };
                }
            } catch (error) {
                lastError = error;
            }
        }
    }

    throw Object.assign(new Error(lastError?.message || '无法解析 YouTube 音频流'), {
        code: 502,
        retryable: true,
    });
}

export async function resolveYoutubeMv(videoId, requestedResolution = 720, host) {
    const yt = await getYoutubeClient(host);
    const info = await yt.getBasicInfo(videoId, { client: 'IOS' }).catch(() => yt.getBasicInfo(videoId));
    const formats = Array.isArray(info?.streaming_data?.formats) ? info.streaming_data.formats : [];
    const mp4Formats = formats.filter((item) => /mp4/i.test(item?.mime_type || ''));
    const pool = mp4Formats.length > 0 ? mp4Formats : formats;
    if (pool.length === 0) {
        return null;
    }
    const availableResolutions = [
        ...new Set(pool.map((item) => Number(item?.height)).filter((h) => Number.isInteger(h) && h > 0)),
    ].sort((a, b) => b - a);
    const chosen =
        pool.find((item) => Number(item?.height) === requestedResolution) ||
        pool.slice().sort((a, b) => (b.height || 0) - (a.height || 0))[0];
    const url = chosen?.decipher ? await chosen.decipher(yt.session.player) : chosen?.url;
    if (!url) {
        return null;
    }
    return {
        id: `yt_${videoId}`,
        title: info?.basic_info?.title || videoId,
        url,
        resolution: Number(chosen?.height) || 720,
        availableResolutions: availableResolutions.length > 0 ? availableResolutions : [720],
    };
}

export async function getYoutubeDescription(videoId, host) {
    try {
        const yt = await getYoutubeClient(host);
        const info = await yt.getBasicInfo(videoId);
        const basic = info?.basic_info || {};
        return {
            description: String(basic.short_description || ''),
            durationMs: parseYoutubeDurationMs(basic.duration),
        };
    } catch (error) {
        if (error?.name === 'AbortError') {
            throw error;
        }
        return { description: '', durationMs: 0 };
    }
}

export async function getYoutubeLyrics(videoId, host) {
    try {
        const yt = await getYoutubeClient(host);
        const info = await yt.getInfo(videoId);
        const transcript = await info.getTranscript();
        const segments =
            transcript?.transcript?.content?.body?.initial_segments || [];
        if (!Array.isArray(segments) || segments.length === 0) {
            return null;
        }
        const lines = [];
        for (const segment of segments) {
            const text = readText(segment?.snippet);
            const startMs = Number(segment?.start_ms);
            const endMs = Number(segment?.end_ms);
            if (!text || !Number.isFinite(startMs) || startMs < 0) {
                continue;
            }
            lines.push({
                startMs: Math.round(startMs),
                ...(Number.isFinite(endMs) && endMs >= startMs ? { endMs: Math.round(endMs) } : {}),
                text: text.slice(0, 2000),
            });
        }
        if (lines.length === 0) {
            return null;
        }
        return {
            version: 1,
            source: PROVIDER,
            timing: 'line',
            offsetMs: 0,
            lines,
        };
    } catch (error) {
        if (error?.name === 'AbortError') {
            throw error;
        }
        return null;
    }
}

export function resetYoutubeCache() {
    cachedInnertube = null;
    cachedProxyUrl = '';
    cachedPoSession = null;
    signedInLoaded = false;
    pendingDeviceAuths.clear();
}
