const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withVitePage } = require('./helpers/playwrightHarness.cjs');

const ROOT = path.resolve(__dirname, '../..');
const OUT_DIR = path.join(ROOT, 'tmp/qa-final/hover');
const REPORT_FILE = path.join(OUT_DIR, 'report.html');
const CANDIDATE_SELECTOR = 'button, summary, [role="menuitem"], [role="tab"], .document-tab';
const OPENABLE_DETAILS = [
  '.workspace-picker',
  '.top-bar .compact-menu',
  '.top-bar details.app-menu',
  '.top-bar details.view-menu',
  '.sort-control',
  '.note-more-menu',
];

const configs = [
  ...['warm-charcoal', 'warm-paper'].flatMap((theme) => [
    { width: 1280, height: 800, theme, zoom: 1 },
    { width: 1280, height: 800, theme, zoom: 1.25 },
    { width: 1280, height: 800, theme, zoom: 1.5 },
    { width: 480, height: 360, theme, zoom: 1 },
    { width: 480, height: 360, theme, zoom: 1.25 },
    { width: 480, height: 360, theme, zoom: 1.5 },
  ]),
];

function tagFor(config) {
  return `${config.width}x${config.height}-${config.theme === 'warm-charcoal' ? 'dark' : 'light'}-z${Math.round(config.zoom * 100)}`;
}

function removeOldOutputs() {
  if (!fs.existsSync(OUT_DIR)) return;
  const previous = path.join(OUT_DIR, 'summary.json');
  if (fs.existsSync(previous)) {
    try {
      const data = JSON.parse(fs.readFileSync(previous, 'utf8'));
      const names = [data.reportFile, ...(data.screenshots || [])]
        .filter(Boolean)
        .map((file) => path.resolve(OUT_DIR, file));
      for (const file of names) {
        if (file.startsWith(`${OUT_DIR}${path.sep}`)) fs.rmSync(file, { force: true });
      }
    } catch {}
  }
}

async function prepareFixture(page, baseUrl) {
  await page.addInitScript(() => {
    const notes = new Map([
      ['welcome.md', { content: '# Welcome\n\nSome text with [Link](second.md) and **bold**.\n', version: '1', has_bom: false }],
      ['second.md', { content: '# Second\n\nMore text.\n', version: '1', has_bom: false }],
    ]);
    const treeSnapshot = {
      workspace_id: 'w', revision: 1, watcher_error: null,
      directories: [{
        workspace_id: 'w', path: '',
        items: [
          { name: 'welcome.md', is_directory: false, modified_time: null },
          { name: 'second.md', is_directory: false, modified_time: null },
        ], loading: false, stale: false, error: null,
      }],
    };
    window.pywebview = {
      state: new EventTarget(),
      api: {
        get_settings: async () => ({
          workspaces: ['alpha-vault', 'beta-notes'], blocked_extensions: [],
          editor: { autosave: false, auto_reload: true, reload_notice: true },
        }),
        get_workspace_settings: async () => ({
          automatic_link_update: true, new_notes_folder: '.', deletion_mode: 'recycle_bin',
          appearance: {
            theme: 'warm-charcoal', surface_mode: 'seamless', page_width: '72ch', link_underline: true,
            frontmatter_font: 'mono',
            fonts: { ui: ['system-ui'], body: ['Georgia', 'serif'], monospace: ['Consolas', 'monospace'] },
            font_sizes: { ui: 14, body: 16, monospace: 14 },
            font_weights: { ui: 400, body: 400, monospace: 400 },
            file_icons: { set: 'minimal', extensions: {} },
          },
        }),
        open_workspace: async () => treeSnapshot,
        get_tree: async () => treeSnapshot,
        refresh_tree: async () => treeSnapshot,
        set_open_files: async () => {},
        read_note: async (_id, filePath) => ({ path: filePath, ...notes.get(filePath) }),
        save_note: async () => ({ ok: true, version: '2' }),
        resolve_note_link: async (_id, _from, href) => ({ path: href, fragment: '' }),
        media_url: async () => '',
        get_index_status: async () => ({ state: 'ready', processed: 2, total: 2, error: null }),
        get_backlinks: async () => [],
      },
    };
  });
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.locator('.workspace-picker > summary').click();
  await page.getByRole('button', { name: 'alpha-vault', exact: true }).click();
  await page.getByRole('button', { name: 'welcome.md', exact: true }).click();
  await page.locator('.note-panel[data-note-path="welcome.md"]').waitFor();
}

