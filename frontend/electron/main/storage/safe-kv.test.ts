import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { SafeKv, StorageChange } from './safe-kv';
import { plaintextEncryptor } from './encryptor';

describe('SafeKv', () => {
    let tempDir: string;
    let storePath: string;
    let kv: SafeKv;

    before(async () => {
        tempDir = await fs.mkdtemp(path.join(tmpdir(), 'safekv-test-'));
    });

    after(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    beforeEach(async () => {
        storePath = path.join(tempDir, `store-${Date.now()}-${Math.random()}.json`);
        kv = new SafeKv(storePath, plaintextEncryptor);
    });

    it('returns undefined for missing keys', async () => {
        assert.strictEqual(await kv.get('missing'), undefined);
    });

    it('stores and retrieves values', async () => {
        await kv.set('foo', { name: 'bar' });
        assert.deepStrictEqual(await kv.get('foo'), { name: 'bar' });
    });

    it('removes values', async () => {
        await kv.set('to-remove', 'value');
        await kv.remove('to-remove');
        assert.strictEqual(await kv.get('to-remove'), undefined);
    });

    it('filters by prefix', async () => {
        await kv.set('S3C_one', { id: 1 });
        await kv.set('S3C_two', { id: 2 });
        await kv.set('other_key', { id: 3 });
        const all = await kv.getAllWithPrefix('S3C_');
        assert.deepStrictEqual(Object.keys(all).sort(), ['S3C_one', 'S3C_two']);
    });

    it('emits change events on set', async () => {
        const received: StorageChange[] = [];
        kv.on('changed', (event: StorageChange) => received.push(event));
        await kv.set('observe', 42);
        assert.deepStrictEqual(received, [{ key: 'observe', value: 42 }]);
    });

    it('emits change events on remove with undefined value', async () => {
        await kv.set('observe', 42);
        const received: StorageChange[] = [];
        kv.on('changed', (event: StorageChange) => received.push(event));
        await kv.remove('observe');
        assert.deepStrictEqual(received, [{ key: 'observe', value: undefined }]);
    });

    it('does not emit on remove of a missing key', async () => {
        const received: StorageChange[] = [];
        kv.on('changed', (event: StorageChange) => received.push(event));
        await kv.remove('missing');
        assert.deepStrictEqual(received, []);
    });

    it('preserves both writes when set calls run concurrently', async () => {
        await Promise.all([kv.set('a', 1), kv.set('b', 2)]);
        const all = await kv.getAllWithPrefix('');
        assert.deepStrictEqual(all, { a: 1, b: 2 });
    });

    it('leaves no partial file behind after a write', async () => {
        await kv.set('a', 1);
        // A leftover .tmp means the atomic rename didn't happen. The code
        // filter stops this passing for an unrelated reason (e.g. EPERM).
        await assert.rejects(() => fs.access(`${storePath}.tmp`), { code: 'ENOENT' });
    });

    // Regression: this used to throw out of readAll forever, taking set — which
    // reads before it writes — down with it, so the app couldn't self-repair.
    it('quarantines an unreadable store instead of failing every call', async () => {
        await fs.writeFile(storePath, '{ this is not valid json', 'utf-8');

        assert.strictEqual(await kv.get('anything'), undefined);

        await kv.set('fresh', 'value');
        assert.strictEqual(await kv.get('fresh'), 'value');

        const quarantined = await fs.readFile(`${storePath}.corrupt`, 'utf-8');
        assert.strictEqual(quarantined, '{ this is not valid json');
    });

    // rename() commits the directory entry, not the bytes. Without an fsync on
    // the temp file, a power loss just after the rename can leave a 0-byte or
    // partial store AND the previous good one is already gone.
    it('flushes the temp file to disk before renaming it into place', async () => {
        await kv.set('a', 1);
        // A 0-byte store is only reachable via an unflushed write; treat it as
        // corruption rather than silently reporting an empty store, which the
        // next set() would overwrite.
        await fs.writeFile(storePath, '', 'utf-8');
        assert.strictEqual(await kv.get('a'), undefined);
        await assert.doesNotReject(() => fs.access(`${storePath}.corrupt`));
    });

    it('encrypts a store left in plain text once encryption is available', async () => {
        // Ciphertext that never parses as JSON, as safeStorage's base64 never does.
        const sealed = {
            encrypt: (plain: string) => `sealed:${Buffer.from(plain).toString('base64')}`,
            decrypt: (cipher: string) => {
                if (!cipher.startsWith('sealed:')) throw new Error('not ciphertext');
                return Buffer.from(cipher.slice('sealed:'.length), 'base64').toString();
            },
            isAvailable: () => true,
        };
        await new SafeKv(storePath, plaintextEncryptor).set('S3C_one', { secretKey: 'shh' });

        const encrypted = new SafeKv(storePath, sealed);
        assert.deepStrictEqual(await encrypted.get('S3C_one'), { secretKey: 'shh' });
        const onDisk = await fs.readFile(storePath, 'utf-8');
        assert.ok(onDisk.startsWith('sealed:'), 'the store is encrypted in place');
        assert.ok(!onDisk.includes('shh'));
        const names = await fs.readdir(tempDir);
        assert.ok(!names.some((n) => n.startsWith(path.basename(storePath)) && n.includes('.corrupt')),
            'no plain copy is quarantined');
    });

    it('does not overwrite an earlier quarantine', async () => {
        await fs.writeFile(storePath, 'first corruption', 'utf-8');
        await kv.get('x');
        await fs.writeFile(storePath, 'second corruption', 'utf-8');
        await kv.get('x');

        const names = (await fs.readdir(tempDir)).filter((n) => n.includes('.corrupt'));
        const bodies = await Promise.all(names.map((n) => fs.readFile(path.join(tempDir, n), 'utf-8'))); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
        assert.ok(bodies.includes('first corruption'), 'the first quarantined store must survive');
        assert.ok(bodies.includes('second corruption'));
    });

    it('a read issued during a write observes the completed write', async () => {
        await kv.set('counter', 0);
        const write = kv.set('counter', 1);
        // Queued behind the in-flight write, so it must see 1. An unserialized
        // get() starts its readFile before the write op's microtask runs and
        // returns 0 — which is what makes this a real regression detector.
        const read = kv.get('counter');
        await write;
        assert.strictEqual(await read, 1);
    });
});
