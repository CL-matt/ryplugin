import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { create } from '../src/index.mjs';

const require = createRequire(import.meta.url);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const rhineModels = require(
    path.resolve(testDir, '../../../Rhine-Music-Database/MusicBridge/plugins/sdk/models.cjs'),
);
const manifest = require('../manifest.json');

function makeMockBili() {
    return {
        async dispatchNative(operation) {
            if (operation === 'search') {
                return {
                    items: [
                        {
                            provider: 'bilibili',
                            kind: 'song',
                            id: 'BV1xx411c7mD_111',
                            key: 'bilibili:song:BV1xx411c7mD_111',
                            title: 'B 站测试歌曲',
                            artist: 'B 站 UP 主',
                            artists: [{ id: '100', name: 'B 站 UP 主' }],
                            duration: 200000,
                            mvID: 'BV1xx411c7mD',
                        },
                    ],
                    rawCount: 1,
                    total: 1,
                    more: false,
                };
            }
            if (operation === 'userPlaylists') {
                return {
                    items: [
                        {
                            provider: 'bilibili',
                            kind: 'playlist',
                            id: '555',
                            key: 'bilibili:playlist:555',
                            title: 'B 站云收藏夹',
                            artist: '测试用户',
                            artists: [{ id: '12345', name: '测试用户' }],
                            creatorID: '12345',
                            trackCount: 3,
                            owned: true,
                        },
                    ],
                    rawCount: 1,
                    total: 1,
                    more: false,
                };
            }
            if (operation === 'playback') {
                throw Object.assign(new Error('B 站音频不可用'), { code: 404 });
            }
            return {};
        },
        async dispose() {},
    };
}

function makeMockYt() {
    const ytTrack = {
        provider: 'rymusic',
        kind: 'song',
        id: 'yt_dQw4w9WgXcQ',
        key: 'rymusic:song:yt_dQw4w9WgXcQ',
        title: 'YouTube Test Song',
        artist: 'YT Artist',
        artists: [{ id: 'yt_ch_abc', name: 'YT Artist' }],
        duration: 212000,
        mvID: 'yt_dQw4w9WgXcQ',
        extensions: { platform: 'youtube', videoId: 'dQw4w9WgXcQ' },
    };
    return {
        async searchYoutube() {
            return [ytTrack];
        },
        async getYoutubeTrack() {
            return ytTrack;
        },
        async getYoutubePlaylistDetail() {
            return [
                {
                    provider: 'rymusic',
                    kind: 'playlist',
                    id: 'yt_pl_PL123',
                    key: 'rymusic:playlist:yt_pl_PL123',
                    title: 'YT Playlist',
                    artist: 'YouTube',
                    artists: [{ id: '', name: 'YouTube' }],
                    trackCount: 1,
                },
                [ytTrack],
                [ytTrack.id],
            ];
        },
        async resolveYoutubePlayback() {
            return {
                url: 'https://rr1---sn-example.googlevideo.com/videoplayback?id=1',
                tier: 'hq',
                qualityId: 'hq',
                providerTier: 'aac',
                format: 'm4a',
                bitrate: 128000,
            };
        },
        async resolveYoutubeMv() {
            return {
                id: 'yt_dQw4w9WgXcQ',
                title: 'YouTube Test Song',
                url: 'https://rr1---sn-example.googlevideo.com/mv.mp4',
                resolution: 720,
                availableResolutions: [720],
            };
        },
        async getYoutubeLyrics() {
            return null;
        },
    };
}