async function visibleCandidates(page, scope) {
  return page.evaluate(({ selector, scopeSelector }) => {
    const base = scopeSelector ? document.querySelector(scopeSelector) : document;
    if (!base) return [];
    return Array.from(base.querySelectorAll(selector)).map((el) => {
      if (!el.dataset.hoverAuditId) el.dataset.hoverAuditId = `ha-${crypto.randomUUID()}`;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const disabled = el.matches(':disabled, [aria-disabled="true"]');
      let hiddenByDetails = false;
      for (let parent = el.parentElement; parent; parent = parent.parentElement) {
        if (!(parent instanceof HTMLDetailsElement) || parent.open) continue;
        const summary = Array.from(parent.children).find((child) => child instanceof HTMLElement && child.tagName === 'SUMMARY');
        if (!summary?.contains(el)) { hiddenByDetails = true; break; }
      }
      const visible = !hiddenByDetails
        && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
        && el.getClientRects().length > 0 && rect.width >= 5 && rect.height >= 5
        && style.display !== 'none' && style.visibility === 'visible';
      let opacity = 1;
      for (let node = el; node && node instanceof HTMLElement; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity || 1);
      const inViewport = rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight;
      const label = (el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 72);
      return {
        id: el.dataset.hoverAuditId,
        tag: el.tagName.toLowerCase(),
        label,
        classes: typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3) : [],
        disabled,
        visible: visible && opacity > 0.01,
        inViewport,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    });
  }, { selector: CANDIDATE_SELECTOR, scopeSelector: scope || null });
}

