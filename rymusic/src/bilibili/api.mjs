import {
    BILIBILI_REFERER,
    DEFAULT_USER_AGENT,
    buildCookieHeader,
    ensureAnonymousSession,
    extractResponseSetCookies,
    getWbiKeys,
    refreshAnonymousSession,
    signWbiParams,
} from './wbi.mjs';

const SPACE_DM_PARAMS = {
    dm_img_list: '[]',
    dm_img_str: 'V2ViR0wgMS4wIChPcGVuR0wgRVMgMi4wIENocm9taXVtKQ',
    dm_cover_img_str:
        'QU5HTEUgKEdvb2dsZSwgVnVsa2FuIDEuMy4wIChTd2lmdFNoYWRlciBEZXZpY2UgKFN1Ynplcm8pICgweDAwMDBDMERFKSksIFN3aWZ0U2hhZGVyIGRyaXZlcilHb29nbGUgSW5jLiAoR29vZ2xlKQ',
    dm_img_inter: '{"ds":[],"wh":[0,0,0],"of":[0,0,0]}',
};

function createApiError(message, details = {}) {
    return Object.assign(new Error(message), {
        code: details.code || 503,
        ...details,
    });
}

function extractCookiesFromPollUrl(pollUrl) {
    if (typeof pollUrl !== 'string' || !pollUrl.includes('?')) {
        return [];
    }
    try {
        const parsed = new URL(pollUrl);
        const lines = [];
        for (const key of ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5']) {
            const value = parsed.searchParams.get(key);
            if (value) {
                lines.push(`${key}=${value}; Path=/; Domain=.bilibili.com`);
            }
        }
        return lines;
    } catch (error) {
        if (error instanceof TypeError) {
            return [];
        }
        throw error;
    }
}

