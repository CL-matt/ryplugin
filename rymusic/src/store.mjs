import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROVIDER = 'rymusic';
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

function defaultState() {
    return {
        version: 1,
        liked: [],
        playlists: [],
        preferredSources: {},
    };
}

export function resolveStoreFile(dataDir) {
    const dir =
        typeof dataDir === 'string' && dataDir.trim()
            ? dataDir.trim()
            : path.join(os.tmpdir(), 'rhine-rymusic');
    return path.join(dir, 'rymusic-store.json');
}

export function createLocalStore(dataDir) {
    const filePath = resolveStoreFile(dataDir);
    const ytOAuthPath = path.join(path.dirname(filePath), 'yt-oauth.json');

    function readYtOAuthTokens() {
        try {
            const raw = fs.readFileSync(ytOAuthPath, 'utf8');
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' && parsed.refresh_token ? parsed : null;
        } catch (error) {
            if (error?.code === 'ENOENT' || error instanceof SyntaxError) {
                return null;
            }
            throw error;
        }
    }

    function writeYtOAuthTokens(tokens) {
        if (!tokens || typeof tokens !== 'object') {
            return;
        }
        const dir = path.dirname(ytOAuthPath);
        fs.mkdirSync(dir, { recursive: true });
        const tempPath = `${ytOAuthPath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tempPath, JSON.stringify(tokens, null, 2), 'utf8');
        fs.renameSync(tempPath, ytOAuthPath);
    }

    function clearYtOAuthTokens() {
        try {
            fs.unlinkSync(ytOAuthPath);
        } catch (error) {
            if (error?.code !== 'ENOENT') {
                throw error;
            }
        }
    }

    function readState() {
        try {
            const raw = fs.readFileSync(filePath, 'utf8');
            const parsed = JSON.parse(raw);
            return {
                version: 1,
                liked: Array.isArray(parsed?.liked) ? parsed.liked : [],
                playlists: Array.isArray(parsed?.playlists) ? parsed.playlists : [],
                preferredSources:
                    parsed?.preferredSources && typeof parsed.preferredSources === 'object'
                        ? parsed.preferredSources
                        : {},
            };
        } catch (error) {
            if (error?.code === 'ENOENT' || error instanceof SyntaxError) {
                return defaultState();
            }
            throw error;
        }
    }

    function writeState(state) {
        const dir = path.dirname(filePath);
        fs.mkdirSync(dir, { recursive: true });
        const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tempPath, JSON.stringify(state, null, 2), 'utf8');
        fs.renameSync(tempPath, filePath);
    }

    function toPlaylistEntity(playlist, ownerUid = 'local') {
        const tracks = Array.isArray(playlist.tracks) ? playlist.tracks : [];
        const creatorID = String(ownerUid || 'local');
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
        };
    }

    function getLikedTracks() {
        return readState().liked;
    }

    function getLikedIds() {
        return readState().liked.map((track) => track.id).filter(Boolean);
    }

    function getLikedState(ids) {
        const likedSet = new Set(getLikedIds());
        const result = {};
        for (const id of Array.isArray(ids) ? ids : []) {
            const key = String(id || '');
            if (key) {
                result[key] = likedSet.has(key) ? 'subscribed' : 'not-subscribed';
            }
        }
        return result;
    }

    async function setLiked(trackId, like, resolveTrack) {
        const id = String(trackId || '').trim();
        if (!id) {
            throw Object.assign(new Error('缺少歌曲 ID'), { code: 400 });
        }
        const state = readState();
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
            writeState(state);
            return { applied: true, state: 'subscribed', item: track, countDelta: 1 };
        }
        if (existingIndex >= 0) {
            state.liked.splice(existingIndex, 1);
            writeState(state);
            return { applied: true, state: 'not-subscribed', countDelta: -1 };
        }
        return { applied: true, state: 'not-subscribed', countDelta: 0 };
    }

    function getPlaylists(ownerUid) {
        return readState().playlists.map((playlist) => toPlaylistEntity(playlist, ownerUid));
    }

    function getPlaylistDetail(playlistId, ownerUid) {
        const playlist = readState().playlists.find((item) => item.id === playlistId);
        if (!playlist) {
            return null;
        }
        const tracks = Array.isArray(playlist.tracks) ? playlist.tracks : [];
        return [toPlaylistEntity(playlist, ownerUid), tracks, tracks.map((track) => track.id)];
    }

    function createPlaylist(name, ownerUid) {
        const title = String(name || '').trim().slice(0, 60);
        if (!title) {
            throw Object.assign(new Error('歌单名称不能为空'), { code: 400 });
        }
        const state = readState();
        const now = Date.now();
        const playlist = {
            id: `local_pl_${crypto.randomBytes(6).toString('hex')}`,
            title,
            tracks: [],
            createdAt: now,
            updatedAt: now,
        };
        state.playlists.unshift(playlist);
        writeState(state);
        return {
            applied: true,
            item: toPlaylistEntity(playlist, ownerUid),
        };
    }

    function renamePlaylist(playlistId, name, ownerUid) {
        const title = String(name || '').trim().slice(0, 60);
        if (!title) {
            throw Object.assign(new Error('歌单名称不能为空'), { code: 400 });
        }
        const state = readState();
        const playlist = state.playlists.find((item) => item.id === playlistId);
        if (!playlist) {
            throw Object.assign(new Error('仅支持重命名本地自建歌单'), { code: 404 });
        }
        playlist.title = title;
        playlist.updatedAt = Date.now();
        writeState(state);
        return {
            applied: true,
            item: toPlaylistEntity(playlist, ownerUid),
        };
    }

    function deletePlaylist(playlistId) {
        const state = readState();
        const index = state.playlists.findIndex((item) => item.id === playlistId);
        if (index < 0) {
            throw Object.assign(new Error('仅支持删除本地自建歌单'), { code: 404 });
        }
        state.playlists.splice(index, 1);
        writeState(state);
        return { applied: true };
    }

    async function updatePlaylistTracks(playlistId, trackIdsRaw, op, resolveTrack) {
        const state = readState();
        const playlist = state.playlists.find((item) => item.id === playlistId);
        if (!playlist) {
            throw Object.assign(new Error('仅支持编辑本地自建跨平台歌单'), { code: 404 });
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
        writeState(state);
        return { applied: true, countDelta: delta };
    }

    function getPreferredSource(trackId) {
        const key = String(trackId || '').trim();
        if (!key) {
            return null;
        }
        const entry = readState().preferredSources[key];
        return entry && typeof entry.targetId === 'string' && entry.targetId ? entry : null;
    }

    function setPreferredSource(trackId, targetId, title = '') {
        const key = String(trackId || '').trim();
        const target = String(targetId || '').trim();
        if (!key || !target || key === target) {
            return null;
        }
        const state = readState();
        state.preferredSources[key] = {
            targetId: target,
            title: String(title || '').slice(0, 200),
            updatedAt: Date.now(),
        };
        writeState(state);
        return state.preferredSources[key];
    }

    function clearPreferredSource(trackId) {
        const key = String(trackId || '').trim();
        if (!key) {
            return;
        }
        const state = readState();
        if (Object.prototype.hasOwnProperty.call(state.preferredSources, key)) {
            delete state.preferredSources[key];
            writeState(state);
        }
    }

    return {
        filePath,
        readYtOAuthTokens,
        writeYtOAuthTokens,
        clearYtOAuthTokens,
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