async function inspectElement(page, item, stateName) {
  const locator = page.locator(`[data-hover-audit-id="${item.id}"]`);
  if (!(await locator.isVisible().catch(() => false))) {
    return { ...item, state: stateName, result: 'not-visible', preflight: { clipped: false, clipSources: [], visibleRect: null } };
  }
  await locator.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
  const preflight = await locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    const clipSources = [];
    let opacity = 1;
    for (let node = el; node && node instanceof HTMLElement; node = node.parentElement) {
      const s = getComputedStyle(node);
      opacity *= Number(s.opacity || 1);
      if (node === el) continue;
      const clipsX = ['hidden', 'clip', 'auto', 'scroll'].includes(s.overflowX);
      const clipsY = ['hidden', 'clip', 'auto', 'scroll'].includes(s.overflowY);
      if (!clipsX && !clipsY) continue;
      const nr = node.getBoundingClientRect();
      const scaleX = node.offsetWidth > 0 ? nr.width / node.offsetWidth : 1;
      const scaleY = node.offsetHeight > 0 ? nr.height / node.offsetHeight : 1;
      const bounds = {
        left: nr.left + node.clientLeft * scaleX,
        top: nr.top + node.clientTop * scaleY,
        right: nr.left + (node.clientLeft + node.clientWidth) * scaleX,
        bottom: nr.top + (node.clientTop + node.clientHeight) * scaleY,
      };
      if (clipsX) {
        clip.left = Math.max(clip.left, bounds.left);
        clip.right = Math.min(clip.right, bounds.right);
      }
      if (clipsY) {
        clip.top = Math.max(clip.top, bounds.top);
        clip.bottom = Math.min(clip.bottom, bounds.bottom);
      }
      clipSources.push({ node: node.tagName.toLowerCase(), className: String(node.className || '').split(/\s+/)[0], clipsX, clipsY });
    }
    const visibleRect = {
      left: Math.max(r.left, clip.left), top: Math.max(r.top, clip.top),
      right: Math.min(r.right, clip.right), bottom: Math.min(r.bottom, clip.bottom),
    };
    return {
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      visibleRect,
      clipped: visibleRect.left > r.left + 1 || visibleRect.top > r.top + 1 || visibleRect.right < r.right - 1 || visibleRect.bottom < r.bottom - 1,
      clipSources,
      opacity,
    };
  });
  if (preflight.visibleRect.right <= preflight.visibleRect.left || preflight.visibleRect.bottom <= preflight.visibleRect.top || preflight.opacity <= 0.01) {
    return { ...item, state: stateName, result: 'not-visible', preflight };
  }

  let hoverError = null;
  try {
    await locator.hover({ timeout: 1200 });
    await locator.evaluate((el) => {
      const surface = el.closest('.popup-menu, .top-bar') || el;
      for (const animation of surface.getAnimations({ subtree: true })) {
        if (animation.playState === 'running') {
          try { animation.finish(); } catch {}
        }
      }
    });
  } catch (error) {
    hoverError = String(error.message || error).split('\n')[0];
  }
  if (hoverError) return { ...item, state: stateName, result: 'hover-failed', hoverError, preflight };

  const measure = await locator.evaluate((el) => {
    const parse = (value) => {
      const text = String(value || '').trim();
      const srgb = text.match(/^color\(srgb\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)(?:\s*\/\s*([\d.]+)%?)?\s*\)$/i);
      const rgb = text.match(/^rgba?\(\s*([\d.]+)[, ]+\s*([\d.]+)[, ]+\s*([\d.]+)(?:\s*[,/]\s*([\d.]+)%?)?\s*\)$/i);
      const match = srgb || rgb;
      if (!match) {
        const transparentOklab = text.match(/^oklab\([^/]+\/\s*0(?:\.0+)?\s*\)$/i);
        return transparentOklab ? { r: 0, g: 0, b: 0, a: 0 } : null;
      }
      let alpha = match[4] === undefined ? 1 : Number(match[4]);
      if (alpha > 1) alpha /= 100;
      const scale = srgb ? 255 : 1;
      return {
        r: Number(match[1]) * scale,
        g: Number(match[2]) * scale,
        b: Number(match[3]) * scale,
        a: Math.max(0, Math.min(1, alpha)),
      };
    };
    const blend = (front, back) => ({
      r: front.r * front.a + back.r * (1 - front.a),
      g: front.g * front.a + back.g * (1 - front.a),
      b: front.b * front.a + back.b * (1 - front.a), a: 1,
    });
    const linear = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const lum = (c) => 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b);
    const ratio = (fg, bg) => {
      const a = lum(fg); const b = lum(bg);
      return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100;
    };
    const ancestry = [];
    for (let node = el; node && node instanceof HTMLElement; node = node.parentElement) ancestry.push(node);
    ancestry.reverse();
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    const layers = [];
    for (const node of ancestry) {
      const raw = parse(getComputedStyle(node).backgroundColor);
      if (raw && raw.a > 0) bg = blend(raw, bg);
      layers.push({ node: node.tagName.toLowerCase(), className: String(node.className || '').split(/\s+/)[0], raw: getComputedStyle(node).backgroundColor });
    }
    const style = getComputedStyle(el);
    const fgRaw = parse(style.color);
    const fg = fgRaw ? blend(fgRaw, bg) : null;
    const r = el.getBoundingClientRect();
    const px = Math.max(0, Math.min(innerWidth - 1, r.left + r.width / 2));
    const py = Math.max(0, Math.min(innerHeight - 1, r.top + r.height / 2));
    const hit = document.elementFromPoint(px, py);
    const hitOk = !!hit && (hit === el || el.contains(hit));
    const hoverStyle = {
      color: style.color,
      backgroundColor: style.backgroundColor,
      borderColor: style.borderColor,
      outlineColor: style.outlineColor,
      outlineStyle: style.outlineStyle,
      boxShadow: style.boxShadow,
      transform: style.transform,
      opacity: style.opacity,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
    };
    const textDetails = Array.from(el.querySelectorAll('*'))
      .filter((child) => child.children.length === 0 && child.textContent.trim() && getComputedStyle(child).display !== 'none')
      .map((child) => {
        const color = getComputedStyle(child).color;
        const childFgRaw = parse(color);
        const childFg = childFgRaw ? blend(childFgRaw, bg) : null;
        return {
          text: child.textContent.trim().replace(/\s+/g, ' ').slice(0, 48),
          color,
          ratio: childFg ? ratio(childFg, bg) : null,
        };
      })
      .filter((child) => child.color !== style.color);
    return {
      hitOk,
      hitTag: hit?.tagName.toLowerCase() || null,
      composedBg: bg,
      foreground: fg,
      ratio: fg ? ratio(fg, bg) : null,
      layers,
      hoverStyle,
      textDetails,
    };
  });
  return { ...item, state: stateName, result: measure.hitOk ? 'hit' : 'occluded', preflight, measure };
}

