import { ConnectionScope } from '../common/connection-scope';
import { ExplorerItem } from '../common/explorer-item';
import { ConnectionTypeEnum } from '../service/dto/connection';
import {
    ShareContext, aiAppsAvailable, aiEntryOffered, aiSolo, aiState, firstMethod, folderOf, shareMethods, shareOffered, ShareGate,
} from './share-options';
import { FeaturesService } from '../../../service/features.service';
import { ServerFeatures } from '../../../service/server-config/server-features.service';

const file = (id: string): ExplorerItem => ({
    id, parentId: id.replace(/[^/]*$/, ''), name: id.slice(id.lastIndexOf('/') + 1),
    displayPath: id, isFolder: false, extension: 'pdf',
});
const folder = (id: string): ExplorerItem => ({
    id, parentId: id.replace(/[^/]*\/$/, ''), name: id.replace(/\/$/, '').split('/').pop()!,
    displayPath: id, isFolder: true, extension: '',
});

const owner: ConnectionScope = { connectionId: 'c', rootId: 'bucket', canManageAccess: true };
const ctx = (over: Partial<ShareContext> = {}): ShareContext => ({
    storageDescriptor: owner, items: [folder('docs/reports/')], capabilities: { share: 'presigned' },
    people: 'shown', public: 'shown', ...over,
});
const state = (c: ShareContext, method: string) => shareMethods(c).find(s => s.method === method)!;

