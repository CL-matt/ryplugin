import { DEFAULT_USER_AGENT } from './bilibili/wbi.mjs';

const PROVIDER = 'rymusic';
const PENALTY_KEYWORDS = ['翻唱', 'cover', '伴奏', '纯音乐', 'remix', 'dj', '合集', '连播', '1小时', '循环', '鬼畜', '教程'];

function normalizeHttps(url) {
    if (typeof url !== 'string' || !url.trim()) {
        return '';
    }
    const trimmed = url.trim();
    if (trimmed.startsWith('//')) {
        return `https:${trimmed}`;
    }
    if (trimmed.startsWith('http://')) {
        return `https://${trimmed.slice(7)}`;
    }
    return trimmed;
}

export function resolveExternalLink(text) {
    if (typeof text !== 'string' || !text.trim()) {
        return null;
    }
    const input = text.trim();

    const ncmPlaylist = /(?:music\.163\.com\/(?:#\/)?|y\.music\.163\.com\/m\/)playlist\?[^#\s]*id=(\d+)/i.exec(
        input,
    );
    if (ncmPlaylist) {
        return { provider: PROVIDER, kind: 'playlist', id: `ncm_pl_${ncmPlaylist[1]}` };
    }

    const ncmSong = /(?:music\.163\.com\/(?:#\/)?|y\.music\.163\.com\/m\/)song\?[^#\s]*id=(\d+)/i.exec(
        input,
    );
    if (ncmSong) {
        return { provider: PROVIDER, kind: 'song', id: `ncm_song_${ncmSong[1]}` };
    }

    const qqPlaylist =
        /y\.qq\.com\/n\/ryqq\/playlist\/(\d+)/i.exec(input) ||
        /y\.qq\.com\/[^\s]*taoge\.html\?[^#\s]*id=(\d+)/i.exec(input) ||
        /y\.qq\.com\/[^\s]*[?&]disstid=(\d+)/i.exec(input);
    if (qqPlaylist) {
        return { provider: PROVIDER, kind: 'playlist', id: `qq_pl_${qqPlaylist[1]}` };
    }

    const qqSong = /y\.qq\.com\/n\/ryqq\/songDetail\/([A-Za-z0-9]+)/i.exec(input);
    if (qqSong) {
        return { provider: PROVIDER, kind: 'song', id: `qq_song_${qqSong[1]}` };
    }

    return null;
}

export function isExternalId(id) {
    const raw = String(id || '');
    return (
        raw.startsWith('ncm_pl_') ||
        raw.startsWith('ncm_song_') ||
        raw.startsWith('qq_pl_') ||
        raw.startsWith('qq_song_')
    );
}

function mapNeteaseSongToTrack(song) {
    const rawId = String(song?.id || '').trim();
    if (!rawId) {
        return null;
    }
    const title = String(song?.name || rawId).trim();
    const ar = Array.isArray(song?.ar) ? song.ar : Array.isArray(song?.artists) ? song.artists : [];
    const artists = ar
        .map((item) => ({
            id: item?.id ? `ncm_ar_${item.id}` : '',
            name: String(item?.name || '').trim(),
        }))
        .filter((item) => item.name);
    const artist = artists.map((item) => item.name).join(' / ') || '未知歌手';
    const albumObj = song?.al || song?.album || {};
    const duration = Number.isFinite(song?.dt)
        ? Math.round(song.dt)
        : Number.isFinite(song?.duration)
          ? Math.round(song.duration)
          : 0;
    const id = `ncm_song_${rawId}`;
    return {
        provider: PROVIDER,
        kind: 'song',
        id,
        key: `${PROVIDER}:song:${id}`,
        title: title.slice(0, 500),
        artist: artist.slice(0, 500),
        artists: artists.length > 0 ? artists : [{ id: '', name: artist.slice(0, 240) }],
        albumID: albumObj?.id ? `ncm_al_${albumObj.id}` : '',
        album: String(albumObj?.name || '').slice(0, 500),
        cover: normalizeHttps(albumObj?.picUrl || ''),
        duration: Math.max(0, duration),
        extensions: {
            platform: 'external',
            source: 'netease',
            sourceId: rawId,
        },
    };
}

export async function fetchNeteaseSongsByIds(ids, fetchImpl = fetch) {
    const results = [];
    const batchSize = 100;
    for (let i = 0; i < ids.length; i += batchSize) {
        const batch = ids.slice(i, i + batchSize);
        const cParam = JSON.stringify(batch.map((id) => ({ id: Number(id) || id })));
        const response = await fetchImpl(
            `https://music.163.com/api/v3/song/detail?c=${encodeURIComponent(cParam)}`,
            {
                headers: {
                    'User-Agent': DEFAULT_USER_AGENT,
                    Referer: 'https://music.163.com/',
                },
            },
        );
        if (!response.ok) {
            continue;
        }
        const payload = await response.json();
        const songs = Array.isArray(payload?.songs) ? payload.songs : [];
        for (const song of songs) {
            const mapped = mapNeteaseSongToTrack(song);
            if (mapped) {
                results.push(mapped);
            }
        }
    }
    return results;
}

export async function fetchNeteasePlaylist(playlistId, fetchImpl = fetch) {
    const response = await fetchImpl(
        `https://music.163.com/api/v6/playlist/detail?id=${encodeURIComponent(playlistId)}&n=1000`,
        {
            headers: {
                'User-Agent': DEFAULT_USER_AGENT,
                Referer: 'https://music.163.com/',
            },
        },
    );
    if (!response.ok) {
        throw Object.assign(new Error(`获取网易云歌单失败: HTTP ${response.status}`), {
            code: response.status >= 400 && response.status <= 599 ? response.status : 502,
            upstreamHttpStatus: response.status,
        });
    }
    const payload = await response.json();
    const playlist = payload?.playlist;
    if (!playlist) {
        throw Object.assign(new Error('无法读取该网易云歌单，请确认歌单已设为公开'), { code: 404 });
    }

    const initialTracks = (Array.isArray(playlist.tracks) ? playlist.tracks : [])
        .map(mapNeteaseSongToTrack)
        .filter(Boolean);
    const allTrackIds = (Array.isArray(playlist.trackIds) ? playlist.trackIds : [])
        .map((item) => String(item?.id || ''))
        .filter(Boolean);

    let tracks = initialTracks;
    if (allTrackIds.length > initialTracks.length) {
        const loadedIds = new Set(initialTracks.map((t) => t.extensions?.sourceId));
        const missingIds = allTrackIds.filter((id) => !loadedIds.has(id)).slice(0, 300);
        if (missingIds.length > 0) {
            const extra = await fetchNeteaseSongsByIds(missingIds, fetchImpl);
            tracks = [...initialTracks, ...extra];
        }
    }

    const id = `ncm_pl_${playlistId}`;
    const creatorName = String(playlist?.creator?.nickname || '网易云用户').trim();
    const entity = {
        provider: PROVIDER,
        kind: 'playlist',
        id,
        key: `${PROVIDER}:playlist:${id}`,
        title: String(playlist.name || `网易云歌单 ${playlistId}`).slice(0, 500),
        artist: creatorName.slice(0, 500),
        artists: [{ id: '', name: creatorName.slice(0, 240) }],
        cover: normalizeHttps(playlist.coverImgUrl || tracks[0]?.cover || ''),
        description: String(playlist.description || '').slice(0, 20000),
        trackCount: tracks.length,
        owned: false,
    };
    return [entity, tracks, tracks.map((track) => track.id)];
}

export async function fetchNeteaseSong(songId, fetchImpl = fetch) {
    const tracks = await fetchNeteaseSongsByIds([songId], fetchImpl);
    if (!tracks[0]) {
        throw Object.assign(new Error('未找到该网易云单曲'), { code: 404 });
    }
    return tracks[0];
}

function mapQqSongToTrack(song) {
    const mid = String(song?.songmid || song?.mid || song?.songid || '').trim();
    if (!mid) {
        return null;
    }
    const title = String(song?.songname || song?.name || song?.title || mid).trim();
    const singers = Array.isArray(song?.singer) ? song.singer : [];
    const artists = singers
        .map((item) => ({
            id: item?.mid ? `qq_ar_${item.mid}` : '',
            name: String(item?.name || '').trim(),
        }))
        .filter((item) => item.name);
    const artist = artists.map((item) => item.name).join(' / ') || '未知歌手';
    const albumMid = String(song?.albummid || song?.album?.mid || '').trim();
    const albumName = String(song?.albumname || song?.album?.name || '').trim();
    const duration = Number.isFinite(song?.interval) && song.interval > 0 ? Math.round(song.interval * 1000) : 0;
    const id = `qq_song_${mid}`;
    return {
        provider: PROVIDER,
        kind: 'song',
        id,
        key: `${PROVIDER}:song:${id}`,
        title: title.slice(0, 500),
        artist: artist.slice(0, 500),
        artists: artists.length > 0 ? artists : [{ id: '', name: artist.slice(0, 240) }],
        albumID: albumMid ? `qq_al_${albumMid}` : '',
        album: albumName.slice(0, 500),
        cover: albumMid
            ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albumMid}.jpg`
            : '',
        duration,
        extensions: {
            platform: 'external',
            source: 'qq',
            sourceId: mid,
        },
    };
}

export async function fetchQqPlaylist(disstid, fetchImpl = fetch) {
    const url = `https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid=${encodeURIComponent(disstid)}&format=json`;
    const response = await fetchImpl(url, {
        headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            Referer: 'https://y.qq.com/',
        },
    });
    if (!response.ok) {
        throw Object.assign(new Error(`获取 QQ 音乐歌单失败: HTTP ${response.status}`), {
            code: response.status >= 400 && response.status <= 599 ? response.status : 502,
            upstreamHttpStatus: response.status,
        });
    }
    const payload = await response.json();
    const cd = Array.isArray(payload?.cdlist) ? payload.cdlist[0] : null;
    if (!cd) {
        throw Object.assign(new Error('无法读取该 QQ 音乐歌单，请确认歌单已设为公开'), { code: 404 });
    }
    const tracks = (Array.isArray(cd.songlist) ? cd.songlist : [])
        .map(mapQqSongToTrack)
        .filter(Boolean);
    const id = `qq_pl_${disstid}`;
    const creatorName = String(cd.nickname || 'QQ 音乐用户').trim();
    const entity = {
        provider: PROVIDER,
        kind: 'playlist',
        id,
        key: `${PROVIDER}:playlist:${id}`,
        title: String(cd.dissname || `QQ 音乐歌单 ${disstid}`).slice(0, 500),
        artist: creatorName.slice(0, 500),
        artists: [{ id: '', name: creatorName.slice(0, 240) }],
        cover: normalizeHttps(cd.logo || tracks[0]?.cover || ''),
        description: String(cd.desc || '').slice(0, 20000),
        trackCount: tracks.length,
        owned: false,
    };
    return [entity, tracks, tracks.map((track) => track.id)];
}

export async function fetchQqSong(songmid, fetchImpl = fetch) {
    const url = `https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg?songmid=${encodeURIComponent(songmid)}&tpl=yqq_song_detail&format=json`;
    const response = await fetchImpl(url, {
        headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            Referer: 'https://y.qq.com/',
        },
    });
    if (!response.ok) {
        throw Object.assign(new Error(`获取 QQ 音乐单曲失败: HTTP ${response.status}`), {
            code: response.status >= 400 && response.status <= 599 ? response.status : 502,
            upstreamHttpStatus: response.status,
        });
    }
    const payload = await response.json();
    const song = Array.isArray(payload?.data) ? payload.data[0] : null;
    const mapped = mapQqSongToTrack(song);
    if (!mapped) {
        throw Object.assign(new Error('未找到该 QQ 音乐单曲'), { code: 404 });
    }
    return mapped;
}

const LIVE_KEYWORDS = ['live', '现场', '演唱会', '音乐节', '巡演'];

export function pickBestMatchedTrack(candidates, targetTrack, mode = 'studio') {
    if (!Array.isArray(candidates) || candidates.length === 0) {
        return null;
    }
    const targetTitle = String(targetTrack?.title || '').toLowerCase().trim();
    const targetArtist = String(targetTrack?.artist || '').toLowerCase().trim();
    const targetDuration = Number(targetTrack?.duration) || 0;

    let best = candidates[0];
    let bestScore = -Infinity;

    for (const candidate of candidates) {
        const title = String(candidate?.title || '').toLowerCase();
        const artist = String(candidate?.artist || '').toLowerCase();
        const duration = Number(candidate?.duration) || 0;
        let score = 0;

        if (targetTitle && title.includes(targetTitle)) {
            score += 40;
        }
        if (targetArtist) {
            const firstArtist = targetArtist.split(/[\/,&、]/)[0]?.trim();
            if (firstArtist && (title.includes(firstArtist) || artist.includes(firstArtist))) {
                score += 20;
            }
        }
        if (mode === 'live') {
            if (LIVE_KEYWORDS.some((word) => title.includes(word))) {
                score += 35;
            }
        } else if (LIVE_KEYWORDS.some((word) => title.includes(word) && !targetTitle.includes(word))) {
            score -= 15;
        }
        for (const word of PENALTY_KEYWORDS) {
            if (title.includes(word) && !targetTitle.includes(word)) {
                score -= 25;
            }
        }
        if (targetDuration > 0 && duration > 0) {
            const diffSec = Math.abs(duration - targetDuration) / 1000;
            if (diffSec <= 10) {
                score += 35;
            } else if (diffSec <= 25) {
                score += 15;
            } else if (diffSec > 90) {
                score -= 40;
            }
        }
        if (score > bestScore) {
            bestScore = score;
            best = candidate;
        }
    }
    return best;
}
