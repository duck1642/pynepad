const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitForUrl(url, child, description) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) throw Error(`${description} exited before becoming ready`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error(`${description} did not become ready`);
}

function waitForAdapterReady(child) {
  return new Promise((resolve, reject) => {
    let buffered = '';
    const timeout = setTimeout(() => reject(Error('Bridge adapter did not announce readiness')), 15000);
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    child.once('exit', (code) => {
      if (code !== 0) {
        clearTimeout(timeout);
        reject(Error(`Bridge adapter exited before readiness (${code})`));
      }
    });
    child.stdout.on('data', (chunk) => {
      buffered += chunk.toString();
      const newline = buffered.indexOf('\n');
      if (newline < 0) return;
      clearTimeout(timeout);
      resolve(JSON.parse(buffered.slice(0, newline)));
    });
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  });
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]);
}

(async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acornwiki-embed-bridge-'));
  const workspace = path.join(tempRoot, 'workspace');
  const dataDirectory = path.join(tempRoot, 'app-data');
  fs.mkdirSync(path.join(workspace, 'notes', 'deeper'), { recursive: true });
  fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
  fs.mkdirSync(path.join(workspace, 'media'), { recursive: true });
  fs.mkdirSync(dataDirectory, { recursive: true });
  fs.writeFileSync(path.join(tempRoot, 'outside.py'), 'print("outside")\n');
  fs.writeFileSync(path.join(workspace, 'src', 'example.py'), 'print("real bridge text")\n');
  fs.writeFileSync(path.join(workspace, 'src', 'inner.py'), 'print("embedded note text")\n');
  fs.writeFileSync(
    path.join(workspace, 'src', 'large.txt'),
    Buffer.alloc(2 * 1024 * 1024 + 1, 120),
  );
  fs.writeFileSync(
    path.join(workspace, 'media', 'diagram çay #1.png'),
    Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c636000020000050001a5f645400000000049454e44ae426082', 'hex'),
  );
  fs.writeFileSync(
    path.join(workspace, 'main.md'),
    [
      '# Main note',
      '',
      '![Embedded card](notes/card.md)',
      '![Python sample](src/example.py)',
      '![Oversized text](src/large.txt)',
      '![Missing text](src/missing.py)',
      '![Outside text](../outside.py)',
      '![Missing note](notes/missing.md)',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(workspace, 'notes', 'card.md'),
    [
      '---',
      'title: Internal frontmatter',
      '---',
      '',
      '# Embedded card body',
      '',
      '![Relative image](../media/diagram%20%C3%A7ay%20%231.png)',
      '![Embedded source](../src/inner.py)',
      '![Nested note](deeper/child.md)',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(path.join(workspace, 'notes', 'deeper', 'child.md'), '# Nested child\n');

  const vitePort = await availablePort();
  const origin = `http://127.0.0.1:${vitePort}`;
  const repoRoot = path.resolve(__dirname, '../..');
  const vite = spawn(
    process.execPath,
    [path.resolve(__dirname, '../node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'],
    { cwd: path.resolve(__dirname, '..'), stdio: 'ignore' },
  );
  let adapter;
  let browser;
  let shutdownUrl;
  try {
    await waitForUrl(origin, vite, 'Vite');
    adapter = spawn(
      process.env.PYTHON || 'python',
      [
        path.join(repoRoot, 'tests', 'embed_bridge_adapter.py'),
        '--workspace', workspace,
        '--data-directory', dataDirectory,
        '--allowed-origin', origin,
      ],
      {
        cwd: repoRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PYTHONPATH: [repoRoot, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
        },
      },
    );
    const adapterInfo = await waitForAdapterReady(adapter);
    shutdownUrl = adapterInfo.shutdown_url;
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(8000);
    const pageErrors = [];
    const mediaResponses = [];
    const fileRequests = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (url.pathname.endsWith('/image')) mediaResponses.push({ status: response.status(), url: response.url() });
    });
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (!url.pathname.endsWith('/file')) return;
      fileRequests.push({
        kind: url.searchParams.get('kind'),
        path: url.searchParams.get('path'),
        status: null,
      });
    });
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (!url.pathname.endsWith('/file')) return;
      const item = fileRequests.findLast((request) => request.path === url.searchParams.get('path') && request.status === null);
      if (item) item.status = response.status();
    });
    await page.addInitScript(({ rpcUrl }) => {
      window.embedBridgeCalls = [];
      const invoke = async (method, ...args) => {
        const call = { method, args, completed: false };
        window.embedBridgeCalls.push(call);
        const response = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body: JSON.stringify({ method, args }),
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || `Bridge call failed: ${method}`);
        call.completed = true;
        return payload.result;
      };
      const methods = [
        'get_settings', 'get_workspace_settings', 'open_workspace', 'get_tree',
        'get_session', 'get_index_status', 'read_note', 'read_text_file',
        'resolve_note_link', 'media_url', 'file_read_url',
      ];
      const api = Object.fromEntries(methods.map((method) => [method, (...args) => invoke(method, ...args)]));
      window.pywebview = { state: new EventTarget(), api };
    }, { rpcUrl: adapterInfo.rpc_url });

    await page.goto(origin, { waitUntil: 'networkidle' });
    await page.locator('.workspace-picker > summary').click();
    const workspaceOption = page.locator('.workspace-option').first();
    await workspaceOption.waitFor();
    const workspaceLabel = await workspaceOption.getAttribute('aria-label');
    assert.equal(
      workspaceLabel?.toLocaleLowerCase(),
      fs.realpathSync.native(workspace).toLocaleLowerCase(),
    );
    await workspaceOption.click();
    await page.getByRole('button', { name: 'main.md', exact: true }).click();
    const panel = page.locator('.note-panel[data-note-path="main.md"]');
    await panel.waitFor();
    await page.waitForFunction(() => {
      return window.embedBridgeCalls.some((call) => call.method === 'media_url' && call.completed)
        && window.embedBridgeCalls.some((call) => call.method === 'file_read_url' && call.completed);
    });
    await panel.locator('.note-mode-group').getByRole('button', { name: 'Read', exact: true }).click();

    const embeddedCard = panel.locator('.read-note-embed[data-note-path="notes/card.md"]');
    await embeddedCard.getByRole('heading', { name: 'Embedded card body', exact: true }).waitFor();
    assert.equal(await embeddedCard.innerText().then((text) => text.includes('Internal frontmatter')), false, 'embedded note frontmatter is omitted');
    await page.waitForFunction(() => {
      const image = document.querySelector('.read-note-embed[data-note-path="notes/card.md"] img');
      return image?.complete && image.naturalWidth === 1;
    });
    assert.equal(await embeddedCard.locator('.note-embed-nested-link').textContent(), 'Nested note');

    await panel.locator('.read-text-embed').filter({ hasText: 'real bridge text' }).waitFor();
    await panel.locator('.read-text-embed').filter({ hasText: 'embedded note text' }).waitFor();
    await panel.locator('.read-text-embed-status').filter({ hasText: 'limited to 2 MB' }).waitFor();
    const missingOrOutside = panel.locator('.read-text-embed-status').filter({ hasText: 'missing or outside this workspace' });
    await missingOrOutside.first().waitFor();
    assert.equal(await missingOrOutside.count(), 2, 'missing and traversal text embeds both show a fallback');
    await panel.locator('.read-note-embed-status').filter({ hasText: 'Could not load this note preview.' }).waitFor();

    const rpcCalls = await page.evaluate(() => window.embedBridgeCalls);
    const resolvedTargets = rpcCalls
      .filter((call) => call.method === 'resolve_note_link')
      .map((call) => call.args[2]);
    for (const target of ['notes/card.md', 'src/example.py', 'src/large.txt', 'src/missing.py', '../outside.py', 'notes/missing.md']) {
      assert.ok(resolvedTargets.includes(target), `real Bridge did not resolve ${target}`);
    }
    const cardImageResponse = mediaResponses.find(({ url }) => {
      const parsed = new URL(url);
      return parsed.searchParams.get('note') === 'notes/card.md'
        && parsed.searchParams.get('src') === '../media/diagram%20%C3%A7ay%20%231.png';
    });
    assert.ok(cardImageResponse, 'relative embedded media did not reach the real MediaServer');
    assert.equal(cardImageResponse.status, 200);
    assert.ok(fileRequests.some((request) => request.kind === 'text' && request.path === 'src/example.py' && request.status === 200));
    assert.ok(fileRequests.some((request) => request.kind === 'text' && request.path === 'src/large.txt' && request.status === 200));
    assert.ok(fileRequests.some((request) => request.kind === 'text' && request.path === 'notes/card.md' && request.status === 200));
    assert.ok(fileRequests.some((request) => request.kind === 'text' && request.path === 'src/missing.py'));
    assert.ok(fileRequests.some((request) => request.kind === 'text' && request.path === 'notes/missing.md'));
    assert.ok(!fileRequests.some((request) => request.path === '../outside.py'), 'traversal is rejected before file serving');
    assert.ok(rpcCalls.some((call) => call.method === 'read_text_file' && call.args[1] === 'src/missing.py'));
    assert.ok(rpcCalls.some((call) => call.method === 'read_text_file' && call.args[1] === 'notes/missing.md'));
    assert.deepEqual(pageErrors, []);
    console.log('real Bridge and MediaServer embed integration checks passed');
  } finally {
    if (browser) await browser.close();
    if (shutdownUrl) await fetch(shutdownUrl).catch(() => {});
    await stopChild(adapter);
    await stopChild(vite);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
