import type { Locator, Page } from '@playwright/test';
import { confirmAnswer, MockAssistantRun, textAnswer } from '../../fixtures/assistant-mock';
import { PHONE_VIEWPORT } from '../../fixtures/constants';
import { expect, MOCK_BUCKET, MOCK_CONNECTION, test, WebMockBackend } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';

// The assistant at a phone's width, where it is a sheet over the whole page. The page opens at that
// width from the start: the explorer lays itself out once, at mount, for the width it has.

const SERVING_ASSISTANT = {
    dedicated: false, branding: null,
    signIn: { mode: 'stream-vessel-login', google: true, github: true, email: true },
    features: { assistant: true, sharing: true },
};

async function openExplorer(page: Page, mock: WebMockBackend): Promise<string> {
    mock.installConfig = SERVING_ASSISTANT;
    mock.assistant.seedAiService();
    const id = mock.seedConnection(MOCK_CONNECTION).connectionId!;
    mock.seedBucketKeys(id, MOCK_BUCKET, ['notes.txt', 'old/a.txt']);
    await page.setViewportSize(PHONE_VIEWPORT);
    await page.goto(`/s3-explorer?open=${id}&features=ASSISTANT`);
    await expect(page.locator(sel.explorerTree)).toBeVisible({ timeout: 15_000 });
    return id;
}

async function openSheet(page: Page): Promise<Locator> {
    await page.getByTestId('assistant-strip-toggle').click();
    const chat = page.getByTestId('assistant-panel');
    await expect(chat).toBeVisible({ timeout: 15_000 });
    return chat;
}

async function ask(chat: Locator, question: string): Promise<void> {
    await chat.locator('textarea').fill(question);
    await chat.locator('textarea').press('Enter');
}

function deleteCard(connectionId: string): object {
    const at = (path: string) => ({ connectionId, bucket: MOCK_BUCKET, path });
    return {
        confirmationId: 'conf-1', toolCallId: 'delete-1', kind: 'DELETE', tone: 'WARN',
        title: [{ text: 'Delete 1 file from ' }, { value: MOCK_BUCKET, place: at('') }, { text: '?' }],
        lines: [[{ text: 'Deleted files cannot be brought back.' }]],
        list: { items: [{ value: 'old/a.txt', place: at('old/a.txt') }], more: 0 },
        choices: [{ id: 'ALLOW', label: 'Delete', style: 'DANGER', answered: `Allowed: delete 1 file from ${MOCK_BUCKET}.` },
            { id: 'DENY', label: 'Don\'t delete', style: 'PLAIN', answered: 'Not deleted. Nothing was changed.' }],
    };
}

const toolResult = (run: MockAssistantRun['body']) => {
    const tool = [...run.messages].reverse().find(message => message.role === 'tool');
    return tool ? JSON.parse(String(tool.content)) : null;
};

