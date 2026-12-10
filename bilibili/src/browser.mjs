import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const WINDOWS_CANDIDATES = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

const MACOS_CANDIDATES = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
];

const LINUX_CANDIDATES = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
];

let inFlightCookieFetch = null;

export function findBrowserExecutable(env = process.env, platform = process.platform) {
    const explicit = env?.RHINE_BROWSER_EXECUTABLE;
    if (typeof explicit === 'string' && explicit.trim() && fs.existsSync(explicit.trim())) {
        return explicit.trim();
    }
    const candidates = [];
    if (platform === 'win32') {
        candidates.push(...WINDOWS_CANDIDATES);
        if (env?.LOCALAPPDATA) {
            candidates.push(
                path.join(env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
                path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            );
        }
    } else if (platform === 'darwin') {
        candidates.push(...MACOS_CANDIDATES);
    } else {
        candidates.push(...LINUX_CANDIDATES);
    }
    for (const candidate of candidates) {
        if (candidate && fs.existsSync(candidate)) {
            return candidate;
        }
    }
    return '';
}

export async function fetchBilibiliCookiesViaBrowser({
    url = 'https://www.bilibili.com/',
    userAgent,
    timeoutMs = 15000,
    env = process.env,
} = {}) {
    if (inFlightCookieFetch) {
        return inFlightCookieFetch;
    }
    const executablePath = findBrowserExecutable(env);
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
                await browser.close().catch(() => {});
            }
            inFlightCookieFetch = null;
        }
    })();

    return inFlightCookieFetch;
}
