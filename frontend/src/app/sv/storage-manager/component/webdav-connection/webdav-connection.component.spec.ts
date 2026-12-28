import type { Mock, MockedObject } from 'vitest';
import { DialogGrants } from '../../common/dialog-grants';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NEVER, of, Subject, throwError } from 'rxjs';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { WebDavConnectionComponent } from './webdav-connection.component';
import { WebDavProbeService } from '../../connectors/webdav/webdav-probe.service';
import { WebDavConnectionService } from '../../connectors/webdav/webdav-connection.service';
import { WebDavClientService } from '../../connectors/webdav/webdav-client.service';
import { HostAccessService } from '../../service/host-access.service';
import { WebDavSecretStore } from '../../connectors/webdav/webdav-secret.store';
import { LoginFlowCredentials, LoginFlowStart, LoginFlowTimedOut, LoginFlowUnavailable, WebDavLoginFlowService, } from '../../connectors/webdav/webdav-login-flow.service';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { WebDavConnection } from '../../service/dto/connection';
import { AnalyticsService } from '../../../../service/analytics.service';
import { InsecureWebDavUrl } from '../../connectors/webdav/webdav-client.service';
import { spyObj } from '../../../../../testing/spy-obj';

const analyticsSpy = () => spyObj<AnalyticsService>('AnalyticsService', [
    'trackConnectionCreate', 'trackConnectionUpdate', 'trackConnectionTestFailed', 'trackConnectionTestSucceeded', 'trackWebDavSignIn'
]);

