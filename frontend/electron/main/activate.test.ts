import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shouldCreateWindowOnActivate } from './activate';

describe('shouldCreateWindowOnActivate', () => {
    it('declines before the IPC handlers are registered, even with no window open', () => {
        assert.strictEqual(shouldCreateWindowOnActivate(false, 0), false);
    });

    it('reopens a window once ready and every window is closed', () => {
        assert.strictEqual(shouldCreateWindowOnActivate(true, 0), true);
    });

    it('leaves an open window alone', () => {
        assert.strictEqual(shouldCreateWindowOnActivate(true, 1), false);
    });
});