export function createBilibiliApi({
    fetchImpl = fetch,
    userAgent = DEFAULT_USER_AGENT,
    getHostCookies = () => ({}),
} = {}) {
    async function requestJson(url, { withSession = true, _retried412 = false } = {}) {
        const hostCookies = getHostCookies() || {};
        if (withSession) {
            await ensureAnonymousSession(fetchImpl, userAgent, {
                csrf: typeof hostCookies.bili_jct === 'string' ? hostCookies.bili_jct : '',
            });
        }

        const headers = {
            'User-Agent': userAgent,
            Referer: BILIBILI_REFERER,
            Origin: 'https://www.bilibili.com',
            Accept: 'application/json, text/plain, */*',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        };
        const cookieHeader = buildCookieHeader(hostCookies);
        if (cookieHeader) {
            headers.Cookie = cookieHeader;
        }

        const response = await fetchImpl(url, { headers });
        if (response.status === 412 && withSession && !_retried412) {
            const refreshed = await refreshAnonymousSession(fetchImpl, userAgent, {
                csrf: typeof hostCookies.bili_jct === 'string' ? hostCookies.bili_jct : '',
            });
            if (refreshed) {
                return requestJson(url, { withSession, _retried412: true });
            }
        }
        if (!response.ok) {
            throw createApiError(`B 站接口请求失败: HTTP ${response.status}`, {
                code: response.status >= 400 && response.status <= 599 ? response.status : 502,
                upstreamHttpStatus: response.status,
                retryable: response.status === 412 || response.status === 429 || response.status >= 500,
            });
        }
        const payload = await response.json();
        if (typeof payload?.code === 'number' && payload.code !== 0) {
            const upstreamCode = payload.code;
            if (upstreamCode === -412 && withSession && !_retried412) {
                const refreshed = await refreshAnonymousSession(fetchImpl, userAgent, {
                    csrf: typeof hostCookies.bili_jct === 'string' ? hostCookies.bili_jct : '',
                });
                if (refreshed) {
                    return requestJson(url, { withSession, _retried412: true });
                }
            }
            const rateLimited = upstreamCode === -412 || upstreamCode === -509;
            const authExpired = upstreamCode === -101;
            throw createApiError(payload.message || `B 站接口返回错误 (${upstreamCode})`, {
                code: authExpired ? 401 : rateLimited ? 429 : upstreamCode === -404 ? 404 : 502,
                upstreamCode,
                authExpired,
                retryable: rateLimited,
            });
        }
        return payload?.data ?? payload;
    }

    async function requestWbiJson(baseUrl, params, options = {}) {
        const hostCookies = getHostCookies() || {};
        if (options.withSession !== false) {
            await ensureAnonymousSession(fetchImpl, userAgent, {
                csrf: typeof hostCookies.bili_jct === 'string' ? hostCookies.bili_jct : '',
            });
        }
        const { imgKey, subKey } = await getWbiKeys(fetchImpl, userAgent, hostCookies);
        const signed = signWbiParams(params, imgKey, subKey);
        return requestJson(`${baseUrl}?${signed}`, options);
    }

    async function searchByType(keyword, searchType, page = 1, pageSize = 20) {
        return requestWbiJson('https://api.bilibili.com/x/web-interface/wbi/search/type', {
            keyword,
            search_type: searchType,
            page,
            page_size: pageSize,
        });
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
        return requestWbiJson('https://api.bilibili.com/x/player/wbi/playurl', params);
    }

    async function getUserVideos(mid, page = 1, pageSize = 30) {
        return requestWbiJson('https://api.bilibili.com/x/space/wbi/arc/search', {
            mid,
            pn: page,
            ps: pageSize,
            order: 'pubdate',
            platform: 'web',
            web_location: '1550101',
            ...SPACE_DM_PARAMS,
        });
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

    async function getSeasonArchives(mid, seasonId, page = 1, pageSize = 30) {
        const query = new URLSearchParams({
            mid: String(mid),
            season_id: String(seasonId),
            page_num: String(page),
            page_size: String(pageSize),
            sort_reverse: 'false',
        });
        return requestJson(
            `https://api.bilibili.com/x/polymer/web-space/seasons_archives_list?${query.toString()}`,
        );
    }

    async function getCreatedFavFolders(upMid) {
        const query = new URLSearchParams({
            up_mid: String(upMid),
        });
        return requestJson(
            `https://api.bilibili.com/x/v3/fav/folder/created/list-all?${query.toString()}`,
        );
    }

    async function getCollectedFavFolders(upMid, page = 1, pageSize = 20) {
        const query = new URLSearchParams({
            up_mid: String(upMid),
            pn: String(page),
            ps: String(pageSize),
            platform: 'web',
        });
        return requestJson(
            `https://api.bilibili.com/x/v3/fav/folder/collected/list?${query.toString()}`,
        );
    }

    async function getPlayerSubtitles(bvid, cid) {
        const data = await requestWbiJson('https://api.bilibili.com/x/player/wbi/v2', { bvid, cid });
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

    async function generateQrCode() {
        return requestJson(
            'https://passport.bilibili.com/x/passport-login/web/qrcode/generate',
            { withSession: false },
        );
    }

    async function pollQrCode(qrcodeKey) {
        const response = await fetchImpl(
            `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(qrcodeKey)}`,
            {
                headers: {
                    'User-Agent': userAgent,
                    Referer: BILIBILI_REFERER,
                },
            },
        );
        if (!response.ok) {
            throw createApiError(`轮询扫码状态失败: HTTP ${response.status}`, {
                code: response.status >= 400 && response.status <= 599 ? response.status : 502,
                upstreamHttpStatus: response.status,
                retryable: response.status >= 500,
            });
        }
        const payload = await response.json();
        const data = payload?.data || {};
        const headerCookies = extractResponseSetCookies(response);
        const urlCookies = extractCookiesFromPollUrl(data.url);
        return {
            code: typeof data.code === 'number' ? data.code : payload?.code,
            message: data.message || payload?.message || '',
            url: data.url || '',
            setCookies: headerCookies.length > 0 ? headerCookies : urlCookies,
        };
    }

    async function getNavAccount() {
        return requestJson('https://api.bilibili.com/x/web-interface/nav', { withSession: true });
    }

    async function getMusicRanking() {
        return requestWbiJson('https://api.bilibili.com/x/web-interface/ranking/v2', {
            rid: 3,
            type: 'all',
        });
    }

    async function getPopularVideos(page = 1, pageSize = 20) {
        const query = new URLSearchParams({
            pn: String(page),
            ps: String(pageSize),
        });
        return requestJson(`https://api.bilibili.com/x/web-interface/popular?${query.toString()}`);
    }

    return {
        searchByType,
        getSearchSuggest,
        getVideoView,
        getPlayUrl,
        getUserVideos,
        getFavoriteResources,
        getSeasonArchives,
        getCreatedFavFolders,
        getCollectedFavFolders,
        getPlayerSubtitles,
        generateQrCode,
        pollQrCode,
        getNavAccount,
        getMusicRanking,
        getPopularVideos,
    };
}