test('rymusic 统一搜索、链接解析、跨平台喜欢、本地混排歌单与替代音源全部通过 models.cjs 校验', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rymusic-test-'));
    try {
        const mockHost = {
            manifest,
            cookies: () => ({ SESSDATA: 'sess', DedeUserID: '12345' }),
            env: () => ({ RHINE_RYMUSIC_DATA_DIR: tempDir }),
        };
        const runtime = create(mockHost, {
            dataDir: tempDir,
            bili: makeMockBili(),
            yt: makeMockYt(),
        });

        const searchResult = await runtime.dispatchNative('search', ['测试', 'song', 0]);
        rhineModels.assertValid('search', rhineModels.normalizePluginResult('search', searchResult));
        assert.equal(searchResult.items.length, 2);
        assert.equal(searchResult.items[0].id, 'bili_BV1xx411c7mD_111');
        assert.equal(searchResult.items[1].id, 'yt_dQw4w9WgXcQ');

        const ytLink = await runtime.dispatchNative('resolveLink', ['https://youtu.be/dQw4w9WgXcQ']);
        rhineModels.assertValid('resolveLink', ytLink);
        assert.deepEqual(ytLink, { provider: 'rymusic', kind: 'song', id: 'yt_dQw4w9WgXcQ' });

        const biliLink = await runtime.dispatchNative('resolveLink', ['https://www.bilibili.com/video/BV1xx411c7mD']);
        rhineModels.assertValid('resolveLink', biliLink);
        assert.deepEqual(biliLink, { provider: 'rymusic', kind: 'song', id: 'bili_BV1xx411c7mD' });

        // 点赞 B 站与 YouTube 两首曲目，验证同时出现在统一的 likedSongs 中
        const likeBili = await runtime.dispatchNative('mutate', ['/like', { id: 'bili_BV1xx411c7mD_111', like: true }]);
        rhineModels.assertValid('mutate', likeBili);
        const likeYt = await runtime.dispatchNative('mutate', ['/like', { id: 'yt_dQw4w9WgXcQ', like: true }]);
        rhineModels.assertValid('mutate', likeYt);

        const liked = await runtime.dispatchNative('likedSongs', [0]);
        rhineModels.assertValid('likedSongs', rhineModels.normalizePluginResult('likedSongs', liked));
        assert.equal(liked.items.length, 2);

        const likedState = await runtime.dispatchNative('likedState', [['bili_BV1xx411c7mD_111', 'yt_dQw4w9WgXcQ', 'yt_other']]);
        rhineModels.assertValid('likedState', likedState);
        assert.equal(likedState['bili_BV1xx411c7mD_111'], 'subscribed');
        assert.equal(likedState['yt_dQw4w9WgXcQ'], 'subscribed');
        assert.equal(likedState['yt_other'], 'not-subscribed');

        // 创建本地混排歌单并同时加入 B 站与 YouTube 歌曲
        const created = await runtime.dispatchNative('mutate', ['/playlist/create', { name: '我的混排歌单' }]);
        rhineModels.assertValid('mutate', created);
        const pid = created.item.id;
        assert.match(pid, /^local_pl_/);

        await runtime.dispatchNative('mutate', ['/playlist/tracks', { pid, tracks: 'bili_BV1xx411c7mD_111', op: 'add' }]);
        await runtime.dispatchNative('mutate', ['/playlist/tracks', { pid, tracks: 'yt_dQw4w9WgXcQ', op: 'add' }]);

        const detail = await runtime.dispatchNative('detail', [{ kind: 'playlist', id: pid }]);
        rhineModels.assertValid('detail', rhineModels.normalizePluginResult('detail', detail));
        assert.equal(detail[1].length, 2);

        const playlists = await runtime.dispatchNative('userPlaylists', ['12345']);
        rhineModels.assertValid('userPlaylists', rhineModels.normalizePluginResult('userPlaylists', playlists));
        assert.equal(playlists.items.length, 2);
        assert.equal(playlists.items[0].id, pid);
        assert.equal(playlists.items[1].id, 'bili_fav_555');

        // 测试跨平台替代音源：B 站失败且 alternative=true 时自动切到 YouTube
        const altPlayback = await runtime.dispatchNative('playback', [searchResult.items[0], 'hq', true]);
        rhineModels.assertValid('playback', altPlayback);
        assert.match(altPlayback.url, /googlevideo\.com/);
    } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
    }
});

