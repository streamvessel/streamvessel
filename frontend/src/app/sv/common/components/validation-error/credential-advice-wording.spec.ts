import { adviceText } from './credential-advice-wording';

describe('adviceText', () => {
    it('names the provider a key belongs to, with its label for the button', () => {
        expect(adviceText({ field: 'accessKey', kind: 'other-provider', suggestedProvider: 'aws' }, 'r2'))
            .toEqual({ field: 'accessKey', text: 'This looks like an AWS key.', suggestedProvider: 'aws', suggestedLabel: 'AWS' });
        expect(adviceText({ field: 'accessKey', kind: 'other-provider', suggestedProvider: 'r2' }, 'aws').text)
            .toBe('This looks like a Cloudflare R2 key.');
    });

    it('says whose API token it is', () => {
        expect(adviceText({ field: 'secretKey', kind: 'api-token', token: 'digitalocean' }, 'do_spaces').text)
            .toContain('DigitalOcean API token');
    });

    it('names the selected provider and the field when a key does not fit', () => {
        expect(adviceText({ field: 'secretKey', kind: 'unexpected-shape' }, 'aws').text)
            .toBe('This doesn\'t look like an AWS secret key.');
    });
});
