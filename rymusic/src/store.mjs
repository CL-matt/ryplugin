import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROVIDER = 'rymusic';
const LOCAL_PLAYLIST_DIR_ID = '1';
const MAX_TRACK_CACHE = 512;
const trackMemoryCache = new Map();

export function rememberTracks(tracks) {
    if (!Array.isArray(tracks)) {
        return;
    }
    for (const track of tracks) {
        if (track && typeof track.id === 'string' && track.id && track.kind === 'song') {
            trackMemoryCache.delete(track.id);
            trackMemoryCache.set(track.id, track);
        }
    }
    while (trackMemoryCache.size > MAX_TRACK_CACHE) {
        const oldest = trackMemoryCache.keys().next().value;
        if (oldest === undefined) {
            break;
        }
        trackMemoryCache.delete(oldest);
    }
}

export function getCachedTrack(id) {
    return trackMemoryCache.get(String(id || '')) || null;
}

export function normalizeOwnerUid(ownerUid) {
    const raw = String(ownerUid || '').trim();
    return raw || 'guest';
}

function safeAccountSegment(ownerUid) {
    const normalized = normalizeOwnerUid(ownerUid);
    if (/^[A-Za-z0-9_-]{1,64}$/.test(normalized)) {
        return normalized;
    }
    const digest = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
    return `acct_${digest}`;
}

function defaultState(ownerUid) {
    return {
        version: 2,
        ownerUid: normalizeOwnerUid(ownerUid),
        liked: [],
        playlists: [],
        preferredSources: {},
    };
}

export function resolveStoreFile(dataDir, ownerUid = 'guest') {
    const dir =
        typeof dataDir === 'string' && dataDir.trim()
            ? dataDir.trim()
            : path.join(os.tmpdir(), 'rhine-rymusic');
    return path.join(dir, `rymusic-store-${safeAccountSegment(ownerUid)}.json`);
}

