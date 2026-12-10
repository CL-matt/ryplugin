import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import { BILIBILI_REFERER, DEFAULT_USER_AGENT } from './wbi.mjs';

const MAX_ENTRIES = 256;
const ENTRY_TTL_MS = 2 * 60 * 60 * 1000;
const FORWARDED_RESPONSE_HEADERS = [
    'content-type',
    'content-length',
    'content-range',
    'accept-ranges',
    'etag',
    'last-modified',
    'cache-control',
];

let singletonProxy = null;

function parseContentRangeTotal(headerValue) {
    if (typeof headerValue !== 'string') {
        return -1;
    }
    const match = /^bytes \d+-\d+\/(\d+)$/i.exec(headerValue.trim());
    if (!match) {
        return -1;
    }
    const total = Number.parseInt(match[1], 10);
    return Number.isFinite(total) && total > 0 ? total : -1;
}

export function createMediaProxy({ fetchImpl = fetch } = {}) {
    const routes = new Map();
    let server = null;
    let listeningPromise = null;
    let port = 0;

    function pruneExpired(now = Date.now()) {
        for (const [token, entry] of routes) {
            if (entry.expiresAt <= now) {
                routes.delete(token);
            }
        }
        while (routes.size > MAX_ENTRIES) {
            const oldestKey = routes.keys().next().value;
            if (oldestKey === undefined) {
                break;
            }
            routes.delete(oldestKey);
        }
    }

    async function probeTotalSize(entry, baseHeaders, signal) {
        if (Number.isInteger(entry.totalSize) && entry.totalSize > 0) {
            return entry.totalSize;
        }
        for (const candidateUrl of entry.urls) {
            try {
                const probeRes = await fetchImpl(candidateUrl, {
                    method: 'GET',
                    headers: { ...baseHeaders, Range: 'bytes=0-0' },
                    signal,
                });
                const total = parseContentRangeTotal(probeRes.headers.get('content-range'));
                if (probeRes.body && typeof probeRes.body.cancel === 'function') {
                    await probeRes.body.cancel().catch((cancelError) => cancelError);
                }
                if (probeRes.status === 206 && total > 0) {
                    entry.totalSize = total;
                    entry.activeUrl = candidateUrl;
                    return total;
                }
            } catch (error) {
                if (error?.name === 'AbortError') {
                    throw error;
                }
                // 当前 CDN 节点探测失败，继续尝试下一个备用节点。
            }
        }
        return -1;
    }

    async function fetchWithFallback(entry, method, headers, signal) {
        const ordered = entry.activeUrl
            ? [entry.activeUrl, ...entry.urls.filter((u) => u !== entry.activeUrl)]
            : entry.urls;
        let lastResponse = null;
        let lastError = null;
        for (const candidateUrl of ordered) {
            try {
                const response = await fetchImpl(candidateUrl, {
                    method,
                    headers,
                    signal,
                });
                if (response.status === 200 || response.status === 206) {
                    entry.activeUrl = candidateUrl;
                    return response;
                }
                if (response.body && typeof response.body.cancel === 'function') {
                    await response.body.cancel().catch((cancelError) => cancelError);
                }
                lastResponse = response;
            } catch (error) {
                lastError = error;
                if (error?.name === 'AbortError') {
                    throw error;
                }
            }
        }
        if (lastResponse) {
            return lastResponse;
        }
        throw lastError || new Error('Upstream fetch failed');
    }

    async function handleRequest(req, res) {
        const method = req.method === 'HEAD' ? 'HEAD' : req.method === 'GET' ? 'GET' : '';
        if (!method) {
            res.writeHead(405, { Allow: 'GET, HEAD' });
            res.end();
            return;
        }
        const match = /^\/stream\/([a-f0-9]{32})(?:\.[a-z0-9]{1,8})?(?:\?.*)?$/i.exec(req.url || '');
        if (!match) {
            res.writeHead(404);
            res.end('Not Found');
            return;
        }
        const token = match[1];
        const entry = routes.get(token);
        if (!entry || entry.expiresAt <= Date.now()) {
            routes.delete(token);
            res.writeHead(404);
            res.end('Expired');
            return;
        }

        const baseHeaders = {
            Referer: entry.referer || BILIBILI_REFERER,
            'User-Agent': entry.userAgent || DEFAULT_USER_AGENT,
        };
        const headers = { ...baseHeaders };
        const clientRange = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';
        if (typeof req.headers['if-range'] === 'string' && req.headers['if-range'].trim()) {
            headers['If-Range'] = req.headers['if-range'].trim();
        }

        const controller = new AbortController();
        const abortUpstream = () => {
            if (!res.writableEnded) {
                controller.abort();
            }
        };
        res.on('close', abortUpstream);

        let synthesizedFullRange = false;
        const openEndedMatch = /^bytes=(\d+)-$/i.exec(clientRange);
        try {
            if (!clientRange) {
                // B 站部分 CDN 节点拒绝无 Range 或开放式 Range，先探测总长度再改为闭区间。
                const total = await probeTotalSize(entry, baseHeaders, controller.signal);
                if (total > 0) {
                    headers.Range = `bytes=0-${total - 1}`;
                    synthesizedFullRange = true;
                }
            } else if (openEndedMatch) {
                const start = Number.parseInt(openEndedMatch[1], 10);
                const total = await probeTotalSize(entry, baseHeaders, controller.signal);
                if (total > 0 && start < total) {
                    headers.Range = `bytes=${start}-${total - 1}`;
                } else {
                    headers.Range = clientRange;
                }
            } else {
                headers.Range = clientRange;
            }
        } catch (error) {
            res.off('close', abortUpstream);
            if (!res.headersSent) {
                res.writeHead(error?.name === 'AbortError' ? 499 : 502);
                res.end('Upstream probe failed');
            }
            return;
        }

        let upstream;
        try {
            upstream = await fetchWithFallback(entry, method, headers, controller.signal);
        } catch (error) {
            res.off('close', abortUpstream);
            if (!res.headersSent) {
                const status = error?.name === 'AbortError' ? 499 : 502;
                res.writeHead(status);
                res.end('Upstream fetch failed');
            }
            return;
        }

        const responseHeaders = {};
        for (const name of FORWARDED_RESPONSE_HEADERS) {
            const value = upstream.headers.get(name);
            if (value !== null) {
                responseHeaders[name] = value;
            }
        }
        if (entry.contentType) {
            responseHeaders['content-type'] = entry.contentType;
        }
        if (!responseHeaders['accept-ranges']) {
            responseHeaders['accept-ranges'] = 'bytes';
        }
        let statusCode = upstream.status;
        if (synthesizedFullRange && statusCode === 206) {
            statusCode = 200;
            delete responseHeaders['content-range'];
        }
        res.writeHead(statusCode, responseHeaders);

        if (method === 'HEAD' || !upstream.body) {
            res.off('close', abortUpstream);
            res.end();
            return;
        }

        const nodeStream = Readable.fromWeb(upstream.body);
        nodeStream.on('error', () => {
            if (!res.destroyed) {
                res.destroy();
            }
        });
        res.on('close', () => {
            res.off('close', abortUpstream);
            if (!nodeStream.destroyed) {
                nodeStream.destroy();
            }
        });
        nodeStream.pipe(res);
    }

    async function ensureStarted() {
        if (server && port > 0) {
            return port;
        }
        if (!listeningPromise) {
            listeningPromise = new Promise((resolve, reject) => {
                const instance = http.createServer((req, res) => {
                    handleRequest(req, res).catch(() => {
                        if (!res.headersSent) {
                            res.writeHead(500);
                            res.end();
                        }
                    });
                });
                instance.on('error', (error) => {
                    listeningPromise = null;
                    reject(error);
                });
                instance.listen(0, '127.0.0.1', () => {
                    const address = instance.address();
                    server = instance;
                    port = typeof address === 'object' && address ? address.port : 0;
                    // 允许 Worker 在主进程退出时正常结束，不因本地代理句柄挂起。
                    server.unref();
                    resolve(port);
                });
            });
        }
        return listeningPromise;
    }

    async function registerUrl(
        url,
        {
            referer = BILIBILI_REFERER,
            userAgent = DEFAULT_USER_AGENT,
            backupUrls = [],
            ext = '',
            contentType = '',
        } = {},
    ) {
        const listeningPort = await ensureStarted();
        pruneExpired();
        const urls = [url, ...(Array.isArray(backupUrls) ? backupUrls : [])].filter(
            (item) => typeof item === 'string' && item.trim(),
        );
        const token = crypto.randomBytes(16).toString('hex');
        const safeExt = /^[a-z0-9]{1,8}$/i.test(ext) ? `.${ext.toLowerCase()}` : '';
        routes.set(token, {
            urls: [...new Set(urls)],
            activeUrl: '',
            totalSize: -1,
            referer,
            userAgent,
            contentType,
            expiresAt: Date.now() + ENTRY_TTL_MS,
        });
        return `http://127.0.0.1:${listeningPort}/stream/${token}${safeExt}`;
    }

    async function close() {
        routes.clear();
        if (!server) {
            return;
        }
        const instance = server;
        server = null;
        listeningPromise = null;
        port = 0;
        await new Promise((resolve) => instance.close(() => resolve()));
    }

    return {
        ensureStarted,
        registerUrl,
        close,
    };
}

export function getSharedMediaProxy() {
    if (!singletonProxy) {
        singletonProxy = createMediaProxy();
    }
    return singletonProxy;
}
