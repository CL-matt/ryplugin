const PROVIDER = 'bilibili';

const QUALITY_AUDIO_IDS = {
    standard: [30216, 30232, 30280],
    hq: [30232, 30280, 30216],
    lossless: [30280, 30232, 30216],
    dolby: [30250, 30251, 30280, 30232, 30216],
    hires: [30251, 30250, 30280, 30232, 30216],
    best: [30251, 30250, 30280, 30232, 30216],
    auto: [30280, 30232, 30216],
};

const AUDIO_ID_META = {
    30216: { tier: 'standard', qualityId: 'standard', format: 'm4a', providerTier: '64k' },
    30232: { tier: 'hq', qualityId: 'hq', format: 'm4a', providerTier: '132k' },
    30280: { tier: 'lossless', qualityId: 'lossless', format: 'm4a', providerTier: '192k' },
    30250: { tier: 'hires', qualityId: 'hires', format: 'm4a', providerTier: 'dolby' },
    30251: { tier: 'hires', qualityId: 'hires', format: 'flac', providerTier: 'flac' },
};

const RESOLUTION_QN_MAP = {
    1080: 80,
    720: 64,
    480: 32,
    360: 16,
};

const QN_RESOLUTION_MAP = {
    120: 2160,
    116: 1080,
    112: 1080,
    80: 1080,
    64: 720,
    32: 480,
    16: 360,
};

export function cleanText(value) {
    if (typeof value !== 'string') {
        return '';
    }
    return value
        .replace(/<em[^>]*>/gi, '')
        .replace(/<\/em>/gi, '')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .trim();
}

export function normalizeCoverUrl(url) {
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

export function parseDurationMs(value) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        return Math.round(value * 1000);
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

export function formatTrackId(bvid, cid) {
    if (cid !== undefined && cid !== null && String(cid).trim() !== '') {
        return `${bvid}_${cid}`;
    }
    return String(bvid);
}

export function parseTrackId(id) {
    const text = String(id || '').trim();
    const match = /^(BV[0-9A-Za-z]+)(?:_(\d+))?$/.exec(text);
    if (!match) {
        return { bvid: '', cid: 0 };
    }
    return {
        bvid: match[1],
        cid: match[2] ? Number.parseInt(match[2], 10) : 0,
    };
}

export function extractBvid(text) {
    if (typeof text !== 'string') {
        return '';
    }
    const match = /\b(BV[0-9A-Za-z]{10,12})\b/.exec(text);
    return match ? match[1] : '';
}

export function resolveBilibiliLink(text) {
    if (typeof text !== 'string' || !text.trim()) {
        return null;
    }
    const bvid = extractBvid(text);
    if (bvid) {
        return { provider: PROVIDER, kind: 'song', id: bvid };
    }
    const favMatch = /[?&]fid=(\d+)/.exec(text) || /favlist\?.*fid=(\d+)/.exec(text);
    if (favMatch) {
        return { provider: PROVIDER, kind: 'playlist', id: favMatch[1] };
    }
    const spaceMatch = /space\.bilibili\.com\/(\d+)/.exec(text);
    if (spaceMatch) {
        return { provider: PROVIDER, kind: 'artist', id: spaceMatch[1] };
    }
    return null;
}

export function formatDateFromUnix(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) {
        return '';
    }
    return new Date(seconds * 1000).toISOString().slice(0, 10);
}

export function mapSearchVideoToTrack(item) {
    const bvid = String(item?.bvid || '').trim();
    const title = cleanText(item?.title) || bvid;
    const author = cleanText(item?.author) || 'UP 主';
    const mid = item?.mid !== undefined && item?.mid !== null ? String(item.mid) : '';
    const id = formatTrackId(bvid);
    return {
        provider: PROVIDER,
        kind: 'song',
        id,
        key: `${PROVIDER}:song:${id}`,
        title: title.slice(0, 500),
        artist: author.slice(0, 500),
        artists: [{ id: mid, name: author.slice(0, 240) }],
        creatorID: mid,
        albumID: bvid,
        album: title.slice(0, 500),
        cover: normalizeCoverUrl(item?.pic),
        description: cleanText(item?.description).slice(0, 20000),
        date: formatDateFromUnix(item?.pubdate),
        duration: parseDurationMs(item?.duration),
        mvID: bvid.slice(0, 40),
        playCount: Number.isInteger(item?.play) && item.play >= 0 ? item.play : undefined,
        extensions: {
            bvid,
            aid: item?.aid,
        },
    };
}