test('rymusic 支持 YouTube TV 设备码授权、令牌持久化与独立/双端账号状态', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rymusic-yt-auth-'));
    let acceptedCookieJson = '';
    let pollCount = 0;
    try {
        const mockHost = {
            manifest,
            cookies: () => ({}),
            env: () => ({ RHINE_RYMUSIC_DATA_DIR: tempDir }),
            acceptCookies(value) {
                acceptedCookieJson = value;
            },
        };
        const mockBiliUnauth = {
            async dispatchNative(operation) {
                if (operation === 'account') {
                    throw Object.assign(new Error('未登录'), { code: 401, authExpired: true });
                }
                return {};
            },
            async dispose() {},
        };
        const mockYtAuth = {
            ...makeMockYt(),
            async beginYoutubeDeviceAuth(_host, store) {
                this._store = store;
                return {
                    token: 'yt_dev_testtoken',
                    qrText: 'https://www.google.com/device?user_code=ABCD-EFGH',
                    userCode: 'ABCD-EFGH',
                    pollIntervalMs: 3000,
                };
            },
            pollYoutubeDeviceAuth() {
                pollCount += 1;
                if (pollCount === 1) {
                    return { code: 86101, status: 'waiting', message: '等待确认' };
                }
                this._store.writeYtOAuthTokens({
                    access_token: 'ya29.test',
                    refresh_token: '1//test-refresh',
                    expiry_date: '2026-12-31T00:00:00.000Z',
                });
                return { code: 200, status: 'confirmed' };
            },
            cancelYoutubeDeviceAuth() {},
            signOutYoutube(store) {
                store.clearYtOAuthTokens();
            },
        };

        const runtime = create(mockHost, {
            dataDir: tempDir,
            bili: mockBiliUnauth,
            yt: mockYtAuth,
        });

        const begin = await runtime.dispatchNative('loginBegin', ['yt-device']);
        assert.equal(begin.token, 'yt_dev_testtoken');
        assert.match(begin.qrText, /google\.com\/device\?user_code=ABCD-EFGH/);

        const waitRes = await runtime.dispatchNative('loginPoll', ['yt_dev_testtoken']);
        assert.equal(waitRes.status, 'waiting');

        const okRes = await runtime.dispatchNative('loginPoll', ['yt_dev_testtoken']);
        assert.equal(okRes.status, 'confirmed');
        assert.match(acceptedCookieJson, /YT_OAUTH_AUTH=1/);

        const ytOnlyAccount = await runtime.dispatchNative('account', []);
        rhineModels.assertValid('account', ytOnlyAccount);
        assert.deepEqual(ytOnlyAccount, { uid: 'yt-oauth', nickname: 'YouTube 已授权' });

        await runtime.dispatchNative('logout', []);
        await assert.rejects(() => runtime.dispatchNative('account', []), { code: 401 });
    } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
    }
});

test('rymusic 支持网易云与 QQ 公开歌单/单曲链接导入并自动匹配 B 站/YouTube 音源播放', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rymusic-ext-'));
    try {
        const mockHost = {
            manifest,
            cookies: () => ({ SESSDATA: 'sess', DedeUserID: '12345' }),
            env: () => ({ RHINE_RYMUSIC_DATA_DIR: tempDir }),
        };
        const ncmTrack = {
            provider: 'rymusic',
            kind: 'song',
            id: 'ncm_song_10086',
            key: 'rymusic:song:ncm_song_10086',
            title: '晴天',
            artist: '周杰伦',
            artists: [{ id: 'ncm_ar_6452', name: '周杰伦' }],
            album: '叶惠美',
            cover: 'https://p1.music.126.net/cover.jpg',
            duration: 269000,
            extensions: { platform: 'external', source: 'netease', sourceId: '10086' },
        };
        const mockExternal = {
            async fetchNeteasePlaylist(id) {
                return [
                    {
                        provider: 'rymusic',
                        kind: 'playlist',
                        id: `ncm_pl_${id}`,
                        key: `rymusic:playlist:ncm_pl_${id}`,
                        title: '我的网易云公开歌单',
                        artist: '网易云用户',
                        artists: [{ id: '', name: '网易云用户' }],
                        cover: 'https://p1.music.126.net/cover.jpg',
                        trackCount: 1,
                        owned: false,
                    },
                    [ncmTrack],
                    [ncmTrack.id],
                ];
            },
            async fetchNeteaseSong() {
                return ncmTrack;
            },
            async fetchQqPlaylist() {
                return [];
            },
            async fetchQqSong() {
                return ncmTrack;
            },
        };

        const runtime = create(mockHost, {
            dataDir: tempDir,
            bili: makeMockBili(),
            yt: makeMockYt(),
            external: mockExternal,
        });

        const ncmLink = await runtime.dispatchNative('resolveLink', [
            'https://music.163.com/#/playlist?id=123456',
        ]);
        rhineModels.assertValid('resolveLink', ncmLink);
        assert.deepEqual(ncmLink, { provider: 'rymusic', kind: 'playlist', id: 'ncm_pl_123456' });

        const qqLink = await runtime.dispatchNative('resolveLink', [
            'https://y.qq.com/n/ryqq/playlist/987654',
        ]);
        rhineModels.assertValid('resolveLink', qqLink);
        assert.deepEqual(qqLink, { provider: 'rymusic', kind: 'playlist', id: 'qq_pl_987654' });

        const detail = await runtime.dispatchNative('detail', [ncmLink]);
        rhineModels.assertValid('detail', rhineModels.normalizePluginResult('detail', detail));
        assert.equal(detail[1][0].id, 'ncm_song_10086');

        // 点播导入的网易云曲目（mock B 站 playback 抛错，自动回退 YouTube 匹配播放）
        const playback = await runtime.dispatchNative('playback', [detail[1][0], 'hq', false]);
        rhineModels.assertValid('playback', playback);
        assert.match(playback.url, /googlevideo\.com/);

        // 歌词返回 null，交由宿主跨插件歌词补全
        const lyrics = await runtime.dispatchNative('lyrics', [detail[1][0]]);
        assert.equal(lyrics, null);
    } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
    }
});

