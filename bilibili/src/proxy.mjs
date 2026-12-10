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

    async function handleRequest(req, res) {
        const method = req.method === 'HEAD' ? 'HEAD' : req.method === 'GET' ? 'GET' : '';
        if (!method) {
            res.writeHead(405, { Allow: 'GET, HEAD' });
            res.end();
            return;
        }
        const match = /^\/stream\/([a-f0-9]{32})(?:\?.*)?$/.exec(req.url || '');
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

        const headers = {
            Referer: entry.referer || BILIBILI_REFERER,
            Origin: 'https://www.bilibili.com',
            'User-Agent': entry.userAgent || DEFAULT_USER_AGENT,
        };
        if (typeof req.headers.range === 'string' && req.headers.range.trim()) {
            headers.Range = req.headers.range;
        }
        if (typeof req.headers['if-range'] === 'string' && req.headers['if-range'].trim()) {
            headers['If-Range'] = req.headers['if-range'];
        }

        const controller = new AbortController();
        const abortUpstream = () => controller.abort();
        req.on('close', abortUpstream);

        let upstream;
        try {
            upstream = await fetchImpl(entry.url, {
                method,
                headers,
                signal: controller.signal,
            });
        } catch (error) {
            req.off('close', abortUpstream);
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
        if (!responseHeaders['accept-ranges']) {
            responseHeaders['accept-ranges'] = 'bytes';
        }
        res.writeHead(upstream.status, responseHeaders);

        if (method === 'HEAD' || !upstream.body) {
            req.off('close', abortUpstream);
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
            req.off('close', abortUpstream);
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

    async function registerUrl(url, { referer = BILIBILI_REFERER, userAgent = DEFAULT_USER_AGENT } = {}) {
        const listeningPort = await ensureStarted();
        pruneExpired();
        const token = crypto.randomBytes(16).toString('hex');
        routes.set(token, {
            url,
            referer,
            userAgent,
            expiresAt: Date.now() + ENTRY_TTL_MS,
        });
        return `http://127.0.0.1:${listeningPort}/stream/${token}`;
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
