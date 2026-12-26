const { chromium } = require('playwright-core');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const FRONTEND_DIR = path.resolve(__dirname, '../..');
const DEFAULT_CHROME_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
];

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitForUrl(url, proc, labelOrMaxAttempts = 100, maybeMaxAttempts = 100) {
  const label = typeof labelOrMaxAttempts === 'string' ? labelOrMaxAttempts : 'Vite';
  const maxAttempts = typeof labelOrMaxAttempts === 'number' ? labelOrMaxAttempts : maybeMaxAttempts;
  for (let attempt = 0; ; attempt++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    if (attempt >= maxAttempts || proc.exitCode !== null) {
      throw new Error(`${label} did not start at ${url}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function startViteServer(frontendDir = FRONTEND_DIR, options = {}) {
  const port = options.port ?? await freePort();
  const url = `http://127.0.0.1:${port}`;
  const vite = spawn(
    process.execPath,
    [
      path.resolve(frontendDir, 'node_modules/vite/bin/vite.js'),
      '--host', '127.0.0.1',
      '--port', String(port),
      '--strictPort',
    ],
    {
      cwd: frontendDir,
      stdio: options.stdio ?? 'ignore',
      env: options.env,
    },
  );
  try {
    await waitForUrl(url, vite, 'Vite', options.maxAttempts ?? 100);
  } catch (error) {
    vite.kill();
    throw error;
  }
  return {
    port,
    url,
    process: vite,
    close: () => vite.kill(),
  };
}

function findChromium() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const candidate of DEFAULT_CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return DEFAULT_CHROME_CANDIDATES[0];
}

async function launchBrowser(options = {}) {
  return chromium.launch({
    headless: options.headless ?? true,
    executablePath: options.executablePath ?? findChromium(),
    args: options.args,
  });
}

async function withVitePage(fn, options = {}) {
  const vite = await startViteServer(options.frontendDir ?? FRONTEND_DIR, options.vite);
  let browser;
  try {
    browser = await launchBrowser(options.browser);
    let context;
    let page;
    if (options.contextOptions) {
      context = await browser.newContext(options.contextOptions);
      page = await context.newPage();
    } else if (options.viewport === null) {
      page = await browser.newPage();
    } else {
      page = await browser.newPage({ viewport: options.viewport ?? { width: 1280, height: 800 } });
    }
    return await fn({ page, context, browser, baseUrl: vite.url, vite });
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      vite.close();
    }
  }
}

module.exports = {
  FRONTEND_DIR,
  freePort,
  waitForUrl,
  startViteServer,
  findChromium,
  launchBrowser,
  withVitePage,
};
