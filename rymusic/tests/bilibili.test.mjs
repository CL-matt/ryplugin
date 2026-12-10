import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createBilibiliApi } from '../src/bilibili/api.mjs';
import { findBrowserExecutable } from '../src/bilibili/browser.mjs';
import { create } from '../src/bilibili/index.mjs';
import { createMediaProxy } from '../src/bilibili/proxy.mjs';
import { getMixinKey, resetWbiCache, signWbiParams } from '../src/bilibili/wbi.mjs';

const require = createRequire(import.meta.url);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const rhineModels = require(
    path.resolve(testDir, '../../../Rhine-Music-Database/MusicBridge/plugins/sdk/models.cjs'),
);

const manifest = require('../manifest.json');

test('WBI 签名生成稳定的 mixin_key、过滤特殊字符并计算 w_rid', () => {
    const imgKey = '7cd084941338484aae1ad9425b84077c';
    const subKey = '4932caff0ff746eab6f01bf08b70ac45';
    assert.equal(getMixinKey(imgKey + subKey), 'ea1db124af3c7062474693fa704f4ff8');
    const signed = signWbiParams(
        { foo: "114!()'*" , bar: '514', baz: '1919810' },
        imgKey,
        subKey,
        1702204169,
    );
    assert.equal(
        signed,
        'bar=514&baz=1919810&foo=114&wts=1702204169&w_rid=6149fdadf571698ca7e6a567265cd0ee',
    );
});

test('本地媒体代理补齐 Referer 并原样转发 Range 与 206 响应', async () => {
    const payload = Buffer.from('0123456789');
    let receivedHeaders = null;
    const upstream = http.createServer((req, res) => {
        receivedHeaders = req.headers;
        const range = req.headers.range;
        if (range === 'bytes=2-5') {
            res.writeHead(206, {
                'Content-Type': 'audio/mp4',
                'Content-Range': 'bytes 2-5/10',
                'Content-Length': '4',
                'Accept-Ranges': 'bytes',
                ETag: '"test-etag"',
            });
            res.end(payload.subarray(2, 6));
            return;
        }
        res.writeHead(200, {
            'Content-Type': 'audio/mp4',
            'Content-Length': String(payload.length),
            'Accept-Ranges': 'bytes',
        });
        res.end(payload);
    });
    await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = upstream.address().port;

    const proxy = createMediaProxy();
    try {
        const proxyUrl = await proxy.registerUrl(`http://127.0.0.1:${upstreamPort}/audio.m4s`);
        const response = await fetch(proxyUrl, {
            headers: { Range: 'bytes=2-5' },
        });
        assert.equal(response.status, 206);
        assert.equal(response.headers.get('content-range'), 'bytes 2-5/10');
        assert.equal(response.headers.get('accept-ranges'), 'bytes');
        assert.equal(await response.text(), '2345');
        assert.equal(receivedHeaders.referer, 'https://www.bilibili.com/');
        assert.equal(receivedHeaders.range, 'bytes=2-5');

        const missing = await fetch(proxyUrl.replace(/\/stream\/.+$/, '/stream/00000000000000000000000000000000'));
        assert.equal(missing.status, 404);
    } finally {
        await proxy.close();
        await new Promise((resolve) => upstream.close(resolve));
    }
});