export function mapSearchUserToArtist(item) {
    const mid = String(item?.mid || '').trim();
    const name = cleanText(item?.uname) || `UP ${mid}`;
    return {
        provider: PROVIDER,
        kind: 'artist',
        id: mid,
        key: `${PROVIDER}:artist:${mid}`,
        title: name.slice(0, 500),
        artist: name.slice(0, 500),
        artists: [{ id: mid, name: name.slice(0, 240) }],
        creatorID: mid,
        cover: normalizeCoverUrl(item?.upic),
        description: cleanText(item?.usign).slice(0, 20000),
        trackCount: Number.isInteger(item?.videos) && item.videos >= 0 ? item.videos : 0,
    };
}

export function mapViewToTracks(viewData) {
    const bvid = String(viewData?.bvid || '').trim();
    const videoTitle = cleanText(viewData?.title) || bvid;
    const ownerName = cleanText(viewData?.owner?.name) || 'UP 主';
    const ownerMid =
        viewData?.owner?.mid !== undefined && viewData?.owner?.mid !== null
            ? String(viewData.owner.mid)
            : '';
    const cover = normalizeCoverUrl(viewData?.pic);
    const description = cleanText(viewData?.desc).slice(0, 20000);
    const date = formatDateFromUnix(viewData?.pubdate);
    const pages = Array.isArray(viewData?.pages) && viewData.pages.length > 0 ? viewData.pages : null;

    if (!pages || pages.length === 1) {
        const cid = pages ? pages[0].cid : viewData?.cid;
        const id = formatTrackId(bvid, cid);
        return [
            {
                provider: PROVIDER,
                kind: 'song',
                id,
                key: `${PROVIDER}:song:${id}`,
                title: videoTitle.slice(0, 500),
                artist: ownerName.slice(0, 500),
                artists: [{ id: ownerMid, name: ownerName.slice(0, 240) }],
                creatorID: ownerMid,
                albumID: bvid,
                album: videoTitle.slice(0, 500),
                cover,
                description,
                date,
                duration: parseDurationMs(pages ? pages[0].duration : viewData?.duration),
                mvID: bvid.slice(0, 40),
                extensions: { bvid, cid, page: 1 },
            },
        ];
    }

    return pages.map((page, index) => {
        const cid = page.cid;
        const partTitle = cleanText(page.part) || `P${index + 1}`;
        const id = formatTrackId(bvid, cid);
        return {
            provider: PROVIDER,
            kind: 'song',
            id,
            key: `${PROVIDER}:song:${id}`,
            title: `${partTitle} (${videoTitle})`.slice(0, 500),
            artist: ownerName.slice(0, 500),
            artists: [{ id: ownerMid, name: ownerName.slice(0, 240) }],
            creatorID: ownerMid,
            albumID: bvid,
            album: videoTitle.slice(0, 500),
            cover,
            description,
            date,
            duration: parseDurationMs(page.duration),
            mvID: bvid.slice(0, 40),
            extensions: { bvid, cid, page: page.page ?? index + 1 },
        };
    });
}

export function mapSpaceVideoToTrack(item) {
    const bvid = String(item?.bvid || '').trim();
    const title = cleanText(item?.title) || bvid;
    const author = cleanText(item?.author) || 'UP 主';
    const mid = item?.mid !== undefined && item?.mid !== null ? String(item.mid) : '';
    const id = formatTrackId(bvid);
    return {
        provider: PROVIDER,
        kind: 'song',
        id,
        key: `${PROVIDER}:song:${id}`,
        title: title.slice(0, 500),
        artist: author.slice(0, 500),
        artists: [{ id: mid, name: author.slice(0, 240) }],
        creatorID: mid,
        albumID: bvid,
        album: title.slice(0, 500),
        cover: normalizeCoverUrl(item?.pic),
        description: cleanText(item?.description).slice(0, 20000),
        date: formatDateFromUnix(item?.created),
        duration: parseDurationMs(item?.length),
        mvID: bvid.slice(0, 40),
        extensions: { bvid, aid: item?.aid },
    };
}

