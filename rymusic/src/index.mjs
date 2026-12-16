import { create as createBilibili } from './bilibili/index.mjs';
import { extractBvid, resolveBilibiliLink } from './bilibili/mapper.mjs';
import { buildCompilationLyrics, createLyricsCache } from './chapter-lyrics.mjs';
import {
    fetchNeteasePlaylist,
    fetchNeteaseSong,
    fetchQqPlaylist,
    fetchQqSong,
    isExternalId,
    pickBestMatchedTrack,
    resolveExternalLink,
} from './external-links.mjs';
import { createLocalStore, getCachedTrack, rememberTracks } from './store.mjs';
import {
    beginYoutubeDeviceAuth,
    cancelYoutubeDeviceAuth,
    deriveYoutubeAccountUid,
    extractYoutubeVideoId,
    getYoutubeDescription,
    getYoutubeLyrics,
    getYoutubePlaylistDetail,
    getYoutubeTrack,
    pollYoutubeDeviceAuth,
    readYtOAuthFromHost,
    resolveYoutubeLink,
    resolveYoutubeMv,
    resolveYoutubePlayback,
    searchYoutube,
    signOutYoutube,
} from './youtube.mjs';

const PROVIDER = 'rymusic';
const PAGE_SIZE = 20;

function prefixBiliId(kind, id) {
    const raw = String(id || '').trim();
    if (!raw) {
        return raw;
    }
    if (kind === 'artist') {
        return raw.startsWith('bili_up_') ? raw : `bili_up_${raw}`;
    }
    if (kind === 'playlist') {
        if (raw.startsWith('bili_')) {
            return raw;
        }
        return raw.startsWith('season_') ? `bili_${raw}` : `bili_fav_${raw}`;
    }
    return raw.startsWith('bili_') ? raw : `bili_${raw}`;
}

function stripBiliId(kind, id) {
    const raw = String(id || '').trim();
    if (kind === 'artist' && raw.startsWith('bili_up_')) {
        return raw.slice(8);
    }
    if (kind === 'playlist') {
        if (raw.startsWith('bili_fav_')) {
            return raw.slice(9);
        }
        if (raw.startsWith('bili_season_')) {
            return raw.slice(5);
        }
    }
    if (raw.startsWith('bili_')) {
        return raw.slice(5);
    }
    return raw;
}

function adaptBiliEntity(entity) {
    if (!entity || typeof entity !== 'object') {
        return entity;
    }
    const kind = entity.kind || 'song';
    const id = prefixBiliId(kind, entity.id);
    const artists = Array.isArray(entity.artists)
        ? entity.artists.map((artist) => ({
              id: artist?.id ? prefixBiliId('artist', artist.id) : '',
              name: artist?.name || 'UP 主',
          }))
        : [];
    const adapted = {
        ...entity,
        provider: PROVIDER,
        id,
        key: `${PROVIDER}:${kind}:${id}`,
        artists,
        ...(entity.mvID ? { mvID: prefixBiliId('song', entity.mvID).slice(0, 40) } : {}),
        extensions: {
            ...(entity.extensions || {}),
            platform: 'bilibili',
        },
    };
    if (kind === 'playlist') {
        adapted.owned = false;
        adapted.special = true;
        if (adapted.creatorID) {
            adapted.creatorID = prefixBiliId('artist', adapted.creatorID);
        }
        delete adapted.dirId;
    }
    return adapted;
}

function adaptBiliTrackRef(ref) {
    if (!ref || typeof ref !== 'object') {
        return { id: stripBiliId('song', ref) };
    }
    return {
        ...ref,
        id: stripBiliId(ref.kind || 'song', ref.id),
        ...(ref.mvID ? { mvID: stripBiliId('song', ref.mvID) } : {}),
        ...(ref.videoID ? { videoID: stripBiliId('song', ref.videoID) } : {}),
    };
}