describe('WebDavConnectionComponent', () => {
    let probe: MockedObject<WebDavProbeService>;
    let connections: MockedObject<WebDavConnectionService>;
    let clients: MockedObject<WebDavClientService>;
    let hostAccess: MockedObject<HostAccessService>;
    let ref: MockedObject<DynamicDialogRef>;
    let secrets: MockedObject<WebDavSecretStore>;
    /** Create mode. Editing has its own describe below, with its own harness. */
    let dialogConfig: DynamicDialogConfig;
    let client: MockedObject<any>;
    /** Everything test() does, in the order it did it. */
    let order: string[];
    let analytics: MockedObject<AnalyticsService>;

    const NEXTCLOUD = 'https://cloud.example.com/remote.php/dav/files/alice/';

    beforeEach(() => {
        order = [];
        client = spyObj<any>('WEBDAVClient', ['getDirectoryContents']);
        client.getDirectoryContents.mockImplementation(() => {
            order.push('propfind');
            return Promise.resolve([]);
        });
        probe = spyObj<WebDavProbeService>('WebDavProbeService', ['probe']);
        probe.probe.mockImplementation(() => {
            order.push('probe');
            return Promise.resolve({ provider: 'nextcloud', version: '29.0.4', supportsLocking: true });
        });
        connections = spyObj<WebDavConnectionService>('WebDavConnectionService', ['create', 'update']);
        connections.create.mockReturnValue(of('new-id'));
        connections.update.mockReturnValue(of('c1'));
        clients = spyObj<WebDavClientService>('WebDavClientService', ['forCredentials', 'originsFor']);
        clients.forCredentials.mockImplementation(() => {
            order.push('client');
            return Promise.resolve(client);
        });
        clients.originsFor.mockReturnValue(['https://cloud.example.com/*']);
        hostAccess = spyObj<HostAccessService>('HostAccessService', ['ensureOrigins', 'originsGranted']);
        hostAccess.ensureOrigins.mockImplementation(() => {
            order.push('grant');
            return Promise.resolve(true);
        });
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        secrets = spyObj<WebDavSecretStore>('WebDavSecretStore', ['get']);
        secrets.get.mockResolvedValue({ password: 'stored-app-password' });
        dialogConfig = { data: {} } as DynamicDialogConfig;
        analytics = analyticsSpy();
        TestBed.configureTestingModule({
            declarations: [WebDavConnectionComponent],
            providers: [
                { provide: WebDavProbeService, useValue: probe },
                { provide: WebDavConnectionService, useValue: connections },
                { provide: WebDavClientService, useValue: clients },
                { provide: HostAccessService, useValue: hostAccess },
                { provide: DynamicDialogRef, useValue: ref },
                { provide: WebDavSecretStore, useValue: secrets },
                { provide: DynamicDialogConfig, useFactory: () => dialogConfig },
                { provide: AnalyticsService, useValue: analytics },
            ],
        }).overrideTemplate(WebDavConnectionComponent, '<div></div>');
    });

    const make = () => TestBed.createComponent(WebDavConnectionComponent).componentInstance;

    const filled = (over: Partial<WebDavConnectionComponent> = {}) => {
        const c = make();
        c.baseUrl = NEXTCLOUD;
        c.username = 'alice';
        c.password = 'app-password';
        c.connectionName = 'Home';
        Object.assign(c, over);
        c.urlChanged(c.baseUrl);
        // urlChanged() clears it, so this stands for a form the user has already tested.
        // Save refuses an untested one; the spec below is what holds that.
        c.tested = true;
        return c;
    };

    it('names the secret an app password once the URL looks like Nextcloud', () => {
        const c = make();
        c.baseUrl = NEXTCLOUD;

        c.urlChanged(c.baseUrl);

        expect(c.provider).toBe('nextcloud');
        expect(c.template.secretLabel).toBe('App password');
    });

    // A server tile on the welcome page.
    it('opens on the server picked before it, which the address does not then overrule', () => {
        dialogConfig = { data: { provider: 'synology' } } as DynamicDialogConfig;
        const c = make();
        expect(c.provider).toBe('synology');

        c.baseUrl = NEXTCLOUD;
        c.urlChanged(c.baseUrl);

        expect(c.provider).toBe('synology');
    });

    it('ignores a picked server it does not know', () => {
        dialogConfig = { data: { provider: 'nonsense' } } as DynamicDialogConfig;
        const c = make();
        c.baseUrl = NEXTCLOUD;

        c.urlChanged(c.baseUrl);

        expect(c.provider).toBe('nextcloud');
    });

    it('names it a password for a generic server, and warns it is an account password', () => {
        const c = make();
        c.baseUrl = 'https://dav.example.com/share/';

        c.urlChanged(c.baseUrl);

        expect(c.template.secretLabel).toBe('Password');
        expect(c.template.secretIsAccountPassword).toBe(true);
    });

    it('points the app-password link at the user own server root', () => {
        const c = make();
        c.baseUrl = NEXTCLOUD;

        c.urlChanged(c.baseUrl);

        expect(c.serverRoot).toBe('https://cloud.example.com');
    });

    // Probing before the grant makes tiers 2 and 3 dead code: an un-granted cross-origin
    // fetch rejects with TypeError, both probe halves catch, and every answer degrades to
    // the Tier 1 URL guess — while every test still passes, because they stub fetch.
    it('asks for host access BEFORE it probes, and validates last', async () => {
        const c = filled();

        await c.test();

        expect(order).toEqual(['grant', 'probe', 'client', 'propfind']);
    });

    // listRoots returns a constant and issues no request, so validating through it would
    // go green against a wrong password on an unreachable host.
    it('validates with a real PROPFIND rather than a constant', async () => {
        const c = filled();

        await c.test();

        expect(client.getDirectoryContents).toHaveBeenCalled();
        expect(c.tested).toBe(true);
        expect(c.error).toBe('');
    });

    it('reports a rejected credential and leaves the connection untested', async () => {
        const c = filled();
        client.getDirectoryContents.mockRejectedValue(Object.assign(new Error('401'), { status: 401 }));

        await c.test();

        expect(c.tested).toBe(false);
        expect(c.error).toMatch(/password|username/i);
    });

    it('corrects the provider from what the probe found', async () => {
        probe.probe.mockResolvedValue({ provider: 'owncloud', version: '10.14', supportsLocking: false });
        const c = filled();

        await c.test();

        expect(c.provider).toBe('owncloud');
    });

    /**
     * p-select emits ngModelChange while writing its OWN initial value, so this arrives
     * before the user has touched anything. Latching the override there discarded every
     * detected provider: a Nextcloud address stayed "Other WebDAV server", the app-password
     * guidance never rendered, and the dialog warned about storing an account password for a
     * server that has app passwords. Only the e2e could see it, because these specs override
     * the template and never build a dropdown — this is the unit-level guard for it.
     */
    it('does not latch the override when the dropdown echoes its own value back', () => {
        const c = make();

        c.providerChosenByUser(c.provider);
        c.urlChanged(NEXTCLOUD);

        expect(c.provider).toBe('nextcloud');
        expect(c.template.secretIsAccountPassword).toBe(false);
    });

    it('keeps a provider the user chose by hand rather than re-detecting over it', async () => {
        const c = filled();
        c.providerChosenByUser('synology');

        await c.test();

        expect(c.provider).toBe('synology');
    });

    it('does not probe when the grant is refused, and says so', async () => {
        hostAccess.ensureOrigins.mockResolvedValue(false);
        const c = filled();

        await c.test();

        expect(probe.probe).not.toHaveBeenCalled();
        expect(c.error).toMatch(/permission/i);
    });

    // Before anything reaches the network, and before a grant is even requested.
    it('refuses plain http to a public host up front', async () => {
        const c = filled({ baseUrl: 'http://dav.example.com/' });

        await c.test();

        expect(hostAccess.ensureOrigins).not.toHaveBeenCalled();
        expect(c.error).toMatch(/plain http/i);
    });

    it('saves through the one writer and closes with the new id', () => {
        const c = filled();

        c.save();

        expect(connections.create).toHaveBeenCalledWith('Home', NEXTCLOUD, 'alice', 'nextcloud', 'app-password');
        expect(ref.close).toHaveBeenCalledWith('new-id');
    });

    /**
     * A WebDAV connection has no edit action once saved — canEdit() answers for S3 alone —
     * so a typo'd address or a stale app password can only be repaired by deleting the
     * connection and retyping all four fields. Test is the only thing that reads the
     * server's answer, so Save waits for it.
     */
    it('will not save a form that has not been tested', () => {
        const c = filled();
        c.tested = false;

        c.save();

        expect(connections.create).not.toHaveBeenCalled();
    });

    it('un-tests itself when a credential changes after a passing test', () => {
        const c = filled();

        c.credentialChanged('password', 'changed');
        c.save();

        expect(connections.create).not.toHaveBeenCalled();
    });

    it('will not save without a name, a URL, a username and a secret', () => {
        for (const missing of ['connectionName', 'baseUrl', 'username', 'password']) {
            filled({ [missing]: '' } as any).save();
        }

        expect(connections.create).not.toHaveBeenCalled();
    });

    // The three text fields are trimmed; the password is not, because a space can be a
    // real character in one. All-whitespace in a trimmed field is still blank.
    it('treats an all-whitespace name, URL or user name as blank', () => {
        for (const missing of ['connectionName', 'baseUrl', 'username']) {
            filled({ [missing]: '   ' } as any).save();
        }

        expect(connections.create).not.toHaveBeenCalled();
    });

    it('reports a failed save rather than closing on it', () => {
        connections.create.mockReturnValue(throwError(() => new Error('storage full')));
        const c = filled();

        c.save();

        expect(ref.close).not.toHaveBeenCalled();
        expect(c.error).toBeTruthy();
    });

    it('closes with nothing when cancelled', () => {
        make().cancel();

        expect(ref.close).toHaveBeenCalledWith();
    });

    describe('analytics', () => {
        it('reports a passing test with the connector and the server kind', async () => {
            await filled().test();

            expect(analytics.trackConnectionTestSucceeded).toHaveBeenCalledTimes(1);

            expect(analytics.trackConnectionTestSucceeded).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'nextcloud', 'create', undefined, 'webdav');
            expect(analytics.trackConnectionTestFailed).not.toHaveBeenCalled();
        });

        // The same branches as the message the user reads; the address is never sent.
        const failures: [
            string,
            () => void,
            string
        ][] = [
            ['an insecure address', () => { }, 'InsecureUrl'],
            ['a declined grant', () => hostAccess.ensureOrigins.mockResolvedValue(false), 'GrantDenied'],
            ['a 401', () => client.getDirectoryContents.mockRejectedValue({ status: 401 }), 'Unauthorized'],
            ['a 403', () => client.getDirectoryContents.mockRejectedValue({ status: 403 }), 'Forbidden'],
            ['a 404', () => client.getDirectoryContents.mockRejectedValue({ status: 404 }), 'NotFound'],
            ['anything else', () => client.getDirectoryContents.mockRejectedValue(new TypeError('Failed to fetch')),
                'Unreachable'],
        ];
        for (const [what, arrange, errorName] of failures) {
            it(`names ${what} as ${errorName}`, async () => {
                arrange();
                const c = filled(errorName === 'InsecureUrl' ? { baseUrl: 'http://dav.example.com/' } : {});

                await c.test();

                expect(analytics.trackConnectionTestFailed).toHaveBeenCalledTimes(1);

                expect(analytics.trackConnectionTestFailed).toHaveBeenCalledWith(ConnectionTypeEnum.local, errorName, expect.any(String), 'create', undefined, 'webdav');
                expect(analytics.trackConnectionTestSucceeded).not.toHaveBeenCalled();
            });
        }

        it('names the insecure-address refusal by its class, never by its message', async () => {
            clients.forCredentials.mockRejectedValue(new InsecureWebDavUrl('https://secret.example.com is bad'));

            await filled().test();

            expect(vi.mocked(analytics.trackConnectionTestFailed).mock.lastCall[1]).toBe('InsecureUrl');
        });

        // A sink that throws is logged; the test it reports on still passed.
        it('keeps a passed test passed when the analytics send throws', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            analytics.trackConnectionTestSucceeded.mockImplementation(() => {
                throw new Error('sink down');
            });
            const c = filled();

            await c.test();

            expect(c.tested).toBe(true);
            expect(c.error).toBe('');
            expect(analytics.trackConnectionTestFailed).not.toHaveBeenCalled();
        });

        it('still closes on a save when the analytics send throws', () => {
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            analytics.trackConnectionCreate.mockImplementation(() => {
                throw new Error('sink down');
            });

            filled().save();

            expect(ref.close).toHaveBeenCalledWith('new-id');
        });

        it('reports a created connection with a typed password', () => {
            filled().save();

            expect(analytics.trackConnectionCreate).toHaveBeenCalledTimes(1);

            expect(analytics.trackConnectionCreate).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'nextcloud', undefined, undefined, 'webdav', 'password');
        });

        it('reports nothing for a save that failed', () => {
            connections.create.mockReturnValue(throwError(() => new Error('storage full')));

            filled().save();

            expect(analytics.trackConnectionCreate).not.toHaveBeenCalled();
        });
    });
});

