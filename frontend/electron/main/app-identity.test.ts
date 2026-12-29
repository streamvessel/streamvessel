import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { appUserModelId, DEFAULT_DISPLAY_NAME, displayName, downloadPage } from './app-identity';

describe('appUserModelId', () => {
    const dirWith = (pkg: string) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-aumid-'));
        fs.writeFileSync(path.join(dir, 'package.json'), pkg);
        return dir;
    };

    it('reads the id the build stamped into package.json', () => {
        assert.equal(appUserModelId(dirWith('{"name":"x","appUserModelId":"com.example.app"}')), 'com.example.app');
    });

    it('is undefined for a package.json without one, as in development', () => {
        assert.equal(appUserModelId(dirWith('{"name":"x"}')), undefined);
    });

    it('is undefined when package.json is missing or unreadable', () => {
        assert.equal(appUserModelId(path.join(os.tmpdir(), 'sv-aumid-missing')), undefined);
        assert.equal(appUserModelId(dirWith('not json')), undefined);
    });
});

describe('downloadPage', () => {
    const dirWith = (pkg: string) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-page-'));
        fs.writeFileSync(path.join(dir, 'package.json'), pkg);
        return dir;
    };

    it('reads the page the build stamped, and takes only an https address', () => {
        assert.equal(downloadPage(dirWith('{"downloadPage":"https://example.com/latest"}')), 'https://example.com/latest');
        assert.equal(downloadPage(dirWith('{"downloadPage":"file:///etc/passwd"}')), undefined);
        assert.equal(downloadPage(dirWith('{}')), undefined);
    });
});

describe('displayName', () => {
    const dirWith = (pkg: string) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-name-'));
        fs.writeFileSync(path.join(dir, 'package.json'), pkg);
        return dir;
    };

    it('reads the name the build stamped into package.json', () => {
        assert.equal(displayName(dirWith('{"name":"stream-vessel-community","displayName":"Stream Vessel Community"}')),
            'Stream Vessel Community');
    });

    it('never falls back to the package name, as in development or a build that stamps none', () => {
        assert.equal(displayName(dirWith('{"name":"stream-vessel"}')), DEFAULT_DISPLAY_NAME);
        assert.equal(displayName(dirWith('not json')), DEFAULT_DISPLAY_NAME);
    });
});