export function createLocalStore(dataDir, defaultOwnerUid = 'guest') {
    function filePathFor(ownerUid) {
        return resolveStoreFile(dataDir, ownerUid || defaultOwnerUid);
    }

    function readState(ownerUid) {
        const resolvedOwner = normalizeOwnerUid(ownerUid || defaultOwnerUid);
        const filePath = filePathFor(resolvedOwner);
        try {
            const raw = fs.readFileSync(filePath, 'utf8');
            const parsed = JSON.parse(raw);
            return {
                version: 2,
                ownerUid: resolvedOwner,
                liked: Array.isArray(parsed?.liked) ? parsed.liked : [],
                playlists: Array.isArray(parsed?.playlists) ? parsed.playlists : [],
                preferredSources:
                    parsed?.preferredSources && typeof parsed.preferredSources === 'object'
                        ? parsed.preferredSources
                        : {},
            };
        } catch (error) {
            if (error?.code === 'ENOENT' || error instanceof SyntaxError) {
                return defaultState(resolvedOwner);
            }
            throw error;
        }
    }

    function writeState(state, ownerUid) {
        const resolvedOwner = normalizeOwnerUid(ownerUid || state?.ownerUid || defaultOwnerUid);
        const filePath = filePathFor(resolvedOwner);
        const dir = path.dirname(filePath);
        fs.mkdirSync(dir, { recursive: true });
        const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(
            tempPath,
            JSON.stringify({ ...state, version: 2, ownerUid: resolvedOwner }, null, 2),
            'utf8',
        );
        fs.renameSync(tempPath, filePath);
    }

    function matchesOwner(playlist, ownerUid) {
        const resolvedOwner = normalizeOwnerUid(ownerUid || defaultOwnerUid);
        const storedOwner = String(playlist?.ownerUid || '').trim();
        return Boolean(storedOwner) && storedOwner === resolvedOwner;
    }

    function toPlaylistEntity(playlist) {
        const tracks = Array.isArray(playlist.tracks) ? playlist.tracks : [];
        const creatorID = normalizeOwnerUid(playlist.ownerUid);
        return {
            provider: PROVIDER,
            kind: 'playlist',
            id: playlist.id,
            key: `${PROVIDER}:playlist:${playlist.id}`,
            title: String(playlist.title || '未命名歌单').slice(0, 500),
            artist: '本地跨平台歌单',
            artists: [{ id: creatorID, name: '本地跨平台歌单' }],
            creatorID,
            cover: tracks[0]?.cover || '',
            description: '支持同时收藏 B 站与 YouTube 曲目的本地歌单',
            trackCount: tracks.length,
            owned: true,
            dirId: LOCAL_PLAYLIST_DIR_ID,
        };
    }

    function getLikedTracks(ownerUid) {
        return readState(ownerUid).liked;
    }

    function getLikedIds(ownerUid) {
        return readState(ownerUid)
            .liked.map((track) => track.id)
            .filter(Boolean);
    }

    function getLikedState(ids, ownerUid) {
        const likedSet = new Set(getLikedIds(ownerUid));
        const result = {};
        for (const id of Array.isArray(ids) ? ids : []) {
            const key = String(id || '');
            if (key) {
                result[key] = likedSet.has(key) ? 'subscribed' : 'not-subscribed';
            }
        }
        return result;
    }

    async function setLiked(trackId, like, resolveTrack, ownerUid) {
        const id = String(trackId || '').trim();
        if (!id) {
            throw Object.assign(new Error('缺少歌曲 ID'), { code: 400 });
        }
        const resolvedOwner = normalizeOwnerUid(ownerUid || defaultOwnerUid);
        const state = readState(resolvedOwner);
        const existingIndex = state.liked.findIndex((item) => item.id === id);
        if (like) {
            if (existingIndex >= 0) {
                return { applied: true, state: 'subscribed' };
            }
            const track = getCachedTrack(id) || (resolveTrack ? await resolveTrack(id) : null);
            if (!track) {
                throw Object.assign(new Error('无法读取该歌曲信息以加入喜欢列表'), { code: 404 });
            }
            state.liked.unshift(track);
            writeState(state, resolvedOwner);
            return { applied: true, state: 'subscribed', item: track, countDelta: 1 };
        }
        if (existingIndex >= 0) {
            state.liked.splice(existingIndex, 1);
            writeState(state, resolvedOwner);
            return { applied: true, state: 'not-subscribed', countDelta: -1 };
        }
        return { applied: true, state: 'not-subscribed', countDelta: 0 };
    }

    function getPlaylists(ownerUid) {
        const resolvedOwner = normalizeOwnerUid(ownerUid || defaultOwnerUid);
        return readState(resolvedOwner)
            .playlists.filter((playlist) => matchesOwner(playlist, resolvedOwner))
            .map((playlist) => toPlaylistEntity(playlist));
    }

    function getPlaylistDetail(playlistId, ownerUid) {
        const resolvedOwner = normalizeOwnerUid(ownerUid || defaultOwnerUid);
        const playlist = readState(resolvedOwner).playlists.find(
            (item) => item.id === playlistId && matchesOwner(item, resolvedOwner),
        );
        if (!playlist) {
            return null;
        }
        const tracks = Array.isArray(playlist.tracks) ? playlist.tracks : [];
        return [toPlaylistEntity(playlist), tracks, tracks.map((track) => track.id)];
    }

    function createPlaylist(name, ownerUid) {
        const title = String(name || '').trim().slice(0, 60);
        if (!title) {
            throw Object.assign(new Error('歌单名称不能为空'), { code: 400 });
        }
        const resolvedOwner = normalizeOwnerUid(ownerUid || defaultOwnerUid);
        const state = readState(resolvedOwner);
        const now = Date.now();
        const playlist = {
            id: `local_pl_${crypto.randomBytes(6).toString('hex')}`,
            ownerUid: resolvedOwner,
            title,
            tracks: [],
            createdAt: now,
            updatedAt: now,
        };
        state.playlists.unshift(playlist);
        writeState(state, resolvedOwner);
        return {
            applied: true,
            item: toPlaylistEntity(playlist),
        };
    }

    function renamePlaylist(playlistId, name, ownerUid) {
        const title = String(name || '').trim().slice(0, 60);
        if (!title) {
            throw Object.assign(new Error('歌单名称不能为空'), { code: 400 });
        }
        const resolvedOwner = normalizeOwnerUid(ownerUid || defaultOwnerUid);
        const state = readState(resolvedOwner);
        const playlist = state.playlists.find(
            (item) => item.id === playlistId && matchesOwner(item, resolvedOwner),
        );
        if (!playlist) {
            throw Object.assign(new Error('仅支持重命名当前账号的本地自建歌单'), { code: 404 });
        }
        playlist.title = title;
        playlist.updatedAt = Date.now();
        writeState(state, resolvedOwner);
        return {
            applied: true,
            item: toPlaylistEntity(playlist),
        };
    }

    function deletePlaylist(playlistId, ownerUid) {
        const resolvedOwner = normalizeOwnerUid(ownerUid || defaultOwnerUid);
        const state = readState(resolvedOwner);
        const index = state.playlists.findIndex(
            (item) => item.id === playlistId && matchesOwner(item, resolvedOwner),
        );
        if (index < 0) {
            throw Object.assign(new Error('仅支持删除当前账号的本地自建歌单'), { code: 404 });
        }
        state.playlists.splice(index, 1);
        writeState(state, resolvedOwner);
        return { applied: true };
    }

    async function updatePlaylistTracks(playlistId, trackIdsRaw, op, resolveTrack, ownerUid) {
        const resolvedOwner = normalizeOwnerUid(ownerUid || defaultOwnerUid);
        const state = readState(resolvedOwner);
        const playlist = state.playlists.find(
            (item) => item.id === playlistId && matchesOwner(item, resolvedOwner),
        );
        if (!playlist) {
            throw Object.assign(new Error('仅支持编辑当前账号的本地自建跨平台歌单'), { code: 404 });
        }
        const ids = Array.isArray(trackIdsRaw)
            ? trackIdsRaw.map(String)
            : String(trackIdsRaw || '')
                  .split(',')
                  .map((item) => item.trim())
                  .filter(Boolean);
        if (ids.length === 0) {
            return { applied: false, countDelta: 0 };
        }
        let delta = 0;
        if (op === 'del') {
            const removeSet = new Set(ids);
            const before = playlist.tracks.length;
            playlist.tracks = playlist.tracks.filter((track) => !removeSet.has(track.id));
            delta = playlist.tracks.length - before;
        } else {
            const existing = new Set(playlist.tracks.map((track) => track.id));
            for (const id of ids) {
                if (existing.has(id)) {
                    continue;
                }
                const track = getCachedTrack(id) || (resolveTrack ? await resolveTrack(id) : null);
                if (track) {
                    playlist.tracks.unshift(track);
                    existing.add(id);
                    delta += 1;
                }
            }
        }
        playlist.updatedAt = Date.now();
        writeState(state, resolvedOwner);
        return { applied: true, countDelta: delta };
    }

    function getPreferredSource(trackId, ownerUid) {
        const key = String(trackId || '').trim();
        if (!key) {
            return null;
        }
        const entry = readState(ownerUid).preferredSources[key];
        return entry && typeof entry.targetId === 'string' && entry.targetId ? entry : null;
    }

    function setPreferredSource(trackId, targetId, title = '', ownerUid) {
        const key = String(trackId || '').trim();
        const target = String(targetId || '').trim();
        if (!key || !target || key === target) {
            return null;
        }
        const resolvedOwner = normalizeOwnerUid(ownerUid || defaultOwnerUid);
        const state = readState(resolvedOwner);
        state.preferredSources[key] = {
            targetId: target,
            title: String(title || '').slice(0, 200),
            updatedAt: Date.now(),
        };
        writeState(state, resolvedOwner);
        return state.preferredSources[key];
    }

    function clearPreferredSource(trackId, ownerUid) {
        const key = String(trackId || '').trim();
        if (!key) {
            return;
        }
        const resolvedOwner = normalizeOwnerUid(ownerUid || defaultOwnerUid);
        const state = readState(resolvedOwner);
        if (Object.prototype.hasOwnProperty.call(state.preferredSources, key)) {
            delete state.preferredSources[key];
            writeState(state, resolvedOwner);
        }
    }

    return {
        filePath: filePathFor(defaultOwnerUid),
        filePathFor,
        getPreferredSource,
        setPreferredSource,
        clearPreferredSource,
        getLikedTracks,
        getLikedIds,
        getLikedState,
        setLiked,
        getPlaylists,
        getPlaylistDetail,
        createPlaylist,
        renamePlaylist,
        deletePlaylist,
        updatePlaylistTracks,
    };
}