async function openDetailsInstance(page, selector, index) {
  const details = page.locator(selector).nth(index);
  if (!(await details.count())) return null;
  const trigger = details.locator(':scope > summary');
  const visible = await trigger.isVisible().catch(() => false);
  if (!visible) return null;
  const wasOpen = await details.evaluate((el) => el.open);
  if (!wasOpen) await trigger.click({ timeout: 1200 });
  const opened = await details.evaluate((el) => el.open);
  if (!opened) return null;
  const id = await details.evaluate((el) => {
    if (!el.dataset.hoverAuditMenuId) el.dataset.hoverAuditMenuId = `hm-${crypto.randomUUID()}`;
    return el.dataset.hoverAuditMenuId;
  });
  const label = await details.evaluate((el) => {
    const summary = el.querySelector(':scope > summary');
    return (summary?.getAttribute('aria-label') || summary?.innerText || el.className || '').trim().replace(/\s+/g, ' ');
  });
  return { selector: `[data-hover-audit-menu-id="${id}"]`, label };
}

async function closeAllMenus(page) {
  await page.keyboard.press('Escape').catch(() => {});
  await page.evaluate((selectors) => {
    for (const selector of selectors) {
      for (const el of document.querySelectorAll(selector)) {
        if (el instanceof HTMLDetailsElement) el.open = false;
      }
    }
  }, OPENABLE_DETAILS);
  await page.mouse.move(1, 1);
}