export function mapFavMediaToTrack(item) {
    const bvid = String(item?.bvid || item?.bv_id || '').trim();
    const title = cleanText(item?.title) || bvid;
    const author = cleanText(item?.upper?.name) || 'UP 主';
    const mid = item?.upper?.mid !== undefined && item?.upper?.mid !== null ? String(item.upper.mid) : '';
    const id = formatTrackId(bvid);
    return {
        provider: PROVIDER,
        kind: 'song',
        id,
        key: `${PROVIDER}:song:${id}`,
        title: title.slice(0, 500),
        artist: author.slice(0, 500),
        artists: [{ id: mid, name: author.slice(0, 240) }],
        creatorID: mid,
        albumID: bvid,
        album: title.slice(0, 500),
        cover: normalizeCoverUrl(item?.cover),
        description: cleanText(item?.intro).slice(0, 20000),
        date: formatDateFromUnix(item?.pubtime),
        duration: parseDurationMs(item?.duration),
        mvID: bvid.slice(0, 40),
        extensions: { bvid, aid: item?.id },
    };
}

export function mapSeasonArchiveToTrack(item, ownerMid = '', ownerName = 'UP 主') {
    const bvid = String(item?.bvid || '').trim();
    const title = cleanText(item?.title) || bvid;
    const id = formatTrackId(bvid);
    return {
        provider: PROVIDER,
        kind: 'song',
        id,
        key: `${PROVIDER}:song:${id}`,
        title: title.slice(0, 500),
        artist: ownerName.slice(0, 500),
        artists: [{ id: String(ownerMid), name: ownerName.slice(0, 240) }],
        creatorID: String(ownerMid),
        albumID: bvid,
        album: title.slice(0, 500),
        cover: normalizeCoverUrl(item?.pic),
        date: formatDateFromUnix(item?.pubdate),
        duration: parseDurationMs(item?.duration),
        mvID: bvid.slice(0, 40),
        extensions: { bvid, aid: item?.aid },
    };
}

export function mapCreatedFavFolderToPlaylist(folder, ownerMid, ownerName = '我的收藏夹') {
    const id = String(folder?.id || '').trim();
    const title = cleanText(folder?.title) || `收藏夹 ${id}`;
    const creatorID = String(ownerMid || folder?.mid || '');
    const attr = Number(folder?.attr || 0);
    const isDefault = (attr & 2) === 0;
    return {
        provider: PROVIDER,
        kind: 'playlist',
        id,
        key: `${PROVIDER}:playlist:${id}`,
        title: title.slice(0, 500),
        artist: ownerName.slice(0, 500),
        artists: [{ id: creatorID, name: ownerName.slice(0, 240) }],
        creatorID,
        cover: normalizeCoverUrl(folder?.cover),
        description: cleanText(folder?.intro).slice(0, 20000),
        trackCount: Number.isInteger(folder?.media_count) && folder.media_count >= 0 ? folder.media_count : 0,
        owned: false,
        isDefault,
    };
}

export function mapCollectedFavFolderToPlaylist(folder) {
    const isSeason = Number(folder?.type) === 21;
    const upperMid =
        folder?.upper?.mid !== undefined && folder?.upper?.mid !== null ? String(folder.upper.mid) : '';
    const upperName = cleanText(folder?.upper?.name) || 'B 站用户';
    const rawId = String(folder?.id || '').trim();
    const id = isSeason && upperMid ? `season_${upperMid}_${rawId}` : rawId;
    const title = cleanText(folder?.title) || `收藏夹 ${rawId}`;
    return {
        provider: PROVIDER,
        kind: 'playlist',
        id,
        key: `${PROVIDER}:playlist:${id}`,
        title: title.slice(0, 500),
        artist: upperName.slice(0, 500),
        artists: [{ id: upperMid, name: upperName.slice(0, 240) }],
        creatorID: upperMid,
        cover: normalizeCoverUrl(folder?.cover),
        description: cleanText(folder?.intro).slice(0, 20000),
        trackCount: Number.isInteger(folder?.media_count) && folder.media_count >= 0 ? folder.media_count : 0,
        owned: false,
    };
}

export function parseSeasonPlaylistId(id) {
    const match = /^season_(\d+)_(\d+)$/.exec(String(id || '').trim());
    if (!match) {
        return null;
    }
    return { mid: match[1], seasonId: match[2] };
}

