import { TestBed } from '@angular/core/testing';
import { BucketRegionCacheService } from './bucket-region-cache.service';
import { KeyValueStorage } from '../../../../../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../../../../../service/runtime/testing/fake-key-value-storage';

describe('BucketRegionCacheService', () => {
    let service: BucketRegionCacheService;
    let storage: FakeKeyValueStorage;

    beforeEach(() => {
        storage = new FakeKeyValueStorage();
        TestBed.configureTestingModule({
            providers: [
                BucketRegionCacheService,
                { provide: KeyValueStorage, useValue: storage },
            ],
        });
        service = TestBed.inject(BucketRegionCacheService);
    });

    it('returns undefined for a bucket it has never seen', async () => {
        await expect(service.get('conn-1', 'unknown')).resolves.toEqual(undefined);
    });

    it('keys hints by connection and bucket', async () => {
        await service.set('conn-1', 'eu-bucket', 'eu-central-1');
        await service.set('conn-1', 'us-bucket', 'us-east-1');
        await service.set('conn-2', 'eu-bucket', 'ap-south-1');
        await expect(service.get('conn-1', 'eu-bucket')).resolves.toEqual('eu-central-1');
        await expect(service.get('conn-1', 'us-bucket')).resolves.toEqual('us-east-1');
        await expect(service.get('conn-2', 'eu-bucket')).resolves.toEqual('ap-south-1');
    });

    it('survives a reload — a cold service reads what a previous one persisted', async () => {
        await service.set('conn-1', 'eu-bucket', 'eu-central-1');
        const cold = new BucketRegionCacheService(storage);
        await expect(cold.get('conn-1', 'eu-bucket')).resolves.toEqual('eu-central-1');
    });

    it('memoises a miss so a connection-region bucket stops hitting storage', async () => {
        await service.get('conn-1', 'no-entry');
        const read = vi.spyOn(storage, 'get');
        await service.get('conn-1', 'no-entry');
        expect(read).not.toHaveBeenCalled();
    });

    // A memoised miss must not shadow a region the learner records afterwards.
    it('returns a region learned after a miss', async () => {
        await expect(service.get('conn-1', 'eu-bucket')).resolves.toEqual(undefined);
        await service.set('conn-1', 'eu-bucket', 'eu-central-1');
        await expect(service.get('conn-1', 'eu-bucket')).resolves.toEqual('eu-central-1');
    });

    it('does not re-persist a region it already holds', async () => {
        await service.set('conn-1', 'eu-bucket', 'eu-central-1');
        const write = vi.spyOn(storage, 'set');
        await service.set('conn-1', 'eu-bucket', 'eu-central-1');
        expect(write).not.toHaveBeenCalled();
    });

    it('ignores blank inputs rather than writing a junk key', async () => {
        await service.set('', 'eu-bucket', 'eu-central-1');
        await service.set('conn-1', '', 'eu-central-1');
        await service.set('conn-1', 'eu-bucket', '');
        expect(storage.store.size).toBe(0);
    });

    it('clears only the deleted connection, from memo and storage alike', async () => {
        await service.set('conn-1', 'a', 'eu-central-1');
        await service.set('conn-1', 'b', 'us-west-2');
        await service.set('conn-2', 'a', 'ap-south-1');

        await service.clearConnection('conn-1');

        await expect(service.get('conn-1', 'a')).resolves.toEqual(undefined);
        await expect(service.get('conn-1', 'b')).resolves.toEqual(undefined);
        await expect(service.get('conn-2', 'a')).resolves.toEqual('ap-south-1');
    });

    it('a read landing mid-clear does not resurrect the hint into the memo', async () => {
        await service.set('conn-1', 'eu-bucket', 'eu-central-1');

        // Park clearConnection on its first await so the racing read happens mid-clear.
        let release: () => void;
        const gate = new Promise<void>(r => release = r);
        const realGetAll = storage.getAllWithPrefix.bind(storage);
        vi.spyOn(storage, 'getAllWithPrefix').mockImplementation(async (prefix: string) => {
            await gate;
            return realGetAll(prefix);
        });

        const clearing = service.clearConnection('conn-1');
        await service.get('conn-1', 'eu-bucket');
        release();
        await clearing;

        await expect(service.get('conn-1', 'eu-bucket')).resolves.toEqual(undefined);
    });

    it('degrades to a miss when storage reads throw', async () => {
        vi.spyOn(storage, 'get').mockRejectedValue(new Error('storage unavailable'));
        await expect(service.get('conn-1', 'eu-bucket')).resolves.toEqual(undefined);
    });

    it('keeps the learned region in memory when persisting throws', async () => {
        vi.spyOn(storage, 'set').mockRejectedValue(new Error('quota exceeded'));
        await service.set('conn-1', 'eu-bucket', 'eu-central-1');
        await expect(service.get('conn-1', 'eu-bucket')).resolves.toEqual('eu-central-1');
    });

    it('serves an assumed region for the session without storing it, and still stores it when set', async () => {
        service.assume('c1', 'b', 'eu-cz-1');
        await expect(service.get('c1', 'b')).resolves.toEqual('eu-cz-1');
        await expect(storage.getAllWithPrefix('s3_region_')).resolves.toEqual({});

        await service.set('c1', 'b', 'eu-cz-1');
        await expect(storage.getAllWithPrefix('s3_region_')).resolves.toEqual({ 's3_region_c1:b': 'eu-cz-1' });
    });
});
