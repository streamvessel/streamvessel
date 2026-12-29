import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Locator, Page, Request } from '@playwright/test';
import { CHECKOUT_ROOT } from '../../env';
import { confirmAnswer, MockAssistantRun, MockRunAnswer, textAnswer } from '../../fixtures/assistant-mock';
import { expect, MOCK_BUCKET, MOCK_CONNECTION, test, WebMockBackend } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';

const SERVING_ASSISTANT = {
    dedicated: false, branding: null,
    signIn: { mode: 'stream-vessel-login', google: true, github: true, email: true },
    features: { assistant: true, sharing: true },
};

/** Opens the explorer on one account connection with the assistant offered; answers its id. */
async function openExplorer(page: Page, mock: WebMockBackend, aiService = true, shared = false,
                            keys: string[] = ['notes.txt', 'old/a.txt']): Promise<string> {
    mock.installConfig = SERVING_ASSISTANT;
    if (aiService) mock.assistant.seedAiService();
    const id = (shared
        ? mock.seedSharedConnection({
            connectionId: 'shared-1', connectionName: 'Agency drive',
            owned: false, ownerEmail: 'dana@example.com', permission: 'FULL', bucketPath: `${MOCK_BUCKET}/`,
            scopes: [{ shareId: 's-1', bucket: MOCK_BUCKET, keyPrefix: '', permission: 'FULL' }],
        })
        : mock.seedConnection(MOCK_CONNECTION)).connectionId!;
    if (shared) mock.setBuckets(id, [MOCK_BUCKET]);
    mock.seedBucketKeys(id, MOCK_BUCKET, keys);
    await page.goto(`/s3-explorer?open=${id}&features=ASSISTANT`);
    await expect(page.locator(sel.explorerTree)).toBeVisible({ timeout: 15_000 });
    return id;
}

async function openChat(page: Page): Promise<Locator> {
    await page.getByTestId('assistant-toggle').click();
    const chat = page.getByTestId('assistant-panel');
    await expect(chat).toBeVisible({ timeout: 15_000 });
    return chat;
}

async function ask(chat: Locator, question: string): Promise<void> {
    const input = chat.locator('textarea');
    await expect(input).toBeVisible();
    await input.fill(question);
    await input.press('Enter');
}

/** Every request the page and its workers make, and every socket it opens. */
function recordNetwork(page: Page): { requests: string[]; sockets: string[] } {
    const seen = { requests: [] as string[], sockets: [] as string[] };
    page.on('request', (request: Request) => seen.requests.push(request.url()));
    page.on('websocket', socket => seen.sockets.push(socket.url()));
    return seen;
}

type Turn = (run: MockAssistantRun['body']) => MockRunAnswer;

/** Answers run n with the n-th turn, and every run after the last with the last. */
function scripted(...turns: Turn[]): (run: MockAssistantRun['body'], index: number) => MockRunAnswer {
    return (run, index) => turns[Math.min(index, turns.length - 1)](run);
}

const toolResult = (run: MockAssistantRun['body']) => {
    const tool = [...run.messages].reverse().find(message => message.role === 'tool');
    return tool ? JSON.parse(String(tool.content)) : null;
};

/** A card as the server writes it: every word and choice. */
function deleteArgs(connectionId: string, overrides: object = {}): object {
    const at = (path: string) => ({ connectionId, bucket: MOCK_BUCKET, path });
    return {
        confirmationId: 'conf-1', toolCallId: 'delete-1', kind: 'DELETE', tone: 'WARN',
        title: [{ text: 'Delete 1 file from ' }, { value: MOCK_BUCKET, place: at('') }, { text: '?' }],
        lines: [[{ text: 'Deleted files cannot be brought back.' }], [{ text: 'This bucket keeps no old versions of files.' }]],
        list: { items: [{ value: 'old/a.txt', place: at('old/a.txt') }], more: 0 },
        choices: [{ id: 'ALLOW', label: 'Delete', style: 'DANGER', answered: `Allowed: delete 1 file from ${MOCK_BUCKET}.` },
            { id: 'DENY', label: 'Don\'t delete', style: 'PLAIN', answered: 'Not deleted. Nothing was changed.' }],
        ...overrides,
    };
}

/**
 * The extension policy's `style-src 'unsafe-inline'` names no 'self', so served from http it
 * refuses the app's own styles.css as well as the chat's: the page's stylesheets are not counted.
 */
function ownStylesheet(violation: string, origin: string): boolean {
    const [directive, blocked] = violation.split(' ');
    return directive === 'style-src-elem' && blocked.startsWith(origin + '/') && blocked.endsWith('.css');
}

/** Serves every document with the extension's CSP and records what it refuses in `window.violations`. */
async function underExtensionPolicy(page: Page): Promise<void> {
    const manifest = JSON.parse(readFileSync(path.join(CHECKOUT_ROOT, 'src/extension/manifest.json'), 'utf8'));
    const policy: string = manifest.content_security_policy.extension_pages;
    await page.route('**/*', async route => {
        if (route.request().resourceType() !== 'document') return route.fallback();
        const response = await route.fetch();
        await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': policy } });
    });
    await page.addInitScript(() => {
        (window as unknown as { violations: string[] }).violations = [];
        document.addEventListener('securitypolicyviolation', event =>
            (window as unknown as { violations: string[] }).violations.push(`${event.effectiveDirective} ${event.blockedURI} ${event.sourceFile}:${event.lineNumber}:${event.columnNumber}`));
    });
}

