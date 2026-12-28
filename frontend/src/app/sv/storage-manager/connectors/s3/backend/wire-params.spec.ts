import { ConnectionScope } from '../../../common/connection-scope';
import { scopeParams } from './wire-params';

describe('scopeParams', () => {

    it('sends rootId under the name the API uses for it', () => {
        expect(scopeParams({ connectionId: 'c1', rootId: 'b1' })).toEqual({ connectionId: 'c1', bucket: 'b1' });
    });

    it('sends rootPrefix when scoped', () => {
        expect(scopeParams({ connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/' }))
            .toEqual({ connectionId: 'c1', bucket: 'b1', rootPrefix: 'team/' });
    });

    it('omits an empty rootPrefix rather than sending a blank value', () => {
        expect(scopeParams({ connectionId: 'c1', rootId: 'b1', rootPrefix: '' }))
            .toEqual({ connectionId: 'c1', bucket: 'b1' });
    });

    // The scope carries the caller's access level for UI gating. It is not a request parameter,
    // and a backend that later names one `permission` must not collide with it.
    it('keeps client-only fields off the wire', () => {
        const sd: ConnectionScope = { connectionId: 'c1', rootId: 'b1', permission: 'READ', canManageAccess: true };
        expect(scopeParams(sd)).toEqual({ connectionId: 'c1', bucket: 'b1' });
    });
});