async function auditScope(page, scopeSelector, stateName, configTag, evidence) {
  const items = await visibleCandidates(page, scopeSelector);
  const results = [];
  for (const item of items) {
    if (!item.visible || !item.inViewport || item.disabled) continue;
    const result = await inspectElement(page, item, stateName);
    if (result.result === 'hit' && result.preflight.clipped) {
      const suffix = `${stateName}-${item.label}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 72);
      result.evidence = `${configTag}-clip-${evidence.length + 1}-${suffix}.png`;
      await page.screenshot({ path: path.join(OUT_DIR, result.evidence) });
      evidence.push(result.evidence);
    }
    results.push(result);
  }
  return results;
}

async function captureCriticalHover(page, item, file) {
  const locator = page.locator(`[data-hover-audit-id="${item.id}"]`);
  await locator.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
  await locator.hover({ timeout: 1200 });
  await locator.evaluate((el) => {
    const surface = el.closest('.popup-menu, .top-bar') || el;
    for (const animation of surface.getAnimations({ subtree: true })) {
      if (animation.playState === 'running') {
        try { animation.finish(); } catch {}
      }
    }
  });
  const proof = await locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(innerWidth - 1, r.left + r.width / 2));
    const y = Math.max(0, Math.min(innerHeight - 1, r.top + r.height / 2));
    const hit = document.elementFromPoint(x, y);
    const style = getComputedStyle(el);
    return {
      visible: el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
      hover: el.matches(':hover'),
      hitOk: !!hit && (hit === el || el.contains(hit)),
      hitLabel: (hit?.getAttribute('aria-label') || hit?.innerText || hit?.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 72),
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      color: style.color,
      background: style.backgroundColor,
      outline: style.outlineStyle === 'none' ? null : `${style.outlineWidth} ${style.outlineStyle} ${style.outlineColor}`,
    };
  });
  assert.ok(proof.visible && proof.hover && proof.hitOk, `Critical hover target was not the real visible hit: ${item.label} ${JSON.stringify(proof)}`);
  await page.screenshot({ path: path.join(OUT_DIR, file) });
  return { file: proof.visible && proof.hover && proof.hitOk ? file : null, ...proof };
}

function issueFor(result) {
  if (result.result === 'occluded') return 'pointer hit was intercepted';
  if (result.result === 'hover-failed') return `hover failed: ${result.hoverError}`;
  if (result.result === 'not-visible') return null;
  if (result.preflight.clipped) return `clipped inside ${result.preflight.clipSources.map((item) => item.className || item.node).join(', ')}`;
  if (result.result === 'hit') {
    const childRatio = Math.min(...(result.measure.textDetails || []).map((child) => child.ratio).filter((value) => value !== null), Infinity);
    const ratio = Math.min(result.measure.ratio ?? Infinity, childRatio);
    if (ratio < 3) return `hover contrast ${ratio}:1 after alpha compositing`;
  }
  return null;
}

async function auditOpenMenus(page, configTag, evidence) {
  const results = [];
  const screenshots = [];
  const criticalCaptures = [];
  const openStates = [];

  // Open and scan each direct menu surface. Nested categories in the compact
  // menu are opened after the compact surface, so hidden rows never get force-hovered.
  async function scanMenuInstance(detailsSelector, index, parentSelector = null) {
    await closeAllMenus(page);
    if (parentSelector) await openDetailsInstance(page, parentSelector, 0).catch(() => null);
    const opened = await openDetailsInstance(page, detailsSelector, index).catch(() => null);
    if (!opened) return;
    const menuScope = `${opened.selector} .popup-menu`;
    const menuState = `${opened.label || detailsSelector} open`;
    const menuResults = await auditScope(page, menuScope, menuState, configTag, evidence);
    if (!menuResults.length) return;
    results.push(...menuResults);
    openStates.push({ selector: detailsSelector, label: opened.label, visibleRows: menuResults.length });

    const critical = menuResults.find((item) => /toggle files panel/i.test(item.label))
      || (detailsSelector === '.workspace-picker' ? menuResults.find((item) => /alpha-vault/i.test(item.label)) : null)
      || menuResults.find((item) => /^framed$/i.test(item.label));
    if (critical && configTag.match(/^(1280x800|480x360)-(dark|light)-z(100|125|150)$/)) {
      const key = /toggle files panel/i.test(critical.label) ? 'toggle-files-panel' : /^framed$/i.test(critical.label) ? 'framed' : 'workspace';
      const file = `${configTag}-${key}-hover.png`;
      const proof = await captureCriticalHover(page, critical, file);
      criticalCaptures.push({ key, label: critical.label, ...proof });
      if (proof.file) screenshots.push(proof.file);
    }
  }

  await scanMenuInstance('.workspace-picker', 0);
  for (const selector of ['.top-bar details.app-menu', '.top-bar details.view-menu']) {
    const count = await page.locator(selector).count();
    for (let index = 0; index < count; index++) await scanMenuInstance(selector, index);
  }
  const compactCount = await page.locator('.top-bar .compact-menu').count();
  if (compactCount) {
    for (const selector of ['.top-bar .compact-menu details.app-menu', '.top-bar .compact-menu details.view-menu']) {
      const count = await page.locator(selector).count();
      for (let index = 0; index < count; index++) {
        await scanMenuInstance(selector, index, '.top-bar .compact-menu');
      }
    }
  }
  for (const selector of ['.sort-control', '.note-more-menu']) {
    const count = await page.locator(selector).count();
    for (let index = 0; index < count; index++) await scanMenuInstance(selector, index);
  }
  return { results, screenshots, criticalCaptures, openStates };
}

function summarizeResult(result) {
  const rect = result.preflight.rect || null;
  const visibleRect = result.preflight.visibleRect || null;
  const clippedEdges = rect && visibleRect ? {
    left: Math.max(0, visibleRect.left - rect.x),
    right: Math.max(0, rect.x + rect.width - visibleRect.right),
    top: Math.max(0, visibleRect.top - rect.y),
    bottom: Math.max(0, rect.y + rect.height - visibleRect.bottom),
  } : null;
  return {
    state: result.state,
    label: result.label,
    tag: result.tag,
    classes: result.classes,
    result: result.result,
    clip: result.preflight.clipped,
    rect,
    visibleRect,
    clippedEdges,
    clipSources: result.preflight.clipSources,
    contrast: result.measure?.ratio ?? null,
    foreground: result.measure?.foreground ?? null,
    background: result.measure?.composedBg ?? null,
    hitTag: result.measure?.hitTag ?? null,
    hoverStyle: result.measure?.hoverStyle ?? null,
    textDetails: result.measure?.textDetails ?? [],
    hoverError: result.hoverError ?? null,
  };
}

function renderReport(records, summary) {
  const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const keyShots = records.flatMap((record) => record.screenshots.map((file) => `<figure><img src="${esc(file)}"><figcaption>${esc(record.tag)} · ${esc(file.replace(`${record.tag}-`, '').replace('-hover.png', ''))}</figcaption></figure>`)).join('');
  const issueRows = records.flatMap((record) => record.issues.map((issue) => `<tr><td>${esc(record.tag)}</td><td>${esc(issue.state)}</td><td>${esc(issue.label)}</td><td>${esc(issue.issue)}</td><td>${esc(issue.contrast ?? 'n/a')}</td></tr>`)).join('');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Pynepad hover audit</title><style>
  body{font:14px system-ui,sans-serif;background:#181613;color:#eee5d7;margin:0;padding:24px}h1{font-size:20px;margin:0 0 8px}.meta{color:#afa697;margin:0 0 18px}.grid{display:flex;flex-wrap:wrap;gap:12px}figure{margin:0}img{width:min(480px,100%);height:auto;border:1px solid #655b4e;border-radius:7px}figcaption{font-size:12px;color:#c6bba9;margin:5px 0 14px}table{border-collapse:collapse;width:100%;font-size:12px}td,th{border:1px solid #51483d;padding:6px;text-align:left}th{color:#e7d6b8}section{margin-top:24px}
  </style><h1>Pynepad #9 hover audit</h1><p class="meta">${summary.totalHovered} real pointer hovers across ${records.length} theme, viewport and zoom configurations. ${summary.totalSkipped} hidden, disabled or offscreen candidates skipped. Menus opened through their summaries. Colors were alpha-composited through ancestor backgrounds. The simulated zoom used an effective CSS viewport and device scale factor; native Windows WebView2 remains separate.</p><section class="grid">${keyShots}</section><section><h2>Findings</h2>${issueRows ? `<table><thead><tr><th>Config</th><th>Open state</th><th>Control</th><th>Finding</th><th>Hover contrast</th></tr></thead><tbody>${issueRows}</tbody></table>` : '<p>No clipping, missed hit targets, hover failures, or icon/text contrast below 3:1 were detected.</p>'}</section></html>`;
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  removeOldOutputs();
  const allRecords = [];
  const screenshots = [];
  let totalHovered = 0;
  let totalSkipped = 0;

  await withVitePage(async ({ browser, baseUrl }) => {
    for (const config of configs) {
      const tag = tagFor(config);
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: config.zoom });
      await prepareFixture(page, baseUrl);
      // WebView2 ZoomFactor changes both layout viewport and pixel density.
      const width = Math.round(config.width / config.zoom);
      const height = Math.round(config.height / config.zoom);
      await page.setViewportSize({ width, height });
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, config.theme);
      await page.waitForTimeout(80);
      const applied = await page.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        viewport: { width: innerWidth, height: innerHeight },
        devicePixelRatio,
      }));
      assert.equal(applied.theme, config.theme, `${tag} theme was not applied`);
      assert.deepEqual(applied.viewport, { width, height });
      assert.equal(applied.devicePixelRatio, config.zoom);
      const overview = `${tag}-overview.png`;
      await page.screenshot({ path: path.join(OUT_DIR, overview) });
      screenshots.push(overview);

      const baseCandidates = await visibleCandidates(page);
      const baseResults = await auditScope(page, null, 'page closed menus');
      const menuAudit = await auditOpenMenus(page, tag);
      assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]), [width, height, config.zoom]);
      await page.close();
      const all = [...baseResults, ...menuAudit.results];
      totalHovered += all.filter((item) => item.result === 'hit' || item.result === 'occluded').length;
      totalSkipped += baseCandidates.filter((item) => !item.visible || !item.inViewport || item.disabled).length;
      const issues = all.map((item) => ({ ...summarizeResult(item), issue: issueFor(item) })).filter((item) => item.issue);
      allRecords.push({
        tag,
        config,
        applied,
        baseCandidates: baseCandidates.length,
        baseHovered: baseResults.length,
        menuHovered: menuAudit.results.length,
        menuStates: menuAudit.openStates,
        criticalCaptures: menuAudit.criticalCaptures,
        issues,
        results: all.map(summarizeResult),
        screenshots: [overview, ...menuAudit.screenshots],
      });
      screenshots.push(...menuAudit.screenshots);
    }
  }, { contextOptions: { viewport: { width: 1280, height: 800 } } });

  const allIssues = allRecords.flatMap((record) => record.issues.map((issue) => ({ tag: record.tag, ...issue })));
  const keyLabels = ['Toggle Files panel', 'Framed', 'alpha-vault'];
  for (const label of keyLabels) {
    assert.ok(allRecords.some((record) => record.results.some((item) => item.label.toLowerCase().includes(label.toLowerCase()))), `Expected the audit to open and inspect ${label}`);
  }
  const summary = {
    generatedAt: new Date().toISOString(),
    totalHovered,
    totalSkipped,
    totalIssues: allIssues.length,
    issueCounts: allIssues.reduce((counts, issue) => {
      const key = issue.issue.startsWith('clipped') ? 'clipped' : issue.issue.startsWith('pointer hit') ? 'missedHit' : issue.issue.startsWith('hover failed') ? 'hoverFailed' : 'contrastBelow3';
      counts[key] = (counts[key] || 0) + 1;
      return counts;
    }, {}),
    reportFile: 'report.html',
    screenshots,
    records: allRecords,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(summary, null, 2));
  fs.writeFileSync(REPORT_FILE, renderReport(allRecords, summary));
  console.log(JSON.stringify({
    totalHovered,
    totalSkipped,
    totalIssues: allIssues.length,
    issueCounts: summary.issueCounts,
    configs: allRecords.map(({ tag, baseHovered, menuHovered, menuStates, issues }) => ({ tag, baseHovered, menuHovered, menuStates: menuStates.map((state) => `${state.label}: ${state.visibleRows}`), issues: issues.length })),
    output: OUT_DIR,
    report: REPORT_FILE,
  }, null, 2));
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
