package com.streamvessel.be.service.comparison;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.service.comparison.ObjectComparison.NotComparable;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import java.io.ByteArrayInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.http.Abortable;

/** Reading each side under the ceiling, the GET pinned to the HEAD, and how bytes and names decide. */
class ObjectComparisonServiceTest {

    private static final String BUCKET = "cfg";
    private static final int LIMIT = 1024;

    private final StorageGateway gateway = mock(StorageGateway.class);
    private final TextDiffRunner runner = new TextDiffRunner();
    private final ObjectComparisonService service = new ObjectComparisonService(runner);

    @AfterEach
    void stop() {
        runner.stop();
    }

    private static ComparisonSettings settings() {
        return new ComparisonSettings("from", "to", false, 3, 64 * 1024, false);
    }

    private static ObjectMeta meta(Long size, String contentType, String eTag) {
        Map<String, Object> raw = new HashMap<>();
        if (size != null) {
            raw.put("Content-Length", size);
        }
        raw.put("Content-Type", contentType);
        if (eTag != null) {
            raw.put("ETag", eTag);
        }
        return new ObjectMeta(raw, Map.of(), null);
    }

    private static StoredObjectContent body(byte[] bytes, AtomicInteger read) {
        InputStream counting = new FilterInputStream(new ByteArrayInputStream(bytes)) {
            @Override
            public int read() throws IOException {
                int value = super.read();
                if (value >= 0) {
                    read.incrementAndGet();
                }
                return value;
            }

            @Override
            public int read(byte[] buffer, int offset, int length) throws IOException {
                int count = super.read(buffer, offset, length);
                if (count > 0) {
                    read.addAndGet(count);
                }
                return count;
            }
        };
        return new StoredObjectContent(counting, bytes.length);
    }

    private ComparedObject stored(String key, String text, String contentType, String eTag) {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        when(gateway.getObjectMetadata(BUCKET, key)).thenReturn(meta((long) bytes.length, contentType, eTag));
        when(gateway.getObject(BUCKET, key, eTag)).thenReturn(body(bytes, new AtomicInteger()));
        return service.read(gateway, BUCKET, key, null, LIMIT);
    }

    private static StorageException preconditionFailed() {
        return StorageException.service("PreconditionFailed", 412, "At least one precondition failed", null);
    }

    @Test
    void equalEtagsWithDifferentBytesAreNotIdentical() {
        ComparedObject from = stored("a.txt", "one\n", "text/plain", "\"same\"");
        ComparedObject to = stored("b.txt", "two\n", "text/plain", "\"same\"");

        ObjectComparison comparison = service.compare(from, to, settings());

        assertThat(comparison.sameEtag()).isTrue();
        assertThat(comparison.identical()).isFalse();
        assertThat(comparison.diff().linesAdded()).isEqualTo(1);
    }

    @Test
    void equalBytesAreIdenticalWhateverTheEtags() {
        ComparedObject from = stored("a.txt", "one\n", "text/plain", "\"1\"");
        ComparedObject to = stored("b.txt", "one\n", "text/plain", "\"2\"");

        ObjectComparison comparison = service.compare(from, to, settings());

        assertThat(comparison.identical()).isTrue();
        assertThat(comparison.sameEtag()).isFalse();
        assertThat(comparison.diff().hunks()).isZero();
    }

    @Test
    void aFileReplacedBetweenHeadAndGetIsReReadThenRefused() {
        byte[] second = "second\n".getBytes(StandardCharsets.UTF_8);
        when(gateway.getObjectMetadata(BUCKET, "a.txt"))
                .thenReturn(meta(6L, "text/plain", "\"e1\""))
                .thenReturn(meta((long) second.length, "text/plain", "\"e2\""));
        when(gateway.getObject(BUCKET, "a.txt", "\"e1\"")).thenThrow(preconditionFailed());
        when(gateway.getObject(BUCKET, "a.txt", "\"e2\"")).thenReturn(body(second, new AtomicInteger()));

        ComparedObject reread = service.read(gateway, BUCKET, "a.txt", null, LIMIT);

        assertThat(reread.bytes()).isEqualTo(second);
        assertThat(reread.eTag()).isEqualTo("\"e2\"");

        when(gateway.getObjectMetadata(BUCKET, "b.txt")).thenReturn(meta(6L, "text/plain", "\"e3\""));
        when(gateway.getObject(BUCKET, "b.txt", "\"e3\"")).thenThrow(preconditionFailed());

        assertThatThrownBy(() -> service.read(gateway, BUCKET, "b.txt", null, LIMIT))
                .isInstanceOf(ObjectChangingException.class);
        verify(gateway, times(2)).getObject(BUCKET, "b.txt", "\"e3\"");
    }

