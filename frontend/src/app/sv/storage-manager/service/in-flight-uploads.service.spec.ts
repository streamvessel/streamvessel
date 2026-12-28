import { InFlightUploadsService } from './in-flight-uploads.service';

describe('InFlightUploadsService', () => {
    const ref = { connectionId: 'c1', rootId: 'b1' };
    const other = { connectionId: 'c2', rootId: 'b1' };
    let registry: InFlightUploadsService;

    beforeEach(() => { registry = new InFlightUploadsService(); });

    it('knows an upload between add and remove, per connection and bucket', () => {
        registry.add(ref, 'u1');

        expect(registry.has(ref, 'u1')).toBe(true);
        expect(registry.has(other, 'u1')).toBe(false);

        registry.remove(ref, 'u1');

        expect(registry.has(ref, 'u1')).toBe(false);
    });

    it('announces adds and removes, and not a remove of something it never held', () => {
        let changes = 0;
        registry.changes$.subscribe(() => changes++);

        registry.add(ref, 'u1');
        registry.remove(ref, 'u1');
        registry.remove(ref, 'u1');

        expect(changes).toBe(2);
    });
});
