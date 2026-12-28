import { FEATURE_OVERRIDE_STORAGE_KEY, parseFeatureOverrides, readFeatureParam, resolveFeatureOverrides } from './feature-overrides';

class FakeStorage {
    private readonly entries = new Map<string, string>();

    getItem(key: string): string | null {
        return this.entries.has(key) ? this.entries.get(key)! : null;
    }

    setItem(key: string, value: string): void {
        this.entries.set(key, value);
    }

    removeItem(key: string): void {
        this.entries.delete(key);
    }
}

function fake(): Storage {
    return new FakeStorage() as unknown as Storage;
}

const THROWING = {
    getItem: () => { throw new DOMException('denied'); },
    setItem: () => { throw new DOMException('denied'); },
    removeItem: () => { throw new DOMException('denied'); }
} as unknown as Storage;

describe('readFeatureParam', () => {

    it('reads the parameter from the search string', () => {
        expect(readFeatureParam('https://app.streamvessel.com/?features=A,B')).toBe('A,B');
    });

    it('reads the parameter from the query after the hash', () => {
        expect(readFeatureParam('chrome-extension://abc/index.html#/s3-connections?features=A'))
            .toBe('A');
    });

    it('prefers the search string when both carry one', () => {
        expect(readFeatureParam('https://app.streamvessel.com/?features=A#/x?features=B')).toBe('A');
    });

    it('returns an empty string for a valueless parameter', () => {
        expect(readFeatureParam('https://app.streamvessel.com/?features=')).toBe('');
    });

    it('returns null when the parameter is absent', () => {
        expect(readFeatureParam('https://app.streamvessel.com/?other=1#/x?other=2')).toBeNull();
    });

    it('returns null for an unparseable href', () => {
        expect(readFeatureParam('not a url')).toBeNull();
    });
});

describe('parseFeatureOverrides', () => {

    it('enables every listed flag', () => {
        expect(parseFeatureOverrides('LOG_AGENTS,GOOGLE_DRIVE'))
            .toEqual({ LOG_AGENTS: 'on', GOOGLE_DRIVE: 'on' });
    });

    it('disables a flag prefixed with -', () => {
        expect(parseFeatureOverrides('-MAINTENANCE,-GOOGLE_DRIVE'))
            .toEqual({ MAINTENANCE: 'off', GOOGLE_DRIVE: 'off' });
    });

    it('upper-cases names and ignores surrounding whitespace', () => {
        expect(parseFeatureOverrides(' maintenance , - google_drive '))
            .toEqual({ MAINTENANCE: 'on', GOOGLE_DRIVE: 'off' });
    });

    it('drops tokens that are not flag names', () => {
        expect(parseFeatureOverrides('GOOD_ONE,<script>,9LIVES,,-'))
            .toEqual({ GOOD_ONE: 'on' });
    });

    it('lets a later token win over an earlier one', () => {
        expect(parseFeatureOverrides('GOOGLE_DRIVE,-GOOGLE_DRIVE')).toEqual({ GOOGLE_DRIVE: 'off' });
    });

    it('yields nothing for an empty value', () => {
        expect(parseFeatureOverrides('')).toEqual({});
    });

    it('reads :soon as coming soon, in any case', () => {
        expect(parseFeatureOverrides('ZOOM:soon,WEBEX:SOON,-GITHUB:soon'))
            .toEqual({ ZOOM: 'coming-soon', WEBEX: 'coming-soon', GITHUB: 'off' });
    });

    it('never lets a DISABLE_* flag be coming soon', () => {
        expect(parseFeatureOverrides('DISABLE_LOGIN:soon')).toEqual({});
    });

    it('refuses to enable DISABLE_* flags but allows restoring their protections', () => {
        expect(parseFeatureOverrides('DISABLE_LOGIN,-DISABLE_LOGIN,DISABLE_CSRF,-DISABLE_CSRF,GOOGLE_DRIVE'))
            .toEqual({ DISABLE_LOGIN: 'off', DISABLE_CSRF: 'off', GOOGLE_DRIVE: 'on' });
    });
});

