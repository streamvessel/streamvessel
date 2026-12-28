import { MOCK_BUCKET, MOCK_CONNECTION, test, expect } from '../../fixtures/web';

test.use({ viewport: { width: 1400, height: 800 }, explorerView: 'explorer' });

test('the pane boundary reads as one crisp line, hovered or not', async ({ page, mockBackend }) => {
    const c = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'test' });
    mockBackend.seedBucketKeys(c.connectionId!, MOCK_BUCKET, ['a.txt']);
    await page.goto(`/s3-explorer/${c.connectionId}`);
    // The gutter only exists between two panes, so wait for the first to be live
    // before asking for a second.
    await expect(page.locator('[data-testid="file-list"]')).toBeVisible({ timeout: 15_000 });
    await page.locator('[data-testid="add-pane"]').click();
    await expect(page.locator('app-explorer-pane')).toHaveCount(2);

    const g = page.locator('[data-testid="pane-gutter"]').first();
    await expect(g).toBeVisible();

    const read = () => g.evaluate(el => {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        return {
            hit: Math.round(box.width),
            line: Math.round(box.width
                - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth)),
            clip: style.backgroundClip,
            colour: style.backgroundColor,
            outline: parseFloat(style.outlineWidth),
            outlineOffset: parseFloat(style.outlineOffset),
        };
    });

    const rest = await read();
    expect.soft(rest.clip, 'the line is drawn by clipping the fill to the content box').toBe('content-box');
    expect.soft(rest.line, 'a hairline at rest').toBe(1);

    await g.hover();

    const hovered = await read();
    // The `background` shorthand resets background-clip to border-box, which floods the
    // whole hit area and turns the line into a slab. Only the longhand keeps the clip.
    expect.soft(hovered.clip, 'hover must not reset the clip').toBe('content-box');
    expect.soft(hovered.line, 'hover thickens the line').toBeGreaterThan(rest.line);
    // Thicker, not wider: the grab area is fixed, so nothing beside it moves.
    expect.soft(hovered.hit, 'the hit area must not change').toBe(rest.hit);
    expect.soft(hovered.colour, 'hover must change the colour').not.toBe(rest.colour);

    // Keyboard focus is the same control in the same state and was missed when hover
    // was moved off the shorthand.
    await page.mouse.move(0, 0);
    await page.keyboard.press('Tab');
    await g.focus();

    const focused = await read();
    expect.soft(focused.clip, 'focus must not reset the clip').toBe('content-box');
    expect.soft(focused.line, 'focus thickens the line').toBe(hovered.line);
    expect.soft(focused.hit, 'the hit area must not change').toBe(rest.hit);
    expect.soft(focused.colour, 'focus must change the colour').not.toBe(rest.colour);
    // An inset ring is drawn on top of the fill it is meant to be seen against.
    expect.soft(focused.outline, 'focus draws a ring').toBeGreaterThan(0);
    expect.soft(focused.outlineOffset, 'the ring must not sit inside the fill')
        .toBeGreaterThanOrEqual(0);
});
