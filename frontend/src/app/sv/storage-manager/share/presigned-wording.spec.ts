import { aboutLinks, isRelayedLink, shorterThanAsked } from './presigned-wording';

describe('pre-signed link wording', () => {
    const RELAYED = 'https://app.example.test/be/azure/blob/AbC-12_x';
    // A blob whose own path looks like the server's.
    const DIRECT = 'https://acct.blob.core.windows.net/be/azure/blob/x?sp=r&sig=abc';

    it('says an Azure link goes through Stream Vessel only where it does', () => {
        expect(isRelayedLink(RELAYED)).toBe(true);
        expect(isRelayedLink(DIRECT)).toBe(false);
        expect(aboutLinks('azure', RELAYED)).toContain('goes through Stream Vessel');
        expect(aboutLinks('azure', DIRECT)).toContain('does not go through Stream Vessel');
        expect(aboutLinks('azure')).not.toContain('Stream Vessel');
        expect(aboutLinks(undefined, 'https://b.s3.example.test/k?X-Amz-Signature=1')).toContain('Your bucket\'s own address');
    });

    it('says when a link ends sooner than asked, in a unit that reads well', () => {
        expect(shorterThanAsked({})).toBe('');
        expect(shorterThanAsked({ expirationMinutes: 1 })).toContain('after 1 minute,');
        expect(shorterThanAsked({ expirationMinutes: 60 })).toContain('after 60 minutes');
        expect(shorterThanAsked({ expirationMinutes: 60 * 30 })).toContain('after 30 hours');
        expect(shorterThanAsked({ expirationMinutes: 60 * 24 * 3 + 5 })).toContain('after 3 days');
    });
});
