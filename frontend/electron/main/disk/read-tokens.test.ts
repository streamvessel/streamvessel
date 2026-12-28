import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FETCH_TOKENS_PER_PAGE, ReadTokens, VIEWER_TOKENS_PER_PAGE } from './read-tokens';

const A = { rootId: 'home', relPath: 'a.txt' };
const B = { rootId: 'home', relPath: 'b.txt' };

describe('read tokens', () => {
    it('name one file each, as an svfile://r/ URL with no path in it', () => {
        const tokens = new ReadTokens();
        const a = tokens.mint(1, A, 'viewer');
        const b = tokens.mint(1, B, 'viewer');
        assert.match(a, /^svfile:\/\/r\/[A-Za-z0-9_-]{22}$/);
        assert.notEqual(a, b);
        assert.deepEqual(tokens.use(a)?.file, A);
        assert.deepEqual(tokens.use(b)?.file, B);
        assert.doesNotMatch(a, /a\.txt/);
    });

    it('serve a one-fetch token once: refused while its response runs, gone when it ends', () => {
        const tokens = new ReadTokens();
        const url = tokens.mint(1, A, 'fetch');
        const use = tokens.use(url);
        assert.ok(use);
        assert.equal(tokens.use(url), undefined, 'a second request while the first is served');
        use.ended();
        assert.equal(tokens.use(url), undefined);
        assert.equal(tokens.count(1), 0);
    });

    it('keep a viewer token for every request until its page goes', () => {
        const tokens = new ReadTokens();
        const url = tokens.mint(1, A, 'viewer');
        const other = tokens.mint(2, B, 'viewer');
        tokens.use(url)!.ended();
        assert.ok(tokens.use(url));
        tokens.pageGone(1);
        assert.equal(tokens.use(url), undefined);
        assert.ok(tokens.use(other), 'another page keeps its own');
    });

    it('cap each page, the oldest going first', () => {
        const tokens = new ReadTokens();
        const first = tokens.mint(1, A, 'viewer');
        for (let i = 0; i < VIEWER_TOKENS_PER_PAGE; i++) tokens.mint(1, B, 'viewer');
        assert.equal(tokens.count(1, 'viewer'), VIEWER_TOKENS_PER_PAGE);
        assert.equal(tokens.use(first), undefined);
        for (let i = 0; i < FETCH_TOKENS_PER_PAGE + 5; i++) tokens.mint(1, B, 'fetch');
        assert.equal(tokens.count(1, 'fetch'), FETCH_TOKENS_PER_PAGE);
        assert.equal(tokens.count(1, 'viewer'), VIEWER_TOKENS_PER_PAGE, 'the two caps are separate');
    });

    it('answer nothing for a token never minted, or a URL that is not one', () => {
        const tokens = new ReadTokens();
        const url = tokens.mint(1, A, 'viewer');
        assert.equal(tokens.use('svfile://r/AAAAAAAAAAAAAAAAAAAAAA'), undefined);
        assert.equal(tokens.use(`${url}/x`), undefined);
        assert.equal(tokens.use(url.replace('svfile://r/', 'svfile://q/')), undefined);
    });
});