test('rymusic 支持优先音频流档位与单曲多版本选择记忆', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rymusic-prefer-'));
    const playbackCalls = [];
    try {
        const mockHost = {
            manifest,
            cookies: () => ({ SESSDATA: 'sess', DedeUserID: '12345' }),
            env: () => ({ RHINE_RYMUSIC_DATA_DIR: tempDir }),
        };
        const ncmTrack = {
            provider: 'rymusic',
            kind: 'song',
            id: 'ncm_song_20001',
            key: 'rymusic:song:ncm_song_20001',
            title: '夜曲',
            artist: '周杰伦',
            artists: [{ id: 'ncm_ar_6452', name: '周杰伦' }],
            duration: 226000,
            extensions: { platform: 'external', source: 'netease', sourceId: '20001' },
        };
        const studioBili = {
            provider: 'bilibili',
            kind: 'song',
            id: 'BV1studio0001',
            key: 'bilibili:song:BV1studio0001',
            title: '周杰伦 - 夜曲 官方原版 MV',
            artist: '官方频道',
            artists: [{ id: '1', name: '官方频道' }],
            duration: 226000,
        };
        const liveBili = {
            provider: 'bilibili',
            kind: 'song',
            id: 'BV1live000002',
            key: 'bilibili:song:BV1live000002',
            title: '周杰伦 - 夜曲 演唱会 Live 现场版',
            artist: '现场合集',
            artists: [{ id: '2', name: '现场合集' }],
            duration: 230000,
        };
        const mockBiliMulti = {
            async dispatchNative(operation, args) {
                if (operation === 'search') {
                    return { items: [studioBili, liveBili], rawCount: 2, total: 2, more: false };
                }
                if (operation === 'playback') {
                    const [ref, qualityId] = args;
                    playbackCalls.push({ id: ref.id, qualityId });
                    return {
                        url: `http://127.0.0.1:9999/stream/${ref.id}.m4a`,
                        tier: qualityId === 'dolby' ? 'hires' : 'hq',
                        qualityId,
                        format: 'm4a',
                    };
                }
                return {};
            },
            async dispose() {},
        };
        const mockExternal = {
            async fetchNeteaseSong() {
                return ncmTrack;
            },
            async fetchNeteasePlaylist() {
                return [];
            },
            async fetchQqPlaylist() {
                return [];
            },
            async fetchQqSong() {
                return ncmTrack;
            },
        };

        const runtime = create(mockHost, {
            dataDir: tempDir,
            bili: mockBiliMulti,
            yt: makeMockYt(),
            external: mockExternal,
        });

        // 1. 无记忆时，bili-live 优先命中 Live 现场版
        const livePlay = await runtime.dispatchNative('playback', [ncmTrack, 'bili-live', false]);
        assert.match(livePlay.url, /BV1live000002/);

        // 2. 无记忆时，dolby 优先命中原版并传递 dolby 档位
        const dolbyPlay = await runtime.dispatchNative('playback', [ncmTrack, 'dolby', false]);
        assert.match(dolbyPlay.url, /BV1studio0001/);
        assert.equal(playbackCalls[playbackCalls.length - 1].qualityId, 'dolby');

        // 3. 打开单曲详情列出 B 站多个版本与 YouTube 候选，播放其中一个后自动记忆
        const detail = await runtime.dispatchNative('detail', [{ kind: 'song', id: 'ncm_song_20001' }]);
        rhineModels.assertValid('detail', rhineModels.normalizePluginResult('detail', detail));
        assert.equal(detail[1].length, 3);
        const chosenCandidate = detail[1].find((item) => item.id === 'bili_BV1live000002');
        assert.ok(chosenCandidate);
        assert.equal(chosenCandidate.extensions.preferredFor, 'ncm_song_20001');

        await runtime.dispatchNative('playback', [chosenCandidate, 'hq', false]);

        // 4. 后续直接播放 ncm_song_20001（即使选 hq），优先使用用户刚才选定的 Live 版本
        const rememberedPlay = await runtime.dispatchNative('playback', [ncmTrack, 'hq', false]);
        assert.match(rememberedPlay.url, /BV1live000002/);

        // 5. 切换为 yt-first 时优先播放 YouTube 音频流
        const ytFirstPlay = await runtime.dispatchNative('playback', [ncmTrack, 'yt-first', false]);
        assert.match(ytFirstPlay.url, /googlevideo\.com/);
    } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
    }
});

