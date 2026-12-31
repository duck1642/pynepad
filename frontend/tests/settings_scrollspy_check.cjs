const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

async function getActiveTocLabel(page) {
  return page.evaluate(() => {
    const active = document.querySelector('.settings-toc-item.active');
    return active ? active.textContent.trim() : null;
  });
}

async function getTocLabels(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('.settings-toc-item')).map((el) => el.textContent.trim()),
  );
}

async function waitForRaf(page) {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function scrollContainerTo(page, top) {
  await page.evaluate((nextTop) => {
    const el = document.querySelector('.settings-tab-scroll');
    if (!el) throw new Error('Missing .settings-tab-scroll');
    el.scrollTo({ top: nextTop, behavior: 'auto' });
    el.dispatchEvent(new Event('scroll'));
  }, top);
  await waitForRaf(page);
}

async function getSectionScrollTops(page) {
  return page.evaluate(() => {
    const root = document.querySelector('.settings-tab-scroll');
    if (!root) throw new Error('Missing .settings-tab-scroll');
    const rootTop = root.getBoundingClientRect().top;
    const maxScroll = Math.max(0, root.scrollHeight - root.clientHeight);
    return {
      maxScroll,
      clientHeight: root.clientHeight,
      scrollHeight: root.scrollHeight,
      sections: Array.from(root.querySelectorAll('[data-settings-group]')).map((sec) => ({
        id: sec.dataset.settingsGroup,
        top: Math.max(0, root.scrollTop + (sec.getBoundingClientRect().top - rootTop)),
      })),
    };
  });
}

async function getTocMap(page) {
  return page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('.settings-toc-item'));
    const sections = Array.from(document.querySelectorAll('.settings-tab-scroll [data-settings-group]'));
    return sections.map((sec, idx) => ({
      id: sec.dataset.settingsGroup,
      label: buttons[idx]?.textContent.trim() ?? null,
    }));
  });
}

async function runScopeChecks(page, scopeName, viewportLabel) {
  const tocLabels = await getTocLabels(page);
  const tocMap = await getTocMap(page);
  assert.ok(tocMap.length >= 2, `${scopeName} (${viewportLabel}): expected at least 2 sections`);
  assert.equal(tocLabels.length, tocMap.length, `${scopeName} (${viewportLabel}): TOC count should match rendered sections`);

  const firstLabel = tocMap[0].label;
  const lastLabel = tocMap[tocMap.length - 1].label;

  // 1. Top highlights first section
  await scrollContainerTo(page, 0);
  assert.equal(
    await getActiveTocLabel(page),
    firstLabel,
    `${scopeName} (${viewportLabel}): top should highlight "${firstLabel}"`,
  );

  // 2. Middle sections highlight accurately as we scroll down
  const info = await getSectionScrollTops(page);
  assert.ok(info.maxScroll > 0, `${scopeName} (${viewportLabel}): settings container should be scrollable`);

  const middleSections = info.sections.slice(1, -1);
  let checkedMiddle = 0;
  for (let i = 0; i < middleSections.length; i += 1) {
    const sec = middleSections[i];
    const targetTop = Math.min(sec.top + 8, info.maxScroll - 10);
    // Only assert exact match when the section can actually reach the activation zone without hitting bottom
    if (sec.top >= info.maxScroll - 10) continue;
    await scrollContainerTo(page, targetTop);
    const expected = tocMap.find((m) => m.id === sec.id)?.label;
    assert.equal(
      await getActiveTocLabel(page),
      expected,
      `${scopeName} (${viewportLabel}): scrolling to middle section "${sec.id}" (top=${Math.round(targetTop)}) should highlight "${expected}"`,
    );
    checkedMiddle += 1;
  }
  assert.ok(checkedMiddle >= 1, `${scopeName} (${viewportLabel}): expected to verify at least 1 middle section`);

  // 3. Bottom highlights the LAST section even if it is short
  await scrollContainerTo(page, info.scrollHeight);
  assert.equal(
    await getActiveTocLabel(page),
    lastLabel,
    `${scopeName} (${viewportLabel}): scrolling to bottom should highlight last section "${lastLabel}"`,
  );

  // 4. Scrolling back up to top highlights the first section again
  await scrollContainerTo(page, 0);
  assert.equal(
    await getActiveTocLabel(page),
    firstLabel,
    `${scopeName} (${viewportLabel}): scrolling back to top should highlight "${firstLabel}"`,
  );

  // 5. Clicking a TOC entry updates immediately and stays on that section after smooth scroll completes
  const tocVisible = await page.locator('.settings-toc').isVisible();
  if (tocVisible) {
    const clickTarget = tocMap[Math.min(tocMap.length - 1, Math.max(1, Math.floor(tocMap.length / 2)))];
    const targetBtn = page.locator('.settings-toc-item').filter({ hasText: clickTarget.label }).first();
    await targetBtn.click();
    // Immediate check before smooth scroll completes
    assert.equal(
      await getActiveTocLabel(page),
      clickTarget.label,
      `${scopeName} (${viewportLabel}): clicking "${clickTarget.label}" should highlight it immediately`,
    );
    assert.equal(
      await targetBtn.getAttribute('aria-current'),
      'true',
      `${scopeName} (${viewportLabel}): clicking "${clickTarget.label}" should set aria-current="true"`,
    );
    // Wait for smooth scroll + safety timeout to settle
    await page.waitForTimeout(600);
    await waitForRaf(page);
    assert.equal(
      await getActiveTocLabel(page),
      clickTarget.label,
      `${scopeName} (${viewportLabel}): "${clickTarget.label}" should remain highlighted after smooth scroll completes`,
    );
  }

  // Reset to top cleanly for next check
  await scrollContainerTo(page, 0);
}

withNoteCheckPage(async ({ page }) => {
  page.setDefaultTimeout(5000);
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err));

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.keyboard.press('Control+,');
  await page.locator('.settings-modal').waitFor({ state: 'visible' });
  await page.waitForTimeout(150);

  for (const vp of [
    { width: 1280, height: 800 },
    { width: 640, height: 480 },
  ]) {
    const label = `${vp.width}x${vp.height}`;
    await page.setViewportSize(vp);
    await waitForRaf(page);

    // Workspace scope
    await page.locator('.settings-scope-tab').filter({ hasText: 'Workspace' }).click();
    await page.waitForTimeout(120);
    await waitForRaf(page);
    await runScopeChecks(page, 'Workspace', label);

    // Application scope (proves scope switch rebinds scrollspy)
    await page.locator('.settings-scope-tab').filter({ hasText: 'Application' }).click();
    await page.waitForTimeout(120);
    await waitForRaf(page);
    await runScopeChecks(page, 'Application', label);

    // Switch back to Workspace and verify bottom still works (second switch)
    await page.locator('.settings-scope-tab').filter({ hasText: 'Workspace' }).click();
    await page.waitForTimeout(120);
    await waitForRaf(page);
    const wsToc = await getTocMap(page);
    const wsInfo = await getSectionScrollTops(page);
    await scrollContainerTo(page, wsInfo.scrollHeight);
    assert.equal(
      await getActiveTocLabel(page),
      wsToc[wsToc.length - 1].label,
      `Workspace (${label}): after switching back, bottom should highlight "${wsToc[wsToc.length - 1].label}"`,
    );
  }

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
  console.log('settings_scrollspy_check: PASS');
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
