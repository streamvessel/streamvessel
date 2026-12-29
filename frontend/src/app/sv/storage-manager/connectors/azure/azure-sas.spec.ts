import { describeSasAccess, describeSasExpiry, normaliseSas, parseSasUrl, summariseSas } from './azure-sas';

const TOKEN = 'sv=2022-11-02&ss=b&srt=sco&sp=rl&se=2027-01-31T00:00:00Z&sig=abc%3D';

describe('SAS tokens', () => {

    it('takes a token with or without its question mark, and the query of a whole SAS URL', () => {
        expect(normaliseSas(`?${TOKEN}`)).toBe(TOKEN);
        expect(normaliseSas(` ${TOKEN} `)).toBe(TOKEN);
        expect(normaliseSas(`https://acct.blob.core.windows.net/logs?${TOKEN}`)).toBe(TOKEN);
    });

    it('refuses a token with no signature', () => {
        expect(() => normaliseSas('sv=2022-11-02&sp=r')).toThrowError(/signature/);
        expect(() => normaliseSas('')).toThrowError(/Enter a SAS token/);
    });

    it('reads what the token reaches, until when, and with which permissions', () => {
        const account = summariseSas(TOKEN);
        expect(account.scope).toBe('account');
        expect(account.permissions).toBe('rl');
        expect(account.expires?.toISOString()).toBe('2027-01-31T00:00:00.000Z');
        expect(summariseSas('sr=c&sp=racwdl&sig=x').scope).toBe('container');
        expect(summariseSas('sig=x').scope).toBe('unknown');
    });

    it('says what the permission letters allow', () => {
        expect(summariseSas('sr=c&sp=racwdl&sig=x').access)
            .toEqual({ list: true, read: true, write: true, delete: true, level: 'full' });
        expect(summariseSas(TOKEN).access)
            .toEqual({ list: true, read: true, write: false, delete: false, level: 'read-only' });
        // Create uploads new files, so it counts as write.
        expect(summariseSas('sr=c&sp=rcl&sig=x').access).toMatchObject({ write: true, level: 'limited' });
        // A stored access policy holds the permissions: the token names none.
        expect(summariseSas('sr=c&si=policy&sig=x').access).toBeUndefined();
    });

    it('counts an account token\'s resource types: containers to list, objects to read', () => {
        expect(summariseSas('ss=b&srt=o&sp=rwdl&sig=x').access).toMatchObject({ list: false, read: true });
        expect(summariseSas('ss=b&srt=sc&sp=rwdl&sig=x').access)
            .toEqual({ list: true, read: false, write: false, delete: false, level: 'limited' });
        const files = summariseSas('ss=f&srt=sco&sp=rwdl&sig=x');
        expect(files.blobService).toBe(false);
        expect(describeSasAccess(files)).toEqual({ label: 'No access', problem: expect.stringContaining('Blob') });
    });

    it('names the access in plain words, and what will not work', () => {
        const words = (token: string) => describeSasAccess(summariseSas(token));
        expect(words('sr=c&sp=racwdl&sig=x')).toEqual({ label: 'Full access', problem: '' });
        expect(words('sr=c&sp=rl&sig=x')).toEqual({ label: 'Read-only', problem: '' });
        expect(words('sr=c&sp=rwl&sig=x')).toEqual({ label: 'Limited access', problem: '' });
        expect(words('sr=c&sp=rw&sig=x').problem).toContain('cannot list');
        expect(words('sr=c&sp=l&sig=x').problem).toContain('cannot read');
        expect(words('sr=c&sp=w&sig=x').problem).toContain('neither list nor read');
        expect(words('sr=c&si=policy&sig=x')).toEqual({ label: '', problem: '' });
    });

    it('says when the token expires, and that it has or soon will', () => {
        const now = new Date('2027-01-10T12:00:00Z');
        expect(describeSasExpiry(new Date('2027-01-31T00:00:00Z'), now)).toEqual({ state: 'valid', text: 'Expires Jan 31, 2027' });
        expect(describeSasExpiry(new Date('2027-01-13T00:00:00Z'), now)).toEqual({ state: 'soon', text: 'Expires in 3 days' });
        expect(describeSasExpiry(new Date('2027-01-10T18:00:00Z'), now)).toEqual({ state: 'soon', text: 'Expires within a day' });
        expect(describeSasExpiry(new Date('2027-01-03T00:00:00Z'), now)).toEqual({ state: 'expired', text: 'Expired Jan 3, 2027' });
        expect(describeSasExpiry(undefined, now).state).toBe('none');
    });

    it('fills the account, endpoint and container in from a pasted SAS URL', () => {
        expect(parseSasUrl(`https://acct.blob.core.windows.net/insights-logs-audit?${TOKEN}`)).toEqual({
            sas: TOKEN, accountName: 'acct', endpoint: 'https://acct.blob.core.windows.net',
            container: 'insights-logs-audit',
        });
        expect(parseSasUrl(`http://127.0.0.1:10000/devstoreaccount1/logs?${TOKEN}`)).toEqual({
            sas: TOKEN, accountName: 'devstoreaccount1', endpoint: 'http://127.0.0.1:10000/devstoreaccount1',
            container: 'logs',
        });
        expect(parseSasUrl(TOKEN)).toBeUndefined();
    });
});
