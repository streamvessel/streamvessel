import { environment } from '../../../../environments/environment';
import { FeaturesService } from '../../../service/features.service';
import { ConnectionTypeEnum } from '../service/dto/S3Connection';
import { Connection } from '../service/dto/connection';
import { addable, addableTypes, appPlaces, canDeleteConnection, canEditConnection, connectionTypeOf, placesFor } from './connection-types';
import { S3Connection } from '../service/dto/S3Connection';
import { thisPcConnection } from './disk/disk-enabled';
import { configServing, serverFeatures } from '../../../service/server-config/server-features.testing';

const rawFlags = (on: string[]) => ({ isEnabled: (f: string) => on.includes(f) }) as unknown as FeaturesService;
const flags = (on: string[]) => serverFeatures({ isEnabled: (f: string) => on.includes(f) } as unknown as FeaturesService);
const both = [ConnectionTypeEnum.local, ConnectionTypeEnum.cloud];

describe('CONNECTION_TYPES', () => {
    let savedGithub: unknown;
    beforeEach(() => { savedGithub = environment.github; });
    afterEach(() => (environment as any).github = savedGithub);

    it('offers S3, WebDAV, GitHub, Zoom and Webex, and never Drive', () => {
        expect(addableTypes(serverFeatures(new FeaturesService()))).toEqual(['s3', 'webdav', 'azure', 'github', 'zoom', 'webex']);
    });

    it('leaves out a tile whose flag is off, and one the server switched off', () => {
        expect(addableTypes(flags(['WEBEX']))).toEqual(['s3', 'webex']);
        const soon = { isEnabled: () => false, state: () => 'coming-soon' } as unknown as FeaturesService;
        expect(addableTypes(serverFeatures(soon, configServing({ zoom: { personal: true }, webex: false }))))
            .toEqual(['s3', 'webdav', 'azure', 'github', 'zoom']);
    });

    it('turns Webex on with its own flag, on the account only and never on desktop', () => {
        const target = environment.target;
        try {
            environment.target = 'web';
            expect(addable('webex', flags(['WEBEX']), both)).toBe(true);
            expect(addable('webex', flags(['ZOOM']), both)).toBe(false);
            expect(placesFor('webex', both)).toEqual([ConnectionTypeEnum.cloud]);
            environment.target = 'desktop';
            expect(addable('webex', flags(['WEBEX']), both)).toBe(false);
        }
        finally {
            environment.target = target;
        }
    });

    it('turns Zoom on with its flag, on the account only and never on desktop', () => {
        const target = environment.target;
        try {
            environment.target = 'web';
            expect(addable('zoom', flags(['ZOOM']), both)).toBe(true);
            expect(addable('zoom', flags([]), both)).toBe(false);
            expect(placesFor('zoom', both)).toEqual([ConnectionTypeEnum.cloud]);
            expect(addable('zoom', flags(['ZOOM']), [ConnectionTypeEnum.local])).toBe(false);
            environment.target = 'desktop';
            expect(addable('zoom', flags(['ZOOM']), both)).toBe(false);
        }
        finally {
            environment.target = target;
        }
    });

    it('turns WebDAV on with its flag', () => {
        expect(addable('webdav', flags(['WEBDAV']), both)).toBe(true);
        expect(addable('webdav', flags([]), both)).toBe(false);
    });

    it('needs a client id for GitHub as well as the flag', () => {
        (environment as any).github = { clientId: 'x' };
        expect(addable('github', flags(['GITHUB']), both)).toBe(true);
        (environment as any).github = undefined;
        expect(addable('github', flags(['GITHUB']), both)).toBe(false);
    });

    // The environment files should keep this from happening; the guard keeps a tile from
    // opening a step with nothing in it.
    it('turns a tile off when the app cannot save it anywhere the connector can', () => {
        expect(addable('webdav', flags(['WEBDAV']), [ConnectionTypeEnum.cloud])).toBe(false);
    });

    it('offers only the device for a connector whose account side is not ready', () => {
        expect(placesFor('webdav', both)).toEqual([ConnectionTypeEnum.local]);
        expect(placesFor('github', both)).toEqual([ConnectionTypeEnum.local]);
        expect(placesFor('s3', both)).toEqual(both);
        expect(placesFor('azure', both)).toEqual(both);
        expect(placesFor('s3', [ConnectionTypeEnum.cloud])).toEqual([ConnectionTypeEnum.cloud]);
    });

    it('describes each kind of row by its own fields', () => {
        const rows = [
            { serviceEndpoint: 'https://s3.example.com', accessKey: 'AKIA1' },
            { connector: 'webdav', baseUrl: 'https://nas.example.com:5006/dav', username: 'alice' },
            { connector: 'github', account: 'octocat' },
            { connector: 'drive', account: 'a@example.com' },
            { connector: 'zoom', account: 'z@example.com', grantKind: 'personal', grantStatus: 'active' },
        ] as unknown as Connection[];

        expect(rows.map(c => connectionTypeOf(c).endpoint(c)))
            .toEqual(['https://s3.example.com', 'nas.example.com:5006', 'github.com', 'Google Drive', 'zoom.us']);
        expect(rows.map(c => connectionTypeOf(c).account(c)))
            .toEqual(['AKIA1', 'alice', 'octocat', 'a@example.com', 'z@example.com']);
    });

    it('shows nothing rather than throwing when a stored address does not parse', () => {
        const c = { connector: 'webdav', baseUrl: 'not a url', username: 'u' } as unknown as Connection;
        expect(connectionTypeOf(c).endpoint(c)).toBe('');
    });

    // An imported file keeps whatever connector it names; one row must not take the list down.
    it('describes a connector it does not know as nothing, with no buttons', () => {
        const c = { connector: 'not-a-connector', connectionName: 'old' } as unknown as Connection;
        const type = connectionTypeOf(c);

        expect([type.endpoint(c), type.account(c), type.tag]).toEqual(['', '', '']);
        expect([type.editable, type.reauthorizes, type.maintenance]).toEqual([false, false, false]);
    });
});

