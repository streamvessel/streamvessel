import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { keychainRefused } from './keychain';

describe('keychainRefused', () => {
    const storeWith = (content: string) => {
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sv-keychain-')), 'storage.json');
        fs.writeFileSync(file, content);
        return file;
    };

    it('holds for an encrypted store on a Mac without its key', () => {
        assert.equal(keychainRefused('darwin', false, storeWith('djEwAbCd')), true);
    });

    it('does not with the key, or on another platform', () => {
        assert.equal(keychainRefused('darwin', true, storeWith('djEwAbCd')), false);
        assert.equal(keychainRefused('linux', false, storeWith('djEwAbCd')), false);
    });

    it('does not where going on loses nothing: no store, or one in plain text', () => {
        assert.equal(keychainRefused('darwin', false, path.join(os.tmpdir(), 'sv-keychain-missing', 'storage.json')), false);
        assert.equal(keychainRefused('darwin', false, storeWith('{"a":1}')), false);
    });
});
