const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

withNoteCheckPage(async ({ page }) => {
  page.setDefaultTimeout(5000);
  const wait = (n = 180) => page.waitForTimeout(n);

  // 1. Open View flyout at 640x360 (side flyout threshold is >=640px)
  await page.setViewportSize({ width: 640, height: 360 });
  await wait();
  await page.locator('.compact-menu > summary').click();
  await page.locator('.flyout-summary').filter({ hasText: 'View' }).click();
  await wait();

  const at640 = await page.evaluate(() => {
    const fly = document.querySelector('.compact-menu-content .view-menu-content.flyout-panel');
    if (!fly) return null;
    return { pos: getComputedStyle(fly).position, maxHeight: fly.style.maxHeight };
  });
  assert.ok(at640, 'Expected open View flyout at 640px');
  assert.equal(at640.pos, 'absolute');
  assert.ok(at640.maxHeight.endsWith('px'), `Expected px maxHeight at 640px, got ${at640.maxHeight}`);

  // 2. Resize 640 -> 480: submenu MUST stay as a side flyout (never collapse inline)
  await page.setViewportSize({ width: 480, height: 360 });
  await wait(220);
  const at480 = await page.evaluate(() => {
    const fly = document.querySelector('.compact-menu-content .view-menu-content.flyout-panel');
    const compact = document.querySelector('.compact-menu-content');
    if (!fly || !compact) return null;
    const fr = fly.getBoundingClientRect();
    const cr = compact.getBoundingClientRect();
    return {
      pos: getComputedStyle(fly).position,
      maxHeight: fly.style.maxHeight,
      overflow: getComputedStyle(compact).overflow,
      rightOfParent: fr.left >= cr.right - 1,
      fitsViewport: fr.right <= window.innerWidth + 1,
      activeTag: document.activeElement?.tagName,
    };
  });
  assert.ok(at480, 'Expected View flyout to remain open at 480px');
  assert.equal(at480.pos, 'absolute', 'Submenu should stay as side flyout at 480px');
  assert.ok(at480.maxHeight.endsWith('px'), `Expected px maxHeight at 480px, got ${at480.maxHeight}`);
  assert.equal(at480.overflow, 'visible', 'Compact menu must keep overflow visible so flyout is not clipped');
  assert.equal(at480.rightOfParent, true, 'Flyout should render beside compact menu at 480px');
  assert.equal(at480.fitsViewport, true, 'Flyout should fit within 480px viewport');
  assert.notEqual(at480.activeTag, 'BODY', 'Focus must not drop to BODY at 480px');

  // Keyboard End / Home should reveal last and first items inside compact-menu-content
  await page.locator('.compact-menu-content').evaluate((el) => { el.scrollTop = 0; });
  await page.locator('.compact-menu-content .flyout-summary').filter({ hasText: 'View' }).focus();
  await page.keyboard.press('End');
  await wait(100);
  const endState = await page.evaluate(() => {
    const compact = document.querySelector('.compact-menu-content');
    const active = document.activeElement;
    if (!compact || !active) return null;
    const cr = compact.getBoundingClientRect();
    const ar = active.getBoundingClientRect();
    return { text: active.textContent?.trim(), top: ar.top - cr.top, bottom: cr.bottom - ar.bottom };
  });
  assert.ok(endState && endState.text?.length > 0, `End should focus last item: ${JSON.stringify(endState)}`);
  assert.ok(endState.bottom >= -2, `Last item should be visible inside compact menu: ${JSON.stringify(endState)}`);

  await page.keyboard.press('Home');
  await wait(100);
  const homeState = await page.evaluate(() => {
    const compact = document.querySelector('.compact-menu-content');
    const active = document.activeElement;
    if (!compact || !active) return null;
    const cr = compact.getBoundingClientRect();
    const ar = active.getBoundingClientRect();
    return { text: active.textContent?.trim(), top: ar.top - cr.top };
  });
  assert.ok(homeState && homeState.text?.length > 0);
  assert.ok(homeState.top >= -2, `First item should be visible inside compact menu: ${JSON.stringify(homeState)}`);

  // Re-open View and resize 480 -> 680 -> 1200
  const viewSummary480 = page.locator('.compact-menu-content .flyout-summary').filter({ hasText: 'View' });
  const viewStillOpen = await page.evaluate(() => Boolean(document.querySelector('.compact-menu-content details.view-menu[open]')));
  if (!viewStillOpen) await viewSummary480.click();
  await wait(120);

  await page.setViewportSize({ width: 680, height: 360 });
  await wait(220);
  const at680 = await page.evaluate(() => {
    const fly = document.querySelector('.compact-menu-content .view-menu-content.flyout-panel');
    if (!fly) return null;
    return { pos: getComputedStyle(fly).position, maxHeight: fly.style.maxHeight };
  });
  assert.ok(at680, 'Expected View flyout open at 680px');
  assert.equal(at680.pos, 'absolute');
  assert.ok(at680.maxHeight.endsWith('px'), `Expected fresh px maxHeight at 680px, got ${at680.maxHeight}`);

  // 3. Resize 680 -> 1200: View is promoted from overflow to inline -> must NOT drop focus to BODY
  await page.setViewportSize({ width: 1200, height: 360 });
  await wait(250);
  const at1200 = await page.evaluate(() => ({
    activeTag: document.activeElement?.tagName,
    activeText: document.activeElement?.textContent?.trim(),
    openFlyouts: document.querySelectorAll('.flyout-menu[open]').length,
    openInline: document.querySelectorAll('.top-bar-left > details[open]').length,
  }));
  assert.equal(at1200.openFlyouts, 0);
  assert.equal(at1200.openInline, 0, 'Promoted menu should close cleanly on parent change');
  assert.equal(at1200.activeTag, 'SUMMARY', `Focus should land on promoted View summary, got ${JSON.stringify(at1200)}`);
  assert.equal(at1200.activeText, 'View');

  // 4. Demote inline View (1200 -> 840) -> focus moves cleanly to overflow summary, NOT BODY
  await page.locator('.top-bar-left > details > summary').filter({ hasText: 'View' }).click();
  await wait(120);
  await page.setViewportSize({ width: 840, height: 360 });
  await wait(250);
  const at840 = await page.evaluate(() => ({
    activeTag: document.activeElement?.tagName,
    activeLabel: document.activeElement?.getAttribute('aria-label'),
  }));
  assert.equal(at840.activeTag, 'SUMMARY', `Focus should land on overflow summary, got ${JSON.stringify(at840)}`);
  assert.equal(at840.activeLabel, 'Main menu');

  // 5. Escape from nested flyout action closes both levels and restores Main menu (product preference)
  await page.keyboard.press('ArrowDown');
  await wait(100);
  await page.keyboard.press('ArrowRight');
  await wait(100);
  assert.equal(await page.locator('.flyout-menu[open]').count(), 1);
  await page.keyboard.press('Escape');
  await wait(100);
  const afterEsc = await page.evaluate(() => ({
    compactOpen: Boolean(document.querySelector('.compact-menu[open]')),
    flyoutOpen: Boolean(document.querySelector('.flyout-menu[open]')),
    activeLabel: document.activeElement?.getAttribute('aria-label'),
  }));
  assert.equal(afterEsc.compactOpen, false);
  assert.equal(afterEsc.flyoutOpen, false);
  assert.equal(afterEsc.activeLabel, 'Main menu');

  console.log('flyout_resize_check: PASS');
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
