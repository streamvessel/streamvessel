import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { SafeKv } from './storage/safe-kv';
import { plaintextEncryptor } from './storage/encryptor';
import { isNewerVersion, reconcilePostUpdate, REOPEN_TTL_MS } from './post-update';

describe('isNewerVersion', () => {
    it('compares numeric segments, not strings', () => {
        assert.strictEqual(isNewerVersion('1.2.10', '1.2.9'), true);
        assert.strictEqual(isNewerVersion('1.2.9', '1.2.10'), false);
    });

    it('treats equal versions as not newer', () => {
        assert.strictEqual(isNewerVersion('0.1.0', '0.1.0'), false);
    });

    it('handles differing segment counts', () => {
        assert.strictEqual(isNewerVersion('1.1', '1.0.5'), true);
        assert.strictEqual(isNewerVersion('1.0', '1.0.1'), false);
    });

    it('treats an unparseable candidate as not newer', () => {
        assert.strictEqual(isNewerVersion('', '0.1.0'), false);
        assert.strictEqual(isNewerVersion('not-a-version', '0.1.0'), false);
    });
});

describe('reconcilePostUpdate', () => {
    let tempDir: string;
    let kv: SafeKv;

    before(async () => {
        tempDir = await fs.mkdtemp(path.join(tmpdir(), 'postupdate-test-'));
    });

    after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    beforeEach(() => {
        kv = new SafeKv(path.join(tempDir, `store-${Math.random()}.json`), plaintextEncryptor);
    });

    it('clears the update flag once we are running that version', async () => {
        await kv.set('extensionUpdate', { available: true, version: '0.2.0', detectedAt: 1 });
        await reconcilePostUpdate(kv, '0.2.0');
        assert.strictEqual(await kv.get('extensionUpdate'), undefined);
    });

    it('keeps a genuinely pending update for a newer version', async () => {
        // The user saw the banner and quit without restarting — the update is
        // still pending and must survive this boot.
        await kv.set('extensionUpdate', { available: true, version: '0.3.0', detectedAt: 1 });
        await reconcilePostUpdate(kv, '0.2.0');
        assert.deepStrictEqual(await kv.get('extensionUpdate'), { available: true, version: '0.3.0', detectedAt: 1 });
    });

    it('turns a fresh reopen request into the post-update toast', async () => {
        const now = 10_000_000;
        await kv.set('reopenAfterUpdate', { url: 'app://x', requestedAt: now - 1_000 });
        await reconcilePostUpdate(kv, '0.2.0', () => now);

        assert.strictEqual(await kv.get('reopenAfterUpdate'), undefined);
        assert.deepStrictEqual(await kv.get('updateAppliedToast'), { version: '0.2.0', writtenAt: now });
    });

    it('clears a stale reopen request without showing a toast', async () => {
        const now = 10_000_000;
        await kv.set('reopenAfterUpdate', { url: 'app://x', requestedAt: now - REOPEN_TTL_MS - 1 });
        await reconcilePostUpdate(kv, '0.2.0', () => now);

        assert.strictEqual(await kv.get('reopenAfterUpdate'), undefined);
        assert.strictEqual(await kv.get('updateAppliedToast'), undefined);
    });

    it('writes no toast on an ordinary launch', async () => {
        await reconcilePostUpdate(kv, '0.2.0');
        assert.strictEqual(await kv.get('updateAppliedToast'), undefined);
    });

    it('leaves unrelated keys alone', async () => {
        await kv.set('S3C_conn', { name: 'keep me' });
        await reconcilePostUpdate(kv, '0.2.0');
        assert.deepStrictEqual(await kv.get('S3C_conn'), { name: 'keep me' });
    });
});
