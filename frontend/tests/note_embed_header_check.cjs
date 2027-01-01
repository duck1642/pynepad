const assert = require('node:assert/strict')
const { withLivePreviewPage } = require('./helpers/livePreviewFixture.cjs')

async function measureHeader(locator, prefix) {
  return locator.evaluate((card, pfx) => {
    const header = card.querySelector(`.${pfx}-note-embed-header`)
    const heading = card.querySelector(`.${pfx}-note-embed-heading`)
    const title = card.querySelector(`.${pfx}-note-embed-title`)
    const pathEl = card.querySelector(`.${pfx}-note-embed-path`)
    const actions = card.querySelector(`.${pfx}-note-embed-actions`)
    const openBtn = card.querySelector(`.${pfx}-note-embed-open`)
    const status = card.querySelector(`.${pfx}-note-embed-status`)
    const cs = (el) => (el ? getComputedStyle(el) : null)
    const rect = (el) => (el ? el.getBoundingClientRect().toJSON() : null)
    const headerCs = cs(header)
    const cardCs = cs(card)
    const titleCs = cs(title)
    const pathCs = cs(pathEl)
    const btnCs = cs(openBtn)
    const statusCs = cs(status)
    return {
      cardRadius: cardCs?.borderRadius,
      headerRect: rect(header),
      headingRect: rect(heading),
      titleRect: rect(title),
      pathRect: rect(pathEl),
      actionsRect: rect(actions),
      btnRect: rect(openBtn),
      headerMinHeight: headerCs?.minHeight,
      headerPadding: headerCs?.padding,
      headerGap: headerCs?.gap,
      headerFontFamily: headerCs?.fontFamily,
      titleFontWeight: titleCs?.fontWeight,
      titleWhiteSpace: titleCs?.whiteSpace,
      titleOverflow: titleCs?.overflow,
      titleTextOverflow: titleCs?.textOverflow,
      titleText: title?.textContent ?? '',
      pathText: pathEl?.textContent ?? '',
      pathWhiteSpace: pathCs?.whiteSpace,
      pathOverflow: pathCs?.overflow,
      pathTextOverflow: pathCs?.textOverflow,
      pathScrollWidth: pathEl?.scrollWidth ?? 0,
      pathClientWidth: pathEl?.clientWidth ?? 0,
      btnWidth: btnCs?.width,
      btnHeight: btnCs?.height,
      btnAriaLabel: openBtn?.getAttribute('aria-label'),
      btnTitle: openBtn?.getAttribute('title'),
      btnText: openBtn?.textContent?.trim() ?? '',
      btnHasSvg: Boolean(openBtn?.querySelector('svg')),
      statusDisplay: statusCs?.display,
      statusText: status?.textContent ?? '',
    }
  }, prefix)
}

