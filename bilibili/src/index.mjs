import { createBilibiliApi } from './api.mjs';
import {
    cleanText,
    extractBvid,
    mapFavMediaToTrack,
    mapSearchUserToArtist,
    mapSearchVideoToTrack,
    mapSpaceVideoToTrack,
    mapSubtitlesToLyrics,
    mapViewToTracks,
    normalizeCoverUrl,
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
    const api = options.api || createBilibiliApi({ fetchImpl: options.fetchImpl, userAgent });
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

        async capabilities() {
            return manifest.capabilities || {};
        },
    };

    return {
        async dispatchNative(operation, args = []) {
            const handler = operations[operation];
            if (!handler) {
                throw Object.assign(new Error(`不支持的操作: ${operation}`), { code: 501 });
            }
            return handler(...args);
        },
        async capabilities() {
            return operations.capabilities();
        },
        async dispose() {},
    };
}