/**
 * Editing, which did not exist before 3a. The dialog minted a fresh UUID on every save
 * and the connections list refused WebDAV rows an Edit button, so a typo'd address or a
 * rotated app password could only be repaired by deleting the connection and retyping
 * everything — which also orphaned the saved workspace pointing at its id.
 */
describe('WebDavConnectionComponent editing', () => {
    let connections: MockedObject<WebDavConnectionService>;
    let clients: MockedObject<WebDavClientService>;
    let secrets: MockedObject<WebDavSecretStore>;
    let hostAccess: MockedObject<HostAccessService>;
    let probe: MockedObject<WebDavProbeService>;
    let client: MockedObject<any>;
    let ref: MockedObject<DynamicDialogRef>;
    let analytics: MockedObject<AnalyticsService>;

    const existing: WebDavConnection = {
        connectionId: 'c1', connectionName: 'Home cloud', connector: 'webdav',
        baseUrl: 'https://cloud.example.com/remote.php/dav/files/alice',
        username: 'alice', provider: 'nextcloud', type: ConnectionTypeEnum.local,
    };

    const open = (connection?: WebDavConnection) => {
        TestBed.resetTestingModule();
        client = spyObj<any>('WEBDAVClient', ['getDirectoryContents']);
        client.getDirectoryContents.mockResolvedValue([]);
        probe = spyObj<WebDavProbeService>('WebDavProbeService', ['probe']);
        probe.probe.mockResolvedValue({ provider: 'owncloud', version: '10', supportsLocking: true });
        connections = spyObj<WebDavConnectionService>('WebDavConnectionService', ['create', 'update']);
        connections.create.mockReturnValue(of('new-id'));
        connections.update.mockReturnValue(of('c1'));
        clients = spyObj<WebDavClientService>('WebDavClientService', ['forCredentials', 'originsFor']);
        clients.forCredentials.mockResolvedValue(client);
        clients.originsFor.mockReturnValue(['https://cloud.example.com/*']);
        secrets = spyObj<WebDavSecretStore>('WebDavSecretStore', ['get']);
        secrets.get.mockResolvedValue({ password: 'stored-app-password' });
        hostAccess = spyObj<HostAccessService>('HostAccessService', ['ensureOrigins', 'originsGranted']);
        hostAccess.ensureOrigins.mockResolvedValue(true);
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        analytics = analyticsSpy();
        TestBed.configureTestingModule({
            declarations: [WebDavConnectionComponent],
            providers: [
                { provide: WebDavProbeService, useValue: probe },
                { provide: WebDavConnectionService, useValue: connections },
                { provide: WebDavClientService, useValue: clients },
                { provide: WebDavSecretStore, useValue: secrets },
                { provide: HostAccessService, useValue: hostAccess },
                { provide: DynamicDialogRef, useValue: ref },
                { provide: DynamicDialogConfig, useValue: { data: { connection } } },
                { provide: AnalyticsService, useValue: analytics },
            ],
        }).overrideTemplate(WebDavConnectionComponent, '<div></div>');
        return TestBed.createComponent(WebDavConnectionComponent).componentInstance;
    };

    it('reports an edit as an update, and its test as an edit', async () => {
        const c = open(existing);
        await c.test();

        c.save();

        expect(analytics.trackConnectionTestSucceeded).toHaveBeenCalledTimes(1);

        expect(analytics.trackConnectionTestSucceeded).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'nextcloud', 'edit', undefined, 'webdav');
        expect(analytics.trackConnectionUpdate).toHaveBeenCalledTimes(1);
        expect(analytics.trackConnectionUpdate).toHaveBeenCalledWith(ConnectionTypeEnum.local, undefined, undefined, 'webdav');
        expect(analytics.trackConnectionCreate).not.toHaveBeenCalled();
    });

    it('opens showing what the connection already holds', () => {
        const c = open(existing);

        expect(c.editing).toBe(existing);
        expect(c.connectionName).toBe('Home cloud');
        expect(c.baseUrl).toBe('https://cloud.example.com/remote.php/dav/files/alice');
        expect(c.username).toBe('alice');
        expect(c.provider).toBe('nextcloud');
    });

    /**
     * The stored secret is never shown back — there is no safe way to put a password the
     * user cannot re-derive into a field they can read, and an empty box is exactly what
     * the save path reads as "leave it alone".
     */
    it('never puts the stored password into the form', () => {
        expect(open(existing).password).toBe('');
    });

    it('can be saved without retyping the password', () => {
        const c = open(existing);
        expect(c.complete()).toBe(true);
    });

    // A new connection still has to have one: there is nothing stored to fall back on.
    it('still requires a password when making a new connection', () => {
        const c = open(undefined);
        c.connectionName = 'New';
        c.baseUrl = 'https://cloud.example.com/';
        c.username = 'alice';

        expect(c.complete()).toBe(false);
    });

    /**
     * The test must authenticate with SOMETHING, and when the box is blank that has to be
     * the stored secret — otherwise editing only the display name fails its own test and
     * the Save button never unlocks.
     */
    it('tests with the stored password when the box was left blank', async () => {
        const c = open(existing);

        await c.test();

        expect(clients.forCredentials).toHaveBeenCalledWith(expect.objectContaining({ password: 'stored-app-password' }));
        expect(c.tested).toBe(true);
    });

    it('tests with the typed password when one was entered', async () => {
        const c = open(existing);
        c.password = 'rotated-app-password';

        await c.test();

        expect(clients.forCredentials).toHaveBeenCalledWith(expect.objectContaining({ password: 'rotated-app-password' }));
    });

    it('updates rather than creating, keeping the id', async () => {
        const c = open(existing);
        await c.test();

        c.connectionName = 'Work cloud';
        c.save();

        expect(connections.create).not.toHaveBeenCalled();
        expect(connections.update).toHaveBeenCalled();
        const [target, edits] = vi.mocked(connections.update).mock.lastCall;
        expect(target.connectionId).toBe('c1');
        expect(edits.connectionName).toBe('Work cloud');
        expect(edits.password).toBeUndefined();
        expect(ref.close).toHaveBeenCalledWith('c1');
    });

    it('sends the new password through when one was typed', async () => {
        const c = open(existing);
        c.password = 'rotated-app-password';
        await c.test();

        c.save();

        expect(vi.mocked(connections.update).mock.lastCall[1].password).toBe('rotated-app-password');
    });

    /**
     * The probe runs on re-test and would otherwise move a provider the user chose when
     * the connection was made — silently changing the secret's label and the guidance
     * shown, on an edit that had nothing to do with either.
     */
    it('keeps the provider the connection was made with, even if a probe disagrees', async () => {
        const c = open(existing);

        await c.test();

        expect(c.provider).toBe('nextcloud');
    });
});