describe('appPlaces', () => {
    const target = environment.target;
    afterEach(() => environment.target = target);

    it('is both places on a device client that can sign in, the device alone where it cannot', () => {
        environment.target = 'extension';
        expect(appPlaces(rawFlags([]))).toEqual(both);
        expect(appPlaces(rawFlags(['DISABLE_LOGIN']))).toEqual([ConnectionTypeEnum.local]);
    });

    it('is the account alone on the web', () => {
        environment.target = 'web';
        expect(appPlaces(rawFlags([]))).toEqual([ConnectionTypeEnum.cloud]);
    });
});

// The storage provider manages a federated connection.
describe('canEditConnection and canDeleteConnection', () => {
    const s3 = (extra: Partial<S3Connection>): S3Connection => ({
        connectionId: 'c', connectionName: 'n', connector: 's3', type: ConnectionTypeEnum.cloud,
        accessKey: '', secretKey: '', serviceEndpoint: 'https://s3.example.com', owned: true, ...extra,
    });

    it('lock a federated connection', () => {
        expect(canEditConnection(s3({ credentialMode: 'federated' }))).toBe(false);
        expect(canDeleteConnection(s3({ credentialMode: 'federated' }))).toBe(false);
    });

    it('leave a connection with stored keys, or none named by an older backend, as it was', () => {
        for (const connection of [s3({ credentialMode: 'stored-key' }), s3({})]) {
            expect(canEditConnection(connection)).toBe(true);
            expect(canDeleteConnection(connection)).toBe(true);
        }
    });

    it("still refuse a recipient both", () => {
        expect(canEditConnection(s3({ owned: false }))).toBe(false);
        expect(canDeleteConnection(s3({ owned: false }))).toBe(false);
    });

    it('lock This PC, which the app supplies', () => {
        expect(canEditConnection(thisPcConnection())).toBe(false);
        expect(canDeleteConnection(thisPcConnection())).toBe(false);
        expect(connectionTypeOf(thisPcConnection()).label).toBe('This PC');
    });
});