describe('share options', () => {
    it('offers nothing on a connector that shares nothing, so the menu has no Share entry', () => {
        expect(shareOffered({ capabilities: { share: 'none' }, people: 'shown', public: 'shown' }, true, true)).toBe(false);
        expect(shareMethods(ctx({ capabilities: { share: 'none' } }))).toEqual([]);
    });

    it('shows a coming-soon way disabled, and never offers Share for it alone', () => {
        const states = shareMethods(ctx({ people: 'coming-soon', public: 'hidden' }));
        expect(states.find(s => s.method === 'people')).toEqual({ method: 'people', available: false, reason: 'Coming soon.' });
        expect(states.some(s => s.method === 'public')).toBe(false);
        expect(shareOffered({ capabilities: { share: 'presigned' }, people: 'coming-soon', public: 'hidden' }, false, true)).toBe(false);
    });

    it('offers folders alone no Share entry where only pre-signed links exist', () => {
        const presignedOnly: ShareGate = { capabilities: { share: 'presigned' }, people: 'hidden', public: 'hidden' };
        expect(shareOffered(presignedOnly, false, true)).toBe(false);
        expect(shareOffered(presignedOnly, true, false)).toBe(true);
        expect(shareOffered({ ...presignedOnly, people: 'shown' }, false, true)).toBe(true);
        // Folders alone on a connection the user cannot manage would open on refusals only.
        expect(shareOffered({ ...presignedOnly, people: 'shown' }, false, false)).toBe(false);
    });

    it('drops a way the build does not have, rather than showing it disabled', () => {
        const methods = shareMethods(ctx({ people: 'hidden', public: 'hidden' })).map(s => s.method);
        expect(methods).toEqual(['presigned']);
    });

    it('lets the owner invite to and publish a folder, and says pre-signed links are for files', () => {
        const c = ctx();
        expect(state(c, 'people').available).toBe(true);
        expect(state(c, 'public').available).toBe(true);
        expect(state(c, 'presigned')).toEqual(expect.objectContaining({ available: false }));
        expect(state(c, 'presigned').reason).toContain('work on files');
    });

    it('offers to invite people to a file’s folder instead of the file', () => {
        const c = ctx({ items: [file('docs/reports/q3.pdf')] });
        const people = state(c, 'people');
        expect(people.available).toBe(false);
        expect(people.fix).toEqual(expect.objectContaining({ kind: 'folder', label: 'Invite people to “reports” instead' }));
        expect(people.fix?.kind === 'folder' && people.fix.folder.id).toBe('docs/reports/');
        expect(state(c, 'public').available).toBe(true);
        expect(state(c, 'presigned').available).toBe(true);
    });

    it('offers many files only pre-signed links, and a public link to their folder, saying it shares the rest', () => {
        const c = ctx({ items: [file('docs/reports/a.pdf'), file('docs/reports/b.pdf')] });
        expect(state(c, 'presigned').available).toBe(true);
        const pub = state(c, 'public');
        expect(pub.available).toBe(false);
        expect(pub.reason).toContain('also shares everything else in it');
        expect(pub.fix).toEqual(expect.objectContaining({ kind: 'folder', label: 'Create a public link to “reports” instead' }));
    });

    it('offers no folder fix when the items are spread over folders', () => {
        const c = ctx({ items: [file('a/x.pdf'), file('b/y.pdf')] });
        expect(state(c, 'public').fix).toBeUndefined();
        expect(state(c, 'people').fix).toBeUndefined();
    });

    it('names the owner of a connection shared with you', () => {
        const c = ctx({
            storageDescriptor: { ...owner, canManageAccess: false },
            connection: { connectionName: 'Studio', owned: false, ownerEmail: 'ana@studio.io' },
        });
        expect(state(c, 'people').reason).toBe('Only ana@studio.io, who owns this connection, can invite people.');
        expect(state(c, 'public').reason).toBe('Only ana@studio.io, who owns this connection, can publish links.');
    });

    it('points a connection on this device to Connections, where it can move to the account', () => {
        const c = ctx({
            storageDescriptor: { ...owner, canManageAccess: false },
            connection: { connectionName: 'NAS', type: ConnectionTypeEnum.local },
        });
        expect(state(c, 'people').reason).toContain('saved on this device');
        expect(state(c, 'people').fix).toEqual({ kind: 'connections', label: 'Open Connections' });
    });

    it('names the bucket as the folder of a file at its root', () => {
        expect(folderOf(file('top.pdf'), 'bucket')).toEqual(expect.objectContaining({ id: '', name: 'bucket', isFolder: true }));
    });

    describe('the first option', () => {
        it('is the way the item is already shared', () => {
            const states = shareMethods(ctx());
            expect(firstMethod(states, ctx().items, { people: 0, publicLinks: 2 })).toBe('public');
            expect(firstMethod(states, ctx().items, { people: 3, publicLinks: 2 })).toBe('people');
        });

        it('is Invite people for a folder, Public link for a file and Pre-signed link for many', () => {
            expect(firstMethod(shareMethods(ctx()), ctx().items, { people: 0, publicLinks: 0 })).toBe('people');
            const one = ctx({ items: [file('docs/q.pdf')] });
            expect(firstMethod(shareMethods(one), one.items)).toBe('public');
            const many = ctx({ items: [file('docs/a.pdf'), file('docs/b.pdf')] });
            expect(firstMethod(shareMethods(many), many.items)).toBe('presigned');
        });

        it('skips a way that does not work here', () => {
            const device = ctx({ storageDescriptor: { ...owner, canManageAccess: false }, items: [file('docs/q.pdf')] });
            expect(firstMethod(shareMethods(device), device.items)).toBe('presigned');
        });
    });

    describe('AI apps', () => {
        const ai = (over: Partial<ShareContext> = {}) => ctx({ ai: true, ...over });

        it('needs an account and MCP on the server', () => {
            const features = (login: boolean) => ({ isEnabled: (name: string) => name === 'DISABLE_LOGIN' && !login }) as FeaturesService;
            const server = (mcp: boolean) => ({ shown: (name: string) => name === 'mcp' && mcp }) as unknown as ServerFeatures;
            expect(aiAppsAvailable(features(true), server(true))).toBe(true);
            expect(aiAppsAvailable(features(false), server(true))).toBe(false);
            expect(aiAppsAvailable(features(true), server(false))).toBe(false);
            expect(shareMethods(ctx()).some(s => s.method === 'ai')).toBe(false);
        });

        it('gives an owned folder, bucket or connection to an app', () => {
            expect(aiState(ai())).toEqual({ method: 'ai', available: true });
            expect(aiState(ai({ items: [] }))).toEqual({ method: 'ai', available: true });
            expect(shareMethods(ai()).map(s => s.method)).toEqual(['people', 'public', 'presigned', 'ai']);
        });

        it('gives a folder shared with you to an app, in a dialog of its own', () => {
            const shared = ai({
                storageDescriptor: { ...owner, canManageAccess: false, accountConnection: true },
                connection: { connectionName: 'Studio', owned: false, ownerEmail: 'ana@studio.io' },
            });
            expect(aiState(shared).available).toBe(true);
            expect(aiSolo(shared.storageDescriptor)).toBe(true);
            expect(aiSolo(owner)).toBe(false);
        });

        it('offers a file’s folder instead of the file', () => {
            const state = aiState(ai({ items: [file('docs/reports/q3.pdf')] }));
            expect(state.available).toBe(false);
            expect(state.reason).toBe('AI apps get a whole folder or bucket, not single files. This file is in the folder “reports”, so the app would reach everything else in it too.');
            expect(state.fix).toEqual(expect.objectContaining({ kind: 'ai-folder', label: 'Give AI apps the whole folder “reports”' }));
            expect(state.fix?.kind === 'ai-folder' && state.fix.folder.id).toBe('docs/reports/');
            const many = aiState(ai({ items: [file('docs/reports/a.pdf'), folder('docs/reports/old/')] }));
            expect(many.reason).toContain('All 2 items are in the folder “reports”');
            expect(many.fix?.label).toBe('Give AI apps the whole folder “reports”');
        });

        it('offers nothing for items in different folders, and points to the breadcrumb', () => {
            const state = aiState(ai({ items: [file('a/x.pdf'), file('b/y.pdf')] }));
            expect(state.available).toBe(false);
            expect(state.fix).toBeUndefined();
            expect(state.reason).toContain('Share their common folder from the breadcrumb');
        });

        it('sends a connection on this device to Connections, and leaves it out of the menus', () => {
            const device = ai({
                storageDescriptor: { ...owner, canManageAccess: false },
                connection: { connectionName: 'NAS', type: ConnectionTypeEnum.local },
            });
            const state = aiState(device);
            expect(state.available).toBe(false);
            expect(state.reason).toContain('AI apps reach storage through your account');
            expect(state.fix).toEqual({ kind: 'connections', label: 'Open Connections' });
            expect(aiEntryOffered(true, { share: 'presigned' }, {})).toBe(false);
            expect(aiEntryOffered(true, { share: 'presigned' }, { accountConnection: true })).toBe(true);
            expect(aiEntryOffered(true, { share: 'presigned' }, owner)).toBe(true);
            expect(aiEntryOffered(false, { share: 'presigned' }, owner)).toBe(false);
        });

        it('has no entry on a connector without object storage or inside an archive', () => {
            expect(shareMethods(ai({ capabilities: { share: 'none' } }))).toEqual([]);
            expect(shareMethods(ai({ storageDescriptor: { ...owner, connector: 'webdav' } })).some(s => s.method === 'ai')).toBe(false);
            expect(aiEntryOffered(true, { share: 'none' }, owner)).toBe(false);
            expect(aiEntryOffered(true, { share: 'presigned' }, { ...owner, connector: 'github' })).toBe(false);
        });

        it('opens on AI apps only when asked, or when a key is limited to exactly this place', () => {
            const states = shareMethods(ai());
            expect(firstMethod(states, ai().items, { people: 0, publicLinks: 0, aiApps: 2 })).toBe('people');
            expect(firstMethod(states, ai().items, { people: 0, publicLinks: 0, aiApps: 1, aiExact: true })).toBe('ai');
            expect(firstMethod(states, ai().items, { people: 1, publicLinks: 0, aiExact: true })).toBe('people');
            expect(firstMethod(states, ai().items, { people: 3, publicLinks: 0 }, 'ai')).toBe('ai');
            const file1 = ai({ items: [file('docs/q.pdf')] });
            expect(firstMethod(shareMethods(file1), file1.items, undefined, 'ai')).toBe('ai');
        });
    });
});

