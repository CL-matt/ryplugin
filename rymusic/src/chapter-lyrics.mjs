import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_USER_AGENT } from './bilibili/wbi.mjs';

const PROVIDER = 'rymusic';
const MAX_CHAPTERS = 40;
const CONCURRENCY = 4;
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function parseTimestampTokenToMs(token) {
    const parts = token.split(':').map((part) => Number.parseInt(part, 10));
    if (parts.some((num) => !Number.isInteger(num) || num < 0)) {
        return -1;
    }
    if (parts.length === 2) {
        if (parts[1] >= 60) {
            return -1;
        }
        return (parts[0] * 60 + parts[1]) * 1000;
    }
    if (parts.length === 3) {
        if (parts[1] >= 60 || parts[2] >= 60) {
            return -1;
        }
        return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
    }
    return -1;
}

function cleanChapterLabel(raw) {
    return String(raw || '')
        .replace(/^[\s\-–—|·:：、.)\]】]+/, '')
        .replace(/[\s\-–—|·:：(\[【]+$/, '')
        .replace(/^(?:p?\d{1,3}[\s.、)\]-]+)+/i, '')
        .trim();
}

function splitTitleArtist(label) {
    const cleaned = cleanChapterLabel(label);
    const separators = [' - ', ' – ', ' — ', ' / ', ' | '];
    for (const sep of separators) {
        const idx = cleaned.indexOf(sep);
        if (idx > 0 && idx < cleaned.length - sep.length) {
            const left = cleaned.slice(0, idx).trim();
            const right = cleaned.slice(idx + sep.length).trim();
            if (left && right) {
                return { title: left, artist: right, rawTitle: cleaned };
            }
        }
    }
    return { title: cleaned, artist: '', rawTitle: cleaned };
}

export function parseChapterTimestamps(description, totalDurationMs = 0) {
    if (typeof description !== 'string' || !description.trim()) {
        return [];
    }
    const lines = description.split(/\r?\n/);
    const rawChapters = [];

    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) {
            continue;
        }
        // 匹配行首时间戳（可带序号或括号）或行尾时间戳。
        const startMatch =
            /^(?:(?:p?\d{1,3}[\s.、)\]-]+)?[\[\(【]?\s*(\d{1,2}:\d{2}(?::\d{2})?)\s*[\]\)】]?)\s+(.+)$/i.exec(
                trimmed,
            );
        const endMatch = !startMatch
            ? /^(.+?)\s+[\[\(【]?\s*(\d{1,2}:\d{2}(?::\d{2})?)\s*[\]\)】]?$/.exec(trimmed)
            : null;

        let tsToken = '';
        let label = '';
        if (startMatch) {
            tsToken = startMatch[1];
            label = startMatch[2];
        } else if (endMatch) {
            label = endMatch[1];
            tsToken = endMatch[2];
        } else {
            continue;
        }

        const startMs = parseTimestampTokenToMs(tsToken);
        const parsed = splitTitleArtist(label);
        if (startMs < 0 || !parsed.title) {
            continue;
        }
        rawChapters.push({
            startMs,
            ...parsed,
        });
    }

    if (rawChapters.length < 2) {
        return [];
    }

    rawChapters.sort((a, b) => a.startMs - b.startMs);
    const deduped = [];
    for (const chapter of rawChapters) {
        if (deduped.length === 0 || deduped[deduped.length - 1].startMs !== chapter.startMs) {
            deduped.push(chapter);
        }
    }
    if (deduped.length < 2) {
        return [];
    }

    const limited = deduped.slice(0, MAX_CHAPTERS);
    return limited.map((chapter, index) => {
        const next = limited[index + 1];
        const endMs = next
            ? next.startMs
            : totalDurationMs > chapter.startMs
              ? totalDurationMs
              : Infinity;
        return {
            ...chapter,
            endMs,
        };
    });
}

