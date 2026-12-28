import { hostOrigins } from '../host-origins';
import {
    assertSecureEndpoint, isAccountName, isContainerName, signedResourcePath,
} from './azure-endpoint';

describe('Azure endpoints', () => {

    it('allows https anywhere and http only to a loopback or private literal', () => {
        expect(() => assertSecureEndpoint('https://acct.blob.core.chinacloudapi.cn')).not.toThrow();
        expect(() => assertSecureEndpoint('http://127.0.0.1:10000/devstoreaccount1')).not.toThrow();
        expect(() => assertSecureEndpoint('http://acct.blob.core.windows.net')).toThrowError(/plain http/);
        expect(() => assertSecureEndpoint('http://localhost.evil.com')).toThrowError(/plain http/);
        expect(() => assertSecureEndpoint('ftp://x')).toThrowError(/https/);
    });

    it('refuses an endpoint carrying a query, which is where a pasted SAS would hide', () => {
        expect(() => assertSecureEndpoint('https://acct.blob.core.windows.net/?sv=1&sig=x')).toThrowError(/SAS token/);
    });

    it('asks for the host alone, any port', () => {
        expect(hostOrigins('http://127.0.0.1:10000/devstoreaccount1/')).toEqual(['http://127.0.0.1/*']);
        expect(hostOrigins('nonsense')).toEqual([]);
    });

    it('signs the account and then the path, which on Azurite repeats the account', () => {
        expect(signedResourcePath('acct', new URL('https://acct.blob.core.windows.net/logs/a.json')))
            .toBe('/acct/logs/a.json');
        expect(signedResourcePath('devstoreaccount1', new URL('http://127.0.0.1:10000/devstoreaccount1/logs')))
            .toBe('/devstoreaccount1/devstoreaccount1/logs');
    });

    it('knows Azure\'s naming rules', () => {
        expect(isAccountName('devstoreaccount1')).toBe(true);
        expect(isAccountName('Has-Caps')).toBe(false);
        expect(isContainerName('insights-logs-auditevent')).toBe(true);
        expect(isContainerName('$logs')).toBe(true);
        expect(isContainerName('a--b')).toBe(false);
        expect(isContainerName('ab')).toBe(false);
    });
});