test('插件全部核心操作输出通过 Rhine models.cjs 校验', async () => {
    const mockApi = {
        async searchByType(keyword, searchType) {
            if (searchType === 'bili_user') {
                return {
                    numResults: 1,
                    result: [{ mid: 12345, uname: '测试 UP 主', upic: '//i0.hdslb.com/a.jpg', videos: 3 }],
                };
            }
            return {
                numResults: 1,
                result: [
                    {
                        bvid: 'BV1xx411c7mD',
                        aid: 1001,
                        title: '<em class="keyword">测试</em>歌曲',
                        author: '测试 UP 主',
                        mid: 12345,
                        pic: '//i0.hdslb.com/cover.jpg',
                        duration: '03:45',
                        pubdate: 1700000000,
                        play: 999,
                    },
                ],
            };
        },
        async getSearchSuggest() {
            return ['测试歌曲', '测试合集'];
        },
        async getVideoView(bvid) {
            return {
                bvid,
                cid: 111,
                title: '多 P 专辑视频',
                pic: 'https://i0.hdslb.com/cover.jpg',
                desc: '测试简介',
                pubdate: 1700000000,
                duration: 400,
                owner: { mid: 12345, name: '测试 UP 主' },
                pages: [
                    { cid: 111, page: 1, part: '第一首', duration: 180 },
                    { cid: 222, page: 2, part: '第二首', duration: 220 },
                ],
            };
        },
        async getPlayUrl(_bvid, _cid, { fnval }) {
            if (fnval === 1) {
                return {
                    quality: 80,
                    accept_quality: [80, 64, 32],
                    durl: [{ url: 'https://upos.bilivideo.com/video.mp4' }],
                };
            }
            return {
                dash: {
                    audio: [
                        { id: 30216, bandwidth: 64000, baseUrl: 'https://upos.bilivideo.com/64k.m4s' },
                        { id: 30280, bandwidth: 192000, baseUrl: 'https://upos.bilivideo.com/192k.m4s' },
                    ],
                },
            };
        },
        async getUserVideos() {
            return {
                page: { count: 1 },
                list: {
                    vlist: [
                        {
                            bvid: 'BV1xx411c7mD',
                            title: '投稿曲目',
                            author: '测试 UP 主',
                            mid: 12345,
                            pic: 'https://i0.hdslb.com/cover.jpg',
                            length: '04:00',
                            created: 1700000000,
                        },
                    ],
                },
            };
        },
        async getFavoriteResources() {
            return {
                info: { title: '公开收藏夹', media_count: 1, upper: { mid: 12345, name: '测试 UP 主' } },
                medias: [
                    {
                        bvid: 'BV1xx411c7mD',
                        title: '收藏曲目',
                        upper: { mid: 12345, name: '测试 UP 主' },
                        cover: 'https://i0.hdslb.com/cover.jpg',
                        duration: 210,
                        pubtime: 1700000000,
                    },
                ],
            };
        },
        async getPlayerSubtitles() {
            return {
                language: 'zh-CN',
                body: [
                    { from: 1.5, to: 3.2, content: '第一句字幕' },
                    { from: 4.0, to: 6.5, content: '第二句字幕' },
                ],
            };
        },
    };

    const proxy = createMediaProxy();
    try {
        const runtime = create({ manifest }, { api: mockApi, proxy });

        const searchResult = await runtime.dispatchNative('search', ['测试', 'song', 0]);
        rhineModels.assertValid('search', rhineModels.normalizePluginResult('search', searchResult));
        assert.equal(searchResult.items[0].title, '测试歌曲');
        assert.equal(searchResult.items[0].duration, 225000);

        const directBvSearch = await runtime.dispatchNative('search', ['https://www.bilibili.com/video/BV1xx411c7mD', 'song', 0]);
        rhineModels.assertValid('search', rhineModels.normalizePluginResult('search', directBvSearch));
        assert.equal(directBvSearch.items.length, 2);

        const detailResult = await runtime.dispatchNative('detail', [{ kind: 'song', id: 'BV1xx411c7mD' }]);
        rhineModels.assertValid('detail', rhineModels.normalizePluginResult('detail', detailResult));
        assert.equal(detailResult[1].length, 2);
        assert.equal(detailResult[1][1].id, 'BV1xx411c7mD_222');

        const playbackResult = await runtime.dispatchNative('playback', [detailResult[1][0], 'lossless', false]);
        rhineModels.assertValid('playback', playbackResult);
        assert.match(playbackResult.url, /^http:\/\/127\.0\.0\.1:\d+\/stream\/[a-f0-9]{32}\.m4a$/);
        assert.equal(playbackResult.tier, 'lossless');

        const mvResult = await runtime.dispatchNative('mv', [detailResult[1][0]]);
        rhineModels.assertValid('mv', mvResult);
        assert.match(mvResult.url, /^http:\/\/127\.0\.0\.1:\d+\/stream\/[a-f0-9]{32}\.mp4$/);
        assert.equal(mvResult.resolution, 1080);

        const mvVersionsResult = await runtime.dispatchNative('mvVersions', [detailResult[1][0]]);
        rhineModels.assertValid('mvVersions', mvVersionsResult);
        assert.equal(mvVersionsResult.versions[0].id, 'BV1xx411c7mD');

        const lyricsResult = await runtime.dispatchNative('lyrics', [detailResult[1][0]]);
        rhineModels.assertValid('lyrics', rhineModels.normalizeLyricsRomanization(lyricsResult));
        assert.equal(lyricsResult.lines.length, 2);
        assert.equal(lyricsResult.lines[0].startMs, 1500);

        const resolvedLink = await runtime.dispatchNative('resolveLink', ['https://www.bilibili.com/video/BV1xx411c7mD']);
        rhineModels.assertValid('resolveLink', resolvedLink);
        assert.deepEqual(resolvedLink, { provider: 'bilibili', kind: 'song', id: 'BV1xx411c7mD' });
    } finally {
        await proxy.close();
    }
});

