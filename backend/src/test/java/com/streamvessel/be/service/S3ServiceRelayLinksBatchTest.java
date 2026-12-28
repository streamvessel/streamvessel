package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.service.model.RelayedObject;
import com.streamvessel.be.service.model.RelayedObjectLinks;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.PresignedPut;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.IntStream;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class S3ServiceRelayLinksBatchTest {

    private final StorageGateway source = mock(StorageGateway.class);
    private final StorageGateway destination = mock(StorageGateway.class);
    private final S3Service s3Service = new S3Service();

    @BeforeEach
    void setUp() {
        when(source.getObjectMetadata(eq("a"), anyString())).thenAnswer(read -> metadataFor(read.getArgument(1)));
        when(source.presignGet(eq("a"), anyString(), anyInt(), anyString(), isNull()))
                .thenAnswer(sign -> "https://s3.test/get/" + sign.getArgument(1));
        when(destination.presignPut(eq("b"), anyString(), anyInt(), eq(false), any()))
                .thenAnswer(sign -> new PresignedPut("https://s3.test/put/" + sign.getArgument(1), Map.of()));
    }

    private static ObjectMeta metadataFor(String key) {
        return new ObjectMeta(Map.of("Content-Length", (long) key.length(), "ETag", "\"" + key + "\""), Map.of(), null);
    }

    private static List<RelayedObject> objects(int count) {
        return IntStream.range(0, count)
                .mapToObj(i -> new RelayedObject("x/" + i + ".txt", "y/" + i + ".txt"))
                .toList();
    }

    private static void assertBadRequest(ThrowingCallable call) {
        assertThatThrownBy(call)
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        refused -> assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST));
    }

    private List<RelayedObjectLinks> relayLinks(List<RelayedObject> objects) {
        return s3Service.relayLinks(source, "a", destination, "b", objects);
    }

    @Test
    void answersEachObjectsLinksInTheOrderAsked() {
        List<RelayedObject> objects = objects(30);

        List<RelayedObjectLinks> relays = relayLinks(objects);

        assertThat(relays).extracting(RelayedObjectLinks::object).containsExactlyElementsOf(objects);
        relays.forEach(relay -> {
            assertThat(relay.links().sourceUrl())
                    .isEqualTo("https://s3.test/get/" + relay.object().sourceKey());
            assertThat(relay.links().upload().url())
                    .isEqualTo("https://s3.test/put/" + relay.object().key());
            assertThat(relay.links().sourceMetadata().eTag())
                    .isEqualTo("\"" + relay.object().sourceKey() + "\"");
        });
    }

    /** Each object costs a metadata read on the source, so a hundred in a row would take seconds. */
    @Test
    void readsSeveralSourcesAtOnceButNoMoreThanTheLimit() {
        AtomicInteger reading = new AtomicInteger();
        AtomicInteger mostAtOnce = new AtomicInteger();
        when(source.getObjectMetadata(eq("a"), anyString())).thenAnswer(read -> {
            mostAtOnce.accumulateAndGet(reading.incrementAndGet(), Math::max);
            Thread.sleep(20);
            reading.decrementAndGet();
            return metadataFor(read.getArgument(1));
        });

        relayLinks(objects(40));

        assertThat(mostAtOnce.get()).isGreaterThan(1).isLessThanOrEqualTo(S3Service.RELAYS_IN_FLIGHT);
    }

    @Test
    void oneSourceTheStorageRefusesRefusesTheWholeRequest() {
        StorageException missing = StorageException.service("NoSuchKey", 404, "Not Found", null);
        when(source.getObjectMetadata("a", "x/7.txt")).thenThrow(missing);

        assertThatThrownBy(() -> relayLinks(objects(20))).isSameAs(missing);
    }

    /** An Error on a worker thread is the request's failure too, never a null link and a bare 500. */
    @Test
    void anErrorOnAWorkerIsRethrownAsItIs() {
        StackOverflowError overflow = new StackOverflowError("deep");
        when(source.getObjectMetadata("a", "x/7.txt")).thenThrow(overflow);

        assertThatThrownBy(() -> relayLinks(objects(20))).isSameAs(overflow);
    }

    @Test
    void noObjectsOrMoreThanTheLimitIsABadRequestBeforeAnythingIsRead() {
        for (List<RelayedObject> objects :
                List.of(List.<RelayedObject>of(), objects(S3Service.MAX_OBJECTS_PER_RELAY_LINKS_REQUEST + 1))) {
            assertBadRequest(() -> relayLinks(objects));
        }
        assertBadRequest(() -> relayLinks(null));
        verify(source, never()).getObjectMetadata(anyString(), anyString());
    }

    @Test
    void aBlankKeyOnEitherSideIsABadRequestBeforeAnythingIsRead() {
        for (RelayedObject blank : List.of(new RelayedObject(" ", "y/1.txt"), new RelayedObject("x/1.txt", ""))) {
            List<RelayedObject> objects = List.of(new RelayedObject("x/0.txt", "y/0.txt"), blank);

            assertBadRequest(() -> relayLinks(objects));
        }
        verify(source, never()).getObjectMetadata(anyString(), anyString());
        verify(destination, never()).presignPut(anyString(), anyString(), anyInt(), anyBoolean(), any());
        verify(source, never()).effectivePresignMinutes(anyInt());
        verify(destination, never()).effectivePresignMinutes(anyInt());
    }

    @Test
    void theLinksLastAsLongAsTheShorterOfTheGetAndThePut() {
        when(source.effectivePresignMinutes(anyInt())).thenAnswer(asked -> asked.getArgument(0));
        when(destination.effectivePresignMinutes(anyInt())).thenAnswer(asked -> asked.getArgument(0));
        assertThat(s3Service.relayLinkMinutes(source, destination)).isEqualTo(new S3Service.RelayLinkMinutes(180, 60));
        assertThat(s3Service.relayLinkMinutes(source, destination).shorter()).isEqualTo(60);

        when(source.effectivePresignMinutes(anyInt())).thenReturn(20);
        assertThat(s3Service.relayLinkMinutes(source, destination).shorter()).isEqualTo(20);
    }
}