async function run() {
  await withLivePreviewPage(async ({ page, panel, pageErrors }) => {
    // Scroll to render both text embed (Variant A reference) and markdown note embed
    await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content')
      let tile = content?.cmTile || null
      while (tile && tile.parent) tile = tile.parent
      const view = tile?.view
      if (!view) throw new Error('CodeMirror view unavailable')
      const textPos = view.state.doc.toString().indexOf('![Python source]')
      if (textPos < 0) throw new Error('Text embed fixture missing')
      root.querySelector('.cm-scroller').scrollTop = view.lineBlockAt(textPos).top
    })
    const textEmbed = panel.locator('.cm-lp-text-embed').filter({ hasText: 'Python source' })
    await textEmbed.locator('.cm-lp-text-embed-code code').waitFor()

    const textRef = await textEmbed.evaluate((card) => {
      const header = card.querySelector('.cm-lp-text-embed-header')
      const btn = card.querySelector('.cm-lp-text-embed-open')
      const cardCs = getComputedStyle(card)
      const headerCs = getComputedStyle(header)
      const btnCs = getComputedStyle(btn)
      return {
        cardRadius: cardCs.borderRadius,
        headerMinHeight: headerCs.minHeight,
        headerPadding: headerCs.padding,
        headerGap: headerCs.gap,
        headerFontFamily: headerCs.fontFamily,
        btnWidth: btnCs.width,
        btnHeight: btnCs.height,
      }
    })

    // Now scroll to the markdown note embed
    await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content')
      let tile = content?.cmTile || null
      while (tile && tile.parent) tile = tile.parent
      const view = tile?.view
      const pos = view.state.doc.toString().indexOf('![Embedded note]')
      if (pos < 0) throw new Error('Markdown note embed fixture missing')
      root.querySelector('.cm-scroller').scrollTop = view.lineBlockAt(pos).top
    })
    const noteEmbed = panel.locator('.cm-lp-note-embed').filter({ hasText: 'Embedded note' })
    await noteEmbed.locator('.cm-lp-note-embed-body .cm-lp-h1', { hasText: 'Embedded child note' }).waitFor()

    // Check wide & narrow viewports
    for (const viewport of [
      { name: 'wide', width: 1280, height: 820 },
      { name: 'narrow', width: 420, height: 820 },
    ]) {
      await page.setViewportSize(viewport)
      await page.waitForTimeout(80)

      // Inject a very long path on narrow viewport to prove ellipsis & non-overlap
      if (viewport.name === 'narrow') {
        await noteEmbed.evaluate((card) => {
          const pathEl = card.querySelector('.cm-lp-note-embed-path')
          if (pathEl) {
            const longPath = 'deeply/nested/workspace/folder/with/a/very/long/subpath/child-documentation-note.md'
            pathEl.textContent = longPath
            pathEl.title = longPath
          }
        })
      }

      const m = await measureHeader(noteEmbed, 'cm-lp')

      // Match Text/Code embed Variant A tokens
      assert.equal(m.cardRadius, textRef.cardRadius, `${viewport.name}: card border-radius must match text embed`)
      assert.equal(m.headerMinHeight, textRef.headerMinHeight, `${viewport.name}: header min-height must match text embed`)
      assert.equal(m.headerPadding, textRef.headerPadding, `${viewport.name}: header padding must match text embed`)
      assert.equal(m.headerGap, textRef.headerGap, `${viewport.name}: header gap must match text embed`)
      assert.equal(m.headerFontFamily, textRef.headerFontFamily, `${viewport.name}: header font-family must match text embed`)
      assert.equal(m.btnWidth, textRef.btnWidth, `${viewport.name}: button width must match text embed (26px)`)
      assert.equal(m.btnHeight, textRef.btnHeight, `${viewport.name}: button height must match text embed (26px)`)
      assert.equal(m.btnWidth, '26px', `${viewport.name}: Open note button width must be 26px`)
      assert.equal(m.btnHeight, '26px', `${viewport.name}: Open note button height must be 26px`)

      // Accessible icon-only Open note button
      assert.equal(m.btnAriaLabel, 'Open file', `${viewport.name}: aria-label must be "Open file"`)
      assert.equal(m.btnTitle, 'Open file', `${viewport.name}: title must be "Open file"`)
      assert.equal(m.btnText, '', `${viewport.name}: Open note button must be icon-only`)
      assert.equal(m.btnHasSvg, true, `${viewport.name}: Open note button must contain an SVG icon`)

      // Single-line compact header, no wrapping onto 2 lines
      assert.ok(m.headerRect.height <= 42, `${viewport.name}: header should stay single-line compact (got ${m.headerRect.height}px)`)
      assert.equal(m.titleWhiteSpace, 'nowrap', `${viewport.name}: title must not wrap`)
      assert.equal(m.titleTextOverflow, 'ellipsis', `${viewport.name}: title must use ellipsis`)
      assert.equal(m.titleFontWeight, '500', `${viewport.name}: title font-weight must be 500`)
      assert.equal(m.pathWhiteSpace, 'nowrap', `${viewport.name}: path must not wrap`)
      assert.equal(m.pathOverflow, 'hidden', `${viewport.name}: path overflow must be hidden`)
      assert.equal(m.pathTextOverflow, 'ellipsis', `${viewport.name}: path must use ellipsis`)
      assert.equal(m.statusText, '', `${viewport.name}: status should be empty on ok embed`)
      assert.equal(m.statusDisplay, 'none', `${viewport.name}: empty status must be display: none`)

      // No overlap between heading and button
      assert.ok(
        m.headingRect.right <= m.actionsRect.left + 0.5,
        `${viewport.name}: heading (${m.headingRect.right}) must not overlap actions (${m.actionsRect.left})`,
      )

      if (viewport.name === 'wide') {
        assert.equal(m.titleText, 'Embedded note')
        assert.equal(m.pathText, 'folder/child.md')
      } else {
        assert.ok(
          m.pathScrollWidth > m.pathClientWidth,
          `narrow: long path must truncate with ellipsis (scrollWidth=${m.pathScrollWidth}, clientWidth=${m.pathClientWidth})`,
        )
      }
    }

    // Working click action in Live Preview
    await page.setViewportSize({ width: 1280, height: 820 })
    await page.waitForTimeout(100)
    const liveOpenBtn = noteEmbed.locator('.cm-lp-note-embed-header .cm-lp-note-embed-open')
    await liveOpenBtn.scrollIntoViewIfNeeded()
    await liveOpenBtn.click()
    await page.locator('.note-panel[data-note-path="folder/child.md"]').waitFor({ timeout: 5000 })

    // Verify Read mode (shared Live Preview surface with .read-mode) uses the same compact header and working Open note button
    await page.getByRole('button', { name: 'live.md', exact: true }).click()
    await panel.waitFor({ state: 'visible', timeout: 4000 })
    await panel.getByRole('button', { name: 'Read', exact: true }).click()
    await panel.locator('.note-content.read-mode').first().waitFor({ state: 'visible', timeout: 4000 })
    await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content')
      let tile = content?.cmTile || null
      while (tile && tile.parent) tile = tile.parent
      const view = tile?.view
      const pos = view.state.doc.toString().indexOf('![Embedded note]')
      if (pos < 0) throw new Error('Markdown note embed fixture missing')
      root.querySelector('.cm-scroller').scrollTop = view.lineBlockAt(pos).top
    })
    const readEmbed = panel.locator('.note-content.read-mode .cm-lp-note-embed').filter({ hasText: 'Embedded note' })
    await readEmbed.locator('.cm-lp-note-embed-body .cm-lp-h1', { hasText: 'Embedded child note' }).waitFor({ timeout: 5000 })
    const rm = await measureHeader(readEmbed, 'cm-lp')
    assert.equal(rm.btnWidth, '26px', 'read: Open note button width must be 26px')
    assert.equal(rm.btnHeight, '26px', 'read: Open note button height must be 26px')
    assert.equal(rm.btnAriaLabel, 'Open file', 'read: aria-label must be "Open file"')
    assert.equal(rm.btnTitle, 'Open file', 'read: title must be "Open file"')
    assert.equal(rm.btnText, '', 'read: Open note button must be icon-only')
    assert.ok(rm.headerRect.height <= 42, `read: header should stay single-line compact (got ${rm.headerRect.height}px)`)
    assert.ok(rm.headingRect.right <= rm.actionsRect.left + 0.5, 'read: heading must not overlap actions')

    await readEmbed.locator('.cm-lp-note-embed-header .cm-lp-note-embed-open').first().click()
    await page.locator('.note-panel[data-note-path="folder/child.md"]').waitFor({ timeout: 4000 })

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`)
    console.log('note_embed_header_check passed')
  })
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