export function parseLrc(lrcText, translationText = '') {
    if (typeof lrcText !== 'string' || !lrcText.trim()) {
        return [];
    }
    const transMap = new Map();
    if (typeof translationText === 'string' && translationText.trim()) {
        for (const item of parseLrc(translationText)) {
            transMap.set(item.startMs, item.text);
        }
    }

    const lines = [];
    const tagRegex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
    for (const rawLine of lrcText.split(/\r?\n/)) {
        const matches = [...rawLine.matchAll(tagRegex)];
        if (matches.length === 0) {
            continue;
        }
        const text = rawLine.replace(tagRegex, '').trim();
        if (!text) {
            continue;
        }
        for (const match of matches) {
            const min = Number.parseInt(match[1], 10);
            const sec = Number.parseInt(match[2], 10);
            const fracRaw = match[3] || '0';
            const ms = Number.parseInt(fracRaw.padEnd(3, '0').slice(0, 3), 10);
            if (!Number.isInteger(min) || !Number.isInteger(sec) || !Number.isInteger(ms)) {
                continue;
            }
            const startMs = (min * 60 + sec) * 1000 + ms;
            const translation = transMap.get(startMs);
            lines.push({
                startMs,
                text: text.slice(0, 2000),
                ...(translation ? { translation: translation.slice(0, 2000) } : {}),
            });
        }
    }
    lines.sort((a, b) => a.startMs - b.startMs);
    return lines;
}

export async function fetchSongLrc(title, artist = '', fetchImpl = fetch) {
    const query = `${title} ${artist}`.trim();
    if (!query) {
        return [];
    }

    let lastError = null;
    // 1. 优先查询 LRCLIB（公开无鉴权、同步 LRC 质量高）
    try {
        const lrcLibUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(query)}`;
        const response = await fetchImpl(lrcLibUrl, {
            headers: { 'User-Agent': DEFAULT_USER_AGENT },
        });
        if (response.ok) {
            const list = await response.json();
            if (Array.isArray(list)) {
                const hit = list.find(
                    (item) => typeof item?.syncedLyrics === 'string' && item.syncedLyrics.trim(),
                );
                if (hit) {
                    const parsed = parseLrc(hit.syncedLyrics);
                    if (parsed.length > 0) {
                        return parsed;
                    }
                }
            }
        }
    } catch (error) {
        lastError = error;
    }

    // 2. 回退网易云公开搜索与歌词接口（中文曲目覆盖率高）
    try {
        const searchUrl = `https://music.163.com/api/search/get/web?s=${encodeURIComponent(query)}&type=1&limit=3`;
        const searchRes = await fetchImpl(searchUrl, {
            headers: {
                'User-Agent': DEFAULT_USER_AGENT,
                Referer: 'https://music.163.com/',
            },
        });
        if (searchRes.ok) {
            const searchJson = await searchRes.json();
            const songId = searchJson?.result?.songs?.[0]?.id;
            if (songId) {
                const lyricUrl = `https://music.163.com/api/song/lyric?id=${encodeURIComponent(songId)}&lv=1&tv=1`;
                const lyricRes = await fetchImpl(lyricUrl, {
                    headers: {
                        'User-Agent': DEFAULT_USER_AGENT,
                        Referer: 'https://music.163.com/',
                    },
                });
                if (lyricRes.ok) {
                    const lyricJson = await lyricRes.json();
                    const lrc = lyricJson?.lrc?.lyric || '';
                    const tlyric = lyricJson?.tlyric?.lyric || '';
                    const parsed = parseLrc(lrc, tlyric);
                    if (parsed.length > 0) {
                        return parsed;
                    }
                }
            }
        }
    } catch (error) {
        lastError = error;
    }

    return lastError ? [] : [];
}

async function mapWithConcurrency(items, limit, worker) {
    const results = new Array(items.length);
    let cursor = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (cursor < items.length) {
            const index = cursor++;
            results[index] = await worker(items[index], index);
        }
    });
    await Promise.all(runners);
    return results;
}

