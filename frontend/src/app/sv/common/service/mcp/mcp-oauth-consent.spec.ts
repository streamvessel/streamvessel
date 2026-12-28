import { DefaultUrlSerializer } from '@angular/router';
import { authorizeEndpoint, consentFields, safeContinue, trustableHost } from './mcp-oauth-consent';

describe('mcp-oauth-consent', () => {

    describe('safeContinue', () => {

        const authorize = '/be/oauth/authorize?response_type=code&client_id=abc&scope=mcp%3Aread&state=xyz';

        it('follows the authorize request it was handed', () => {
            expect(safeContinue(authorize)).toBe(authorize);
        });

        it('follows the bare prefix', () => {
            expect(safeContinue('/be/oauth/authorize?')).toBe('/be/oauth/authorize?');
        });

        // The path the server's sign-in redirect names, and the one the consent form posts to: one
        // definition, so a moved prefix cannot leave the hand-off refusing every link.
        it('checks against the endpoint the consent form posts to', () => {
            expect(authorizeEndpoint()).toBe('/be/oauth/authorize');
        });

        // Once the `?` is reached the rest is query: `..` there moves nothing.
        it('follows a query that merely contains dots and slashes', () => {
            const value = '/be/oauth/authorize?redirect_uri=https%3A%2F%2Fclaude.ai%2F..%2Fx';
            expect(safeContinue(value)).toBe(value);
        });

        const refused: [
            string,
            string | null | undefined
        ][] = [
            ['nothing', null],
            ['undefined', undefined],
            ['an empty value', ''],
            ['a protocol-relative URL', '//evil.com'],
            ['a protocol-relative URL ending in the path', '//evil.com/be/oauth/authorize?x=1'],
            ['an absolute URL elsewhere', 'https://evil'],
            ['an absolute URL with the path', 'https://evil.com/be/oauth/authorize?x=1'],
            ['an absolute URL on our own host', 'https://app.streamvessel.com/be/oauth/authorize?x=1'],
            ['a longer endpoint name', '/be/oauth/authorizeX?x=1'],
            ['the endpoint without a query', '/be/oauth/authorize'],
            ['a path traversal out of the endpoint', '/be/oauth/authorize/../../evil?x=1'],
            ['an encoded traversal out of the endpoint', '/be/oauth/authorize/..%2F..%2Fevil?x=1'],
            ['an encoded question mark', '/be/oauth/authorize%3Fx=1'],
            ['another backend path', '/be/api/users/me?x=1'],
            ['a backslash host', '\\\\evil.com/be/oauth/authorize?x=1'],
            ['a leading space', ' /be/oauth/authorize?x=1'],
            ['a different case', '/BE/oauth/authorize?x=1'],
            ['a javascript URL', 'javascript:alert(1)//be/oauth/authorize?'],
        ];

        for (const [what, value] of refused) {
            it(`refuses ${what}`, () => {
                expect(safeContinue(value)).toBeNull();
            });
        }

        // The router decodes the query once; the check runs on that, and it is what is followed.
        describe('on the value the router decodes', () => {

            const continueOf = (url: string) => new DefaultUrlSerializer().parse(url).queryParamMap.get('continue');

            it('follows the authorize request the server encoded into continue', () => {
                const value = continueOf('/mcp/connect?continue=%2Fbe%2Foauth%2Fauthorize%3Fclient_id%3Dabc%26scope%3Dmcp%253Aread');
                expect(safeContinue(value)).toBe('/be/oauth/authorize?client_id=abc&scope=mcp%3Aread');
            });

            it('refuses an encoded protocol-relative URL', () => {
                expect(safeContinue(continueOf('/mcp/connect?continue=%2F%2Fevil.com'))).toBeNull();
            });

            it('refuses a doubly encoded authorize path, which decodes once to no question mark', () => {
                expect(safeContinue(continueOf('/mcp/connect?continue=%252Fbe%252Foauth%252Fauthorize%253Fx'))).toBeNull();
            });

            it('refuses an encoded traversal', () => {
                expect(safeContinue(continueOf('/mcp/connect?continue=%2Fbe%2Foauth%2Fauthorize%2F..%2F..%2Fevil%3Fx'))).toBeNull();
            });
        });
    });

    describe('consentFields', () => {

        it('sends one files: scope per permission kept, in declaration order', () => {
            expect(consentFields({
                clientId: 'abc', state: 's1', filePermissions: ['WRITE', 'LIST'], expiresInDays: 90
            })).toEqual([
                ['client_id', 'abc'], ['state', 's1'], ['scope', 'files:list'], ['scope', 'files:write'],
                ['expires_in_days', '90']
            ]);
        });

        it('sends write-only as files:write alone', () => {
            const scopes = consentFields({ clientId: 'abc', state: 's1', filePermissions: ['WRITE'], expiresInDays: 30 })
                .filter(([name]) => name === 'scope');
            expect(scopes).toEqual([['scope', 'files:write']]);
        });

        it('reads an empty set as a denial', () => {
            const fields = consentFields({ clientId: 'abc', state: 's1', filePermissions: [], expiresInDays: 30 });
            expect(fields.map(([name]) => name)).toEqual(['client_id', 'state']);
        });

        it('sends no scope, no expiry and no places on denial', () => {
            const fields = consentFields({
                clientId: 'abc', state: 's1', filePermissions: null, connectionScopes: [{ connectionId: 'c1' }]
            });
            expect(fields.map(([name]) => name)).toEqual(['client_id', 'state']);
        });

        it('sends places as one JSON field, and none for the whole account', () => {
            const limited = consentFields({
                clientId: 'abc', state: 's1', filePermissions: ['LIST', 'OPEN'], expiresInDays: 90,
                connectionScopes: [{ connectionId: 'c1', bucket: 'media' }]
            });
            expect(limited).toContainEqual(['connection_scopes', '[{"connectionId":"c1","bucket":"media"}]']);

            const whole = consentFields({ clientId: 'abc', state: 's1', filePermissions: ['LIST', 'OPEN'], expiresInDays: 90, connectionScopes: [] });
            expect(whole.map(([name]) => name)).not.toContain('connection_scopes');
        });

        it('sends the automations permission when chosen, and nothing for none or on denial', () => {
            expect(consentFields({ clientId: 'abc', state: 's1', filePermissions: ['LIST', 'OPEN'], expiresInDays: 90, automations: 'MANAGE' }))
                .toContainEqual(['automations', 'manage']);

            const none = consentFields({ clientId: 'abc', state: 's1', filePermissions: ['LIST', 'OPEN'], expiresInDays: 90, automations: 'NONE' });
            expect(none.map(([name]) => name)).not.toContain('automations');

            const denied = consentFields({ clientId: 'abc', state: 's1', filePermissions: null, automations: 'MANAGE' });
            expect(denied.map(([name]) => name)).not.toContain('automations');
        });
    });
});

describe('trustableHost', () => {

    it('answers the host of an https address', () => {
        expect(trustableHost(' https://my-agent.example/cb ')).toBe('my-agent.example');
    });

    for (const value of ['http://my-agent.example/cb', 'https://u@my-agent.example/cb', 'https://my-agent.example/cb#x',
        'cursor://anysphere.cursor-mcp/cb', 'my-agent.example/cb', '',
        'https://good.example%2eevil.example/cb', 'https://my_agent.example/cb']) {
        it(`refuses ${value || 'an empty value'}`, () => {
            expect(trustableHost(value)).toBeNull();
        });
    }
});
