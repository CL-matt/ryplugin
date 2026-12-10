import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const BROWSER_PATHS = {
    win32: {
        edge: [
            'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
            'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ],
        chrome: [
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        ],
        brave: [
            'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
            'C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
        ],
        chromium: [
            'C:\\Program Files\\Chromium\\Application\\chrome.exe',
        ],
    },
    darwin: {
        chrome: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
        edge: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
        brave: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
        chromium: ['/Applications/Chromium.app/Contents/MacOS/Chromium'],
    },
    linux: {
        chrome: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'],
        edge: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'],
        brave: ['/usr/bin/brave-browser', '/usr/bin/brave'],
        chromium: ['/usr/bin/chromium', '/usr/bin/chromium-browser'],
    },
};

const DEFAULT_ORDER = {
    win32: ['edge', 'chrome', 'brave', 'chromium'],
    darwin: ['chrome', 'edge', 'brave', 'chromium'],
    linux: ['chrome', 'chromium', 'edge', 'brave'],
};

let inFlightCookieFetch = null;

function candidatesForBrowser(browserKey, platform, env) {
    const platformMap = BROWSER_PATHS[platform] || BROWSER_PATHS.linux;
    const list = [...(platformMap[browserKey] || [])];
    if (platform === 'win32' && env?.LOCALAPPDATA) {
        if (browserKey === 'edge') {
            list.push(path.join(env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
        } else if (browserKey === 'chrome') {
            list.push(path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'));
        } else if (browserKey === 'brave') {
            list.push(
                path.join(env.LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
            );
        } else if (browserKey === 'chromium') {
            list.push(path.join(env.LOCALAPPDATA, 'Chromium', 'Application', 'chrome.exe'));
        }
    }
    return list;
}

export function normalizeBrowserPreference(preference, env = process.env) {
    const raw = String(preference || env?.RHINE_BROWSER_PREFERENCE || 'auto')
        .trim()
        .toLowerCase();
    if (['edge', 'chrome', 'brave', 'chromium'].includes(raw)) {
        return raw;
    }
    return 'auto';
}

export function findBrowserExecutable(
    env = process.env,
    platform = process.platform,
    preference = '',
    existsSync = fs.existsSync,
) {
    const explicit = env?.RHINE_BROWSER_EXECUTABLE;
    if (typeof explicit === 'string' && explicit.trim() && existsSync(explicit.trim())) {
        return explicit.trim();
    }
    const defaultOrder = DEFAULT_ORDER[platform] || DEFAULT_ORDER.linux;
    const preferred = normalizeBrowserPreference(preference, env);
    const order =
        preferred !== 'auto'
            ? [preferred, ...defaultOrder.filter((item) => item !== preferred)]
            : defaultOrder;

    for (const browserKey of order) {
        for (const candidate of candidatesForBrowser(browserKey, platform, env)) {
            if (candidate && existsSync(candidate)) {
                return candidate;
            }
        }
    }
    return '';
}

export async function fetchBilibiliCookiesViaBrowser({
    url = 'https://www.bilibili.com/',
    userAgent,
    timeoutMs = 15000,
    env = process.env,
    preference = '',
} = {}) {
    if (inFlightCookieFetch) {
        return inFlightCookieFetch;
    }
    const executablePath = findBrowserExecutable(env, process.platform, preference);
    if (!executablePath) {
        return {};
    }

    inFlightCookieFetch = (async () => {
        let browser = null;
        try {
            browser = await puppeteer.launch({
                executablePath,
                headless: true,
                args: [
                    '--no-sandbox',
                    '--disable-setuid-sandbox',
                    '--disable-gpu',
                    '--disable-dev-shm-usage',
                    '--disable-blink-features=AutomationControlled',
                ],
                timeout: timeoutMs,
            });
            const page = await browser.newPage();
            if (userAgent) {
                await page.setUserAgent(userAgent);
            }
            await page.setExtraHTTPHeaders({
                'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            });
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
            await new Promise((resolve) => setTimeout(resolve, 1200));
            const cookies = await page.cookies('https://www.bilibili.com', 'https://api.bilibili.com');
            const result = {};
            for (const item of cookies) {
                if (item?.name && typeof item.value === 'string' && item.value) {
                    result[item.name] = item.value;
                }
            }
            return result;
        } finally {
            if (browser) {
                try {
                    await browser.close();
                } catch (closeError) {
                    // 浏览器进程可能已提前退出，仅在非连接关闭类错误时保留状态。
                    if (closeError && closeError.name === 'TypeError') {
                        throw closeError;
                    }
                }
            }
            inFlightCookieFetch = null;
        }
    })();

    return inFlightCookieFetch;
}