test('a phone opens the assistant from the bottom strip over the whole page, and Back closes it where it was', async ({ page, mockBackend }) => {
    await openExplorer(page, mockBackend);
    const url = page.url();
    // The desktop toolbar is not drawn at this width; the strip is, with nothing selected.
    await expect(page.getByTestId('assistant-toggle')).toHaveCount(0);
    const toggle = page.getByTestId('assistant-strip-toggle');
    await expect(toggle).toBeVisible();
    expect.soft((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    const chat = await openSheet(page);
    const dock = page.getByTestId('assistant-dock');
    await expect(dock).toHaveAttribute('role', 'dialog');
    // Over the app's top bar too: the sheet is the whole viewport.
    expect(await dock.boundingBox()).toEqual({ x: 0, y: 0, width: PHONE_VIEWPORT.width, height: PHONE_VIEWPORT.height });
    await expect(page.getByTestId('assistant-sheet-title')).toBeFocused();
    await expect(chat.getByTestId('assistant-context')).toContainText(`${MOCK_CONNECTION.connectionName} › ${MOCK_BUCKET}`);
    // Under the sheet the explorer takes no focus, and the URL says nothing of the assistant.
    await expect(page.locator('.explorer-panes')).toHaveAttribute('inert', '');
    expect(page.url()).toBe(url);
    // 16 px, or iOS zooms the page in when the box takes the focus.
    expect(await chat.locator('textarea').evaluate(el => getComputedStyle(el).fontSize)).toBe('16px');

    await page.goBack();
    await expect(dock).toBeHidden();
    expect(page.url()).toBe(url);
    await expect(toggle).toBeFocused();
    await expect(page.locator('.explorer-panes')).not.toHaveAttribute('inert');

    // Its back arrow is the same as Back, and the conversation is kept.
    mockBackend.assistant.answer = run => ({ events: textAnswer(run, 'Two files.') });
    await openSheet(page);
    await ask(chat, 'What is here?');
    await expect(chat.getByTestId('assistant-answer')).toContainText('Two files.');
    const entries = await page.evaluate(() => history.length);
    await chat.getByTestId('assistant-sheet-close').click();
    await expect(dock).toBeHidden();
    await openSheet(page);
    await expect(chat.getByTestId('assistant-answer')).toContainText('Two files.');
    // Opening again goes back onto the same entry: the history does not grow with each opening.
    expect(await page.evaluate(() => history.length)).toBe(entries);
});

test('a card stacks its choices with the safe one last, and a place it links peeks while the card stays answerable', async ({ page, mockBackend }) => {
    const connectionId = await openExplorer(page, mockBackend);
    let answered: { confirmationId: string; choice: string } | null = null;
    // The first run asks; the one that carries the answer records it.
    const turns = [
        (run: MockAssistantRun['body']) => ({ events: confirmAnswer(run, deleteCard(connectionId)) }),
        (run: MockAssistantRun['body']) => {
            answered = toolResult(run);
            return { events: textAnswer(run, 'Left it alone.') };
        },
    ];
    mockBackend.assistant.answer = (run, index) => turns[Math.min(index, turns.length - 1)](run);
    const chat = await openSheet(page);
    await ask(chat, 'Delete old/a.txt');
    const card = chat.getByTestId('confirm-change-card');
    await expect(card).toBeVisible();
    const allow = card.getByRole('button', { name: 'Delete', exact: true });
    const deny = card.getByRole('button', { name: 'Don\'t delete' });
    const [a, d] = [await allow.boundingBox(), await deny.boundingBox()];
    expect.soft(d!.y, 'the safe choice is last').toBeGreaterThan(a!.y);
    expect.soft(a!.width, 'stacked full width').toBeGreaterThan(300);
    await expect(chat.locator('textarea')).toHaveAttribute('placeholder', 'Answer above, or type');

    // The file link shows it in the explorer: the sheet steps aside, and the strip is the way back.
    await card.locator('.assistant-place-link', { hasText: 'a.txt' }).click();
    const dock = page.getByTestId('assistant-dock');
    await expect(dock).toBeHidden();
    const back = page.getByTestId('assistant-strip-return');
    await expect(back).toBeVisible();
    await expect(back).toContainText('Back to assistant');
    await expect(page.getByTestId('assistant-strip-activity')).toHaveText('Waiting for your answer');
    await expect(page.getByTestId('explorer-selection-count')).toHaveText('1 selected');

    // Back steps the explorer's own folder history first, then returns to the chat.
    await page.goBack();
    await expect(back).toBeVisible();
    await page.goBack();
    await expect(dock).toBeVisible();
    await expect(card.getByRole('button', { name: 'Don\'t delete' })).toBeVisible();

    // The return bar brings it back too, and the card is still the one to answer.
    await card.locator('.assistant-place-link', { hasText: 'a.txt' }).click();
    await expect(back).toBeVisible();
    await back.click();
    await expect(dock).toBeVisible();
    await card.getByRole('button', { name: 'Don\'t delete' }).click();
    await expect(chat.getByTestId('assistant-answer').last()).toContainText('Left it alone.');
    expect(answered).toMatchObject({ confirmationId: 'conf-1', choice: 'DENY' });

    // Back from the chat closes it, and nothing of this opening comes back by Back.
    await page.goBack();
    await expect(dock).toBeHidden();
    await expect(back).toBeHidden();
    await page.goBack();
    await expect(dock).toBeHidden();
});

test('settings take the sheet\'s header, whose arrow goes back to the chat', async ({ page, mockBackend }) => {
    await openExplorer(page, mockBackend);
    const chat = await openSheet(page);
    await chat.getByTestId('assistant-settings-toggle').click();
    await expect(page.getByTestId('assistant-sheet-title')).toHaveText('Settings');
    await expect(page.getByTestId('assistant-sheet-title')).toBeFocused();
    await expect(chat.getByTestId('assistant-context')).toBeHidden();
    await expect(chat.getByText('Buckets the assistant may read')).toBeVisible();
    // Its fields are 16 px too, or iOS zooms the page into them.
    await chat.getByTestId('ai-service-add').click();
    expect(await chat.locator('#ai-service-key').evaluate(el => getComputedStyle(el).fontSize)).toBe('16px');
    await chat.getByRole('button', { name: 'Cancel' }).click();

    await chat.getByTestId('assistant-settings-back').click();
    await expect(page.getByTestId('assistant-sheet-title')).toHaveText('Assistant');
    await expect(chat.getByTestId('assistant-settings-toggle').locator('button')).toBeFocused();
    await expect(chat.locator('textarea')).toBeVisible();
});

test('the sheet becomes the dock beside the panes when the window widens, and a sheet again when it narrows', async ({ page, mockBackend }) => {
    await openExplorer(page, mockBackend);
    const chat = await openSheet(page);
    await chat.locator('textarea').fill('kept as typed');

    await page.setViewportSize({ width: 1100, height: PHONE_VIEWPORT.height });
    const dock = page.getByTestId('assistant-dock');
    await expect(dock).not.toHaveAttribute('role', 'dialog');
    expect((await dock.boundingBox())!.width).toBeLessThan(600);
    await expect(page.getByTestId('assistant-toggle')).toHaveAttribute('aria-pressed', 'true');

    await page.setViewportSize(PHONE_VIEWPORT);
    await expect(dock).toHaveAttribute('role', 'dialog');
    await expect(chat.locator('textarea')).toHaveValue('kept as typed');
    await page.goBack();
    await expect(dock).toBeHidden();
});