/**
 * The stored password must not follow a changed address.
 *
 * Found in review, and it was this branch's own bug: the blank-box fallback was keyed by
 * connection id alone, and the secret carries no origin. Retyping the address — the most
 * ordinary repair there is, and one the hint invites by saying the box may be left blank
 * — would have sent server A's app password to server B as Basic on the first PROPFIND,
 * and stored it against B on save if B answered 200. A typo that happens to resolve is
 * enough; so is any server with world-readable DAV.
 */
describe('WebDavConnectionComponent editing to a different server', () => {
    let clients: MockedObject<WebDavClientService>;
    let secrets: MockedObject<WebDavSecretStore>;
    let component: WebDavConnectionComponent;

    const existing: WebDavConnection = {
        connectionId: 'c1', connectionName: 'Home cloud', connector: 'webdav',
        baseUrl: 'https://cloud.example.com/remote.php/dav/files/alice',
        username: 'alice', provider: 'nextcloud', type: ConnectionTypeEnum.local,
    };

    beforeEach(() => {
        TestBed.resetTestingModule();
        const client = spyObj<any>('WEBDAVClient', ['getDirectoryContents']);
        client.getDirectoryContents.mockResolvedValue([]);
        const probe = spyObj<WebDavProbeService>('WebDavProbeService', ['probe']);
        probe.probe.mockResolvedValue({ provider: 'nextcloud', version: '29', supportsLocking: true });
        const connections = spyObj<WebDavConnectionService>('WebDavConnectionService', ['create', 'update']);
        connections.update.mockReturnValue(of('c1'));
        clients = spyObj<WebDavClientService>('WebDavClientService', ['forCredentials', 'originsFor']);
        clients.forCredentials.mockResolvedValue(client);
        clients.originsFor.mockReturnValue(['https://nas.other-host.net/*']);
        secrets = spyObj<WebDavSecretStore>('WebDavSecretStore', ['get']);
        secrets.get.mockResolvedValue({ password: 'cloud-example-app-password' });
        const hostAccess = spyObj<HostAccessService>('HostAccessService', ['ensureOrigins', 'originsGranted']);
        hostAccess.ensureOrigins.mockResolvedValue(true);
        TestBed.configureTestingModule({
            declarations: [WebDavConnectionComponent],
            providers: [
                { provide: WebDavProbeService, useValue: probe },
                { provide: WebDavConnectionService, useValue: connections },
                { provide: WebDavClientService, useValue: clients },
                { provide: WebDavSecretStore, useValue: secrets },
                { provide: HostAccessService, useValue: hostAccess },
                { provide: AnalyticsService, useValue: analyticsSpy() },
                { provide: DynamicDialogRef, useValue: spyObj<DynamicDialogRef>('DynamicDialogRef', ['close']) },
                { provide: DynamicDialogConfig, useValue: { data: { connection: existing } } },
            ],
        }).overrideTemplate(WebDavConnectionComponent, '<div></div>');
        component = TestBed.createComponent(WebDavConnectionComponent).componentInstance;
    });

    it('never sends the saved password to a server the user just typed in', async () => {
        component.urlChanged('https://nas.other-host.net/dav');

        await component.test();

        const sent = vi.mocked(clients.forCredentials).mock.lastCall[0];
        expect(sent.password).not.toBe('cloud-example-app-password');
        expect(sent.password).toBe('');
    });

    it('requires a password again once the address names a different server', () => {
        expect(component.complete()).toBe(true);

        component.urlChanged('https://nas.other-host.net/dav');

        expect(component.complete()).toBe(false);
        expect(component.keepsStoredPassword).toBe(false);
    });

    it('uses the one just typed for the new server', async () => {
        component.urlChanged('https://nas.other-host.net/dav');
        component.password = 'other-host-password';

        await component.test();

        expect(vi.mocked(clients.forCredentials).mock.lastCall[0].password)
            .toBe('other-host-password');
    });

    // A different FOLDER on the same server is not a different server, and forcing a
    // retype there would make the commonest edit of all needlessly annoying.
    it('still keeps the stored password when only the path changed', async () => {
        component.urlChanged('https://cloud.example.com/remote.php/dav/files/alice/work');

        await component.test();

        expect(component.keepsStoredPassword).toBe(true);
        expect(vi.mocked(clients.forCredentials).mock.lastCall[0].password)
            .toBe('cloud-example-app-password');
    });

    // Unparseable is not "the same server": the safe direction is to ask.
    it('treats an address that will not parse as a different server', () => {
        component.urlChanged('not a url');

        expect(component.keepsStoredPassword).toBe(false);
    });
});

