import { firstValueFrom, of } from 'rxjs';
import { Connector } from '../connectors/connector';
import { ConnectorRegistry } from '../connectors/connector-registry.service';
import { fakeConnector } from '../connectors/testing/fake-connector';
import { fakeRegistry } from '../connectors/testing/fake-registry';
import { BucketVersioningFacts } from './dto/object-version';
import { BucketVersioningStore, KNOWN_KEPT_MS } from './bucket-versioning-store.service';

describe('BucketVersioningStore', () => {
    afterEach(() => vi.useRealTimers());

    const scope = { connectionId: 'c', rootId: 'b' };
    const facts: BucketVersioningFacts = { status: 'ON', canChange: true, deletedFiles: true };

    function storeOver(connector: Partial<Connector>): BucketVersioningStore {
        return new BucketVersioningStore(fakeRegistry(connector as Connector));
    }

    it('reads the status from the facts, so a bucket is asked once for both', async () => {
        const connector = { readVersioning: vi.fn(() => of('SUSPENDED' as const)), readVersioningFacts: vi.fn(() => of(facts)) };
        const store = storeOver(connector);

        expect(await firstValueFrom(store.status(scope))).toBe('ON');
        expect(await firstValueFrom(store.facts(scope))).toBe(facts);
        expect(connector.readVersioningFacts).toHaveBeenCalledTimes(1);
        expect(connector.readVersioning).not.toHaveBeenCalled();
    });

    it('asks for the status alone where the facts could not be read', async () => {
        const connector = { readVersioning: vi.fn(() => of('SUSPENDED' as const)), readVersioningFacts: vi.fn(() => of(null as unknown as BucketVersioningFacts)) };

        expect(await firstValueFrom(storeOver(connector).status(scope))).toBe('SUSPENDED');
    });

    it('lets an open view see the facts again once the bucket is forgotten', () => {
        let answer: BucketVersioningFacts = { status: 'NEVER_ON', canChange: true, deletedFiles: true };
        const connector = { readVersioningFacts: vi.fn(() => of(answer)) };
        const store = storeOver(connector);
        const seen: (string | undefined)[] = [];
        const watching = store.watchFacts(scope).subscribe(value => seen.push(value?.status));

        answer = facts;
        store.forget({ connectionId: 'c', rootId: 'b' });
        store.forget({ connectionId: 'c', rootId: 'other' });

        expect(seen).toEqual(['NEVER_ON', 'ON']);
        watching.unsubscribe();
    });

    function storeOverFacts(...answers: BucketVersioningFacts['status'][]) {
        const connector = { readVersioningFacts: vi.fn(() => of<BucketVersioningFacts>({ ...facts, status: answers.shift()! })) };
        return { store: storeOver(connector), connector };
    }

    it('reads the facts afresh on refresh, so the dialog never gets the kept answer back', async () => {
        const { store, connector } = storeOverFacts('ON', 'SUSPENDED');
        expect(await firstValueFrom(store.status(scope))).toBe('ON');

        expect(await firstValueFrom(store.refresh(scope))).toBe('SUSPENDED');
        expect((await firstValueFrom(store.facts(scope)))?.status).toBe('SUSPENDED');
        expect(store.peek(scope)).toBe('SUSPENDED');
        expect(connector.readVersioningFacts).toHaveBeenCalledTimes(2);
    });

    it('asks for the facts again once they are old, whether the status or the facts are asked', () => {
        vi.useFakeTimers();
        const { store, connector } = storeOverFacts('ON', 'SUSPENDED', 'NEVER_ON');
        expect(store.peekFacts(scope)?.status).toBe('ON');
        expect(store.peek(scope)).toBe('ON');
        expect(connector.readVersioningFacts).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(KNOWN_KEPT_MS + 1);
        expect(store.peek(scope)).toBe('SUSPENDED');

        vi.advanceTimersByTime(KNOWN_KEPT_MS + 1);
        expect(store.peekFacts(scope)?.status).toBe('NEVER_ON');
        expect(connector.readVersioningFacts).toHaveBeenCalledTimes(3);
    });

    function storeSaying(...answers: string[]) {
        const connector = fakeConnector();
        connector.readVersioning!.mockImplementation(() => of(answers.shift() as never));
        return { store: new BucketVersioningStore(fakeRegistry(connector) as unknown as ConnectorRegistry), connector };
    }

    it('asks once while its answer is kept', () => {
        const { store, connector } = storeSaying('ON', 'SUSPENDED');

        store.peek(scope);
        store.peek(scope);

        expect(store.peek(scope)).toBe('ON');
        expect(connector.readVersioning).toHaveBeenCalledTimes(1);
    });

    it('asks again once a known answer is old, so a change made in the console reaches the menu', () => {
        vi.useFakeTimers();
        const { store } = storeSaying('NEVER_ON', 'ON');
        expect(store.peek(scope)).toBe('NEVER_ON');

        vi.advanceTimersByTime(KNOWN_KEPT_MS + 1);

        expect(store.peek(scope)).toBe('ON');
    });

    it('reads afresh on refresh, and peek then says the new answer', () => {
        const { store, connector } = storeSaying('ON', 'SUSPENDED');
        expect(store.peek(scope)).toBe('ON');

        let fresh: string | undefined;
        store.refresh(scope).subscribe(status => fresh = status);

        expect(fresh).toBe('SUSPENDED');
        expect(store.peek(scope)).toBe('SUSPENDED');
        expect(connector.readVersioning).toHaveBeenCalledTimes(2);
    });
});