test('接口遇到 HTTP 412 时触发无头浏览器刷新 Cookie 并自动重试', async () => {
    resetWbiCache();
    let apiAttempts = 0;
    let browserCalls = 0;
    let secondAttemptCookie = '';

    const mockFetch = async (url, init = {}) => {
        if (url === 'https://www.bilibili.com/') {
            return new Response('', {
                status: 200,
                headers: { 'set-cookie': 'b_nut=1700000000; Path=/' },
            });
        }
        if (url.includes('/x/frontend/finger/spi')) {
            return Response.json({ code: 0, data: { b_3: 'init-b3', b_4: 'init-b4' } });
        }
        if (url.includes('/GenWebTicket')) {
            return Response.json({ code: 0, data: { ticket: 'init-ticket' } });
        }
        if (url.includes('/x/web-interface/view')) {
            apiAttempts += 1;
            if (apiAttempts === 1) {
                return new Response('Precondition Failed', { status: 412 });
            }
            secondAttemptCookie = init.headers?.Cookie || '';
            return Response.json({ code: 0, data: { bvid: 'BV1xx411c7mD', title: '重试成功' } });
        }
        throw new Error(`Unexpected URL: ${url}`);
    };

    const api = createBilibiliApi({
        fetchImpl: mockFetch,
        browserFetcher: async () => {
            browserCalls += 1;
            return { buvid3: 'browser-b3', bili_ticket: 'browser-ticket' };
        },
    });

    const data = await api.getVideoView('BV1xx411c7mD');
    assert.equal(data.title, '重试成功');
    assert.equal(browserCalls, 1);
    assert.equal(apiAttempts, 2);
    assert.match(secondAttemptCookie, /buvid3=browser-b3/);
    assert.match(secondAttemptCookie, /bili_ticket=browser-ticket/);
    resetWbiCache();
});

