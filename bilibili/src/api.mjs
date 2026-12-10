import {
    BILIBILI_REFERER,
    DEFAULT_USER_AGENT,
    getBuvidCookie,
    getWbiKeys,
    signWbiParams,
} from './wbi.mjs';

function createApiError(message, details = {}) {
    return Object.assign(new Error(message), {
        code: details.code || 503,
        ...details,
    });
}

export function createBilibiliApi({ fetchImpl = fetch, userAgent = DEFAULT_USER_AGENT } = {}) {
    async function requestJson(url, { withBuvid = false, cookie = '' } = {}) {
        const headers = {
            'User-Agent': userAgent,
            Referer: BILIBILI_REFERER,
            Accept: 'application/json, text/plain, */*',
        };
        const cookieParts = [];
        if (withBuvid) {
            const buvid = await getBuvidCookie(fetchImpl, userAgent);
            if (buvid) {
                cookieParts.push(buvid);
            }
        }
        if (cookie) {
            cookieParts.push(cookie);
        }
        if (cookieParts.length > 0) {
            headers.Cookie = cookieParts.join('; ');
        }

        const response = await fetchImpl(url, { headers });
        if (!response.ok) {
            throw createApiError(`B 站接口请求失败: HTTP ${response.status}`, {
                code: response.status >= 400 && response.status <= 599 ? response.status : 502,
                upstreamHttpStatus: response.status,
                retryable: response.status === 429 || response.status >= 500,
            });
        }
        const payload = await response.json();
        if (typeof payload?.code === 'number' && payload.code !== 0) {
            const upstreamCode = payload.code;
            const rateLimited = upstreamCode === -412 || upstreamCode === -509;
            throw createApiError(payload.message || `B 站接口返回错误 (${upstreamCode})`, {
                code: rateLimited ? 429 : upstreamCode === -404 ? 404 : 502,
                upstreamCode,
                retryable: rateLimited,
            });
        }
        return payload?.data ?? payload;
    }

    async function requestWbiJson(baseUrl, params, options = {}) {
        const { imgKey, subKey } = await getWbiKeys(fetchImpl, userAgent);
        const signed = signWbiParams(params, imgKey, subKey);
        return requestJson(`${baseUrl}?${signed}`, options);
    }

    async function searchByType(keyword, searchType, page = 1, pageSize = 20) {
        return requestWbiJson(
            'https://api.bilibili.com/x/web-interface/wbi/search/type',
            {
                keyword,
                search_type: searchType,
                page,
                page_size: pageSize,
            },
            { withBuvid: true },
        );
    }

    async function getSearchSuggest(term) {
        const url = `https://s.search.bilibili.com/main/suggest?term=${encodeURIComponent(term)}`;
        const response = await fetchImpl(url, {
            headers: {
                'User-Agent': userAgent,
                Referer: BILIBILI_REFERER,
            },
        });
        if (!response.ok) {
            return [];
        }
        const payload = await response.json();
        const tags = payload?.result?.tag;
        if (!Array.isArray(tags)) {
            return [];
        }
        return tags
            .map((item) => (typeof item?.value === 'string' ? item.value.trim() : ''))
            .filter(Boolean)
            .slice(0, 10);
    }

    async function getVideoView(bvid) {
        return requestJson(
            `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
        );
    }

    async function getPlayUrl(bvid, cid, { qn = 80, fnval = 4048, platform } = {}) {
        const params = {
            bvid,
            cid,
            qn,
            fnval,
            fnver: 0,
            fourk: 1,
        };
        if (platform) {
            params.platform = platform;
        }
        return requestWbiJson('https://api.bilibili.com/x/player/wbi/playurl', params, {
            withBuvid: true,
        });
    }

    async function getUserVideos(mid, page = 1, pageSize = 30) {
        return requestWbiJson(
            'https://api.bilibili.com/x/space/wbi/arc/search',
            {
                mid,
                pn: page,
                ps: pageSize,
                order: 'pubdate',
            },
            { withBuvid: true },
        );
    }

    async function getFavoriteResources(mediaId, page = 1, pageSize = 20) {
        const query = new URLSearchParams({
            media_id: String(mediaId),
            pn: String(page),
            ps: String(pageSize),
            platform: 'web',
        });
        return requestJson(`https://api.bilibili.com/x/v3/fav/resource/list?${query.toString()}`);
    }

    async function getPlayerSubtitles(bvid, cid) {
        const data = await requestWbiJson(
            'https://api.bilibili.com/x/player/wbi/v2',
            { bvid, cid },
            { withBuvid: true },
        );
        const list = data?.subtitle?.subtitles;
        if (!Array.isArray(list) || list.length === 0) {
            return null;
        }
        const preferred =
            list.find((item) => typeof item?.subtitle_url === 'string' && item.subtitle_url.trim()) || null;
        if (!preferred) {
            return null;
        }
        const rawUrl = preferred.subtitle_url.trim();
        const url = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl;
        const response = await fetchImpl(url, {
            headers: {
                'User-Agent': userAgent,
                Referer: BILIBILI_REFERER,
            },
        });
        if (!response.ok) {
            return null;
        }
        const subtitleJson = await response.json();
        return {
            language: preferred.lan_doc || preferred.lan || '',
            body: subtitleJson?.body || [],
        };
    }

    return {
        searchByType,
        getSearchSuggest,
        getVideoView,
        getPlayUrl,
        getUserVideos,
        getFavoriteResources,
        getPlayerSubtitles,
    };
}