// The panel calls the server alone, and draws an image an answer names as a link, never fetching it. It
// runs under the extension's CSP (src/extension/manifest.json): the panel is web only, but its code
// must need no eval and no remote script, and try no request a stricter page would refuse.
test('the chat answers through the server alone, nothing leaves the page, and the extension\'s policy refuses nothing', async ({ page, mockBackend, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    const network = recordNetwork(page);
    await underExtensionPolicy(page);
    mockBackend.assistant.answer = run => ({ events: textAnswer(run, 'Your bucket holds **two files**. ![preview](https://images.example.com/p.png)') });

    const connectionId = await openExplorer(page, mockBackend);
    const chat = await openChat(page);
    await expect(chat.getByTestId('assistant-context')).toContainText(`${MOCK_CONNECTION.connectionName} › ${MOCK_BUCKET}`);
    await ask(chat, 'What is in this bucket?');

    await expect(chat.getByTestId('assistant-answer')).toContainText('Your bucket holds two files.');
    await expect.soft(chat.getByTestId('assistant-markdown')).toBeVisible();
    await expect.soft(chat.locator('img')).toHaveCount(0);
    await expect.soft(chat.getByRole('link', { name: 'preview' })).toHaveAttribute('href', 'https://images.example.com/p.png');

    const runs = mockBackend.assistant.runs;
    expect(runs).toHaveLength(1);
    expect.soft(runs[0].headers['x-xsrf-token']).toBeTruthy();
    expect.soft(runs[0].body.messages.at(-1)).toMatchObject({ role: 'user', content: 'What is in this bucket?' });
    expect.soft(runs[0].body.forwardedProps.explorer).toMatchObject({ connectionId, bucket: MOCK_BUCKET, prefix: '' });

    // The run has ended: anything the chat starts after one has started by now.
    await expect(chat.getByTestId('assistant-working')).toHaveCount(0);
    // A tab whose conversation had never run asks the server for none.
    expect(network.requests.filter(url => /\/api\/assistant\/threads\//.test(url))).toEqual([]);
    const elsewhere = network.requests.filter(url => !url.startsWith(origin + '/') && !/^(data|blob):/.test(url));
    expect(elsewhere).toEqual([]);
    // `ng serve` opens its own live-reload socket on the page's host; any other socket leaves it.
    expect(network.sockets.filter(url => new URL(url).host !== new URL(origin).host)).toEqual([]);

    const violations = (await page.evaluate(() => (window as unknown as { violations: string[] }).violations))
        .filter(violation => !ownStylesheet(violation, origin));
    expect(violations).toEqual([]);
});

test('a first visit adds an AI service, tests it, and then asks', async ({ page, mockBackend }) => {
    await openExplorer(page, mockBackend, false);
    const chat = await openChat(page);
    await expect(chat.getByTestId('assistant-blocked')).toContainText('Connect an AI account you pay for');
    await expect(chat.locator('textarea')).toBeHidden();

    await chat.getByTestId('assistant-add-ai-service').click();
    const form = chat.getByTestId('ai-service-form');
    await form.locator('#ai-service-name').fill('Mine');
    await form.locator('#ai-service-model').fill('a-model');
    await form.locator('#ai-service-key').fill('sk-test-key');
    await form.getByTestId('ai-service-save').click();

    // The new service passed its test, so the panel goes on to the chat the user came for.
    await expect(chat.locator('textarea')).toBeVisible();
    await expect(chat.getByTestId('assistant-settings-toggle')).toHaveAttribute('aria-pressed', 'false');
    await expect(chat.getByTestId('ai-service-form')).toBeHidden();
    const created = mockBackend.assistant.aiServiceRequests.find(request => request.method === 'POST');
    expect.soft(created?.body).toMatchObject({ kind: 'ANTHROPIC', name: 'Mine', model: 'a-model', apiKey: 'sk-test-key' });

    // Write-only: the list never shows a key, and the page never receives one.
    await chat.getByTestId('assistant-settings-toggle').click();
    await expect(chat.getByTestId('ai-service-row')).toContainText('Mine');
    await expect.soft(chat.getByTestId('ai-service-row')).not.toContainText('sk-test-key');

    await chat.getByTestId('assistant-settings-toggle').click();
    await ask(chat, 'Hi');
    await expect(chat.getByTestId('assistant-answer')).toContainText('Done.');
});

test('a change asks first, and its choice is the whole answer', async ({ page, mockBackend }) => {
    const connectionId = await openExplorer(page, mockBackend);
    mockBackend.assistant.answer = scripted(
        run => ({ events: confirmAnswer(run, deleteArgs(connectionId)) }),
        run => ({ events: textAnswer(run, 'Deleted old/a.txt.') }),
    );

    const chat = await openChat(page);
    await ask(chat, 'Delete old/a.txt');
    const card = chat.getByTestId('confirm-change-card');
    await expect(card.getByTestId('confirm-change-title')).toContainText(`Delete 1 file from ${MOCK_BUCKET}?`);
    await expect.soft(card.getByTestId('confirm-change-line'))
        .toHaveText(['Deleted files cannot be brought back.', 'This bucket keeps no old versions of files.']);
    await expect.soft(card.getByTestId('confirm-change-choice')).toHaveText(['Delete', 'Don\'t delete']);

    await card.locator('[data-choice="ALLOW"]').click();
    await expect(card.getByTestId('confirm-change-outcome')).toHaveText(`Allowed: delete 1 file from ${MOCK_BUCKET}.`);
    await expect(chat.getByTestId('assistant-answer').last()).toContainText('Deleted old/a.txt.');
    const runs = mockBackend.assistant.runs;
    expect(runs).toHaveLength(2);
    expect(toolResult(runs[1].body)).toEqual({ confirmationId: 'conf-1', choice: 'ALLOW' });
    expect(runs[1].body.threadId).toBe(runs[0].body.threadId);
});

/** A delete card of eight folders as the server now writes it: weights, a footnote, answered parts and a turn-on offer. */
function foldersArgs(connectionId: string): object {
    const at = (path: string) => ({ connectionId, bucket: MOCK_BUCKET, path });
    const folders = Array.from({ length: 8 }, (_, month) => `logs/2026-0${month + 1}/`);
    return deleteArgs(connectionId, {
        tone: 'DANGER',
        title: [{ text: 'Delete 8 folders from ' }, { value: MOCK_BUCKET, place: at('') }, { text: '?' }],
        lines: [[{ text: 'Deleted files cannot be brought back.', weight: 'STRONG' }],
            [{ text: 'This bucket keeps no old versions of files.', weight: 'MUTED' }]],
        list: { items: folders.map(folder => ({ value: folder, place: at(folder) })), more: 0 },
        footnote: [{ text: 'Covers the other deletes in ' }, { value: MOCK_BUCKET, place: at('') },
            { text: ' for this request. Your next message asks again.' }],
        offers: [{ type: 'TURN_ON_VERSIONING', connectionId, bucket: MOCK_BUCKET, answered: [{ text: 'Allowed: delete 8 folders.' }] }],
        choices: [{
            id: 'ALLOW', label: 'Delete', style: 'DANGER', answered: `Allowed: delete 8 folders from ${MOCK_BUCKET}.`,
            answeredParts: [{ text: 'Allowed: delete 8 folders from ' }, { value: MOCK_BUCKET, place: at('') }, { text: '.' }],
        }, { id: 'DENY', label: 'Don\'t delete', style: 'PLAIN', answered: 'Not deleted. Nothing was changed.' }],
    });
}

test('a card reads in one order, lists five, and folds to its answer once answered', async ({ page, mockBackend }) => {
    const connectionId = await openExplorer(page, mockBackend);
    mockBackend.assistant.answer = scripted(
        run => ({ events: confirmAnswer(run, foldersArgs(connectionId)) }),
        run => ({ events: textAnswer(run, 'Deleted.') }),
    );

    const chat = await openChat(page);
    await ask(chat, 'Delete the 2026 logs');
    const card = chat.getByTestId('confirm-change-card');
    await expect(card.getByTestId('confirm-change-title')).toContainText(`Delete 8 folders from ${MOCK_BUCKET}?`);
    await expect.soft(card.getByTestId('confirm-change-line').first()).toHaveAttribute('data-weight', 'STRONG');
    await expect.soft(card.getByTestId('confirm-change-line').last()).toHaveAttribute('data-weight', 'MUTED');
    await expect.soft(card.locator('[data-testid="confirm-change-list"] li')).toHaveCount(6);
    await expect.soft(card.getByTestId('confirm-change-more')).toContainText('and 3 more');
    await card.getByTestId('confirm-change-show-all').click();
    await expect.soft(card.locator('[data-testid="confirm-change-list"] li')).toHaveCount(8);
    // Title, lines, list, buttons, footnote: each below the one before.
    const tops = await Promise.all(['confirm-change-title', 'confirm-change-line', 'confirm-change-list', 'confirm-change-answers',
        'confirm-change-footnote'].map(async id => (await card.getByTestId(id).first().boundingBox())!.y));
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
    await expect.soft(card.getByTestId('confirm-change-footnote'))
        .toHaveText(`Covers the other deletes in ${MOCK_BUCKET} for this request. Your next message asks again.`);

    await card.locator('[data-choice="ALLOW"]').click();
    const summary = card.getByTestId('confirm-change-summary');
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    await expect(summary.getByTestId('confirm-change-outcome')).toHaveText(`Allowed: delete 8 folders from ${MOCK_BUCKET}.`);
    await expect.soft(summary.getByTestId('card-value')).toHaveText([MOCK_BUCKET]);
    await expect(card.getByTestId('confirm-change-title')).toBeHidden();
    await summary.click();
    await expect(summary).toHaveAttribute('aria-expanded', 'true');
    await expect(card.getByTestId('confirm-change-title')).toBeVisible();
    await expect(card.locator('[data-choice="ALLOW"]')).toHaveCount(0);
});

test('turning versioning on from a card takes the buttons\' place, Back brings them back, and it then allows', async ({ page, mockBackend }) => {
    const connectionId = await openExplorer(page, mockBackend);
    mockBackend.assistant.answer = scripted(
        run => ({ events: confirmAnswer(run, foldersArgs(connectionId)) }),
        run => ({ events: textAnswer(run, 'Deleted.') }),
    );

    const chat = await openChat(page);
    await ask(chat, 'Delete the 2026 logs');
    const card = chat.getByTestId('confirm-change-card');
    await expect(card.getByTestId('confirm-change-choice')).toHaveText(['Delete', 'Don\'t delete']);
    await card.getByTestId('confirm-change-offer-versioning').click();
    await expect(card.getByTestId('confirm-change-turn-on-step')).toContainText(`Turn on versioning in ${MOCK_BUCKET}`);
    await expect(card.getByTestId('confirm-change-answers')).toHaveCount(0);
    await card.getByTestId('confirm-change-back').click();
    await expect(card.getByTestId('confirm-change-answers')).toBeVisible();
    await expect(card.getByTestId('confirm-change-turn-on-step')).toHaveCount(0);

    await card.getByTestId('confirm-change-offer-versioning').click();
    await card.getByTestId('confirm-change-turn-on').click();
    await expect(card.getByTestId('confirm-change-summary').getByTestId('confirm-change-outcome'))
        .toHaveText(`Versioning is on in ${MOCK_BUCKET}. Allowed: delete 8 folders. They can be brought back for 30 days.`);
    expect(mockBackend.assistant.versioningChanges).toEqual([
        { connectionId, bucket: MOCK_BUCKET, body: { enabled: true, expireOldVersionsAfterDays: 30 } },
    ]);
    await expect(chat.getByTestId('assistant-answer').last()).toContainText('Deleted.');
    expect(toolResult(mockBackend.assistant.runs[1].body)).toEqual({ confirmationId: 'conf-1', choice: 'ALLOW' });
});

test('at a phone\'s width, a card\'s buttons stack full width with the refusal last', async ({ page, mockBackend }) => {
    const connectionId = await openExplorer(page, mockBackend);
    mockBackend.assistant.answer = scripted(run => ({ events: confirmAnswer(run, foldersArgs(connectionId)) }));

    const chat = await openChat(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await ask(chat, 'Delete the 2026 logs');
    const answers = chat.getByTestId('confirm-change-answers');
    await expect(answers).toBeVisible();
    const row = (await answers.boundingBox())!;
    const buttons = ['[data-choice="ALLOW"]', '[data-testid="confirm-change-offer-versioning"]', '[data-choice="DENY"]'];
    const boxes = await Promise.all(buttons.map(async button => (await answers.locator(button).locator('button').first().boundingBox())!));
    for (const box of boxes) expect(box.width).toBeGreaterThan(row.width - 2);
    expect(boxes.map(box => box.y)).toEqual([...boxes.map(box => box.y)].sort((a, b) => a - b));
});

test('an owner sees requests to turn on versioning, and answers them', async ({ page, mockBackend }) => {
    mockBackend.installConfig = SERVING_ASSISTANT;
    const connectionId = mockBackend.seedConnection(MOCK_CONNECTION).connectionId!;
    mockBackend.assistant.openRequests = [
        { id: 'r-1', connectionId, bucket: MOCK_BUCKET, requesterEmail: 'bob@example.com', sentAt: '2026-12-10T10:00:00Z' },
        { id: 'r-2', connectionId, bucket: 'other', requesterEmail: null, sentAt: '2026-12-11T10:00:00Z' },
    ];
    await page.goto('/s3-connections?features=ASSISTANT');

    const requests = page.getByTestId('versioning-requests');
    await expect(requests.getByTestId('versioning-request')).toHaveCount(2);
    await expect.soft(requests).toContainText(`${MOCK_CONNECTION.connectionName} › ${MOCK_BUCKET}`);
    await expect.soft(requests).toContainText('bob@example.com');
    // The owner is told what the requester's own card says, and chooses the days as they would there.
    await expect.soft(requests).toContainText('may cost money');
    await requests.getByTestId('old-version-days-change').click();
    await requests.getByTestId('old-version-days-input').fill('60');

    await requests.locator(`[data-bucket="${MOCK_BUCKET}"]`).getByTestId('versioning-request-turn-on').click();
    await expect(requests.getByTestId('versioning-request')).toHaveCount(1);
    expect(mockBackend.assistant.versioningChanges).toEqual([
        { connectionId, bucket: MOCK_BUCKET, body: { enabled: true, expireOldVersionsAfterDays: 60 } },
    ]);

    await requests.getByTestId('versioning-request-dismiss').click();
    await expect(page.getByTestId('versioning-requests')).toHaveCount(0);
    expect(mockBackend.assistant.dismissed).toEqual(['r-2']);
});

test('on a window narrowed to a phone\'s width, the open chat covers the panes', async ({ page, mockBackend }) => {
    await openExplorer(page, mockBackend);
    await openChat(page);
    await page.setViewportSize({ width: 375, height: 740 });
    const dock = page.getByTestId('assistant-dock');
    await expect(dock.locator('textarea')).toBeVisible();
    const box = await dock.boundingBox();
    expect(box?.width).toBeGreaterThan(360);
});

test('the explorer lists again what the assistant changed', async ({ page, mockBackend }) => {
    const connectionId = await openExplorer(page, mockBackend);
    await expect(page.getByTestId('explorer-row-old')).toBeVisible();
    mockBackend.assistant.answer = run => {
        mockBackend.seedBucketKeys(connectionId, MOCK_BUCKET, ['notes.txt']);
        const args = { connectionId, bucket: MOCK_BUCKET, keyPrefix: 'old/' };
        return { events: [
            { type: 'RUN_STARTED', threadId: run.threadId, runId: run.runId },
            { type: 'TOOL_CALL_START', toolCallId: 'call-1', toolCallName: 'delete_prefix' },
            { type: 'TOOL_CALL_ARGS', toolCallId: 'call-1', delta: JSON.stringify(args) },
            { type: 'TOOL_CALL_END', toolCallId: 'call-1' },
            { type: 'TOOL_CALL_RESULT', messageId: 'result-1', toolCallId: 'call-1', content: '{"deleted":1}' },
            ...textAnswer(run, 'Deleted old/.').slice(1),
        ] };
    };

    const chat = await openChat(page);
    await ask(chat, 'Delete old/');
    await expect(chat.getByTestId('assistant-answer').last()).toContainText('Deleted old/.');
    await expect(page.getByTestId('explorer-row-old')).toHaveCount(0);
    await expect(page.getByTestId('explorer-row-notes.txt')).toBeVisible();
});

test('a place the answer links to opens in the explorer, and one not among the connections opens nothing', async ({ page, mockBackend }) => {
    const connectionId = await openExplorer(page, mockBackend);
    await expect(page.getByTestId('explorer-row-notes.txt')).toBeVisible();
    mockBackend.assistant.answer = run => ({ events: textAnswer(run,
        `The old files are in [old/](sv:place?c=${connectionId}&b=${MOCK_BUCKET}&p=old%2F); `
        + `the rest in [elsewhere](sv:place?c=00000000-0000-0000-0000-000000000000&b=${MOCK_BUCKET}).`) });

    const chat = await openChat(page);
    const urlBefore = page.url();
    await ask(chat, 'Where are the old files?');
    const answer = chat.getByTestId('assistant-answer').last();
    await answer.getByRole('link', { name: 'old/' }).click();
    // A folder is the Explorer view's: the tree-table turns to it, at old/.
    await expect(page.locator(sel.feRow('a.txt'))).toBeVisible();
    await expect(page.locator(sel.feRow('notes.txt'))).toHaveCount(0);
    await expect(chat.getByTestId('assistant-context')).toContainText(`${MOCK_BUCKET} › old`);
    // The link opened a folder; it never navigated to its own address.
    expect(page.url().startsWith('sv:')).toBe(false);
    expect(new URL(page.url()).pathname).toBe(new URL(urlBefore).pathname);

    await answer.getByRole('link', { name: 'elsewhere' }).click();
    await expect(page.getByText('That place isn\'t in your connections.')).toBeVisible();
    await expect(page.locator(sel.feRow('a.txt'))).toBeVisible();
});

/** Marks the explorer pane's element, so a later read tells it was kept rather than drawn afresh. */
const markPane = (page: Page) => page.locator('app-explorer-pane').evaluate(element => element.setAttribute('data-kept', ''));
const paneMarked = (page: Page) => page.locator('app-explorer-pane').evaluate(element => element.hasAttribute('data-kept'));

const placeHrefOf = (connectionId: string, path: string) => `sv:place?c=${connectionId}&b=${MOCK_BUCKET}&p=${encodeURIComponent(path)}`;

// The pane moves in place: the element the shell drew stays, so nothing is rebuilt.
test('a link to a file selects it in the pane on screen, and its eye opens it', async ({ page, mockBackend }) => {
    const connectionId = await openExplorer(page, mockBackend);
    mockBackend.seedObjectContent(connectionId, MOCK_BUCKET, 'old/a.txt', 'hello from a');
    mockBackend.assistant.answer = run => ({ events: textAnswer(run,
        `It is [a.txt](${placeHrefOf(connectionId, 'old/a.txt')}), in [old/](${placeHrefOf(connectionId, 'old/')}).`) });

    const chat = await openChat(page);
    await ask(chat, 'Where is a.txt?');
    const answer = chat.getByTestId('assistant-answer').last();
    // The tree-table turns to the Explorer view on the first link; mark the pane after that.
    await answer.getByRole('link', { name: 'old/' }).click();
    await expect(page.locator(sel.feRow('a.txt'))).toBeVisible();
    await markPane(page);

    await answer.getByRole('link', { name: 'a.txt' }).click();
    await expect(page.locator(sel.feRowCheckbox('a.txt'))).toBeChecked();
    expect(await paneMarked(page)).toBe(true);

    const eye = answer.getByRole('button', { name: 'Open a.txt' });
    await expect(eye).toBeVisible();
    // Only the file has one.
    await expect(answer.getByTestId('assistant-place-view')).toHaveCount(1);
    await eye.click();
    await expect(page.locator('.monaco-editor').first()).toContainText('hello from a', { timeout: 20_000 });
    expect(await paneMarked(page)).toBe(true);
});

// An eye alone at the start of a line reads as belonging to what follows it.
test('a file\'s eye stays on the line of its link at any width of the chat', async ({ page, mockBackend }) => {
    const connectionId = await openExplorer(page, mockBackend);
    const files = ['old/a.txt', 'q2.txt', 'clip.txt', 'f1099.txt', 'reports/2025/a much longer name.txt'];
    mockBackend.assistant.answer = run => ({ events: textAnswer(run,
        files.map(key => `- A file somewhere in the bucket: [${key}](${placeHrefOf(connectionId, key)}), and more words after it`).join('\n')) });

    const chat = await openChat(page);
    await ask(chat, 'Where are they?');
    const answer = chat.getByTestId('assistant-answer').last();
    await expect(answer.getByTestId('assistant-place-view')).toHaveCount(files.length);
    const dock = page.locator('app-assistant-dock');
    for (let width = 600; width >= 220; width -= 10) {
        await dock.evaluate((element, w) => Object.assign((element as HTMLElement).style,
            { flex: `0 0 ${w}px`, width: `${w}px`, minWidth: `${w}px`, maxWidth: `${w}px` }), width);
        const alone = await answer.evaluate(element => [...element.querySelectorAll('.assistant-place-view')].filter(eye => {
            const text = [...eye.parentElement!.querySelector('a')!.childNodes].filter(node => node.nodeType === 3).pop()!;
            const range = document.createRange();
            range.setStart(text, text.textContent!.length - 1);
            range.setEnd(text, text.textContent!.length);
            const last = range.getBoundingClientRect();
            const box = eye.getBoundingClientRect();
            return Math.abs((box.top + box.bottom) / 2 - (last.top + last.bottom) / 2) > last.height / 2;
        }).map(eye => eye.getAttribute('aria-label')));
        expect.soft(alone, `at ${width}px`).toEqual([]);
    }
});

// The tree draws only the rows in view: a folder selected far down it must be scrolled to.
test('a link to a folder far down the folder tree selects it there, in view', async ({ page, mockBackend }) => {
    const folders = Array.from({ length: 60 }, (_, i) => `dir${String(i).padStart(2, '0')}/a.txt`);
    const connectionId = await openExplorer(page, mockBackend, true, false, ['notes.txt', ...folders, 'dir59/deep/b.txt']);
    mockBackend.assistant.answer = run => ({ events: textAnswer(run,
        `It is in [deep/](${placeHrefOf(connectionId, 'dir59/deep/')}), as [b.txt](${placeHrefOf(connectionId, 'dir59/deep/b.txt')}).`) });

    const chat = await openChat(page);
    await ask(chat, 'Where is b.txt?');
    const answer = chat.getByTestId('assistant-answer').last();
    const tree = page.locator('app-folder-tree');
    const selected = tree.locator('[aria-selected="true"]');
    for (const name of ['deep/', 'b.txt']) {
        await answer.getByRole('link', { name, exact: true }).click();
        await expect(selected).toHaveAttribute('aria-label', 'deep');
        // In the tree's own view, also once a selected file brings the status strip up under it.
        await expect.poll(() => selected.evaluate(row => {
            const box = row.querySelector('.p-tree-node-content')!.getBoundingClientRect();
            const view = row.closest('.p-virtualscroller')!.getBoundingClientRect();
            // A pixel's grace: the last row ends on the view's edge, give or take rounding.
            return box.top >= view.top - 1 && box.bottom <= view.bottom + 1;
        }), { message: `after ${name}` }).toBe(true);
    }

    // A click on a row cut off at the tree's top edge moves it only as far as it must, not a third down.
    const viewport = tree.locator('.p-virtualscroller');
    await viewport.evaluate(view => { view.scrollTop = 10 * 28 + 14; });
    const cutOff = () => viewport.evaluate(view => {
        const top = view.getBoundingClientRect().top;
        const row = [...view.querySelectorAll('.p-tree-node-content')].find(content => {
            const box = content.getBoundingClientRect();
            return box.top < top - 4 && box.bottom > top + 4;
        });
        return row?.querySelector('.p-tree-node-label')?.textContent?.trim() ?? '';
    });
    await expect.poll(cutOff).not.toBe('');
    const name = await cutOff();
    await tree.locator('.p-tree-node-content', { hasText: name }).first().click({ position: { x: 40, y: 24 } });
    await expect(selected).toHaveAttribute('aria-label', name);
    await expect.poll(() => viewport.evaluate(view => Math.round(view.scrollTop))).toBe(10 * 28);
});

test('a link to a file past its folder\'s first page still selects it', async ({ page, mockBackend }) => {
    const many = Array.from({ length: 1100 }, (_, i) => `big/f${String(i).padStart(4, '0')}.txt`);
    const connectionId = await openExplorer(page, mockBackend, true, false, [...many, 'notes.txt']);
    mockBackend.assistant.answer = run => ({ events: textAnswer(run, `See [the last](${placeHrefOf(connectionId, 'big/f1099.txt')}).`) });

    const chat = await openChat(page);
    await ask(chat, 'Which is last?');
    await chat.getByTestId('assistant-answer').last().getByRole('link', { name: 'the last' }).click();
    await expect(page.locator(sel.feRowCheckbox('f1099.txt'))).toBeChecked({ timeout: 15_000 });
    await expect(page.locator(sel.feRow('f1099.txt'))).toBeInViewport();
});

test('a link to something gone opens the nearest folder still there, and says so', async ({ page, mockBackend }) => {
    const connectionId = await openExplorer(page, mockBackend);
    mockBackend.assistant.answer = run => ({ events: textAnswer(run,
        `It was [b.txt](${placeHrefOf(connectionId, 'old/gone/b.txt')}).`) });

    const chat = await openChat(page);
    await ask(chat, 'Where was b.txt?');
    await chat.getByTestId('assistant-answer').last().getByRole('button', { name: 'Open b.txt' }).click();
    await expect(page.getByText('b.txt isn\'t there any more.')).toBeVisible();
    await expect(page.locator(sel.feRow('a.txt'))).toBeVisible();
    await expect(page.locator('.monaco-editor')).toHaveCount(0);
});

test('a card can be answered with the keyboard alone', async ({ page, mockBackend }) => {
    const connectionId = await openExplorer(page, mockBackend);
    mockBackend.assistant.answer = scripted(
        run => ({ events: confirmAnswer(run, deleteArgs(connectionId)) }),
        run => ({ events: textAnswer(run, 'Deleted.') }),
    );

    const chat = await openChat(page);
    await chat.getByTestId('assistant-input').focus();
    await page.keyboard.type('Delete old/a.txt');
    await page.keyboard.press('Enter');
    const card = chat.getByTestId('confirm-change-card');
    await expect(card).toBeFocused();
    // The places it names come first, each reachable by the keyboard, then its answers.
    await page.keyboard.press('Tab');
    await expect(card.getByTestId('confirm-change-title').getByTestId('assistant-place')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(card.getByTestId('confirm-change-list').getByTestId('assistant-place')).toBeFocused();
    // A file's eye follows its link.
    await page.keyboard.press('Tab');
    await expect(card.getByTestId('confirm-change-list').getByTestId('assistant-place-view')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(card.locator('[data-choice="ALLOW"] button')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(chat.getByTestId('assistant-answer').last()).toContainText('Deleted.');
    const answered = mockBackend.assistant.runs[1].body.messages.find(message => message.role === 'tool');
    expect(JSON.parse(answered.content as string)).toEqual({ confirmationId: 'conf-1', choice: 'ALLOW' });
});

test('a reloaded tab takes back its conversation, a waiting card still answerable', async ({ page, mockBackend }) => {
    const connectionId = await openExplorer(page, mockBackend);
    const chat = await openChat(page);
    await ask(chat, 'Hi');
    await expect(chat.getByTestId('assistant-answer')).toContainText('Done.');
    const threadId = mockBackend.assistant.runs[0].body.threadId;
    mockBackend.assistant.threads.set(threadId, { running: false, interrupted: false, messages: [
        { id: 'm-1', role: 'user', content: 'Delete old/a.txt' },
        { id: 'm-2', role: 'assistant', content: 'This needs your answer.', toolCalls: [
            { id: 'card-1', type: 'function', function: { name: 'confirm_change', arguments: JSON.stringify(deleteArgs(connectionId)) } },
        ] },
    ] });
    mockBackend.assistant.answer = run => ({ events: textAnswer(run, 'Deleted.') });

    await page.reload();
    await expect(page.locator(sel.explorerTree)).toBeVisible({ timeout: 15_000 });
    const reopened = await openChat(page);
    await expect(reopened.getByTestId('assistant-answer')).toContainText('This needs your answer.');
    await reopened.locator('[data-choice="ALLOW"]').click();
    await expect(reopened.getByTestId('assistant-answer').last()).toContainText('Deleted.');
    const run = mockBackend.assistant.runs.at(-1).body;
    expect(run.threadId).toBe(threadId);
    expect(JSON.parse(run.messages.at(-1).content as string)).toEqual({ confirmationId: 'conf-1', choice: 'ALLOW' });
});

// Allowed, then refused by the server all the same: the card and the row say so, in the user's words only.
test('a change allowed and then refused says so on its card and row', async ({ page, mockBackend }) => {
    const connectionId = await openExplorer(page, mockBackend);
    const copy = { connectionId, sourceBucket: MOCK_BUCKET, sourcePrefix: 'photos/', destinationBucket: MOCK_BUCKET, destinationPrefix: 'backup/photos/' };
    mockBackend.assistant.answer = scripted(
        run => ({ events: confirmAnswer(run, deleteArgs(connectionId, { kind: 'COPY', toolCallId: 'copy-1' }), 'card-1') }),
        run => ({ events: [
            { type: 'RUN_STARTED', threadId: run.threadId, runId: run.runId },
            { type: 'TOOL_CALL_START', toolCallId: 'copy-1', toolCallName: 'copy_prefix' },
            { type: 'TOOL_CALL_ARGS', toolCallId: 'copy-1', delta: JSON.stringify(copy) },
            { type: 'TOOL_CALL_END', toolCallId: 'copy-1' },
            { type: 'TOOL_CALL_RESULT', messageId: 'r-1', toolCallId: 'copy-1',
                content: 'Refused: backup/photos/ already has files.\nPass overwrite=true to write into it anyway.' },
            ...textAnswer(run, 'That folder already has files.').slice(1),
        ] }),
    );

    const chat = await openChat(page);
    await ask(chat, 'Copy photos/ to backup/photos/');
    await chat.locator('[data-choice="ALLOW"]').click();
    await expect(chat.getByTestId('assistant-answer').last()).toContainText('That folder already has files.');
    await expect(chat.getByTestId('confirm-change-outcome')).toHaveText('Allowed, but not done: backup/photos/ already has files.');
    const row = chat.locator('[data-testid="assistant-tool-row"][data-tool="copy_prefix"]');
    await expect(row.locator('.assistant-tool-doing')).toHaveText('Not copied');
    await expect(row.getByTestId('assistant-tool-why')).toHaveText('backup/photos/ already has files.');
    await expect(chat).not.toContainText('overwrite=true');
});


/**
 * Light and dark screenshots of `target` into `SV_KEY_SHOTS`, for a pull request's pictures; nothing
 * when it is unset, as in CI. A phone's width first when `phone`.
 */
async function shoot(page: Page, target: Locator | Page, name: string, phone = false): Promise<void> {
    const dir = process.env['SV_KEY_SHOTS'];
    if (!dir) return;
    if (phone) await page.setViewportSize({ width: 360, height: 760 });
    for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await target.screenshot({ path: `${dir}/${name}-${scheme}.png`, animations: 'disabled' });
    }
    await page.emulateMedia({ colorScheme: 'light' });
}

// A saved key is shown as its end, never put in an input, so nothing fake can be sent as the key or
// kept by a password manager; Replace key brings an empty input, and Keep the saved key takes it away.
test('a saved key shows its end and is replaced only on request', async ({ page, mockBackend }) => {
    mockBackend.assistant.seedAiService({ keyHint: 'a1b2', keySavedAt: '2026-12-03T10:00:00Z' });
    await openExplorer(page, mockBackend, false);
    const chat = await openChat(page);
    await chat.getByTestId('assistant-settings-toggle').click();
    await expect.soft(chat.getByTestId('ai-service-row')).toContainText('•••• a1b2');
    await chat.getByTestId('ai-service-edit').click();

    const form = chat.getByTestId('ai-service-form');
    const saved = form.getByTestId('ai-service-saved-key');
    await expect(saved).toContainText('•••• a1b2');
    await expect(saved).toContainText('2026');
    await expect(saved).toHaveAccessibleName('API key');
    await expect(form.locator('input[type="password"]')).toHaveCount(0);
    await shoot(page, chat, 'saved-key');

    await form.getByTestId('ai-service-replace-key').click();
    const key = form.locator('#ai-service-key');
    await expect(key).toBeFocused();
    await expect(key).toHaveValue('');
    await expect(key).toHaveAttribute('autocomplete', 'off');
    await expect(form.getByTestId('ai-service-key-hint')).toContainText('The saved key stays until you save.');
    await expect(form.getByTestId('ai-service-save').locator('button')).toBeDisabled();
    await shoot(page, chat, 'replace-key');

    await key.fill('sk-ant-abandoned-0000000000000000');
    await form.getByTestId('ai-service-keep-saved-key').click();
    await expect(saved).toBeVisible();
    await expect(form.getByTestId('ai-service-replace-key').locator('button')).toBeFocused();

    await form.getByTestId('ai-service-replace-key').click();
    await key.fill('sk-ant-api03-replacement-000000009z9z');
    await form.getByTestId('ai-service-save').click();
    await expect(chat.getByTestId('ai-service-form')).toBeHidden();
    const changes = mockBackend.assistant.aiServiceRequests.filter(request => request.method === 'PUT');
    expect.soft(changes.map(change => (change.body as { apiKey?: string }).apiKey)).toEqual(['sk-ant-api03-replacement-000000009z9z']);
    await chat.getByTestId('assistant-settings-toggle').click();
    await expect.soft(chat.getByTestId('ai-service-row')).toContainText('•••• 9z9z');
    await expect.soft(chat.getByTestId('ai-service-row')).not.toContainText('replacement');

    // Changing it again shows the new end; on a phone's width as well.
    await chat.getByTestId('ai-service-edit').click();
    await expect.soft(saved).toContainText('•••• 9z9z');
    await shoot(page, page, 'saved-key-phone', true);
});
