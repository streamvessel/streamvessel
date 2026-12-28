import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { sel, rowByName } from '../helpers/selectors';
import { createConnection } from '../helpers/connection-dialog';
import { openExplorerView, openFileRowKebab, openFolderNodeKebab, pickStorage } from '../helpers/explorer';
import { abortAllUnfinishedUploads, clearBucket, getMinistackS3, listKeys, seedBucket } from '../helpers/s3';
import { provisionMinistack } from '../helpers/ministack-provision';
import { RELAY_PART_BYTES } from '../../src/app/sv/storage-manager/service/multipart-plan';

/**
 * A copy from This PC to a MiniStack device connection, in parts: the disk side reads each part's
 * span through a one-fetch `svfile:` token, and the page sends it with the connection's own keys.
 * Large enough to take many parts, so a part read from the wrong offset, sent twice or left out
 * changes the hash. Home is a temporary folder, and the disk is served for `SV_DISK_FOR_TESTS=1`
 * alone, as in electron-disk.spec.ts.
 */

const SIZE = 200 * 1024 * 1024;
const CONNECTION = 'disk copy target';

let home: string;
let localHash: string;

test.use({ appEnv: { SV_DISK_FOR_TESTS: '1' } });

// 200 MB through the page and MiniStack: more than the default budget on a CI runner.
test.setTimeout(240_000);

const s3 = getMinistackS3();

/** Every 4 KiB block carries its own index, so no two parts hold the same bytes. */
function writeLargeFile(file: string): string {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(file, 'w');
    const chunk = Buffer.alloc(1024 * 1024);
    try {
        for (let at = 0; at < SIZE; at += chunk.length) {
            for (let block = 0; block < chunk.length; block += 4096) {
                chunk.writeUInt32LE((at + block) / 4096, block);
            }
            fs.writeSync(fd, chunk);
            hash.update(chunk);
        }
    } finally {
        fs.closeSync(fd);
    }
    return hash.digest('hex');
}

async function storedHash(key: string): Promise<string> {
    const { Body } = await s3.send(new GetObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: key }));
    const hash = crypto.createHash('sha256');
    for await (const chunk of Body as Readable) hash.update(chunk as Buffer);
    return hash.digest('hex');
}

test.beforeAll(async () => {
    resetUserData();
    await provisionMinistack();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-disk-copy-home-'));
    localHash = writeLargeFile(path.join(home, 'big.bin'));
});

test.beforeEach(async () => {
    await abortAllUnfinishedUploads(s3);
    await clearBucket(s3);
});

test.afterAll(async () => {
    fs.rmSync(home, { recursive: true, force: true });
    await clearBucket(s3);
    resetUserData();
});

test('a large file copies from This PC to a device connection in parts, byte for byte', async ({ electronApp, appPage }) => {
    await electronApp.evaluate(({ app }, dir) => app.setPath('home', dir), home);
    await seedBucket(s3, ['out/.placeholder']);
    await createConnection(appPage, { name: CONNECTION });
    // The flag is off in every build; the session override is how a page turns it on.
    await appPage.evaluate(() => sessionStorage.setItem('sv.feature-overrides', JSON.stringify({ LOCAL_DISK: 'on' })));
    await appPage.reload();

    const parts: string[] = [];
    appPage.on('request', request => {
        if (/[?&]partNumber=\d+/.test(request.url()) && request.method() === 'PUT') parts.push(request.url());
    });

    await appPage.locator(`${rowByName('This PC')} ${sel.connectionRowOpen}`).click();
    await openExplorerView(appPage);
    await openFileRowKebab(appPage, 'big.bin');
    await appPage.getByRole('menuitem', { name: 'Copy' }).click();

    // Not a reload: the clipboard lives in a service, and a reload would empty it.
    await pickStorage(appPage, appPage.locator('app-explorer-pane').first(), { connection: CONNECTION, dismiss: true });
    await openFolderNodeKebab(appPage, 'out');
    await appPage.getByRole('menuitem', { name: 'Paste' }).click();

    await expect.poll(() => listKeys(s3), { timeout: 200_000, intervals: [1_000] })
        .toEqual(['out/.placeholder', 'out/big.bin']);
    expect(await storedHash('out/big.bin'), 'the bytes in S3').toBe(localHash);
    // In parts, not one PUT of the whole file: the relay held a part at a time.
    expect(parts, 'UploadPart requests').toHaveLength(Math.ceil(SIZE / RELAY_PART_BYTES));
});