    @Test
    void aFileWhoseLengthDiffersFromItsHeadIsReadAgain() {
        byte[] longer = "longer than said\n".getBytes(StandardCharsets.UTF_8);
        byte[] settled = "settled\n".getBytes(StandardCharsets.UTF_8);
        when(gateway.getObjectMetadata(BUCKET, "a.txt"))
                .thenReturn(meta(3L, "text/plain", "\"e1\""))
                .thenReturn(meta((long) settled.length, "text/plain", "\"e2\""));
        when(gateway.getObject(BUCKET, "a.txt", "\"e1\"")).thenReturn(body(longer, new AtomicInteger()));
        when(gateway.getObject(BUCKET, "a.txt", "\"e2\"")).thenReturn(body(settled, new AtomicInteger()));

        assertThat(service.read(gateway, BUCKET, "a.txt", null, LIMIT).bytes()).isEqualTo(settled);
    }

    @Test
    void aSideOverTheCeilingOrWithNoContentLengthAnswersTooLargeAfterLimitPlusOneBytes() {
        when(gateway.getObjectMetadata(BUCKET, "big.txt")).thenReturn(meta((long) LIMIT + 1, "text/plain", "\"e\""));

        ComparedObject declaredBig = service.read(gateway, BUCKET, "big.txt", null, LIMIT);

        assertThat(declaredBig.tooLarge()).isTrue();
        verify(gateway, never()).getObject(anyString(), anyString(), anyString());

        AtomicInteger read = new AtomicInteger();
        when(gateway.getObjectMetadata(BUCKET, "unsized.txt")).thenReturn(meta(null, "text/plain", "\"u\""));
        when(gateway.getObject(BUCKET, "unsized.txt", "\"u\"")).thenReturn(body(new byte[LIMIT * 4], read));

        ComparedObject unsized = service.read(gateway, BUCKET, "unsized.txt", null, LIMIT);

        assertThat(unsized.tooLarge()).isTrue();
        assertThat(read.get()).isEqualTo(LIMIT + 1);
        ObjectComparison comparison =
                service.compare(unsized, stored("small.txt", "x\n", "text/plain", "\"s\""), settings());
        assertThat(comparison.whyNotComparable()).isEqualTo(NotComparable.TOO_LARGE);
        assertThat(comparison.identical()).isNull();
    }

    @Test
    void aFileThatGrewPastTheCeilingSinceItsHeadIsReadAgain() {
        byte[] small = "small\n".getBytes(StandardCharsets.UTF_8);
        when(gateway.getObjectMetadata(BUCKET, "a.txt"))
                .thenReturn(meta((long) small.length, "text/plain", "\"old\""))
                .thenReturn(meta((long) LIMIT + 10, "text/plain", "\"new\""));
        when(gateway.getObject(BUCKET, "a.txt", "\"old\"")).thenReturn(body(new byte[LIMIT + 10], new AtomicInteger()));

        ComparedObject read = service.read(gateway, BUCKET, "a.txt", null, LIMIT);

        assertThat(read.tooLarge()).isTrue();
        assertThat(read.size()).isEqualTo(LIMIT + 10L);
        assertThat(read.eTag()).isEqualTo("\"new\"");
    }

