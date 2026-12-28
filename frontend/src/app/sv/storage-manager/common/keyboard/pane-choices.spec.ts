import { PaneDestination } from './action-target';
import { paneChoices } from './pane-choices';
import { commandShortcut } from './shortcuts';

const SCOPE = { connectionId: 'c', rootId: 'b' } as any;
const OTHER_CONNECTION = { connectionId: 'other', rootId: 'b' } as any;

function at(prefix: string, overrides: Partial<PaneDestination> = {}): PaneDestination {
    return { storageDescriptor: SCOPE, prefix, level: undefined, readOnlyReason: '', label: `Work S3 · b/${prefix}`, ...overrides };
}

describe('paneChoices', () => {

    it('lists the other panes that can take a transfer, in pane order', () => {
        const result = paneChoices('copyToPane', SCOPE, 'p2', [
            { id: 'p1', destination: at('one/') },
            { id: 'p2', destination: at('two/') },
            { id: 'p3', destination: null },
            { id: 'p4', destination: at('four/') },
        ]);

        expect(result.choices.map(c => c.paneId)).toEqual(['p1', 'p4']);
        expect(result.choices[0].destination).toEqual(at('one/'));
    });

    it('preselects the nearest pane to the right', () => {
        const panes = ['p1', 'p2', 'p3', 'p4'].map(id => ({ id, destination: at(`${id}/`) }));

        expect(paneChoices('copyToPane', SCOPE, 'p2', panes).preselected).toBe('p3');
        expect(paneChoices('copyToPane', SCOPE, 'p1', panes).preselected).toBe('p2');
    });

    it('preselects the nearest pane to the left for the rightmost pane', () => {
        const panes = ['p1', 'p2', 'p3'].map(id => ({ id, destination: at(`${id}/`) }));

        expect(paneChoices('copyToPane', SCOPE, 'p3', panes).preselected).toBe('p2');
    });

    it('skips a pane without a bucket when preselecting', () => {
        const result = paneChoices('copyToPane', SCOPE, 'p2', [
            { id: 'p1', destination: at('one/') },
            { id: 'p2', destination: at('two/') },
            { id: 'p3', destination: null },
        ]);

        expect(result.preselected).toBe('p1');
    });

    it('lists a folder the user cannot write to, with the reason Paste gives', () => {
        const result = paneChoices('copyToPane', SCOPE, 'p1', [
            { id: 'p1', destination: at('one/') },
            { id: 'p2', destination: at('two/', { level: 'READ' }) },
        ]);

        expect(result.choices[0].refusal).toBe('You have read only access to this folder');
    });

    it('refuses a move into another connection, and allows a copy there', () => {
        const panes = [
            { id: 'p1', destination: at('one/') },
            { id: 'p2', destination: at('two/', { storageDescriptor: OTHER_CONNECTION }) },
        ];

        expect(paneChoices('moveToPane', SCOPE, 'p1', panes).choices[0].refusal)
            .toBe(commandShortcut('moveToPane').refusals.otherConnection);
        expect(paneChoices('copyToPane', SCOPE, 'p1', panes).choices[0].refusal).toBeNull();
    });

    it('prefers a pane that can take the items over a nearer one that cannot', () => {
        const result = paneChoices('copyToPane', SCOPE, 'p1', [
            { id: 'p1', destination: at('one/') },
            { id: 'p2', destination: at('two/', { level: 'READ' }) },
            { id: 'p3', destination: at('three/') },
        ]);

        expect(result.preselected).toBe('p3');
    });

    it('preselects a pane on the left that can take the items over a nearer refused one on the right', () => {
        const result = paneChoices('copyToPane', SCOPE, 'p2', [
            { id: 'p1', destination: at('one/') },
            { id: 'p2', destination: at('two/') },
            { id: 'p3', destination: at('three/', { level: 'READ' }) },
        ]);

        expect(result.preselected).toBe('p1');
    });

    it('preselects the nearest pane when every pane refuses', () => {
        const result = paneChoices('copyToPane', SCOPE, 'p1', [
            { id: 'p1', destination: at('one/') },
            { id: 'p2', destination: at('two/', { level: 'READ' }) },
            { id: 'p3', destination: at('three/', { level: 'READ' }) },
        ]);

        expect(result.preselected).toBe('p2');
    });

    // A Zoom pane's rows are FULL, an archive's READ; neither takes a write, and no grant changes that.
    it('refuses a pane that never takes a write with its own reason, before the level', () => {
        const zoom = 'This Zoom connection is read-only. Make changes in Zoom itself.';
        const archive = "Files inside an archive can't be changed. Download the archive to edit it.";
        const result = paneChoices('copyToPane', SCOPE, 'p1', [
            { id: 'p1', destination: at('one/') },
            { id: 'p2', destination: at('two/', { level: 'FULL', readOnlyReason: zoom }) },
            { id: 'p3', destination: at('a.zip!/', { level: 'READ', readOnlyReason: archive }) },
            { id: 'p4', destination: at('four/') },
        ]);

        expect(result.choices.map(c => c.refusal)).toEqual([zoom, archive, null]);
        expect(result.preselected).toBe('p4');
    });

    it('has no choices when no other pane has a bucket', () => {
        const result = paneChoices('copyToPane', SCOPE, 'p1', [
            { id: 'p1', destination: at('one/') },
            { id: 'p2', destination: null },
        ]);

        expect(result.choices).toEqual([]);
    });
});
