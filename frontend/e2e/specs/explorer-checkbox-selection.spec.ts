import { test, expect } from '../fixtures/extension';
import { resetBucketWith } from '../helpers/s3';
import { SELECTED_TREE_ROW, explorerRowByPath, explorerRowCheckboxByPath } from '../helpers/selectors';

test.describe('Tree-table checkbox selection (extension mode, MiniStack backend)', () => {

    // A mousedown-and-jiggle on the checkbox used to cross Chromium's drag
    // threshold and start a ROW drag, so no click ever fired and the row could be
    // dropped onto another folder. Uses the real mouse, not the synthesized
    // DragEvents in helpers/dnd.ts — those dispatch straight at the row and so
    // bypass the drag-initiation this guards.
    test('a small drag starting on a row checkbox selects the row instead of dragging it', async ({ extensionPage, openSeeded, s3 }) => {
        await resetBucketWith(s3, ['alpha.txt']);
        await openSeeded();

        const alpha = extensionPage.locator(explorerRowByPath('alpha.txt'));
        await expect(alpha).toBeVisible({ timeout: 10_000 });

        const checkbox = extensionPage.locator(explorerRowCheckboxByPath('alpha.txt'));
        // The raw mouse below waits for nothing, and PrimeNG 21 lays its virtual scroller out a
        // moment after the rows first show: a trial click waits until the box is stable.
        await checkbox.click({ trial: true });
        const box = (await checkbox.boundingBox())!;
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;

        // Out to just inside the checkbox's own right edge and back: far enough to
        // trip the ~3px drag threshold, while press and release both land on the
        // checkbox so a click is still the correct outcome.
        await extensionPage.mouse.move(cx, cy);
        await extensionPage.mouse.down();
        await extensionPage.mouse.move(box.x + box.width - 2, cy, { steps: 5 });
        await extensionPage.mouse.move(cx, cy, { steps: 5 });
        await extensionPage.mouse.up();

        await expect(alpha).toHaveClass(SELECTED_TREE_ROW);
    });

});