/**
 * Signing in at the server rather than pasting an app password (Login Flow v2).
 *
 * For an address detection reads as Nextcloud, the password field becomes a "Sign in at
 * your server" button, with a way to type an app password instead. The flow is TRIED, not
 * pre-checked: Nextcloud and ownCloud are indistinguishable by path, and the server's own
 * 404 is what tells them apart — so a failed start falls back to the password field rather
 * than to an error.
 */
describe('WebDavConnectionComponent signing in at the server', () => {
    let flow: MockedObject<WebDavLoginFlowService>;
    let approvals: Subject<LoginFlowCredentials>;
    let clients: MockedObject<WebDavClientService>;
    let hostAccess: MockedObject<HostAccessService>;
    let openSpy: Mock;
    let order: string[];
    let grants: MockedObject<DialogGrants>;
    let analytics: MockedObject<AnalyticsService>;
    let fixture: ComponentFixture<WebDavConnectionComponent>;
    let c: WebDavConnectionComponent;

    const NEXTCLOUD = 'https://cloud.example.com/remote.php/dav/files/alice/';

    /**
     * Not fixture.whenStable(): that waits on the Angular zone, and this body runs outside
     * it, so it resolves before test()'s chain of awaits has finished. Every collaborator
     * here resolves immediately, so one macrotask drains the whole chain.
     */
    const settle = () => new Promise(resolve => setTimeout(resolve));
    const STARTED: LoginFlowStart = {
        loginUrl: 'https://cloud.example.com/login/v2/flow/abc',
        poll: { token: 't', endpoint: 'https://cloud.example.com/login/v2/poll' },
    };

    beforeEach(() => {
        TestBed.resetTestingModule();
        order = [];
        grants = spyObj<DialogGrants>('DialogGrants', ['add', 'keep']);
        approvals = new Subject<LoginFlowCredentials>();
        flow = spyObj<WebDavLoginFlowService>('WebDavLoginFlowService', ['start', 'waitForCredentials']);
        flow.start.mockImplementation(async () => { order.push('start'); return STARTED; });
        flow.waitForCredentials.mockReturnValue(approvals);
        const client = spyObj<any>('WEBDAVClient', ['getDirectoryContents']);
        client.getDirectoryContents.mockResolvedValue([]);
        clients = spyObj<WebDavClientService>('WebDavClientService', ['forCredentials', 'originsFor']);
        clients.forCredentials.mockResolvedValue(client);
        clients.originsFor.mockReturnValue(['https://cloud.example.com/*']);
        hostAccess = spyObj<HostAccessService>('HostAccessService', ['ensureOrigins', 'originsGranted']);
        hostAccess.ensureOrigins.mockImplementation(async () => { order.push('grant'); return true; });
        const probe = spyObj<WebDavProbeService>('WebDavProbeService', ['probe']);
        probe.probe.mockResolvedValue({ provider: 'nextcloud', supportsLocking: true });
        openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
        analytics = analyticsSpy();
        TestBed.configureTestingModule({
            declarations: [WebDavConnectionComponent],
            providers: [
                { provide: AnalyticsService, useValue: analytics },
                { provide: WebDavLoginFlowService, useValue: flow },
                { provide: WebDavProbeService, useValue: probe },
                { provide: WebDavConnectionService, useValue: spyObj<WebDavConnectionService>('WebDavConnectionService', ['create', 'update']) },
                { provide: WebDavClientService, useValue: clients },
                { provide: WebDavSecretStore, useValue: spyObj<WebDavSecretStore>('WebDavSecretStore', ['get']) },
                { provide: HostAccessService, useValue: hostAccess },
                { provide: DynamicDialogRef, useValue: spyObj<DynamicDialogRef>('DynamicDialogRef', ['close']) },
                { provide: DynamicDialogConfig, useValue: { data: { grants } } },
            ],
        }).overrideTemplate(WebDavConnectionComponent, '<div></div>');
        fixture = TestBed.createComponent(WebDavConnectionComponent);
        c = fixture.componentInstance;
        c.urlChanged(NEXTCLOUD);
        c.connectionName = 'Home';
    });

    it('offers sign-in for an address that reads as Nextcloud', () => {
        expect(c.offersSignIn).toBe(true);
    });

    it('offers only the password field where the server has no such flow', () => {
        c.urlChanged('https://nas.example.com:5006/');

        expect(c.offersSignIn).toBe(false);
    });

    it('lets the user type an app password instead', () => {
        c.typePasswordInstead();

        expect(c.offersSignIn).toBe(false);
    });

    /**
     * Grant before start, for the reason test() grants before it probes: the start is a
     * cross-origin POST, and without the grant it rejects with a TypeError that would read
     * as an unreachable server.
     */
    it('asks for host access before it asks the server to start', async () => {
        await c.signIn();

        expect(order).toEqual(['grant', 'start']);
    });

    /**
     * The user types their ACCOUNT password on the page, so a plaintext one is readable by
     * anyone on the LAN — wider than the app password assertSecureUrl lets travel over http
     * to a private address. The field and its app-password hint are what is left.
     */
    it('does not offer sign-in over plain http, even to a private address', async () => {
        c.urlChanged('http://192.168.1.10/remote.php/dav/files/alice/');

        expect(c.provider).toBe('nextcloud');
        expect(c.offersSignIn).toBe(false);
        await c.signIn();
        expect(hostAccess.ensureOrigins).not.toHaveBeenCalled();
        expect(flow.start).not.toHaveBeenCalled();
    });

    it('starts only once for a double click', async () => {
        await Promise.all([c.signIn(), c.signIn()]);

        expect(flow.start).toHaveBeenCalledTimes(1);
    });

    // noopener: the server's page has no business with a handle back into this one.
    it('opens the server\'s sign-in page, and waits', async () => {
        await c.signIn();

        expect(openSpy).toHaveBeenCalledWith(STARTED.loginUrl, '_blank', 'noopener');
        expect(c.signingIn).toBe(true);
        expect(c.loginUrl).toBe(STARTED.loginUrl);
        expect(approvals.observed).toBe(true);
    });

    // The same Test a typed password gets: that proves the base address, not just the login.
    it('takes the minted credentials and tests them like typed ones', async () => {
        c.username = 'alice';
        await c.signIn();

        approvals.next({ loginName: 'alice@example.com', appPassword: 'minted' });
        await settle();

        expect(c.username).toBe('alice@example.com');
        expect(c.password).toBe('minted');
        expect(c.signingIn).toBe(false);
        expect(clients.forCredentials).toHaveBeenCalledWith(expect.objectContaining({ username: 'alice@example.com', password: 'minted' }));
        expect(c.tested).toBe(true);
    });

    /**
     * The user never saw the minted secret, so an address moved to another server drops it
     * rather than sending it there on the next Test, and offers sign-in again. A folder on
     * the same server keeps it.
     */
    it('drops the minted password when the address moves to another server', async () => {
        await c.signIn();
        approvals.next({ loginName: 'alice', appPassword: 'minted' });
        await settle();

        c.urlChanged('https://cloud.example.com/remote.php/dav/files/alice/work/');
        expect(c.password).toBe('minted');

        c.urlChanged('https://cloud.exmaple.com/remote.php/dav/files/alice/');
        expect(c.password).toBe('');
        expect(c.username).toBe('');
        expect(c.offersSignIn).toBe(true);
    });

    /**
     * A Test of the old password still running when the minted one landed would set
     * `tested` for a credential it never sent, and Save would then store it untested.
     */
    it('neither tests nor saves while waiting for approval', async () => {
        await c.signIn();
        // What an edit has while waiting: a complete form and a stored-password green test.
        c.username = 'alice';
        c.password = 'typed';
        c.tested = true;

        await c.test();
        c.save();

        expect(clients.forCredentials).not.toHaveBeenCalled();
        expect(TestBed.inject(WebDavConnectionService).create).not.toHaveBeenCalled();
    });

    // A probe that re-reads the server as Nextcloud must not hide what the user typed.
    it('keeps a typed password on screen when the probe finds Nextcloud', async () => {
        c.urlChanged('https://dav.example.com/share/');
        c.username = 'alice';
        c.credentialChanged('password', 'typed');

        await c.test();

        expect(c.provider).toBe('nextcloud');
        expect(c.offersSignIn).toBe(false);
    });

    // "Try it, fall back silently": the server's 404 is the detection.
    it('falls back to the password field when the server does not offer the flow', async () => {
        flow.start.mockRejectedValue(new LoginFlowUnavailable('the server answered 404'));

        await c.signIn();

        expect(c.offersSignIn).toBe(false);
        expect(c.signInNote).toContain('app password');
        expect(c.error).toBe('');
    });

    // An unreachable server is not one without the flow: the password field would not
    // reach it either, so falling back would only move the failure.
    it('stays on sign-in and says so when the server cannot be reached', async () => {
        flow.start.mockRejectedValue(new TypeError('Failed to fetch'));

        await c.signIn();

        expect(c.offersSignIn).toBe(true);
        expect(c.error).toContain('Could not reach');
    });

    it('lets the user try again after the five minutes run out', async () => {
        await c.signIn();

        approvals.error(new LoginFlowTimedOut());
        await settle();

        expect(c.signingIn).toBe(false);
        expect(c.offersSignIn).toBe(true);
        expect(c.signInNote).toContain('too long');
    });

    // "No login flow" is a fact about one server, not about the dialog.
    it('offers sign-in again once the address moves off a server without the flow', async () => {
        flow.start.mockRejectedValue(new LoginFlowUnavailable('the server answered 404'));
        await c.signIn();

        c.urlChanged('https://cloud.example.com/remote.php/dav/files/alice/work/');
        expect(c.offersSignIn).toBe(false);

        c.urlChanged('https://other.example.com/remote.php/dav/files/alice/');
        expect(c.offersSignIn).toBe(true);
        expect(c.signInNote).toBe('');
    });

    // The user's own choice is not the server's answer, and is not undone by an address.
    it('keeps the password field the user asked for when the address moves', () => {
        c.typePasswordInstead();

        c.urlChanged('https://other.example.com/remote.php/dav/files/alice/');

        expect(c.offersSignIn).toBe(false);
    });

    /**
     * Recorded for the opener, which gives back on a close without a save what nothing
     * uses. Only what this dialog took: a host granted before it opened stays with
     * whoever has it.
     */
    it('records the host access it was granted, and only that', async () => {
        hostAccess.originsGranted.mockResolvedValue(true);
        await c.signIn();
        expect(grants.add).not.toHaveBeenCalled();

        c.cancelSignIn();
        hostAccess.originsGranted.mockResolvedValue(false);
        await c.signIn();
        expect(grants.add).toHaveBeenCalledTimes(1);
        expect(grants.add).toHaveBeenCalledWith(['https://cloud.example.com/*']);
    });

    // Cancel, the X and Escape stay live while the write is in flight; a close then must not
    // give back the host of the connection being saved.
    it('tells its opener to keep the grant the moment a save starts', () => {
        TestBed.inject(WebDavConnectionService).create = vi.fn().mockReturnValue(NEVER);
        c.username = 'alice';
        c.password = 'typed';
        c.tested = true;

        c.save();

        expect(grants.keep).toHaveBeenCalled();
    });

    it('falls back to the password field when signing in breaks', async () => {
        await c.signIn();

        approvals.error(new LoginFlowUnavailable('no password in the grant'));
        await settle();

        expect(c.signingIn).toBe(false);
        expect(c.offersSignIn).toBe(false);
        expect(c.signInNote).toContain('did not finish');
    });

    // The ticket belongs to the old server; a new address makes it meaningless.
    it('stops waiting when the address changes', async () => {
        await c.signIn();

        c.urlChanged('https://other.example.com/remote.php/dav/files/alice/');

        expect(approvals.observed).toBe(false);
        expect(c.signingIn).toBe(false);
    });

    it('stops waiting when the user cancels the sign-in', async () => {
        await c.signIn();

        c.cancelSignIn();

        expect(approvals.observed).toBe(false);
    });

    // Closing the dialog destroys it; nothing may keep polling the user's server after.
    it('stops waiting when the dialog closes', async () => {
        await c.signIn();

        fixture.destroy();

        expect(approvals.observed).toBe(false);
    });

    /**
     * The race the subscription-based cancel cannot see. Edit the address while the start
     * is still in flight and there is no subscription yet to cancel — so without a guard
     * the start resolves, polling begins for the OLD server's ticket, and on approval its
     * app password is tested against the NEW address: a credential sent to a server it was
     * never minted for.
     */
    it('abandons a start that the address changed under', async () => {
        let release!: (s: LoginFlowStart) => void;
        flow.start.mockReturnValue(new Promise<LoginFlowStart>(resolve => release = resolve));

        const pending = c.signIn();
        await settle();
        c.urlChanged('https://other.example.com/remote.php/dav/files/alice/');
        release(STARTED);
        await pending;

        expect(flow.waitForCredentials).not.toHaveBeenCalled();
        expect(openSpy).not.toHaveBeenCalled();
        expect(c.signingIn).toBe(false);
    });

    // The same race on the failure path: a stale "no flow here" must not flip the dialog
    // to the password field for a server nobody asked.
    it('ignores a failed start that the address changed under', async () => {
        let fail!: (e: unknown) => void;
        flow.start.mockReturnValue(new Promise<LoginFlowStart>((_, reject) => fail = reject));

        const pending = c.signIn();
        await settle();
        c.urlChanged('https://other.example.com/remote.php/dav/files/alice/');
        fail(new LoginFlowUnavailable('404'));
        await pending;

        expect(c.offersSignIn).toBe(true);
        expect(c.signInNote).toBe('');
    });

    describe('analytics', () => {
        const outcomes = () => vi.mocked(analytics.trackWebDavSignIn).mock.calls;

        it('reports the flow offered, then completed, and the connection made through it', async () => {
            const connections = TestBed.inject(WebDavConnectionService) as MockedObject<WebDavConnectionService>;
            connections.create.mockReturnValue(of('new-id'));
            await c.signIn();
            expect(outcomes()).toEqual([['offered', 'nextcloud']]);

            approvals.next({ loginName: 'alice', appPassword: 'minted' });
            await settle();
            c.save();

            expect(outcomes()).toEqual([['offered', 'nextcloud'], ['completed', 'nextcloud']]);
            expect(analytics.trackConnectionCreate).toHaveBeenCalledTimes(1);
            expect(analytics.trackConnectionCreate).toHaveBeenCalledWith(ConnectionTypeEnum.local, 'nextcloud', undefined, undefined, 'webdav', 'login_flow');
        });

        // The user replaced what the server minted: that connection was made with a typed one.
        it('reports a password typed over the minted one as typed', async () => {
            const connections = TestBed.inject(WebDavConnectionService) as MockedObject<WebDavConnectionService>;
            connections.create.mockReturnValue(of('new-id'));
            await c.signIn();
            approvals.next({ loginName: 'alice', appPassword: 'minted' });
            await settle();

            c.credentialChanged('password', 'typed');
            await c.test();
            c.save();

            expect(vi.mocked(analytics.trackConnectionCreate).mock.lastCall[5]).toBe('password');
        });

        it('reports a server without the flow', async () => {
            flow.start.mockRejectedValue(new LoginFlowUnavailable('the server answered 404'));

            await c.signIn();

            expect(outcomes()).toEqual([['not_offered', 'nextcloud']]);
        });

        it('reports a start that failed', async () => {
            flow.start.mockRejectedValue(new TypeError('Failed to fetch'));

            await c.signIn();

            expect(outcomes()).toEqual([['failed', 'nextcloud']]);
        });

        it('reports a sign-in that ran out of time', async () => {
            await c.signIn();

            approvals.error(new LoginFlowTimedOut());
            await settle();

            expect(outcomes()).toEqual([['offered', 'nextcloud'], ['timed_out', 'nextcloud']]);
        });

        it('reports a sign-in that broke', async () => {
            await c.signIn();

            approvals.error(new LoginFlowUnavailable('no password in the grant'));
            await settle();

            expect(outcomes()).toEqual([['offered', 'nextcloud'], ['failed', 'nextcloud']]);
        });

        it('reports nothing more when the user cancels', async () => {
            await c.signIn();

            c.cancelSignIn();

            expect(outcomes()).toEqual([['offered', 'nextcloud']]);
        });
    });

    it('stops waiting when the user picks a server type with no such flow', async () => {
        await c.signIn();

        c.providerChosenByUser('synology');

        expect(approvals.observed).toBe(false);
    });
});