test('rymusic 自动解析合集简介时间戳、拼接歌词并持久化磁盘缓存', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rymusic-lrc-'));
    let fetcherCalls = 0;
    try {
        const mockHost = {
            manifest,
            cookies: () => ({}),
            env: () => ({ RHINE_RYMUSIC_DATA_DIR: tempDir }),
        };
        const compilationDescription = [
            '周杰伦精选合集：',
            '00:00 晴天 - 周杰伦',
            '[04:30] 夜曲 - 周杰伦',
            '08:15 稻香',
        ].join('\n');

        const mockSongLrcFetcher = async (title) => {
            fetcherCalls += 1;
            if (title === '晴天') {
                return [
                    { startMs: 10000, text: '故事的小黄花' },
                    { startMs: 300000, text: '超出章节应被裁剪' },
                ];
            }
            if (title === '夜曲') {
                return [{ startMs: 5000, text: '一群嗜血的蚂蚁' }];
            }
            return [];
        };

        const runtime = create(mockHost, {
            dataDir: tempDir,
            bili: makeMockBili(),
            yt: makeMockYt(),
            songLrcFetcher: mockSongLrcFetcher,
        });

        const track = {
            id: 'bili_BV1mix0000001',
            title: '周杰伦合集',
            description: compilationDescription,
            duration: 600000,
        };

        const firstDoc = await runtime.dispatchNative('lyrics', [track]);
        rhineModels.assertValid('lyrics', rhineModels.normalizeLyricsRomanization(firstDoc));
        assert.equal(fetcherCalls, 3);
        assert.equal(firstDoc.lines[0].startMs, 0);
        assert.equal(firstDoc.lines[0].text, '♪ 晴天 - 周杰伦');
        assert.equal(firstDoc.lines[1].startMs, 10000);
        assert.equal(firstDoc.lines[1].text, '故事的小黄花');
        // 第二首起始 04:30 = 270000ms，偏移 5000ms = 275000ms，且 300000ms 的越界行已被裁剪
        assert.equal(firstDoc.lines.some((line) => line.text === '超出章节应被裁剪'), false);
        assert.equal(
            firstDoc.lines.some((line) => line.startMs === 275000 && line.text === '一群嗜血的蚂蚁'),
            true,
        );

        // 第二次调用直接命中磁盘缓存，不再发起网络请求
        const secondDoc = await runtime.dispatchNative('lyrics', [track]);
        assert.equal(fetcherCalls, 3);
        assert.deepEqual(secondDoc, firstDoc);
    } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
    }
});