export function mapRankingVideoToTrack(item) {
    const bvid = String(item?.bvid || '').trim();
    const title = cleanText(item?.title) || bvid;
    const author = cleanText(item?.owner?.name) || 'UP 主';
    const mid =
        item?.owner?.mid !== undefined && item?.owner?.mid !== null ? String(item.owner.mid) : '';
    const id = formatTrackId(bvid, item?.cid);
    return {
        provider: PROVIDER,
        kind: 'song',
        id,
        key: `${PROVIDER}:song:${id}`,
        title: title.slice(0, 500),
        artist: author.slice(0, 500),
        artists: [{ id: mid, name: author.slice(0, 240) }],
        creatorID: mid,
        albumID: bvid,
        album: title.slice(0, 500),
        cover: normalizeCoverUrl(item?.pic),
        description: cleanText(item?.desc).slice(0, 20000),
        date: formatDateFromUnix(item?.pubdate),
        duration: parseDurationMs(item?.duration),
        mvID: bvid.slice(0, 40),
        playCount:
            Number.isInteger(item?.stat?.view) && item.stat.view >= 0 ? item.stat.view : undefined,
        extensions: { bvid, cid: item?.cid, aid: item?.aid },
    };
}

export function selectDashAudioStream(playData, requestedQuality = 'hq') {
    const dash = playData?.dash;
    if (!dash) {
        return null;
    }
    const candidates = [];
    if (dash.flac?.audio?.baseUrl || dash.flac?.audio?.base_url) {
        candidates.push(dash.flac.audio);
    }
    if (Array.isArray(dash.dolby?.audio)) {
        candidates.push(...dash.dolby.audio);
    }
    if (Array.isArray(dash.audio)) {
        candidates.push(...dash.audio);
    }
    const valid = candidates.filter((stream) => Boolean(stream?.baseUrl || stream?.base_url));
    if (valid.length === 0) {
        return null;
    }

    const preference = QUALITY_AUDIO_IDS[requestedQuality] || QUALITY_AUDIO_IDS.hq;
    let selected = null;
    for (const id of preference) {
        selected = valid.find((stream) => stream.id === id);
        if (selected) {
            break;
        }
    }
    if (!selected) {
        selected = valid.slice().sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0];
    }

    const url = selected.baseUrl || selected.base_url;
    const backupUrls = selected.backupUrl || selected.backup_url || [];
    const meta = AUDIO_ID_META[selected.id] || {
        tier: 'hq',
        qualityId: 'hq',
        format: 'm4a',
        providerTier: String(selected.id || 'audio'),
    };
    return {
        upstreamUrl: url,
        backupUrls: Array.isArray(backupUrls) ? backupUrls : [],
        tier: meta.tier,
        qualityId: meta.qualityId,
        providerTier: meta.providerTier,
        format: meta.format,
        bitrate: Number.isFinite(selected.bandwidth) ? Math.round(selected.bandwidth) : undefined,
    };
}

export function resolutionToQn(resolution) {
    if (!Number.isInteger(resolution) || resolution <= 0) {
        return 80;
    }
    return RESOLUTION_QN_MAP[resolution] || 80;
}

export function qnToResolution(qn) {
    return QN_RESOLUTION_MAP[qn] || 720;
}

export function mapSubtitlesToLyrics(subtitleBody, language = '') {
    if (!Array.isArray(subtitleBody) || subtitleBody.length === 0) {
        return null;
    }
    const lines = [];
    for (const item of subtitleBody) {
        const text = typeof item?.content === 'string' ? item.content.trim() : '';
        if (!text) {
            continue;
        }
        const startMs = Number.isFinite(item?.from) && item.from >= 0 ? Math.round(item.from * 1000) : 0;
        const endMs =
            Number.isFinite(item?.to) && item.to >= 0 ? Math.round(item.to * 1000) : undefined;
        lines.push({
            startMs,
            ...(endMs !== undefined && endMs >= startMs ? { endMs } : {}),
            text: text.slice(0, 2000),
        });
    }
    if (lines.length === 0) {
        return null;
    }
    lines.sort((a, b) => a.startMs - b.startMs);
    return {
        version: 1,
        source: PROVIDER,
        timing: 'line',
        offsetMs: 0,
        lines,
        ...(language ? { language: String(language).slice(0, 80) } : {}),
    };
}