describe('resolveFeatureOverrides', () => {

    it('persists what the parameter names', () => {
        const storage = fake();

        const overrides = resolveFeatureOverrides('https://x/?features=GOOGLE_DRIVE', storage);

        expect(overrides).toEqual({ GOOGLE_DRIVE: 'on' });
        expect(JSON.parse(storage.getItem(FEATURE_OVERRIDE_STORAGE_KEY)!))
            .toEqual({ GOOGLE_DRIVE: 'on' });
    });

    it('reads the stored set back when the url carries no parameter', () => {
        const storage = fake();
        resolveFeatureOverrides('https://x/?features=-MAINTENANCE', storage);

        expect(resolveFeatureOverrides('https://x/some/other/page', storage))
            .toEqual({ MAINTENANCE: 'off' });
    });

    it('replaces the stored set rather than merging into it', () => {
        const storage = fake();
        resolveFeatureOverrides('https://x/?features=GOOGLE_DRIVE', storage);

        expect(resolveFeatureOverrides('https://x/?features=LOG_AGENTS', storage))
            .toEqual({ LOG_AGENTS: 'on' });
    });

    it('clears the stored set for an empty parameter', () => {
        const storage = fake();
        resolveFeatureOverrides('https://x/?features=GOOGLE_DRIVE', storage);

        expect(resolveFeatureOverrides('https://x/?features=', storage)).toEqual({});
        expect(storage.getItem(FEATURE_OVERRIDE_STORAGE_KEY)).toBeNull();
    });

    it('ignores a stored value of the wrong shape', () => {
        const storage = fake();
        storage.setItem(FEATURE_OVERRIDE_STORAGE_KEY, '["GOOGLE_DRIVE"]');

        expect(resolveFeatureOverrides('https://x/', storage)).toEqual({});
    });

    it('ignores stored entries that are not flag name to boolean', () => {
        const storage = fake();
        storage.setItem(FEATURE_OVERRIDE_STORAGE_KEY, '{"GOOGLE_DRIVE":true,"lower":true,"LOG_AGENTS":"yes"}');

        expect(resolveFeatureOverrides('https://x/', storage)).toEqual({ GOOGLE_DRIVE: 'on' });
    });

    it('refuses enabled DISABLE_* flags planted in storage but keeps false ones', () => {
        const storage = fake();
        storage.setItem(FEATURE_OVERRIDE_STORAGE_KEY, '{"DISABLE_LOGIN":true,"DISABLE_CSRF":false,"GOOGLE_DRIVE":true}');

        expect(resolveFeatureOverrides('https://x/', storage))
            .toEqual({ DISABLE_CSRF: 'off', GOOGLE_DRIVE: 'on' });
    });

    it('reads the states it stored back', () => {
        const storage = fake();
        resolveFeatureOverrides('https://x/?features=ZOOM:soon,GITHUB', storage);

        expect(resolveFeatureOverrides('https://x/', storage)).toEqual({ ZOOM: 'coming-soon', GITHUB: 'on' });
    });

    it('ignores unparseable stored json', () => {
        const storage = fake();
        storage.setItem(FEATURE_OVERRIDE_STORAGE_KEY, '{oops');

        expect(resolveFeatureOverrides('https://x/', storage)).toEqual({});
    });

    it('still honours the url when storage throws', () => {
        expect(resolveFeatureOverrides('https://x/?features=GOOGLE_DRIVE', THROWING))
            .toEqual({ GOOGLE_DRIVE: 'on' });
    });

    it('returns no overrides when storage throws and the url carries none', () => {
        expect(resolveFeatureOverrides('https://x/', THROWING)).toEqual({});
    });

    it('tolerates a missing storage', () => {
        expect(resolveFeatureOverrides('https://x/?features=GOOGLE_DRIVE', null))
            .toEqual({ GOOGLE_DRIVE: 'on' });
    });
});
