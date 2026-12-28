import { objectRate, timeLeft, transferSpeedLabel } from './transfer-speed';

describe('transferSpeedLabel', () => {
    it('reads bytes a second, with the time left once there is one', () => {
        expect(transferSpeedLabel({ bytesPerSecond: 2_000_000, objectsPerSecond: null, secondsLeft: 99 }))
            .toBe('2 MB/s · about 2 min left');
        expect(transferSpeedLabel({ bytesPerSecond: 2_000_000, objectsPerSecond: null, secondsLeft: null }))
            .toBe('2 MB/s');
    });

    it('reads objects where nothing reports bytes, and nothing with no rate', () => {
        expect(transferSpeedLabel({ bytesPerSecond: null, objectsPerSecond: 0.5, secondsLeft: 2 }))
            .toBe('30 objects/min · about 5 s left');
        expect(transferSpeedLabel({ bytesPerSecond: null, objectsPerSecond: null, secondsLeft: null })).toBeNull();
    });

    it('words the time left at a grain it can claim', () => {
        expect(timeLeft(0.2)).toBe('about 5 s left');
        expect(timeLeft(42)).toBe('about 45 s left');
        expect(timeLeft(57)).toBe('about 1 min left');
        expect(timeLeft(61)).toBe('about 2 min left');
        expect(timeLeft(3600)).toBe('about 1 h left');
        expect(timeLeft(3900)).toBe('about 1 h 5 min left');
    });

    it('words an object rate without a stray decimal', () => {
        expect(objectRate(2.34)).toBe('2.3 objects/s');
        expect(objectRate(9.97)).toBe('10 objects/s');
        expect(objectRate(12.6)).toBe('13 objects/s');
    });
});
