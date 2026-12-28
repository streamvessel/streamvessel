package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.http.Abortable;

/**
 * {@link StoredObjectContent#abort()} is the seam that keeps the SDK's abort-vs-close distinction
 * out of the callers: whatever the stream turns out to be, aborting must release it. {@code
 * onRelease} is what {@link com.streamvessel.be.service.storage.V2StorageGateway}
 * hangs a streamed read's lease off, so it must run exactly once regardless of which path releases
 * the content.
 */
class StoredObjectContentTest {

    @Test
    void close_runsOnReleaseExactlyOnce() throws Exception {
        AtomicInteger released = new AtomicInteger();
        StoredObjectContent content = new StoredObjectContent(new PlainStream(), 4, released::incrementAndGet);

        content.close();

        assertThat(released.get()).isEqualTo(1);
    }

    @Test
    void abort_runsOnReleaseExactlyOnceForAnAbortableStream() throws Exception {
        AtomicInteger released = new AtomicInteger();
        StoredObjectContent content = new StoredObjectContent(new AbortableStream(), 4, released::incrementAndGet);

        content.abort();

        assertThat(released.get()).isEqualTo(1);
    }

    @Test
    void abort_runsOnReleaseExactlyOnceWhenItFallsBackToClose() throws Exception {
        AtomicInteger released = new AtomicInteger();
        StoredObjectContent content = new StoredObjectContent(new PlainStream(), 4, released::incrementAndGet);

        content.abort();

        assertThat(released.get()).isEqualTo(1);
    }

    @Test
    void abortingAnSdkStreamAbortsItRatherThanDrainingIt() throws Exception {
        AbortableStream stream = new AbortableStream();

        new StoredObjectContent(stream, 4).abort();

        assertThat(stream.aborted).isTrue();
        assertThat(stream.closed).isFalse();
    }

    /** A stream with nothing to abort still has to be released, or the caller leaks it. */
    @Test
    void abortingAPlainStreamFallsBackToClosingIt() throws Exception {
        PlainStream stream = new PlainStream();

        new StoredObjectContent(stream, 4).abort();

        assertThat(stream.closed).isTrue();
    }

    private static class PlainStream extends ByteArrayInputStream {
        boolean closed;

        PlainStream() {
            super(new byte[] {1, 2, 3, 4});
        }

        @Override
        public void close() {
            closed = true;
        }
    }

    private static final class AbortableStream extends PlainStream implements Abortable {
        boolean aborted;

        @Override
        public void abort() {
            aborted = true;
        }
    }
}
