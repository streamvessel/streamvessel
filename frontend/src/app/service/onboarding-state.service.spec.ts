import { TestBed } from '@angular/core/testing';
import { EMPTY, Observable } from 'rxjs';
import { KeyValueChange, KeyValueStorage } from './runtime/key-value-storage';
import { FakeKeyValueStorage } from './runtime/testing/fake-key-value-storage';
import { OnboardingStateService } from './onboarding-state.service';

// Every accessor rejects — exercises the service's catch-and-default paths.
class RejectingKeyValueStorage extends KeyValueStorage {
    get<T>(_key: string): Promise<T | undefined> { return Promise.reject(new Error('storage down')); }
    set(_key: string, _value: unknown): Promise<void> { return Promise.reject(new Error('storage down')); }
    remove(_key: string): Promise<void> { return Promise.reject(new Error('storage down')); }
    getAllWithPrefix(_prefix: string): Promise<Record<string, unknown>> { return Promise.reject(new Error('storage down')); }
    onChangedWithPrefix(_prefix: string): Observable<KeyValueChange> { return EMPTY; }
}

describe('OnboardingStateService', () => {
    let service: OnboardingStateService;
    let fake: FakeKeyValueStorage;

    beforeEach(() => {
        fake = new FakeKeyValueStorage();
        TestBed.configureTestingModule({
            providers: [
                OnboardingStateService,
                { provide: KeyValueStorage, useValue: fake }
            ]
        });
        service = TestBed.inject(OnboardingStateService);
    });

    it('isWelcomeSeen returns false when flag is unset', async () => {
        expect(await service.isWelcomeSeen()).toBe(false);
    });

    it('isWelcomeSeen returns true after markWelcomeSeen', async () => {
        await service.markWelcomeSeen();
        expect(await service.isWelcomeSeen()).toBe(true);
    });

    it('reads the welcome flag from storage only until it is seen', async () => {
        await fake.set('onboarding_welcome_shown', true);
        const get = vi.spyOn(fake, 'get');
        expect(await service.isWelcomeSeen()).toBe(true);
        expect(await service.isWelcomeSeen()).toBe(true);
        expect(get).toHaveBeenCalledTimes(1);
    });

    it('writes the welcome flag once, however often it is marked', async () => {
        const set = vi.spyOn(fake, 'set');
        await service.markWelcomeSeen();
        await service.markWelcomeSeen();
        expect(set).toHaveBeenCalledTimes(1);
    });

    it('isFirstBucketListed returns false when flag is unset', async () => {
        expect(await service.isFirstBucketListed()).toBe(false);
    });

    it('isFirstBucketListed returns true after markFirstBucketListed', async () => {
        await service.markFirstBucketListed();
        expect(await service.isFirstBucketListed()).toBe(true);
    });

    it('claimFirstConnection answers true once, then false', async () => {
        expect(await service.claimFirstConnection()).toBe(true);
        expect(await service.claimFirstConnection()).toBe(false);
    });

    it('claimFirstConnection answers true to one of several creates at once', async () => {
        const answers = await Promise.all([service.claimFirstConnection(), service.claimFirstConnection()]);
        expect(answers).toEqual([true, false]);
    });

    it('claimFirstConnection is false, and spent, once a bucket was listed', async () => {
        await service.markFirstBucketListed();
        expect(await service.claimFirstConnection()).toBe(false);
        expect(await service.claimFirstConnection()).toBe(false);
        expect(await fake.get('first_connection_created_at')).toEqual(expect.any(Number));
    });

    it('getRatePromptState returns "idle" when unset', async () => {
        expect(await service.getPromptState('rate_prompt')).toBe('idle');
    });

    it('setRatePromptState persists the value and getRatePromptState reads it back', async () => {
        await service.setPromptState('rate_prompt', 'snoozed');
        expect(await service.getPromptState('rate_prompt')).toBe('snoozed');
    });

    it('getRatePromptNextCheckAt returns null when unset', async () => {
        expect(await service.getPromptNextCheckAt('rate_prompt')).toBeNull();
    });

    it('setRatePromptNextCheckAt persists the timestamp', async () => {
        await service.setPromptNextCheckAt('rate_prompt', 1700000000000);
        expect(await service.getPromptNextCheckAt('rate_prompt')).toBe(1700000000000);
    });

    it('getRatePromptLastShownAt returns null when unset', async () => {
        expect(await service.getPromptLastShownAt('rate_prompt')).toBeNull();
    });

    it('setRatePromptLastShownAt persists the timestamp', async () => {
        await service.setPromptLastShownAt('rate_prompt', 1700000000000);
        expect(await service.getPromptLastShownAt('rate_prompt')).toBe(1700000000000);
    });

    it('getRatePromptShownCount returns 0 when unset', async () => {
        expect(await service.getPromptShownCount('rate_prompt')).toBe(0);
    });

    it('setRatePromptShownCount persists the count', async () => {
        await service.setPromptShownCount('rate_prompt', 2);
        expect(await service.getPromptShownCount('rate_prompt')).toBe(2);
    });

    it('getRatePromptShownCount defaults to 0 for a non-numeric stored value', async () => {
        await fake.set('rate_prompt_shown_count', 'three');
        expect(await service.getPromptShownCount('rate_prompt')).toBe(0);
    });

    it('getRatePromptBackoffStep returns 0 when unset', async () => {
        expect(await service.getPromptBackoffStep('rate_prompt')).toBe(0);
    });

    it('setRatePromptBackoffStep persists the step', async () => {
        await service.setPromptBackoffStep('rate_prompt', 2);
        expect(await service.getPromptBackoffStep('rate_prompt')).toBe(2);
    });

    it('isConnectionsCtaDismissed is false until it is marked', async () => {
        expect(await service.isConnectionsCtaDismissed()).toBe(false);
        await service.markConnectionsCtaDismissed();
        expect(await service.isConnectionsCtaDismissed()).toBe(true);
    });

    it('getInstallAt returns null when unset', async () => {
        expect(await service.getInstallAt()).toBeNull();
    });

    it('knows the install time once read or seeded, and reads storage for it once', async () => {
        await fake.set('extension_install_at', 1700000000000);
        expect(service.knownInstallAt()).toBeNull();
        const get = vi.spyOn(fake, 'get');
        expect(await service.getInstallAt()).toBe(1700000000000);
        expect(await service.getInstallAt()).toBe(1700000000000);
        expect(service.knownInstallAt()).toBe(1700000000000);
        expect(get).toHaveBeenCalledTimes(1);
    });

    it('knows the install time it seeds', async () => {
        await service.setInstallAt(1700000000000);
        expect(service.knownInstallAt()).toBe(1700000000000);
    });

    it('setInstallAt persists the timestamp', async () => {
        await service.setInstallAt(1700000000000);
        expect(await fake.get('extension_install_at')).toBe(1700000000000);
    });

    it('all accessors resolve to defaults when the storage backend rejects', async () => {
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            providers: [
                OnboardingStateService,
                { provide: KeyValueStorage, useValue: new RejectingKeyValueStorage() }
            ]
        });
        const failingService = TestBed.inject(OnboardingStateService);

        expect(await failingService.isWelcomeSeen()).toBe(false);
        await failingService.markWelcomeSeen();
        expect(await failingService.isFirstBucketListed()).toBe(false);
        await failingService.markFirstBucketListed();

        expect(await failingService.getPromptState('rate_prompt')).toBe('idle');
        await failingService.setPromptState('rate_prompt', 'snoozed');
        expect(await failingService.getPromptNextCheckAt('rate_prompt')).toBeNull();
        await failingService.setPromptNextCheckAt('rate_prompt', 123);
        expect(await failingService.getPromptLastShownAt('rate_prompt')).toBeNull();
        await failingService.setPromptLastShownAt('rate_prompt', 123);
        expect(await failingService.getPromptShownCount('rate_prompt')).toBe(0);
        await failingService.setPromptShownCount('rate_prompt', 1);
        expect(await failingService.getPromptBackoffStep('rate_prompt')).toBe(0);
        await failingService.setPromptBackoffStep('rate_prompt', 1);
        expect(await failingService.getInstallAt()).toBeNull();
        await failingService.setInstallAt(123);
        expect(await failingService.isConnectionsCtaDismissed()).toBe(false);
        await failingService.markConnectionsCtaDismissed();
    });
});
