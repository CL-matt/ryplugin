import { createBilibiliApi } from './api.mjs';
import {
    cleanText,
    extractBvid,
    mapCollectedFavFolderToPlaylist,
    mapCreatedFavFolderToPlaylist,
    mapFavMediaToTrack,
    mapRankingVideoToTrack,
    mapSearchUserToArtist,
    mapSearchVideoToTrack,
    mapSeasonArchiveToTrack,
    mapSpaceVideoToTrack,
    mapSubtitlesToLyrics,
    mapViewToTracks,
    normalizeCoverUrl,
    parseSeasonPlaylistId,
    parseTrackId,
    qnToResolution,
    resolutionToQn,
    resolveBilibiliLink,
    selectDashAudioStream,
} from './mapper.mjs';
import { getSharedMediaProxy } from './proxy.mjs';
import { BILIBILI_REFERER, DEFAULT_USER_AGENT } from './wbi.mjs';

const PAGE_SIZE = 20;

function makePage(items, offset, total, rawCount = items.length) {
    const safeTotal = Number.isInteger(total) && total >= 0 ? total : offset + items.length;
    return {
        items,
        rawCount,
        total: safeTotal,
        more: offset + rawCount < safeTotal && rawCount > 0,
    };
}

export function create(host, options = {}) {
    const manifest = host?.manifest || {};
    const userAgent = manifest?.media?.userAgent || DEFAULT_USER_AGENT;
    const getHostCookies = () => (typeof host?.cookies === 'function' ? host.cookies() : {});
    const api =
        options.api ||
        createBilibiliApi({
            fetchImpl: options.fetchImpl,
            userAgent,
            getHostCookies,
        });
    const proxy = options.proxy || getSharedMediaProxy();

    async function resolveBvidAndCid(ref) {
        const rawId = typeof ref === 'string' ? ref : ref?.id;
        const parsed = parseTrackId(rawId);
        const bvid = parsed.bvid || extractBvid(ref?.extensions?.bvid || ref?.mvID || rawId || '');
        if (!bvid) {
            throw Object.assign(new Error('无效的 B 站视频标识'), { code: 400 });
        }
        let cid = parsed.cid || Number(ref?.extensions?.cid) || 0;
        let viewData = null;
        if (!cid) {
            viewData = await api.getVideoView(bvid);
            cid = Number(viewData?.cid || viewData?.pages?.[0]?.cid || 0);
        }
        if (!cid) {
            throw Object.assign(new Error('无法获取视频分 P 的 CID'), { code: 404 });
        }
        return { bvid, cid, viewData };
    }

    const operations = {
        async search(text, kind = 'song', offset = 0) {
            const query = String(text || '').trim();
            if (!query) {
                return makePage([], 0, 0, 0);
            }
            const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
            const directBvid = extractBvid(query);
            if (directBvid && (kind === 'song' || kind === 'album')) {
                const viewData = await api.getVideoView(directBvid);
                const tracks = mapViewToTracks(viewData);
                return makePage(tracks, 0, tracks.length, tracks.length);
            }

            const pageNum = Math.floor(safeOffset / PAGE_SIZE) + 1;
            if (kind === 'artist') {
                const data = await api.searchByType(query, 'bili_user', pageNum, PAGE_SIZE);
                const rawList = Array.isArray(data?.result) ? data.result : [];
                const items = rawList.filter((item) => item?.mid).map(mapSearchUserToArtist);
                const total = Number.isInteger(data?.numResults) ? data.numResults : items.length;
                return makePage(items, safeOffset, total, rawList.length);
            }

            const data = await api.searchByType(query, 'video', pageNum, PAGE_SIZE);
            const rawList = Array.isArray(data?.result) ? data.result : [];
            const items = rawList.filter((item) => item?.bvid).map(mapSearchVideoToTrack);
            const total = Number.isInteger(data?.numResults) ? data.numResults : items.length;
            return makePage(items, safeOffset, total, rawList.length);
        },

        async suggest(text) {
            const query = String(text || '').trim();
            if (!query) {
                return [];
            }
            return api.getSearchSuggest(query);
        },

        async resolveLink(text) {
            return resolveBilibiliLink(text);
        },

        async songs(ids) {
            if (!Array.isArray(ids) || ids.length === 0) {
                return [];
            }
            const results = [];
            for (const id of ids) {
                const { bvid, cid } = parseTrackId(id);
                if (!bvid) {
                    continue;
                }
                const viewData = await api.getVideoView(bvid);
                const tracks = mapViewToTracks(viewData);
                const matched = cid
                    ? tracks.find((track) => track.extensions?.cid === cid) || tracks[0]
                    : tracks[0];
                if (matched) {
                    results.push(matched);
                }
            }
            return results;
        },

        async detail(ref) {
            const kind = ref?.kind || 'song';
            const id = String(ref?.id || '').trim();
            if (kind === 'artist') {
                if (!id) {
                    throw Object.assign(new Error('缺少 UP 主标识'), { code: 400 });
                }
                const data = await api.getUserVideos(id, 1, 30);
                const list = Array.isArray(data?.list?.vlist) ? data.list.vlist : [];
                const tracks = list.filter((item) => item?.bvid).map(mapSpaceVideoToTrack);
                const firstAuthor = tracks[0]?.artist || `UP ${id}`;
                const artistEntity = {
                    provider: 'bilibili',
                    kind: 'artist',
                    id,
                    key: `bilibili:artist:${id}`,
                    title: firstAuthor,
                    artist: firstAuthor,
                    artists: [{ id, name: firstAuthor }],
                    creatorID: id,
                    cover: tracks[0]?.cover || '',
                    trackCount: Number.isInteger(data?.page?.count) ? data.page.count : tracks.length,
                };
                return [artistEntity, tracks, tracks.map((track) => track.id)];
            }

            if (kind === 'playlist') {
                const season = parseSeasonPlaylistId(id);
                if (season) {
                    const data = await api.getSeasonArchives(season.mid, season.seasonId, 1, 30);
                    const meta = data?.meta || {};
                    const archives = Array.isArray(data?.archives) ? data.archives : [];
                    const tracks = archives
                        .filter((item) => item?.bvid)
                        .map((item) => mapSeasonArchiveToTrack(item, season.mid));
                    const playlistEntity = {
                        provider: 'bilibili',
                        kind: 'playlist',
                        id,
                        key: `bilibili:playlist:${id}`,
                        title: cleanText(meta?.name) || `合集 ${season.seasonId}`,
                        artist: 'B 站合集',
                        artists: [{ id: season.mid, name: 'B 站合集' }],
                        creatorID: season.mid,
                        cover: normalizeCoverUrl(meta?.cover),
                        description: cleanText(meta?.description).slice(0, 20000),
                        trackCount: Number.isInteger(meta?.total) ? meta.total : tracks.length,
                    };
                    return [playlistEntity, tracks, tracks.map((track) => track.id)];
                }

                const data = await api.getFavoriteResources(id, 1, PAGE_SIZE);
                const info = data?.info || {};
                const medias = Array.isArray(data?.medias) ? data.medias : [];
                const tracks = medias
                    .filter((item) => item?.bvid || item?.bv_id)
                    .map(mapFavMediaToTrack);
                const ownerName = cleanText(info?.upper?.name) || 'B 站用户';
                const ownerMid =
                    info?.upper?.mid !== undefined && info?.upper?.mid !== null
                        ? String(info.upper.mid)
                        : '';
                const playlistEntity = {
                    provider: 'bilibili',
                    kind: 'playlist',
                    id,
                    key: `bilibili:playlist:${id}`,
                    title: cleanText(info?.title) || `收藏夹 ${id}`,
                    artist: ownerName,
                    artists: [{ id: ownerMid, name: ownerName }],
                    creatorID: ownerMid,
                    cover: normalizeCoverUrl(info?.cover),
                    description: cleanText(info?.intro).slice(0, 20000),
                    trackCount: Number.isInteger(info?.media_count) ? info.media_count : tracks.length,
                };
                return [playlistEntity, tracks, tracks.map((track) => track.id)];
            }

            const { bvid } = parseTrackId(id);
            const targetBvid = bvid || extractBvid(id);
            if (!targetBvid) {
                throw Object.assign(new Error('无法解析 B 站详情标识'), { code: 400 });
            }
            const viewData = await api.getVideoView(targetBvid);
            const tracks = mapViewToTracks(viewData);
            if (tracks.length === 0) {
                throw Object.assign(new Error('未找到该 B 站视频'), { code: 404 });
            }
            const entity =
                kind === 'album'
                    ? {
                          ...tracks[0],
                          kind: 'album',
                          id: targetBvid,
                          key: `bilibili:album:${targetBvid}`,
                          title: cleanText(viewData?.title) || targetBvid,
                          trackCount: tracks.length,
                      }
                    : tracks[0];
            return [entity, tracks, tracks.map((track) => track.id)];
        },

        async trackPage(ref, offset = 0) {
            const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
            const kind = ref?.kind || 'artist';
            const id = String(ref?.id || '').trim();
            if (kind === 'playlist') {
                const season = parseSeasonPlaylistId(id);
                if (season) {
                    const pageSize = 30;
                    const pageNum = Math.floor(safeOffset / pageSize) + 1;
                    const data = await api.getSeasonArchives(season.mid, season.seasonId, pageNum, pageSize);
                    const archives = Array.isArray(data?.archives) ? data.archives : [];
                    const tracks = archives
                        .filter((item) => item?.bvid)
                        .map((item) => mapSeasonArchiveToTrack(item, season.mid));
                    const total = Number.isInteger(data?.meta?.total)
                        ? data.meta.total
                        : safeOffset + tracks.length;
                    return makePage(tracks, safeOffset, total, archives.length);
                }

                const pageNum = Math.floor(safeOffset / PAGE_SIZE) + 1;
                const data = await api.getFavoriteResources(id, pageNum, PAGE_SIZE);
                const medias = Array.isArray(data?.medias) ? data.medias : [];
                const tracks = medias
                    .filter((item) => item?.bvid || item?.bv_id)
                    .map(mapFavMediaToTrack);
                const total = Number.isInteger(data?.info?.media_count)
                    ? data.info.media_count
                    : safeOffset + tracks.length;
                return makePage(tracks, safeOffset, total, medias.length);
            }
            if (kind === 'artist') {
                const pageSize = 30;
                const pageNum = Math.floor(safeOffset / pageSize) + 1;
                const data = await api.getUserVideos(id, pageNum, pageSize);
                const list = Array.isArray(data?.list?.vlist) ? data.list.vlist : [];
                const tracks = list.filter((item) => item?.bvid).map(mapSpaceVideoToTrack);
                const total = Number.isInteger(data?.page?.count)
                    ? data.page.count
                    : safeOffset + tracks.length;
                return makePage(tracks, safeOffset, total, list.length);
            }
            const { bvid } = parseTrackId(id);
            if (!bvid) {
                return makePage([], safeOffset, 0, 0);
            }
            const viewData = await api.getVideoView(bvid);
            const tracks = mapViewToTracks(viewData);
            const slice = tracks.slice(safeOffset);
            return makePage(slice, safeOffset, tracks.length, slice.length);
        },

        async playback(ref, qualityId = 'hq') {
            const { bvid, cid } = await resolveBvidAndCid(ref);
            const playData = await api.getPlayUrl(bvid, cid, { qn: 80, fnval: 4048 });
            const selected = selectDashAudioStream(playData, qualityId);
            if (!selected) {
                throw Object.assign(new Error('未找到可用的 B 站 DASH 音频流'), { code: 404 });
            }
            const proxyUrl = await proxy.registerUrl(selected.upstreamUrl, {
                referer: BILIBILI_REFERER,
                userAgent,
                backupUrls: selected.backupUrls,
                ext: selected.format === 'flac' ? 'flac' : 'm4a',
                contentType: selected.format === 'flac' ? 'audio/flac' : 'audio/mp4',
            });
            return {
                url: proxyUrl,
                tier: selected.tier,
                qualityId: selected.qualityId,
                providerTier: selected.providerTier,
                format: selected.format,
                ...(selected.bitrate !== undefined ? { bitrate: selected.bitrate } : {}),
            };
        },

        async preview(ref, qualityId = 'standard') {
            return operations.playback(ref, qualityId);
        },

        async mv(track) {
            const videoId = track?.videoID || track?.mvID || track?.id;
            const { bvid, cid, viewData } = await resolveBvidAndCid({
                id: videoId,
                extensions: track?.extensions,
            });
            const requestedRes = Number.isInteger(track?.videoResolution) ? track.videoResolution : 720;
            const qn = resolutionToQn(requestedRes);
            const playData = await api.getPlayUrl(bvid, cid, {
                qn,
                fnval: 1,
                platform: 'html5',
            });
            const durl = Array.isArray(playData?.durl) ? playData.durl[0] : null;
            const upstreamUrl = durl?.url || '';
            if (!upstreamUrl) {
                return null;
            }
            const proxyUrl = await proxy.registerUrl(upstreamUrl, {
                referer: BILIBILI_REFERER,
                userAgent,
                backupUrls: Array.isArray(durl?.backup_url) ? durl.backup_url : [],
                ext: 'mp4',
                contentType: 'video/mp4',
            });
            const acceptQuality = Array.isArray(playData?.accept_quality) ? playData.accept_quality : [];
            const availableResolutions = [
                ...new Set(acceptQuality.map(qnToResolution).filter((value) => value > 0)),
            ].sort((a, b) => b - a);
            const actualResolution = qnToResolution(playData?.quality || qn);
            return {
                id: bvid,
                title: cleanText(viewData?.title) || track?.title || bvid,
                url: proxyUrl,
                resolution: actualResolution,
                availableResolutions: availableResolutions.length > 0 ? availableResolutions : [actualResolution],
            };
        },

        async mvVersions(track) {
            const rawId = track?.mvID || track?.id;
            const { bvid } = parseTrackId(rawId);
            const targetBvid = bvid || extractBvid(rawId || '');
            if (!targetBvid) {
                return { versions: [] };
            }
            return {
                versions: [
                    {
                        id: targetBvid,
                        title: track?.title || targetBvid,
                        associated: true,
                    },
                ],
            };
        },

        async lyrics(ref) {
            const { bvid, cid } = await resolveBvidAndCid(ref);
            const subtitle = await api.getPlayerSubtitles(bvid, cid);
            if (!subtitle) {
                return null;
            }
            return mapSubtitlesToLyrics(subtitle.body, subtitle.language);
        },

        async account() {
            const data = await api.getNavAccount();
            if (!data?.isLogin || !data?.mid) {
                throw Object.assign(new Error('未登录或登录已失效'), {
                    code: 401,
                    authExpired: true,
                });
            }
            return {
                uid: String(data.mid),
                nickname: cleanText(data.uname) || String(data.mid),
            };
        },

        async loginBegin() {
            const data = await api.generateQrCode();
            if (!data?.qrcode_key || !data?.url) {
                throw Object.assign(new Error('B 站登录二维码生成失败'), { code: 502 });
            }
            return {
                token: String(data.qrcode_key),
                qrText: String(data.url),
                pollIntervalMs: 2000,
            };
        },

        async loginPoll(token) {
            const result = await api.pollQrCode(String(token || ''));
            if (result.code === 86101) {
                return { code: 801, status: 'waiting' };
            }
            if (result.code === 86090) {
                return { code: 802, status: 'scanned' };
            }
            if (result.code === 86038) {
                return { code: 800, status: 'expired', message: '二维码已过期' };
            }
            if (result.code === 0) {
                if (result.setCookies.length > 0 && typeof host?.acceptCookies === 'function') {
                    host.acceptCookies(JSON.stringify(result.setCookies));
                }
                return { code: 200, status: 'confirmed' };
            }
            return {
                code: 800,
                status: 'expired',
                message: result.message || '扫码登录失败',
            };
        },

        async loginCancel() {
            return {};
        },

        async logout() {
            return {};
        },

        async userPlaylists(uid) {
            const cookies = getHostCookies();
            const targetUid = String(uid || cookies?.DedeUserID || '').trim();
            if (!targetUid) {
                throw Object.assign(new Error('请先登录 B 站账号查看收藏夹'), {
                    code: 401,
                    authExpired: true,
                });
            }

            const [createdData, collectedData] = await Promise.all([
                api.getCreatedFavFolders(targetUid),
                api.getCollectedFavFolders(targetUid, 1, PAGE_SIZE).catch(() => ({ list: [] })),
            ]);

            const createdList = Array.isArray(createdData?.list) ? createdData.list : [];
            const collectedList = Array.isArray(collectedData?.list) ? collectedData.list : [];

            const items = [
                ...createdList
                    .filter((folder) => folder?.id)
                    .map((folder) => mapCreatedFavFolderToPlaylist(folder, targetUid)),
                ...collectedList
                    .filter((folder) => folder?.id)
                    .map(mapCollectedFavFolderToPlaylist),
            ];
            return makePage(items, 0, items.length, items.length);
        },

        async likedSongs(offset = 0) {
            const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
            const cookies = getHostCookies();
            const targetUid = String(cookies?.DedeUserID || '').trim();
            if (!targetUid) {
                throw Object.assign(new Error('请先登录 B 站账号查看默认收藏夹'), {
                    code: 401,
                    authExpired: true,
                });
            }
            const createdData = await api.getCreatedFavFolders(targetUid);
            const folders = Array.isArray(createdData?.list) ? createdData.list : [];
            const defaultFolder =
                folders.find((folder) => (Number(folder?.attr || 0) & 2) === 0) || folders[0];
            if (!defaultFolder?.id) {
                return makePage([], safeOffset, 0, 0);
            }
            const pageNum = Math.floor(safeOffset / PAGE_SIZE) + 1;
            const data = await api.getFavoriteResources(defaultFolder.id, pageNum, PAGE_SIZE);
            const medias = Array.isArray(data?.medias) ? data.medias : [];
            const tracks = medias
                .filter((item) => item?.bvid || item?.bv_id)
                .map(mapFavMediaToTrack);
            const total = Number.isInteger(data?.info?.media_count)
                ? data.info.media_count
                : safeOffset + tracks.length;
            return makePage(tracks, safeOffset, total, medias.length);
        },

        async discover(tab = 'music', offset = 0) {
            const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
            if (tab === 'popular') {
                const pageNum = Math.floor(safeOffset / PAGE_SIZE) + 1;
                const data = await api.getPopularVideos(pageNum, PAGE_SIZE);
                const list = Array.isArray(data?.list) ? data.list : [];
                const items = list.filter((item) => item?.bvid).map(mapRankingVideoToTrack);
                const hasMore = data?.no_more === false && list.length > 0;
                return {
                    items,
                    rawCount: list.length,
                    total: safeOffset + items.length + (hasMore ? PAGE_SIZE : 0),
                    more: hasMore,
                };
            }
            const data = await api.getMusicRanking();
            const list = Array.isArray(data?.list) ? data.list : [];
            const slice = list.slice(safeOffset, safeOffset + PAGE_SIZE);
            const items = slice.filter((item) => item?.bvid).map(mapRankingVideoToTrack);
            return makePage(items, safeOffset, list.length, slice.length);
        },

        async categories() {
            return [
                { id: 'music', name: '音乐榜' },
                { id: 'popular', name: '综合热门' },
            ];
        },

        async capabilities() {
            return manifest.capabilities || {};
        },
    };

    return {
        async dispatchNative(operation, args = []) {
            const declared = manifest?.operations;
            if (declared && !declared[operation]) {
                throw Object.assign(new Error(`不支持的操作: ${operation}`), {
                    code: 400,
                    errorKey: 'provider.unsupported',
                });
            }
            const handler = operations[operation];
            if (!handler) {
                throw Object.assign(new Error(`不支持的操作: ${operation}`), {
                    code: 400,
                    errorKey: 'provider.unsupported',
                });
            }
            return handler(...args);
        },
        async capabilities() {
            return operations.capabilities();
        },
        async dispose() {},
    };
}