test('扫码登录、账号信息与收藏夹歌单输出通过 Rhine models.cjs 校验', async () => {
    let acceptedCookieJson = '';
    const mockHost = {
        manifest,
        cookies: () => ({ SESSDATA: 'sess-token', DedeUserID: '12345', bili_jct: 'csrf-token' }),
        acceptCookies(value) {
            acceptedCookieJson = value;
        },
    };
    const mockApi = {
        async generateQrCode() {
            return { qrcode_key: 'qr-key-1', url: 'https://passport.bilibili.com/h5-app/passport/login/scan?navhide=1' };
        },
        async pollQrCode() {
            return {
                code: 0,
                message: '',
                setCookies: ['SESSDATA=new-sess; Path=/', 'DedeUserID=12345; Path=/'],
            };
        },
        async getNavAccount() {
            return { isLogin: true, mid: 12345, uname: '测试用户' };
        },
        async getCreatedFavFolders() {
            return {
                list: [
                    { id: 1001, mid: 12345, title: '默认收藏夹', attr: 0, media_count: 12 },
                    { id: 1002, mid: 12345, title: '听歌专用', attr: 2, media_count: 5 },
                ],
            };
        },
        async getCollectedFavFolders() {
            return {
                list: [
                    {
                        id: 2001,
                        type: 21,
                        title: '订阅音乐合集',
                        media_count: 8,
                        upper: { mid: 99999, name: '其他 UP 主' },
                    },
                ],
            };
        },
        async getSeasonArchives() {
            return {
                meta: { name: '订阅音乐合集', total: 1, cover: 'https://i0.hdslb.com/s.jpg' },
                archives: [
                    { bvid: 'BV1xx411c7mD', title: '合集曲目 1', duration: 200, pic: 'https://i0.hdslb.com/c.jpg' },
                ],
            };
        },
    };

    const runtime = create(mockHost, { api: mockApi });

    const begin = await runtime.dispatchNative('loginBegin', ['qr']);
    assert.equal(begin.token, 'qr-key-1');
    assert.match(begin.qrText, /^https:\/\//);

    const poll = await runtime.dispatchNative('loginPoll', ['qr-key-1']);
    assert.equal(poll.status, 'confirmed');
    assert.deepEqual(JSON.parse(acceptedCookieJson), ['SESSDATA=new-sess; Path=/', 'DedeUserID=12345; Path=/']);

    const account = await runtime.dispatchNative('account', []);
    rhineModels.assertValid('account', account);
    assert.deepEqual(account, { uid: '12345', nickname: '测试用户' });

    const playlists = await runtime.dispatchNative('userPlaylists', ['12345']);
    rhineModels.assertValid('userPlaylists', rhineModels.normalizePluginResult('userPlaylists', playlists));
    assert.equal(playlists.items.length, 3);
    assert.equal(playlists.items[0].creatorID, '12345');
    assert.equal(playlists.items[0].isDefault, true);
    assert.equal(playlists.items[2].id, 'season_99999_2001');
    assert.equal(playlists.items[2].creatorID, '99999');

    const seasonDetail = await runtime.dispatchNative('detail', [{ kind: 'playlist', id: 'season_99999_2001' }]);
    rhineModels.assertValid('detail', rhineModels.normalizePluginResult('detail', seasonDetail));
    assert.equal(seasonDetail[1].length, 1);
    assert.equal(seasonDetail[1][0].title, '合集曲目 1');
});

test('本地代理将开放式 Range 改写为闭区间以绕过上游 403', async () => {
    const payload = Buffer.from('abcdefghij');
    const upstream = http.createServer((req, res) => {
        const range = req.headers.range || '';
        const bounded = /^bytes=(\d+)-(\d+)$/.exec(range);
        if (!bounded) {
            res.writeHead(403, { 'Content-Type': 'text/html' });
            res.end('Forbidden open range');
            return;
        }
        const start = Number.parseInt(bounded[1], 10);
        const end = Number.parseInt(bounded[2], 10);
        const slice = payload.subarray(start, end + 1);
        res.writeHead(206, {
            'Content-Type': 'video/mp4',
            'Content-Range': `bytes ${start}-${end}/${payload.length}`,
            'Content-Length': String(slice.length),
            'Accept-Ranges': 'bytes',
        });
        res.end(slice);
    });
    await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = upstream.address().port;

    const proxy = createMediaProxy();
    try {
        const proxyUrl = await proxy.registerUrl(`http://127.0.0.1:${upstreamPort}/dash.m4s`);
        const openRes = await fetch(proxyUrl, { headers: { Range: 'bytes=0-' } });
        assert.equal(openRes.status, 206);
        assert.equal(openRes.headers.get('content-range'), 'bytes 0-9/10');
        assert.equal(await openRes.text(), 'abcdefghij');

        const seekRes = await fetch(proxyUrl, { headers: { Range: 'bytes=4-' } });
        assert.equal(seekRes.status, 206);
        assert.equal(seekRes.headers.get('content-range'), 'bytes 4-9/10');
        assert.equal(await seekRes.text(), 'efghij');
    } finally {
        await proxy.close();
        await new Promise((resolve) => upstream.close(resolve));
    }
});

test('likedSongs、discover 与 categories 输出通过 Rhine models.cjs 校验', async () => {
    const mockHost = {
        manifest,
        cookies: () => ({ SESSDATA: 'sess', DedeUserID: '12345' }),
    };
    const mockApi = {
        async getCreatedFavFolders() {
            return { list: [{ id: 1001, mid: 12345, title: '默认收藏夹', attr: 0, media_count: 1 }] };
        },
        async getFavoriteResources() {
            return {
                info: { media_count: 1 },
                medias: [
                    {
                        bvid: 'BV1xx411c7mD',
                        title: '默认收藏曲目',
                        upper: { mid: 12345, name: '测试 UP 主' },
                        cover: 'https://i0.hdslb.com/c.jpg',
                        duration: 180,
                        pubtime: 1700000000,
                    },
                ],
            };
        },
        async getMusicRanking() {
            return {
                list: [
                    {
                        bvid: 'BV1xx411c7mD',
                        cid: 111,
                        title: '音乐区热歌',
                        owner: { mid: 12345, name: '测试 UP 主' },
                        pic: 'https://i0.hdslb.com/r.jpg',
                        duration: 210,
                        pubdate: 1700000000,
                        stat: { view: 123456 },
                    },
                ],
            };
        },
        async getPopularVideos() {
            return {
                no_more: false,
                list: [
                    {
                        bvid: 'BV1xx411c7mD',
                        cid: 222,
                        title: '综合热门视频',
                        owner: { mid: 12345, name: '测试 UP 主' },
                        pic: 'https://i0.hdslb.com/p.jpg',
                        duration: 195,
                        pubdate: 1700000000,
                        stat: { view: 987654 },
                    },
                ],
            };
        },
    };

    const runtime = create(mockHost, { api: mockApi });
    const liked = await runtime.dispatchNative('likedSongs', [0]);
    rhineModels.assertValid('likedSongs', rhineModels.normalizePluginResult('likedSongs', liked));
    assert.equal(liked.items[0].title, '默认收藏曲目');

    const musicDiscover = await runtime.dispatchNative('discover', ['music', 0]);
    rhineModels.assertValid('discover', rhineModels.normalizePluginResult('discover', musicDiscover));
    assert.equal(musicDiscover.items[0].title, '音乐区热歌');

    const popularDiscover = await runtime.dispatchNative('discover', ['popular', 0]);
    rhineModels.assertValid('discover', rhineModels.normalizePluginResult('discover', popularDiscover));
    assert.equal(popularDiscover.items[0].title, '综合热门视频');
    assert.equal(popularDiscover.more, true);

    const categories = await runtime.dispatchNative('categories', []);
    rhineModels.assertValid('categories', categories);
    assert.equal(categories.length, 2);
});

test('无头浏览器探测按 preference 切换默认浏览器并支持自定义路径', () => {
    const installed = new Set([
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
        'D:\\Custom\\browser.exe',
    ]);
    const exists = (p) => installed.has(p);

    assert.equal(
        findBrowserExecutable({}, 'win32', 'auto', exists),
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    );
    assert.equal(
        findBrowserExecutable({}, 'win32', 'chrome', exists),
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    );
    assert.equal(
        findBrowserExecutable({}, 'win32', 'brave', exists),
        'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    );
    assert.equal(
        findBrowserExecutable({ RHINE_BROWSER_EXECUTABLE: 'D:\\Custom\\browser.exe' }, 'win32', 'chrome', exists),
        'D:\\Custom\\browser.exe',
    );
});
