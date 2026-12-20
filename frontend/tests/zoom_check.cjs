const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const net = require('node:net');

(async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const baseUrl = `http://127.0.0.1:${port}`;
  const vite = spawn(
    process.execPath,
    [path.resolve(__dirname, '../node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: path.resolve(__dirname, '..'), stdio: 'ignore' },
  );
  let browser;
  try {
    for (let attempt = 0; ; attempt++) {
      try { if ((await fetch(baseUrl)).ok) break; } catch {}
      if (attempt >= 100 || vite.exitCode !== null) throw Error('Vite did not start');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await page.addInitScript(() => {
      const state = new EventTarget();
      let zoom = 100;
      const clamp = (v) => Math.max(80, Math.min(200, v));
      window.zoomCalls = [];
      window.triggerNativeZoom = (next) => {
        zoom = clamp(next);
        state.dispatchEvent(new CustomEvent('change', { detail: { key: 'zoom_revision', value: Date.now() } }));
      };
      window.pywebview = {
        state,
        api: {
          get_settings: async () => ({
            workspaces: [],
            blocked_extensions: [],
            shortcuts: {},
            zoom,
            editor: { autosave: false, auto_reload: true, reload_notice: true },
          }),
          get_zoom: async () => zoom,
          set_zoom: async (v) => { zoom = clamp(v); window.zoomCalls.push(['set', zoom]); return zoom; },
          zoom_in: async () => { zoom = clamp(((Math.floor(zoom / 10)) + 1) * 10); window.zoomCalls.push(['in', zoom]); return zoom; },
          zoom_out: async () => { zoom = clamp((Math.floor((zoom - 1) / 10)) * 10); window.zoomCalls.push(['out', zoom]); return zoom; },
          reset_zoom: async () => { zoom = 100; window.zoomCalls.push(['reset', zoom]); return zoom; },
        },
      };
    });

    await page.goto(baseUrl);
    const viewSummary = page.locator('.view-menu > summary');
    await viewSummary.click();
    const menu = page.locator('.view-menu-content');
    await menu.getByRole('button', { name: /Reset zoom \(100%\)/ }).waitFor();
    assert.equal(await menu.getByRole('button', { name: /Reset zoom \(100%\)/ }).isDisabled(), true);

    await menu.getByRole('button', { name: /Zoom in/ }).click();
    await menu.getByRole('button', { name: /Reset zoom \(110%\)/ }).waitFor();
    assert.equal(await menu.getByRole('button', { name: /Reset zoom \(110%\)/ }).isDisabled(), false);

    await menu.getByRole('button', { name: /Zoom out/ }).click();
    await menu.getByRole('button', { name: /Reset zoom \(100%\)/ }).waitFor();
    await menu.getByRole('button', { name: /Zoom out/ }).click();
    await menu.getByRole('button', { name: /Reset zoom \(90%\)/ }).waitFor();
    await menu.getByRole('button', { name: /Zoom out/ }).click();
    await menu.getByRole('button', { name: /Reset zoom \(80%\)/ }).waitFor();
    assert.equal(await menu.getByRole('button', { name: /Zoom out/ }).isDisabled(), true);

    await menu.getByRole('button', { name: /Reset zoom \(80%\)/ }).click();
    await menu.getByRole('button', { name: /Reset zoom \(100%\)/ }).waitFor();
    await viewSummary.click();

    // Keyboard shortcuts including Turkish Shift++ and NumpadAdd.
    await page.keyboard.press('Control+=');
    await page.waitForFunction(() => window.zoomCalls.at(-1)?.[1] === 110);
    await page.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', code: 'Digit4', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => window.zoomCalls.at(-1)?.[1] === 120);
    await page.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', code: 'NumpadAdd', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => window.zoomCalls.at(-1)?.[1] === 130);
    await page.keyboard.press('Control+-');
    await page.waitForFunction(() => window.zoomCalls.at(-1)?.[1] === 120);
    await page.keyboard.press('Control+0');
    await page.waitForFunction(() => window.zoomCalls.at(-1)?.[1] === 100);

    // Native zoom sync updates View menu label and upper bound disables Zoom in.
    await page.evaluate(() => window.triggerNativeZoom(200));
    await viewSummary.click();
    await menu.getByRole('button', { name: /Reset zoom \(200%\)/ }).waitFor();
    assert.equal(await menu.getByRole('button', { name: /Zoom in/ }).isDisabled(), true);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('headless zoom checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