    @Test
    void aFullReadIsAbortedNotDrained() throws IOException {
        AtomicInteger aborted = new AtomicInteger();
        AtomicInteger closed = new AtomicInteger();
        InputStream body = new AbortableStream(new byte[LIMIT * 4], aborted, closed);
        when(gateway.getObjectMetadata(BUCKET, "unsized.txt")).thenReturn(meta(null, "text/plain", "\"u\""));
        when(gateway.getObject(BUCKET, "unsized.txt", "\"u\"")).thenReturn(new StoredObjectContent(body, -1));

        assertThat(service.read(gateway, BUCKET, "unsized.txt", null, LIMIT).tooLarge())
                .isTrue();

        assertThat(aborted.get()).isEqualTo(1);
        assertThat(closed.get()).isZero();
    }

    private static final class AbortableStream extends ByteArrayInputStream implements Abortable {
        private final AtomicInteger aborted;
        private final AtomicInteger closed;

        AbortableStream(byte[] bytes, AtomicInteger aborted, AtomicInteger closed) {
            super(bytes);
            this.aborted = aborted;
            this.closed = closed;
        }

        @Override
        public void abort() {
            aborted.incrementAndGet();
        }

        @Override
        public void close() {
            closed.incrementAndGet();
        }
    }

    @Test
    void aFileOfExactlyTheCeilingIsReadWhole() {
        AtomicInteger read = new AtomicInteger();
        byte[] exact = "a".repeat(LIMIT).getBytes(StandardCharsets.UTF_8);
        when(gateway.getObjectMetadata(BUCKET, "exact.txt")).thenReturn(meta(null, "text/plain", null));
        when(gateway.getObject(BUCKET, "exact.txt", null)).thenReturn(body(exact, read));

        assertThat(service.read(gateway, BUCKET, "exact.txt", null, LIMIT).bytes())
                .hasSize(LIMIT);
    }

    @Test
    void anOctetStreamEnvIsComparedAsText() {
        ComparedObject from = stored("app/.env", "PORT=80\n", "application/octet-stream", "\"1\"");
        ComparedObject to = stored("app/prod.env", "PORT=8080\n", "application/octet-stream", "\"2\"");

        ObjectComparison comparison = service.compare(from, to, settings());

        assertThat(comparison.whyNotComparable()).isNull();
        assertThat(comparison.diff().diff()).contains("-PORT=80\n+PORT=8080\n");
    }

    @Test
    void aDeclaredImageIsNotTextEvenWhenItsBytesWouldPass() {
        ComparedObject from = stored("logo.png", "abc", "image/png", "\"1\"");
        ComparedObject to = stored("logo2.png", "abd", "image/png", "\"2\"");

        ObjectComparison comparison = service.compare(from, to, settings());

        assertThat(comparison.whyNotComparable()).isEqualTo(NotComparable.NOT_TEXT);
        assertThat(comparison.identical()).isFalse();
    }

    @Test
    void binaryBytesAndUtf16AreNotText() {
        assertThat(DecodedText.of(new byte[] {'a', 0, 'b'})).isNull();
        assertThat(DecodedText.of(new byte[] {(byte) 0xFF, (byte) 0xFE, 'a', 0}))
                .isNull();
        assertThat(DecodedText.of(new byte[] {(byte) 0xC3, (byte) 0x28, (byte) 0xFF, 'a'}))
                .isNull();
        assertThat(DecodedText.of("héllo".getBytes(StandardCharsets.UTF_8)).text())
                .isEqualTo("héllo");
    }

    @Test
    void aVersionIsReadByItsIdWithNoPin() {
        byte[] old = "old\n".getBytes(StandardCharsets.UTF_8);
        when(gateway.getObjectVersionMetadata(BUCKET, "a.txt", "v1"))
                .thenReturn(meta((long) old.length, "text/plain", "\"o\""));
        when(gateway.getObjectVersion(BUCKET, "a.txt", "v1")).thenReturn(body(old, new AtomicInteger()));

        ComparedObject version = service.read(gateway, BUCKET, "a.txt", "v1", LIMIT);

        assertThat(version.bytes()).isEqualTo(old);
        verify(gateway, never()).getObjectMetadata(BUCKET, "a.txt");
        verify(gateway, never()).getObject(anyString(), anyString(), anyString());
    }
}