describe('share options of an Azure connection', () => {
    it('names the container, and says how a device connection gets to AI apps', () => {
        const atTop = aiState(azure({ type: ConnectionTypeEnum.cloud, owned: true }, [file('a.pdf')]));
        expect(atTop.reason).toContain('a whole folder or container');
        expect(atTop.fix?.label).toContain('the whole container');
        expect(aiState(azure({ type: ConnectionTypeEnum.local })).reason)
            .toContain('Add it to your account as well to use it with AI apps');
    });

    const azure = (over: Partial<NonNullable<ShareContext['connection']>>, items = [file('docs/a.pdf')]): ShareContext => ctx({
        items, ai: true,
        storageDescriptor: { ...owner, connector: 'azure', canManageAccess: over.type === ConnectionTypeEnum.cloud },
        connection: { connectionName: 'Acme', connector: 'azure', ...over },
    });

    it('has every way on the account, whichever secret it holds', () => {
        const c = azure({ type: ConnectionTypeEnum.cloud, owned: true });
        expect(shareMethods(c).map(s => s.method)).toEqual(['people', 'public', 'presigned', 'ai']);
        expect(aiState({ ...c, items: [folder('docs/')] }).available).toBe(true);
        expect(state(c, 'public').available).toBe(true);
        expect(state(c, 'presigned').available).toBe(true);
        expect(state({ ...c, items: [folder('docs/')] }, 'people').available).toBe(true);
    });

    it('signs links on this device with the account key', () => {
        const c = azure({ type: ConnectionTypeEnum.local, auth: 'key' });
        expect(state(c, 'presigned').available).toBe(true);
        expect(state(c, 'people').reason).toBe('This connection is saved on this device. Add it to your account as well to invite people.');
    });

    it('says why a SAS token on this device signs none, and opens a file on that reason', () => {
        const c = azure({ type: ConnectionTypeEnum.local, auth: 'sas' });
        expect(state(c, 'presigned')).toEqual(expect.objectContaining({
            available: false, reason: expect.stringContaining('would have to carry the token'), fix: expect.objectContaining({ kind: 'connections' }),
        }));
        expect(firstMethod(shareMethods(c), c.items)).toBe('presigned');
    });
});