export function stitchChapterLyrics(chapters, chapterLinesList, source = PROVIDER) {
    const lines = [];
    for (let i = 0; i < chapters.length; i += 1) {
        const chapter = chapters[i];
        lines.push({
            startMs: chapter.startMs,
            text: `♪ ${chapter.rawTitle}`.slice(0, 2000),
        });
        const songLines = Array.isArray(chapterLinesList[i]) ? chapterLinesList[i] : [];
        for (const line of songLines) {
            const shiftedStart = chapter.startMs + line.startMs;
            if (shiftedStart >= chapter.endMs) {
                break;
            }
            const shiftedEnd =
                line.endMs !== undefined
                    ? Math.min(chapter.startMs + line.endMs, chapter.endMs)
                    : undefined;
            lines.push({
                startMs: shiftedStart,
                ...(shiftedEnd !== undefined && shiftedEnd >= shiftedStart ? { endMs: shiftedEnd } : {}),
                text: line.text,
                ...(line.translation ? { translation: line.translation } : {}),
            });
        }
    }
    if (lines.length === 0) {
        return null;
    }
    lines.sort((a, b) => a.startMs - b.startMs);
    return {
        version: 1,
        source,
        timing: 'line',
        offsetMs: 0,
        lines,
    };
}

export async function buildCompilationLyrics(
    description,
    totalDurationMs = 0,
    { fetchImpl = fetch, songLrcFetcher = fetchSongLrc, source = PROVIDER } = {},
) {
    const chapters = parseChapterTimestamps(description, totalDurationMs);
    if (chapters.length < 2) {
        return null;
    }
    const chapterLinesList = await mapWithConcurrency(chapters, CONCURRENCY, (chapter) =>
        songLrcFetcher(chapter.title, chapter.artist, fetchImpl).catch(() => []),
    );
    return stitchChapterLyrics(chapters, chapterLinesList, source);
}

function safeCacheFilename(trackId) {
    return String(trackId || '')
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .slice(0, 120);
}

export function createLyricsCache(dataDir) {
    const baseDir =
        typeof dataDir === 'string' && dataDir.trim()
            ? dataDir.trim()
            : path.join(os.tmpdir(), 'rhine-rymusic');
    const cacheDir = path.join(baseDir, 'lyrics-cache');

    function get(trackId) {
        const name = safeCacheFilename(trackId);
        if (!name) {
            return null;
        }
        const filePath = path.join(cacheDir, `${name}.json`);
        try {
            const raw = fs.readFileSync(filePath, 'utf8');
            const parsed = JSON.parse(raw);
            if (
                parsed &&
                typeof parsed.cachedAt === 'number' &&
                Date.now() - parsed.cachedAt < CACHE_TTL_MS &&
                parsed.doc &&
                Array.isArray(parsed.doc.lines) &&
                parsed.doc.lines.length > 0
            ) {
                return parsed.doc;
            }
            return null;
        } catch (error) {
            if (error?.code === 'ENOENT' || error instanceof SyntaxError) {
                return null;
            }
            return null;
        }
    }

    function set(trackId, doc) {
        const name = safeCacheFilename(trackId);
        if (!name || !doc || !Array.isArray(doc.lines) || doc.lines.length === 0) {
            return;
        }
        try {
            fs.mkdirSync(cacheDir, { recursive: true });
            const filePath = path.join(cacheDir, `${name}.json`);
            const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
            fs.writeFileSync(
                tempPath,
                JSON.stringify({ cachedAt: Date.now(), doc }),
                'utf8',
            );
            fs.renameSync(tempPath, filePath);
        } catch (error) {
            if (error?.code === 'ENOSPC' || error?.code === 'EACCES' || error?.code === 'EPERM') {
                return false;
            }
            return false;
        }
    }

    return {
        cacheDir,
        get,
        set,
    };
}