function interleave(listA, listB) {
    const result = [];
    const maxLen = Math.max(listA.length, listB.length);
    for (let i = 0; i < maxLen; i += 1) {
        if (i < listA.length) {
            result.push(listA[i]);
        }
        if (i < listB.length) {
            result.push(listB[i]);
        }
    }
    return result;
}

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
    const hostEnv = typeof host?.env === 'function' ? host.env() : {};
    const dataDir = options.dataDir || hostEnv?.RHINE_RYMUSIC_DATA_DIR || '';
    const store = options.store || createLocalStore(dataDir);
    const lyricsCache = options.lyricsCache || createLyricsCache(dataDir);
    const songLrcFetcher = options.songLrcFetcher;
    const bili = options.bili || createBilibili(host, options.biliOptions || {});
    const yt = options.yt || {
        beginYoutubeDeviceAuth,
        pollYoutubeDeviceAuth,
        cancelYoutubeDeviceAuth,
        signOutYoutube,
        readYtOAuthFromHost,
        deriveYoutubeAccountUid,
        searchYoutube,
        getYoutubeTrack,
        getYoutubePlaylistDetail,
        resolveYoutubePlayback,
        resolveYoutubeMv,
        getYoutubeDescription,
        getYoutubeLyrics,
    };

    const ext = options.external || {
        fetchNeteasePlaylist,
        fetchNeteaseSong,
        fetchQqPlaylist,
        fetchQqSong,
    };

    async function resolveSingleTrack(id) {
        const rawId = String(id || '').trim();
        if (rawId.startsWith('ncm_song_')) {
            const track = getCachedTrack(rawId) || (await ext.fetchNeteaseSong(rawId.slice(9)));
            if (track) {
                rememberTracks([track]);
            }
            return track;
        }
        if (rawId.startsWith('qq_song_')) {
            const track = getCachedTrack(rawId) || (await ext.fetchQqSong(rawId.slice(8)));
            if (track) {
                rememberTracks([track]);
            }
            return track;
        }
        if (rawId.startsWith('yt_')) {
            const track = await yt.getYoutubeTrack(rawId.slice(3), host);
            if (track) {
                rememberTracks([track]);
            }
            return track;
        }
        if (rawId.startsWith('bili_') || extractBvid(rawId)) {
            const tracks = await bili.dispatchNative('songs', [[stripBiliId('song', rawId)]]);
            const adapted = Array.isArray(tracks) ? tracks.map(adaptBiliEntity) : [];
            rememberTracks(adapted);
            return adapted[0] || null;
        }
        return null;
    }

    function normalizeBiliQuality(qualityId) {
        if (['standard', 'hq', 'lossless', 'dolby', 'hires', 'best', 'auto'].includes(qualityId)) {
            return qualityId;
        }
        return 'hq';
    }

    async function playTargetId(targetId, qualityId) {
        const raw = String(targetId || '').trim();
        if (raw.startsWith('yt_')) {
            return yt.resolveYoutubePlayback(raw.slice(3), qualityId, host);
        }
        return bili.dispatchNative('playback', [
            { id: stripBiliId('song', raw) },
            normalizeBiliQuality(qualityId),
            false,
        ]);
    }

    async function resolveExternalPlayback(ref, qualityId = 'hq') {
        const track = ref?.title ? ref : await resolveSingleTrack(ref?.id);
        if (!track?.title) {
            throw Object.assign(new Error('无法读取导入曲目的标题以匹配音源'), { code: 404 });
        }

        const ownerUid = currentOwnerUid();
        const savedPreferred = store.getPreferredSource(track.id, ownerUid);
        if (savedPreferred && qualityId !== 'yt-first') {
            try {
                return await playTargetId(savedPreferred.targetId, qualityId);
            } catch (preferredError) {
                if (preferredError?.name === 'AbortError') {
                    throw preferredError;
                }
            }
        }

        const baseQuery = `${track.title} ${track.artist || ''}`.trim();
        const isLiveMode = qualityId === 'bili-live';
        const isYtFirst = qualityId === 'yt-first';
        const biliQuery = isLiveMode ? `${baseQuery} live 现场` : baseQuery;
        const matchMode = isLiveMode ? 'live' : 'studio';
        const biliQuality = normalizeBiliQuality(qualityId);

        const tryBilibili = async () => {
            const biliPage = await bili.dispatchNative('search', [biliQuery, 'song', 0]);
            const matched = pickBestMatchedTrack(biliPage?.items || [], track, matchMode);
            if (!matched) {
                return null;
            }
            return bili.dispatchNative('playback', [matched, biliQuality, false]);
        };

        const tryYoutube = async () => {
            const ytTracks = await yt.searchYoutube(baseQuery, 'song', host);
            const matched = pickBestMatchedTrack(ytTracks, track, matchMode);
            if (!matched?.extensions?.videoId) {
                return null;
            }
            return yt.resolveYoutubePlayback(matched.extensions.videoId, qualityId, host);
        };

        const order = isYtFirst ? [tryYoutube, tryBilibili] : [tryBilibili, tryYoutube];
        let lastError = null;
        for (const attempt of order) {
            try {
                const stream = await attempt();
                if (stream) {
                    return stream;
                }
            } catch (error) {
                lastError = error;
            }
        }

        throw Object.assign(
            new Error(lastError?.message || `未在 B 站或 YouTube 找到匹配音源: ${track.title}`),
            { code: 404 },
        );
    }

    function readYoutubeAuth() {
        const reader = typeof yt.readYtOAuthFromHost === 'function' ? yt.readYtOAuthFromHost : readYtOAuthFromHost;
        return reader(host);
    }

    function currentOwnerUid() {
        const cookies = typeof host?.cookies === 'function' ? host.cookies() : {};
        const biliUid = String(cookies?.DedeUserID || '').trim();
        if (biliUid) {
            return biliUid;
        }
        const ytAuth = readYoutubeAuth();
        if (ytAuth) {
            const derive =
                typeof yt.deriveYoutubeAccountUid === 'function'
                    ? yt.deriveYoutubeAccountUid
                    : deriveYoutubeAccountUid;
            return derive(ytAuth) || 'yt-oauth';
        }
        return 'guest';
    }

    const operations = {
        async search(text, kind = 'song', offset = 0) {
            const query = String(text || '').trim();
            if (!query) {
                return makePage([], 0, 0, 0);
            }
            const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;

            const extResolved = resolveExternalLink(query);
            if (extResolved) {
                if (extResolved.kind === 'playlist') {
                    const detail = await operations.detail(extResolved);
                    return makePage([detail[0]], 0, 1, 1);
                }
                const track = await resolveSingleTrack(extResolved.id);
                const items = track ? [track] : [];
                return makePage(items, 0, items.length, items.length);
            }

            const ytVideoId = extractYoutubeVideoId(query);
            if (ytVideoId) {
                const track = await yt.getYoutubeTrack(ytVideoId, host);
                const items = track ? [track] : [];
                rememberTracks(items);
                return makePage(items, 0, items.length, items.length);
            }
            if (extractBvid(query)) {
                const biliPage = await bili.dispatchNative('search', [query, kind, 0]);
                const items = (biliPage?.items || []).map(adaptBiliEntity);
                rememberTracks(items);
                return makePage(items, 0, items.length, items.length);
            }

            const [biliSettled, ytSettled] = await Promise.allSettled([
                bili.dispatchNative('search', [query, kind, safeOffset]),
                safeOffset === 0 ? yt.searchYoutube(query, kind, host) : Promise.resolve([]),
            ]);

            const biliPage = biliSettled.status === 'fulfilled' ? biliSettled.value : null;
            const biliItems = biliPage ? (biliPage.items || []).map(adaptBiliEntity) : [];
            const biliRawCount =
                Number.isInteger(biliPage?.rawCount) && biliPage.rawCount >= 0
                    ? biliPage.rawCount
                    : biliItems.length;
            const biliMore = Boolean(biliPage?.more) && biliRawCount > 0;
            const ytItems = ytSettled.status === 'fulfilled' ? ytSettled.value || [] : [];
            const combined = interleave(biliItems, ytItems);
            rememberTracks(combined);

            if (combined.length === 0 && biliSettled.status === 'rejected' && ytSettled.status === 'rejected') {
                throw biliSettled.reason;
            }
            const biliTotal =
                biliPage && Number.isInteger(biliPage.total) && biliPage.total >= 0
                    ? biliPage.total
                    : safeOffset + biliItems.length;
            // rawCount 按 B 站上游实际消费条目推进，避免首页混入 YouTube 条目后导致下一页跳过 B 站第 2 页。
            const rawCount = biliRawCount > 0 ? biliRawCount : ytItems.length;
            const total = Math.max(biliTotal + ytItems.length, safeOffset + combined.length);
            return {
                items: combined,
                rawCount,
                total,
                more: biliMore,
            };
        },

        async suggest(text) {
            return bili.dispatchNative('suggest', [text]);
        },

        async resolveLink(text) {
            const extResolved = resolveExternalLink(text);
            if (extResolved) {
                return extResolved;
            }
            const ytResolved = resolveYoutubeLink(text);
            if (ytResolved) {
                return ytResolved;
            }
            const biliResolved = resolveBilibiliLink(text);
            if (biliResolved) {
                return {
                    provider: PROVIDER,
                    kind: biliResolved.kind,
                    id: prefixBiliId(biliResolved.kind, biliResolved.id),
                };
            }
            return null;
        },

        async songs(ids) {
            if (!Array.isArray(ids) || ids.length === 0) {
                return [];
            }
            const results = [];
            for (const id of ids) {
                const track = await resolveSingleTrack(id).catch(() => null);
                if (track) {
                    results.push(track);
                }
            }
            return results;
        },

        async detail(ref) {
            const kind = ref?.kind || 'song';
            const id = String(ref?.id || '').trim();
            if (kind === 'playlist' && id.startsWith('ncm_pl_')) {
                const detail = await ext.fetchNeteasePlaylist(id.slice(7));
                rememberTracks(detail[1]);
                return detail;
            }
            if (kind === 'playlist' && id.startsWith('qq_pl_')) {
                const detail = await ext.fetchQqPlaylist(id.slice(6));
                rememberTracks(detail[1]);
                return detail;
            }
            if (id.startsWith('ncm_song_') || id.startsWith('qq_song_')) {
                const track = await resolveSingleTrack(id);
                if (!track) {
                    throw Object.assign(new Error('未找到外部单曲'), { code: 404 });
                }
                const query = `${track.title} ${track.artist || ''}`.trim();
                const [biliSettled, ytSettled] = await Promise.allSettled([
                    bili.dispatchNative('search', [query, 'song', 0]),
                    yt.searchYoutube(query, 'song', host),
                ]);
                const biliCandidates =
                    biliSettled.status === 'fulfilled'
                        ? (biliSettled.value?.items || []).slice(0, 8).map(adaptBiliEntity)
                        : [];
                const ytCandidates =
                    ytSettled.status === 'fulfilled' ? (ytSettled.value || []).slice(0, 3) : [];

                const savedPreferred = store.getPreferredSource(track.id, currentOwnerUid());
                const tagged = [...biliCandidates, ...ytCandidates].map((candidate) => ({
                    ...candidate,
                    extensions: {
                        ...(candidate.extensions || {}),
                        preferredFor: track.id,
                    },
                }));
                if (savedPreferred) {
                    tagged.sort((a, b) =>
                        a.id === savedPreferred.targetId ? -1 : b.id === savedPreferred.targetId ? 1 : 0,
                    );
                }
                const list = tagged.length > 0 ? tagged : [track];
                rememberTracks(list);
                return [track, list, list.map((item) => item.id)];
            }
            if (kind === 'playlist' && id.startsWith('local_pl_')) {
                const detail = store.getPlaylistDetail(id, currentOwnerUid());
                if (!detail) {
                    throw Object.assign(new Error('歌单不存在'), { code: 404 });
                }
                rememberTracks(detail[1]);
                return detail;
            }
            if (kind === 'playlist' && id.startsWith('yt_pl_')) {
                const detail = await yt.getYoutubePlaylistDetail(id.slice(6), host);
                rememberTracks(detail[1]);
                return detail;
            }
            if (id.startsWith('yt_')) {
                const track = await yt.getYoutubeTrack(id.slice(3), host);
                if (!track) {
                    throw Object.assign(new Error('未找到 YouTube 视频'), { code: 404 });
                }
                rememberTracks([track]);
                return [track, [track], [track.id]];
            }
            const biliDetail = await bili.dispatchNative('detail', [
                { ...ref, id: stripBiliId(kind, id) },
            ]);
            const entity = adaptBiliEntity(biliDetail[0]);
            const tracks = (biliDetail[1] || []).map(adaptBiliEntity);
            rememberTracks(tracks);
            return [entity, tracks, tracks.map((track) => track.id)];
        },

        async trackPage(ref, offset = 0) {
            const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
            const kind = ref?.kind || 'artist';
            const id = String(ref?.id || '').trim();
            if (kind === 'playlist' && id.startsWith('ncm_pl_')) {
                const detail = await ext.fetchNeteasePlaylist(id.slice(7));
                const all = Array.isArray(detail?.[1]) ? detail[1] : [];
                rememberTracks(all);
                const slice = all.slice(safeOffset, safeOffset + PAGE_SIZE);
                return makePage(slice, safeOffset, all.length, slice.length);
            }
            if (kind === 'playlist' && id.startsWith('qq_pl_')) {
                const detail = await ext.fetchQqPlaylist(id.slice(6));
                const all = Array.isArray(detail?.[1]) ? detail[1] : [];
                rememberTracks(all);
                const slice = all.slice(safeOffset, safeOffset + PAGE_SIZE);
                return makePage(slice, safeOffset, all.length, slice.length);
            }
            if (kind === 'playlist' && id.startsWith('yt_pl_')) {
                const detail = await yt.getYoutubePlaylistDetail(id.slice(6), host);
                const all = Array.isArray(detail?.[1]) ? detail[1] : [];
                rememberTracks(all);
                const slice = all.slice(safeOffset, safeOffset + PAGE_SIZE);
                return makePage(slice, safeOffset, all.length, slice.length);
            }
            if (id.startsWith('ncm_song_') || id.startsWith('qq_song_')) {
                const track = await resolveSingleTrack(id);
                if (!track) {
                    throw Object.assign(new Error('未找到外部单曲'), { code: 404 });
                }
                const query = `${track.title} ${track.artist || ''}`.trim();
                const [biliSettled, ytSettled] = await Promise.allSettled([
                    bili.dispatchNative('search', [query, 'song', 0]),
                    yt.searchYoutube(query, 'song', host),
                ]);
                const biliCandidates =
                    biliSettled.status === 'fulfilled'
                        ? (biliSettled.value?.items || []).slice(0, 8).map(adaptBiliEntity)
                        : [];
                const ytCandidates =
                    ytSettled.status === 'fulfilled' ? (ytSettled.value || []).slice(0, 3) : [];

                const savedPreferred = store.getPreferredSource(track.id, currentOwnerUid());
                const tagged = [...biliCandidates, ...ytCandidates].map((candidate) => ({
                    ...candidate,
                    extensions: {
                        ...(candidate.extensions || {}),
                        preferredFor: track.id,
                    },
                }));
                if (savedPreferred) {
                    tagged.sort((a, b) =>
                        a.id === savedPreferred.targetId ? -1 : b.id === savedPreferred.targetId ? 1 : 0,
                    );
                }
                const list = tagged.length > 0 ? tagged : [track];
                rememberTracks(list);
                const slice = list.slice(safeOffset, safeOffset + PAGE_SIZE);
                return makePage(slice, safeOffset, list.length, slice.length);
            }
            if (kind === 'playlist' && id.startsWith('local_pl_')) {
                const detail = store.getPlaylistDetail(id, currentOwnerUid());
                const all = detail ? detail[1] : [];
                const slice = all.slice(safeOffset, safeOffset + PAGE_SIZE);
                return makePage(slice, safeOffset, all.length, slice.length);
            }
            if (id.startsWith('yt_') || isExternalId(id)) {
                return makePage([], safeOffset, 0, 0);
            }
            const page = await bili.dispatchNative('trackPage', [
                { ...ref, id: stripBiliId(kind, id) },
                safeOffset,
            ]);
            const items = (page?.items || []).map(adaptBiliEntity);
            rememberTracks(items);
            return {
                ...page,
                items,
            };
        },

        async playback(ref, qualityId = 'hq', alternative = false) {
            const id = String(ref?.id || '').trim();
            if (ref?.extensions?.preferredFor && id) {
                store.setPreferredSource(ref.extensions.preferredFor, id, ref.title || '', currentOwnerUid());
            }
            if (
                id.startsWith('ncm_song_') ||
                id.startsWith('qq_song_') ||
                ref?.extensions?.platform === 'external'
            ) {
                return resolveExternalPlayback(ref, qualityId);
            }
            const isYoutube = id.startsWith('yt_') || ref?.extensions?.platform === 'youtube';
            try {
                if (qualityId === 'yt-first' && !isYoutube && ref?.title) {
                    const ytTracks = await yt
                        .searchYoutube(`${ref.title} ${ref.artist || ''}`.trim(), 'song', host)
                        .catch(() => []);
                    const matched = pickBestMatchedTrack(ytTracks, ref, 'studio');
                    if (matched?.extensions?.videoId) {
                        return await yt.resolveYoutubePlayback(matched.extensions.videoId, qualityId, host);
                    }
                }
                if (isYoutube) {
                    const videoId = id.startsWith('yt_') ? id.slice(3) : ref?.extensions?.videoId;
                    return await yt.resolveYoutubePlayback(videoId, qualityId, host);
                }
                return await bili.dispatchNative('playback', [
                    adaptBiliTrackRef(ref),
                    normalizeBiliQuality(qualityId),
                    alternative,
                ]);
            } catch (primaryError) {
                if (!alternative || !ref?.title) {
                    throw primaryError;
                }
                const query = `${ref.title} ${ref.artist || ''}`.trim();
                if (isYoutube) {
                    const biliPage = await bili.dispatchNative('search', [query, 'song', 0]);
                    const candidate = pickBestMatchedTrack(biliPage?.items || [], ref, 'studio');
                    if (candidate) {
                        return bili.dispatchNative('playback', [
                            candidate,
                            normalizeBiliQuality(qualityId),
                            false,
                        ]);
                    }
                } else {
                    const ytTracks = await yt.searchYoutube(query, 'song', host).catch(() => []);
                    const candidate = pickBestMatchedTrack(ytTracks, ref, 'studio');
                    if (candidate?.extensions?.videoId) {
                        return yt.resolveYoutubePlayback(candidate.extensions.videoId, qualityId, host);
                    }
                }
                throw primaryError;
            }
        },

        async preview(ref, qualityId = 'standard', alternative = false) {
            return operations.playback(ref, qualityId, alternative);
        },

        async mv(track) {
            const id = String(track?.videoID || track?.mvID || track?.id || '').trim();
            if (id.startsWith('yt_') || track?.extensions?.platform === 'youtube') {
                const videoId = id.startsWith('yt_') ? id.slice(3) : track?.extensions?.videoId;
                return yt.resolveYoutubeMv(videoId, track?.videoResolution || 720, host);
            }
            const result = await bili.dispatchNative('mv', [adaptBiliTrackRef(track)]);
            return result ? { ...result, id: prefixBiliId('song', result.id) } : null;
        },

        async mvVersions(track) {
            const id = String(track?.mvID || track?.id || '').trim();
            if (id.startsWith('yt_') || track?.extensions?.platform === 'youtube') {
                return {
                    versions: [
                        {
                            id: id.startsWith('yt_') ? id : `yt_${track?.extensions?.videoId}`,
                            title: track?.title || id,
                            associated: true,
                        },
                    ],
                };
            }
            const result = await bili.dispatchNative('mvVersions', [adaptBiliTrackRef(track)]);
            return {
                ...result,
                versions: (result?.versions || []).map((item) => ({
                    ...item,
                    id: prefixBiliId('song', item.id),
                })),
            };
        },

        async lyrics(ref) {
            const id = String(ref?.id || '').trim();
            if (
                id.startsWith('ncm_song_') ||
                id.startsWith('qq_song_') ||
                ref?.extensions?.platform === 'external'
            ) {
                return null;
            }
            const cachedDoc = lyricsCache.get(id);
            if (cachedDoc) {
                return cachedDoc;
            }

            const lrcOptions = songLrcFetcher ? { songLrcFetcher, source: PROVIDER } : { source: PROVIDER };
            if (id.startsWith('yt_') || ref?.extensions?.platform === 'youtube') {
                const videoId = id.startsWith('yt_') ? id.slice(3) : ref?.extensions?.videoId;
                let description = String(ref?.description || '');
                let durationMs = Number(ref?.duration) || 0;
                if (!description && typeof yt.getYoutubeDescription === 'function') {
                    const meta = await yt.getYoutubeDescription(videoId, host);
                    description = meta?.description || '';
                    durationMs = durationMs || meta?.durationMs || 0;
                }
                const compiled = await buildCompilationLyrics(description, durationMs, lrcOptions);
                if (compiled) {
                    lyricsCache.set(id, compiled);
                    return compiled;
                }
                const transcriptDoc = await yt.getYoutubeLyrics(videoId, host);
                if (transcriptDoc) {
                    lyricsCache.set(id, transcriptDoc);
                }
                return transcriptDoc;
            }

            let description = String(ref?.description || '');
            let durationMs = Number(ref?.duration) || 0;
            if (!description && id) {
                try {
                    const detail = await bili.dispatchNative('detail', [
                        { kind: 'song', id: stripBiliId('song', id) },
                    ]);
                    description = String(detail?.[0]?.description || '');
                    durationMs = durationMs || Number(detail?.[0]?.duration) || 0;
                } catch (detailError) {
                    if (detailError?.name === 'AbortError') {
                        throw detailError;
                    }
                }
            }
            const compiled = await buildCompilationLyrics(description, durationMs, lrcOptions);
            if (compiled) {
                lyricsCache.set(id, compiled);
                return compiled;
            }
            const doc = await bili.dispatchNative('lyrics', [adaptBiliTrackRef(ref)]);
            const normalized = doc ? { ...doc, source: PROVIDER } : null;
            if (normalized) {
                lyricsCache.set(id, normalized);
            }
            return normalized;
        },

        async account() {
            const ytAuth = readYoutubeAuth();
            const hasYtAuth = Boolean(ytAuth);
            const cookies = typeof host?.cookies === 'function' ? host.cookies() : {};
            const hasBiliCookie = Boolean(cookies?.SESSDATA);
            if (hasBiliCookie) {
                try {
                    const biliAcc = await bili.dispatchNative('account', []);
                    return {
                        uid: String(biliAcc.uid).slice(0, 200),
                        nickname: (hasYtAuth ? `${biliAcc.nickname} · YT` : biliAcc.nickname).slice(0, 200),
                    };
                } catch (error) {
                    if (hasYtAuth) {
                        const derive =
                            typeof yt.deriveYoutubeAccountUid === 'function'
                                ? yt.deriveYoutubeAccountUid
                                : deriveYoutubeAccountUid;
                        return { uid: derive(ytAuth) || 'yt-oauth', nickname: 'YouTube 已授权' };
                    }
                    throw error;
                }
            }
            if (hasYtAuth) {
                const derive =
                    typeof yt.deriveYoutubeAccountUid === 'function'
                        ? yt.deriveYoutubeAccountUid
                        : deriveYoutubeAccountUid;
                return { uid: derive(ytAuth) || 'yt-oauth', nickname: 'YouTube 已授权' };
            }
            throw Object.assign(new Error('未登录或登录已失效'), {
                code: 401,
                authExpired: true,
            });
        },

        async loginBegin(method = 'qr') {
            if (method === 'yt-device') {
                return yt.beginYoutubeDeviceAuth(host);
            }
            if (!method || method === 'qr') {
                return bili.dispatchNative('loginBegin', [method]);
            }
            throw Object.assign(new Error(`不支持的登录方式: ${method}`), {
                code: 400,
                errorKey: 'login.unsupported-method',
            });
        },

        async loginPoll(token) {
            if (String(token || '').startsWith('yt_dev_')) {
                return yt.pollYoutubeDeviceAuth(token, host);
            }
            return bili.dispatchNative('loginPoll', [token]);
        },

        async loginCancel(token) {
            if (String(token || '').startsWith('yt_dev_')) {
                yt.cancelYoutubeDeviceAuth(token);
                return {};
            }
            return bili.dispatchNative('loginCancel', [token]);
        },

        async logout() {
            yt.signOutYoutube?.(host);
            return bili.dispatchNative('logout', []);
        },

        async userPlaylists(uid) {
            const ownerUid = currentOwnerUid();
            const requestedUid = String(uid || '').trim();
            const localPlaylists =
                !requestedUid || requestedUid === ownerUid ? store.getPlaylists(ownerUid) : [];
            const cookies = typeof host?.cookies === 'function' ? host.cookies() : {};
            const biliUid = String(cookies?.DedeUserID || (/^\d+$/.test(requestedUid) ? requestedUid : '')).trim();
            let biliPlaylists = [];
            if (biliUid) {
                try {
                    const page = await bili.dispatchNative('userPlaylists', [biliUid]);
                    biliPlaylists = (page?.items || []).map(adaptBiliEntity);
                } catch (biliPlaylistError) {
                    if (biliPlaylistError?.name === 'AbortError') {
                        throw biliPlaylistError;
                    }
                }
            }
            const items = [...localPlaylists, ...biliPlaylists];
            return makePage(items, 0, items.length, items.length);
        },

        async likedIDs() {
            return store.getLikedIds(currentOwnerUid());
        },

        async likedState(ids) {
            return store.getLikedState(ids, currentOwnerUid());
        },

        async likedSongs(offset = 0) {
            const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
            const all = store.getLikedTracks(currentOwnerUid());
            const slice = all.slice(safeOffset, safeOffset + PAGE_SIZE);
            return makePage(slice, safeOffset, all.length, slice.length);
        },

        async discover(tab = 'music', offset = 0) {
            const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
            if (tab === 'youtube') {
                const items =
                    safeOffset === 0 ? await yt.searchYoutube('top music hits official', 'song', host) : [];
                rememberTracks(items);
                return makePage(items, safeOffset, items.length, items.length);
            }
            const page = await bili.dispatchNative('discover', [tab, safeOffset]);
            const items = (page?.items || []).map(adaptBiliEntity);
            rememberTracks(items);
            return { ...page, items };
        },

        async categories() {
            return [
                { id: 'music', name: 'B 站音乐榜' },
                { id: 'popular', name: 'B 站综合热门' },
                { id: 'youtube', name: 'YouTube 音乐' },
            ];
        },

        async mutate(route, values = {}) {
            const ownerUid = currentOwnerUid();
            if (route === '/like') {
                return store.setLiked(values.id, Boolean(values.like), resolveSingleTrack, ownerUid);
            }
            if (route === '/playlist/create') {
                return store.createPlaylist(values.name, ownerUid);
            }
            if (route === '/playlist/name/update') {
                return store.renamePlaylist(values.id, values.name, ownerUid);
            }
            if (route === '/playlist/delete') {
                return store.deletePlaylist(values.id, ownerUid);
            }
            if (route === '/playlist/tracks') {
                return store.updatePlaylistTracks(
                    values.pid,
                    values.tracks,
                    values.op === 'del' ? 'del' : 'add',
                    resolveSingleTrack,
                    ownerUid,
                );
            }
            throw Object.assign(new Error(`不支持的变更路由: ${route}`), {
                code: 400,
                errorKey: 'route.invalid',
            });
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
        async dispose() {
            await bili.dispose?.();
        },
    };
}
