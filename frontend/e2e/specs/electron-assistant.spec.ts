import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { textAnswer } from '../fixtures/assistant-mock';
import { installRoutes, MOCK_BUCKET, MOCK_CONNECTION, WebMockBackend } from '../fixtures/web';
import { openSignIn, signInByEmail, TOKEN, tokenAnswer, useServer } from '../helpers/electron-account';
import { rowByName, sel } from '../helpers/selectors';

/**
 * The assistant in the desktop app. Its run is the one request no interceptor sees and the one
 * answer that streams, so it goes to a real server over HTTP; the web suite's mock answers the rest.
 */

test.beforeEach(() => resetUserData());

test.afterAll(() => resetUserData());

test('signed in, the chat streams an answer about an account connection, with the account\'s token', async ({ electronApp, appPage }) => {
    const runs: { method: string; headers: http.IncomingHttpHeaders; body: any }[] = [];
    let finish!: () => void;
    let revoked = false;
    const server = http.createServer(async (request, response) => {
        const path = request.url!.split('?')[0];
        let text = '';
        for await (const chunk of request) text += chunk;
        if (path === '/be/auth/token/otp/request') {
            response.writeHead(202).end();
        } else if (path === '/be/auth/token/otp') {
            response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(tokenAnswer()));
        } else if (path === '/be/api/assistant/agent') {
            const body = text ? JSON.parse(text) : null;
            runs.push({ method: request.method!, headers: request.headers, body });
            if (revoked) {
                response.writeHead(401).end();
                return;
            }
            const events = textAnswer(body, 'Your bucket holds two files.');
            const [started, opened, content, ...rest] = events.map(event => `data: ${JSON.stringify(event)}\n\n`);
            response.writeHead(200, { 'Content-Type': 'text/event-stream' });
            response.write(started + opened + content);
            finish = () => response.end(rest.join(''));
        } else {
            response.writeHead(404).end();
        }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        const mock = new WebMockBackend();
        mock.loggedIn = true;
        mock.installConfig = {
            dedicated: false, branding: null,
            signIn: { mode: 'stream-vessel-login', google: true, github: true, email: true },
            features: { assistant: true, sharing: true },
        };
        mock.assistant.seedAiService();
        const id = mock.seedConnection(MOCK_CONNECTION).connectionId!;
        mock.seedBucketKeys(id, MOCK_BUCKET, ['notes.txt', 'old/a.txt']);
        const context = electronApp.context();
        await installRoutes(context, { mock });
        await context.route(/\/be\/(auth\/token\/otp|api\/assistant\/agent)/, route => route.continue());

        // The build ships with the flag off, as the web app does.
        await expect(appPage.locator(sel.addConnectionButton)).toBeVisible({ timeout: 20_000 });
        await appPage.goto(appPage.url().split(/[?#]/)[0] + '?features=ASSISTANT');
        await openSignIn(appPage);
        await useServer(appPage, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
        await signInByEmail(appPage);

        // An account that has a connection lands in the explorer, with none open yet.
        await expect(appPage.getByTestId('assistant-toggle')).toBeVisible();
        await appPage.evaluate(() => { location.hash = '#/s3-connections'; });
        await appPage.locator(`${rowByName(MOCK_CONNECTION.connectionName)} ${sel.connectionRowOpen}`).click();
        await expect(appPage.locator(sel.feRow('notes.txt'))).toBeVisible();
        await appPage.getByTestId('assistant-toggle').click();
        const chat = appPage.getByTestId('assistant-panel');
        await expect(chat.getByTestId('assistant-context')).toContainText(`${MOCK_CONNECTION.connectionName} › ${MOCK_BUCKET}`);
        await chat.locator('textarea').fill('What is in this bucket?');
        await chat.locator('textarea').press('Enter');

        // Shown while the server still holds the answer open.
        await expect(chat.getByTestId('assistant-answer')).toContainText('Your bucket holds two files.');
        await expect(chat.getByTestId('assistant-working')).toHaveCount(1);
        finish();
        await expect(chat.getByTestId('assistant-working')).toHaveCount(0);

        // One POST: no preflight came before it.
        expect(runs.map(run => run.method)).toEqual(['POST']);
        expect(runs[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
        expect(runs[0].headers.cookie).toBeUndefined();
        expect(runs[0].body.forwardedProps.explorer).toMatchObject({ connectionId: id, bucket: MOCK_BUCKET });

        // A token revoked elsewhere ends the session, as any other request's 401 does.
        revoked = true;
        await chat.locator('textarea').fill('And now?');
        await chat.locator('textarea').press('Enter');
        await expect(appPage.getByTestId('email-login-submit')).toBeVisible();
        await expect(appPage.getByTestId('assistant-panel')).toHaveCount(0);
    } finally {
        server.closeAllConnections();
        server.close();
    }
});
