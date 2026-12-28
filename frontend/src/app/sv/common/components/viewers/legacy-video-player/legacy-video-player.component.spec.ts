import { legacyVideoFailure, legacyVideoReadRefused } from './legacy-video-player.component';

describe('legacyVideoFailure', () => {
    const SIGNED = 'https://bucket.s3.amazonaws.com/a.avi?X-Amz-Signature=abc123';

    it('never repeats avbridge\'s message, which can carry the signed link', () => {
        const messages = [
            `Failed to fetch source ${SIGNED}: Failed to fetch`,
            `libav HTTP reader: ${SIGNED} returned 206 but no parseable Content-Range header (got: "")`,
            `Range request ${SIGNED} returned 403`,
            'fallback decoder: could not initialize any libav decoders (video: mjpeg, audio: pcm_u8). '
                + 'rebuild with scripts/build-libav.sh',
        ];
        messages.forEach(m => {
            const shown = legacyVideoFailure(m, undefined);
            expect(shown, m).not.toContain('X-Amz-Signature');
            expect(shown, m).not.toContain('build-libav');
        });
    });

    it('asks for Apply CORS when the bucket hides Content-Range', () => {
        expect(legacyVideoFailure(`${SIGNED} returned 206 but no parseable Content-Range header`, undefined))
            .toContain('Apply CORS');
    });

    it('names the codecs it cannot decode', () => {
        expect(legacyVideoFailure('', { videoCodec: 'cinepak', audioCodec: 'pcm_u8' }))
            .toBe("This video is in a format the player can't decode (cinepak, pcm_u8). Download it to watch.");
        expect(legacyVideoFailure('could not initialize any libav decoders (video: mjpeg, audio: pcm_u8). Rebuild', undefined))
            .toContain("can't decode (mjpeg, pcm_u8)");
        expect(legacyVideoFailure('could not initialize any libav decoders (video: cinepak). Rebuild', undefined))
            .toContain("can't decode (cinepak)");
    });

    it('falls back to a plain sentence for anything else', () => {
        expect(legacyVideoFailure('something new', { videoCodec: 'mjpeg' }))
            .toBe("The video couldn't be read. Download it to watch, or try again.");
    });
});

describe('legacyVideoReadRefused', () => {
    it('hands the browser\'s refusal of the link to the window, and keeps a decoder failure', () => {
        expect(legacyVideoReadRefused('Failed to fetch source https://x: Failed to fetch')).toBe(true);
        expect(legacyVideoReadRefused('https://x returned 206 but no parseable Content-Range header')).toBe(true);
        expect(legacyVideoReadRefused('could not initialize any libav decoders (video: cinepak)')).toBe(false);
        expect(legacyVideoReadRefused('Range request https://x returned 403')).toBe(false);
    });
});
