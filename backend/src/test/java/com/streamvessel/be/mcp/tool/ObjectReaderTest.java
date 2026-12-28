package com.streamvessel.be.mcp.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.streamvessel.be.mcp.McpTestProperties;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.dto.McpObjectContent;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.slf4j.LoggerFactory;

class ObjectReaderTest {

    private static final int MAX_BYTES = 1024;

    private final StorageGateway gateway = mock(StorageGateway.class);
    private final S3Service s3Service = mock(S3Service.class);
    private final ObjectReader reader = new ObjectReader(s3Service, McpTestProperties.readMaxBytes(MAX_BYTES));

    private Logger readerLogger;
    private ListAppender<ILoggingEvent> logs;

    @BeforeEach
    void reportTheRequestedLifetime() {
        // A mock answers 0 for the interface default, which would read as a link that never lives.
        lenient().when(gateway.effectivePresignMinutes(anyInt())).thenAnswer(i -> i.getArgument(0));
    }

    @BeforeEach
    void captureLogs() {
        readerLogger = (Logger) LoggerFactory.getLogger(ObjectReader.class);
        logs = new ListAppender<>();
        logs.start();
        readerLogger.addAppender(logs);
    }

    @AfterEach
    void detachLogs() {
        readerLogger.detachAppender(logs);
    }

    @Test
    void binaryContentReturnsALinkAndNoBody() {
        head("image/png", 100);
        when(s3Service.getPresignedLinkByKey(any(), any(), any(), anyInt())).thenReturn("https://signed");

        McpObjectContent result = reader.read(gateway, "b", "photo.png", ReadOptions.none());

        assertThat(result.content()).isNull();
        assertThat(result.downloadUrl()).isEqualTo("https://signed");
        assertThat(result.reason()).contains("binary");
        verify(gateway, never()).getObject(any(), any());
    }

    @Test
    void oversizedTextReturnsALinkAndTellsTheModelHowToSampleIt() {
        head("text/plain", MAX_BYTES + 1);
        when(s3Service.getPresignedLinkByKey(any(), any(), any(), anyInt())).thenReturn("https://signed");

        McpObjectContent result = reader.read(gateway, "b", "big.log", ReadOptions.none());

        assertThat(result.content()).isNull();
        assertThat(result.reason()).contains("head").contains("tail");
        assertThat(result.size()).isEqualTo(MAX_BYTES + 1);
    }

    /** A link handed back without an expiry invites the model to present it as a durable URL. */
    @Test
    void aFallbackLinkStatesHowLongItLasts() {
        head("image/png", 100);
        when(s3Service.getPresignedLinkByKey(any(), any(), any(), anyInt())).thenReturn("https://signed");

        McpObjectContent result = reader.read(gateway, "b", "photo.png", ReadOptions.none());

        assertThat(result.reason()).contains("expires in 15 minutes");
    }

    @Test
    void smallTextIsReturnedInline() {
        head("text/plain", 11);
        when(gateway.getObject("b", "a.txt")).thenReturn(stored("hello world"));

        McpObjectContent result = reader.read(gateway, "b", "a.txt", ReadOptions.none());

        assertThat(result.content()).isEqualTo("hello world");
        assertThat(result.truncated()).isFalse();
        assertThat(result.downloadUrl()).isNull();
    }

    @Test
    void everyDeclaredTextTypeIsReturnedInlineNotAsALink() {
        for (String contentType : List.of(
                "application/json", "application/xml", "application/yaml", "application/x-yaml", "application/csv")) {
            head(contentType, 5);
            when(gateway.getObject("b", "a.dat")).thenReturn(stored("hello"));

            McpObjectContent result = reader.read(gateway, "b", "a.dat", ReadOptions.none());

            assertThat(result.content()).as(contentType).isEqualTo("hello");
            assertThat(result.downloadUrl()).as(contentType).isNull();
        }
    }

    /** The {@code +json} suffix rule, e.g. a JSON:API or HAL media type — not itself in TEXT_TYPES. */
    @Test
    void aPlusJsonSuffixContentTypeIsReturnedInline() {
        head("application/vnd.api+json", 13);
        when(gateway.getObject("b", "a.dat")).thenReturn(stored("{\"a\":\"json\"}"));

        McpObjectContent result = reader.read(gateway, "b", "a.dat", ReadOptions.none());

        assertThat(result.content()).isEqualTo("{\"a\":\"json\"}");
        assertThat(result.downloadUrl()).isNull();
    }

    /** The {@code +xml} suffix rule, e.g. an Atom feed — not itself in TEXT_TYPES. */
    @Test
    void aPlusXmlSuffixContentTypeIsReturnedInline() {
        head("application/atom+xml", 13);
        when(gateway.getObject("b", "a.dat")).thenReturn(stored("<feed></feed>"));

        McpObjectContent result = reader.read(gateway, "b", "a.dat", ReadOptions.none());

        assertThat(result.content()).isEqualTo("<feed></feed>");
        assertThat(result.downloadUrl()).isNull();
    }

    @Test
    void contentTypeMatchingIsCaseInsensitive() {
        head("TEXT/PLAIN", 5);
        when(gateway.getObject("b", "a.txt")).thenReturn(stored("hello"));
        McpObjectContent textResult = reader.read(gateway, "b", "a.txt", ReadOptions.none());
        assertThat(textResult.content()).isEqualTo("hello");
        assertThat(textResult.downloadUrl()).isNull();

        head("Application/JSON", 7);
        when(gateway.getObject("b", "a.json")).thenReturn(stored("{\"a\":1}"));
        McpObjectContent jsonResult = reader.read(gateway, "b", "a.json", ReadOptions.none());
        assertThat(jsonResult.content()).isEqualTo("{\"a\":1}");
        assertThat(jsonResult.downloadUrl()).isNull();
    }

    /** Negative control: {@code TEXT_TYPES} must not be read as "all of {@code application/*}". */
    @Test
    void anApplicationTypeOutsideTheDeclaredSetStillLinksOut() {
        head("application/pdf", 100);
        when(s3Service.getPresignedLinkByKey(any(), any(), any(), anyInt())).thenReturn("https://signed");

        McpObjectContent result = reader.read(gateway, "b", "a.pdf", ReadOptions.none());

        assertThat(result.content()).isNull();
        assertThat(result.downloadUrl()).isEqualTo("https://signed");
    }

    /**
     * {@code String.length()} counts UTF-16 units and {@code size} counts bytes, so comparing them
     * reports every fully-read non-ASCII object as truncated.
     */
    @Test
    void aFullyReadNonAsciiObjectIsNotReportedAsTruncated() {
        String body = "héllo wörld";
        long size = body.getBytes(StandardCharsets.UTF_8).length;
        assertThat(size).isGreaterThan(body.length());
        head("text/plain", size);
        when(gateway.getObject("b", "a.txt")).thenReturn(stored(body));

        McpObjectContent result = reader.read(gateway, "b", "a.txt", ReadOptions.none());

        assertThat(result.content()).isEqualTo(body);
        assertThat(result.truncated()).isFalse();
    }

    /** {@code head -n 2} keeps the newline that terminates line 2, exactly as the file has it. */
    @Test
    void headReturnsOnlyTheRequestedLeadingLines() {
        head("text/plain", 11);
        when(gateway.getObject("b", "a.txt")).thenReturn(stored("l1\nl2\nl3\nl4"));

        McpObjectContent result = reader.read(gateway, "b", "a.txt", ReadOptions.head(2));

        assertThat(result.content()).isEqualTo("l1\nl2\n");
        assertThat(result.truncated()).isTrue();
    }

    @Test
    void aHeadThatCoversTheWholeObjectIsNotReportedAsTruncated() {
        head("text/plain", 5);
        when(gateway.getObject("b", "a.txt")).thenReturn(stored("l1\nl2"));

        McpObjectContent result = reader.read(gateway, "b", "a.txt", ReadOptions.head(5));

        assertThat(result.content()).isEqualTo("l1\nl2");
        assertThat(result.truncated()).isFalse();
    }

    /** A trailing newline terminates the last line; counting it as a line makes head=3 on a
     *  3-line file report truncated. */
    @Test
    void headOnANewlineTerminatedFileDoesNotSeeAPhantomFinalLine() {
        head("text/plain", 9);
        when(gateway.getObject("b", "a.log")).thenReturn(stored("l1\nl2\nl3\n"));

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.head(3));

        assertThat(result.content()).isEqualTo("l1\nl2\nl3\n");
        assertThat(result.truncated()).isFalse();
    }

    /** Every line asked for was returned, so only the byte count knows the object goes on. */
    @Test
    void aHeadStoppedByTheCapOnALineBoundaryIsStillReportedAsTruncated() {
        String body = repeatedLines("line%03d\n", 200);
        head("text/plain", body.length());
        when(gateway.getObject("b", "a.log")).thenReturn(stored(body));

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.head(1000));

        assertThat(result.content()).hasSize(MAX_BYTES).endsWith("line127\n");
        assertThat(result.truncated()).isTrue();
    }

    /**
     * A byte-boundary fragment is never presented as a line, at either end of the sample. Unix
     * {@code head} has no byte cap, so this divergence only fires on a capped read.
     */
    @Test
    void aHeadCutOffByTheCapDropsItsPartialLastLine() {
        String body = repeatedLines("line-%03d\n", 200);
        head("text/plain", body.length());
        when(gateway.getObject("b", "a.log")).thenReturn(stored(body));

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.head(1000));

        assertThat(result.content()).endsWith("line-112\n");
        assertThat(result.content().lines())
                .allSatisfy(line ->
                        assertThat(line).as("a cap fragment served as a line").hasSize(8));
        assertThat(result.truncated()).isTrue();
    }

    /** The cap counts bytes, so it splits multi-byte characters — and a split one decodes to U+FFFD. */
    @Test
    void aHeadCutOffMidCharacterDoesNotHandBackAReplacementCharacter() {
        String body = repeatedLines("héllo\n", 400);
        head("text/plain", body.getBytes(StandardCharsets.UTF_8).length);
        when(gateway.getObject("b", "a.log")).thenReturn(stored(body));

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.head(1000));

        assertThat(result.content()).doesNotContain("�").endsWith("héllo\n");
        assertThat(result.truncated()).isTrue();
    }

    /** Unlike a tail window, a head sample starts where the object does, so its fragment is a true
     *  prefix — and dropping it would leave nothing. */
    @Test
    void aHeadWhoseFirstLineOutrunsTheCapKeepsTheFragmentAndSaysWhatItIs() {
        head("text/plain", MAX_BYTES * 2L);
        when(gateway.getObject("b", "one-line.json")).thenReturn(stored("x".repeat(MAX_BYTES * 2)));

        McpObjectContent result = reader.read(gateway, "b", "one-line.json", ReadOptions.head(1));

        assertThat(result.content()).hasSize(MAX_BYTES);
        assertThat(result.truncated()).isTrue();
        assertThat(result.reason()).contains("first line");
    }

    @Test
    void tailReadsASuffixRangeRatherThanTheWholeObject() {
        head("text/plain", 5000);
        when(gateway.getObjectRange(eq("b"), eq("a.log"), anyLong(), anyLong())).thenReturn(stored("l3\nl4\nl5"));

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.tail(2));

        assertThat(result.content()).isEqualTo("l4\nl5");
        verify(gateway).getObjectRange(eq("b"), eq("a.log"), anyLong(), anyLong());
        verify(gateway, never()).getObject(any(), any());
    }

    /** Treating the trailing newline as an extra line spends one of the N slots on it, returning
     *  N-1 real lines plus a blank one. */
    @Test
    void tailOnANewlineTerminatedFileReturnsTheLastNLinesInFull() {
        head("text/plain", 9);
        when(gateway.getObjectRange(eq("b"), eq("a.log"), anyLong(), anyLong())).thenReturn(stored("l1\nl2\nl3\n"));

        assertThat(reader.read(gateway, "b", "a.log", ReadOptions.tail(2)).content())
                .isEqualTo("l2\nl3\n");
    }

    /** Nothing was cut off by a byte boundary, so here {@code truncated} rests on the line offset
     *  alone — lines above the sample were still left out. */
    @Test
    void aTailThatSkipsEarlierLinesIsTruncatedEvenWhenItsWindowHeldTheWholeObject() {
        head("text/plain", 9);
        when(gateway.getObjectRange(eq("b"), eq("a.log"), anyLong(), anyLong())).thenReturn(stored("l1\nl2\nl3\n"));

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.tail(2));

        assertThat(result.content()).isEqualTo("l2\nl3\n");
        assertThat(result.truncated()).isTrue();
    }

    @Test
    void aTailThatCoversTheWholeObjectIsNotReportedAsTruncated() {
        head("text/plain", 9);
        when(gateway.getObjectRange(eq("b"), eq("a.log"), anyLong(), anyLong())).thenReturn(stored("l1\nl2\nl3\n"));

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.tail(3));

        assertThat(result.content()).isEqualTo("l1\nl2\nl3\n");
        assertThat(result.truncated()).isFalse();
    }

    /**
     * A suffix window opens at a byte offset, so its first line is almost always a fragment.
     * Only reachable when the window holds no more lines than were asked for — hence a large
     * {@code tail} against a small window.
     */
    @Test
    void tailNeverPresentsThePartialFirstLineOfItsWindowAsALine() {
        head("text/plain", 5000);
        when(gateway.getObjectRange(eq("b"), eq("a.log"), anyLong(), anyLong()))
                .thenReturn(stored("ne-fragment\nl4\nl5\n"));

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.tail(3));

        assertThat(result.content()).isEqualTo("l4\nl5\n");
        assertThat(result.truncated()).isTrue();
    }

    /**
     * A window with no line break is one long fragment, and {@code content: ""} would claim the
     * tail is empty. Reachable with {@code tail=1} on a final line past 4KB.
     */
    @Test
    void aTailWindowWithoutALineBreakFailsLoudlyRatherThanCallingTheTailEmpty() {
        head("text/plain", 5000);
        when(gateway.getObjectRange(eq("b"), eq("a.log"), anyLong(), anyLong()))
                .thenReturn(stored("no-line-break-anywhere-in-this-window"));

        assertThatThrownBy(() -> reader.read(gateway, "b", "a.log", ReadOptions.tail(2)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("head")
                .hasMessageContaining("create_download_link");
    }

    /** The same dead end wearing a line break — checking for a break rather than for a surviving
     *  line lets this one through as an empty tail. */
    @Test
    void aTailWindowHoldingOnlyTheEndOfAnOverLongLineFailsTheSameWay() {
        head("text/plain", 5000);
        when(gateway.getObjectRange(eq("b"), eq("a.log"), anyLong(), anyLong()))
                .thenReturn(stored("tail-end-of-one-very-long-line\n"));

        assertThatThrownBy(() -> reader.read(gateway, "b", "a.log", ReadOptions.tail(2)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("head");
    }

    /** A partial window does not always open mid-line; assuming it does discards the whole answer
     *  when the window holds exactly the line asked for. */
    @Test
    void aTailWindowHoldingExactlyOneCompleteLineReturnsIt() {
        String lastLine = "b".repeat(MAX_BYTES - 1) + "\n";
        object("a".repeat(MAX_BYTES - 1) + "\n" + lastLine);

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.tail(1));

        assertThat(result.content()).isEqualTo(lastLine);
        assertThat(result.truncated()).isTrue();
        // The byte before the window is what tells the two cases apart; nothing else can.
        verify(gateway).getObjectRange("b", "a.log", MAX_BYTES - 1L, MAX_BYTES * 2L - 1);
    }

    /** The same, with more than one line in play: the loss is one real line off the top. */
    @Test
    void aTailWindowOpeningOnALineBoundaryKeepsItsFirstLine() {
        object(repeatedLines("L%014d\n", 128));

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.tail(64));

        assertThat(result.content().lines()).hasSize(64);
        assertThat(result.content()).startsWith("L%014d\n".formatted(64)).endsWith("L%014d\n".formatted(127));
        assertThat(result.truncated()).isTrue();
    }

    /**
     * The counterpart the probe must not break. Ranges are answered out of a real object, so the
     * byte before the window is the real one rather than whatever a fixed stub starts with.
     */
    @Test
    void aTailWindowOpeningMidLineStillDropsTheFragment() {
        object(repeatedLines("L%08d\n", 205));

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.tail(200));

        assertThat(result.content().lines()).hasSize(102);
        assertThat(result.content()).startsWith("L%08d\n".formatted(103)).endsWith("L%08d\n".formatted(204));
        assertThat(result.truncated()).isTrue();
    }

    /**
     * The shipped 256KB cap, not this class's 1KB one: below the cap a wider window is still
     * available, and with the smaller cap the window can never be the narrower of the two.
     */
    @Test
    void aTailWindowNarrowerThanTheCapSaysThatMoreLinesWidenIt() {
        ObjectReader shippedCap = new ObjectReader(s3Service, McpTestProperties.defaults());
        head("text/plain", 1_000_000);
        when(gateway.getObjectRange(eq("b"), eq("a.log"), anyLong(), anyLong()))
                .thenReturn(stored("no-line-break-anywhere-in-this-window"));

        assertThatThrownBy(() -> shippedCap.read(gateway, "b", "a.log", ReadOptions.tail(1)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("widens");
    }

    @Test
    void headAndTailTogetherAreRejected() {
        assertThatThrownBy(() -> reader.read(gateway, "b", "a.txt", new ReadOptions(2, 2, null, null, null)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("head");
    }

    /** A negative line count would otherwise reach {@code substring} / a negative byte range. */
    @Test
    void aNonPositiveLineCountIsRejectedBeforeAnyStorageCall() {
        assertThatThrownBy(() -> reader.read(gateway, "b", "a.txt", ReadOptions.head(0)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("head");
        assertThatThrownBy(() -> reader.read(gateway, "b", "a.txt", ReadOptions.tail(-1)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("tail");

        verify(gateway, never()).getObject(any(), any());
        verify(gateway, never()).getObjectRange(any(), any(), anyLong(), anyLong());
    }

    /**
     * The gateway translates only request initiation, so a drain failure arrives raw — and Spring
     * AI renders a tool error from the ROOT cause, so a cause would replace the curated message.
     */
    @Test
    void aMidStreamFailureBecomesACauseFreeToolError() {
        head("text/plain", 100);
        when(gateway.getObject("b", "a.txt")).thenReturn(new StoredObjectContent(failing(), 100));

        assertThatThrownBy(() -> reader.read(gateway, "b", "a.txt", ReadOptions.none()))
                .isInstanceOf(McpToolException.class)
                .hasMessageNotContaining("socket closed by peer")
                .hasNoCause();
    }

    /** The detail withheld from the model is the operator's only account of the failure. */
    @Test
    void aMidStreamFailureIsLoggedForTheOperator() {
        head("text/plain", 100);
        when(gateway.getObject("b", "a.txt")).thenReturn(new StoredObjectContent(failing(), 100));

        assertThatThrownBy(() -> reader.read(gateway, "b", "a.txt", ReadOptions.none()))
                .isInstanceOf(McpToolException.class);

        assertThat(logs.list).anySatisfy(event -> {
            assertThat(event.getLevel()).isEqualTo(Level.WARN);
            assertThat(event.getFormattedMessage()).contains("bucket=b", "key=a.txt");
            assertThat(event.getThrowableProxy().getMessage()).isEqualTo("socket closed by peer");
        });
    }

    /** A body abandoned mid-read holds its connection until the pool evicts it. */
    @Test
    void aMidStreamFailureStillReleasesTheBody() {
        head("text/plain", 100);
        RecordingStream body = failing();
        when(gateway.getObject("b", "a.txt")).thenReturn(new StoredObjectContent(body, 100));

        assertThatThrownBy(() -> reader.read(gateway, "b", "a.txt", ReadOptions.none()))
                .isInstanceOf(McpToolException.class);

        assertThat(body.released).isTrue();
    }

    /** The answer was already in hand; a pooling hiccup must not turn it into a failed call. */
    @Test
    void aReadWhoseReleaseFailsStillReturnsTheContentItAlreadyHas() {
        head("text/plain", 5);
        when(gateway.getObject("b", "a.txt"))
                .thenReturn(new StoredObjectContent(
                        new ByteArrayInputStream("hello".getBytes(StandardCharsets.UTF_8)) {
                            @Override
                            public void close() throws IOException {
                                throw new IOException("connection reset while releasing");
                            }
                        },
                        5));

        McpObjectContent result = reader.read(gateway, "b", "a.txt", ReadOptions.none());

        assertThat(result.content()).isEqualTo("hello");
        assertThat(logs.list)
                .anySatisfy(event -> assertThat(event.getFormattedMessage()).contains("release"));
    }

    /**
     * Without a {@code Content-Length} the too-large shortcut cannot fire, so filling the cap is
     * what reports truncation. {@code size} stays null rather than 0, which would claim an empty
     * object alongside a body.
     */
    @Test
    void anObjectWithoutAContentLengthIsStreamedUnderTheCapAndReportedTruncated() {
        headWithoutLength("text/plain");
        when(gateway.getObject("b", "a.txt")).thenReturn(stored("x".repeat(MAX_BYTES * 2)));

        McpObjectContent result = reader.read(gateway, "b", "a.txt", ReadOptions.none());

        assertThat(result.content()).hasSize(MAX_BYTES);
        assertThat(result.truncated()).isTrue();
        assertThat(result.size()).isNull();
        assertThat(result.reason())
                .as("the cap cut this line, and nothing else would say so")
                .contains("first line");
    }

    /** The counterpart above, decided the other way: no size means no computable suffix range, and
     *  an empty content would claim the tail is empty. */
    @Test
    void tailWithoutAContentLengthFailsLoudlyAndNamesTheAlternative() {
        headWithoutLength("text/plain");

        assertThatThrownBy(() -> reader.read(gateway, "b", "a.log", ReadOptions.tail(5)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("head");

        verify(gateway, never()).getObjectRange(any(), any(), anyLong(), anyLong());
        verify(gateway, never()).getObject(any(), any());
    }

    @Test
    void tailOfAnEmptyObjectIsEmptyAndComplete() {
        head("text/plain", 0);

        McpObjectContent result = reader.read(gateway, "b", "empty.log", ReadOptions.tail(5));

        assertThat(result.content()).isEmpty();
        assertThat(result.truncated()).isFalse();
        assertThat(result.size()).isZero();
        verify(gateway, never()).getObjectRange(any(), any(), anyLong(), anyLong());
    }

    // --- offset / length -------------------------------------------------------------------

    /** The gap head and tail leave between them: neither can open the middle of a file. */
    @Test
    void anOffsetReadsAByteWindowFromTheMiddleOfTheObject() {
        object("0123456789abcdef");

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.range(4L, 6));

        assertThat(result.content()).isEqualTo("456789");
        assertThat(result.truncated()).isTrue();
        assertThat(result.reason()).contains("Bytes 4 to 9 of 16").contains("U+FFFD");
    }

    @Test
    void aWindowThatReachesTheEndOfTheObjectIsNotCalledTruncated() {
        object("0123456789");

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.range(6L, 10));

        assertThat(result.content()).isEqualTo("6789");
        assertThat(result.truncated()).isFalse();
    }

    /** A window covering the whole object has no edge to cut a character on, so it must not carry
     *  the caveat that says it might. */
    @Test
    void aWindowOverTheWholeObjectCarriesNoSplitCharacterCaveat() {
        object("0123456789");

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.range(0L, 10));

        assertThat(result.reason()).isEqualTo("Bytes 0 to 9 of 10.");
    }

    @Test
    void aWindowWiderThanTheCallsByteCeilingIsClampedToIt() {
        object("0123456789abcdef");

        McpObjectContent result = reader.read(gateway, "b", "a.log", new ReadOptions(null, null, 0L, 16, 4));

        assertThat(result.content()).isEqualTo("0123");
        assertThat(result.truncated()).isTrue();
    }

    /**
     * A bare length defaults the offset to 0, so a caller that bounds every answer with length hits
     * this on every empty file - and gets "" from all three other read paths.
     */
    @Test
    void aByteWindowOverAnEmptyObjectAnswersEmptyRatherThanRefusing() {
        object("");

        McpObjectContent result = reader.read(gateway, "b", "a.log", ReadOptions.range(null, 2048));

        assertThat(result.content()).isEmpty();
        assertThat(result.truncated()).isFalse();
        verify(gateway, never()).getObjectRange(any(), any(), anyLong(), anyLong());
    }

    /**
     * With no Content-Length nothing bounds the offset, and offset + window wraps negative - which
     * makes a Range header the server may ignore, answering with the START of the object under a
     * label naming the far end of it.
     */
    @Test
    void aHugeOffsetOnABackendReportingNoLengthDoesNotWrapTheRange() {
        headWithoutLength("text/plain");
        when(gateway.getObjectRange(eq("b"), eq("a.log"), anyLong(), anyLong())).thenReturn(stored("bytes"));

        reader.read(gateway, "b", "a.log", ReadOptions.range(Long.MAX_VALUE - 10, null));

        ArgumentCaptor<Long> last = ArgumentCaptor.forClass(Long.class);
        verify(gateway).getObjectRange(eq("b"), eq("a.log"), eq(Long.MAX_VALUE - 10), last.capture());
        assertThat(last.getValue()).isGreaterThanOrEqualTo(Long.MAX_VALUE - 10);
    }

    /** "" would read as an empty tail of the object rather than as a mistake. */
    @Test
    void anOffsetPastTheEndIsRefusedRatherThanAnsweredEmpty() {
        object("0123456789");

        assertThatThrownBy(() -> reader.read(gateway, "b", "a.log", ReadOptions.range(10L, null)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("past the end");
    }

    /** One samples whole lines, the other reads raw bytes; combining them has no meaning, and
     *  guessing which one was meant would answer a question nobody asked. */
    @Test
    void mixingAByteWindowWithLineSamplingIsRefused() {
        assertThatThrownBy(() -> reader.read(gateway, "b", "a.log", new ReadOptions(1, null, 0L, null, null)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("not both");
        assertThatThrownBy(() -> reader.read(gateway, "b", "a.log", new ReadOptions(null, 1, null, 4, null)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("not both");

        verify(gateway, never()).getObjectRange(any(), any(), anyLong(), anyLong());
    }

    @Test
    void aNegativeOffsetOrAnEmptyLengthIsRefused() {
        assertThatThrownBy(() -> reader.read(gateway, "b", "a.txt", ReadOptions.range(-1L, null)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("offset must be 0 or more");
        assertThatThrownBy(() -> reader.read(gateway, "b", "a.txt", ReadOptions.range(0L, 0)))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("length must be at least 1");
    }

    // --- maxBytes --------------------------------------------------------------------------

    /** The point of the argument: an object the deployment is happy to inline can still be more
     *  than this particular caller can afford to put in its context. */
    @Test
    void aPerCallCeilingLowersWhatIsInlinedBeforeALinkIsHandedBack() {
        head("text/plain", 500);
        when(s3Service.getPresignedLinkByKey(any(), any(), any(), anyInt())).thenReturn("https://signed");

        McpObjectContent result = reader.read(gateway, "b", "a.txt", new ReadOptions(null, null, null, null, 100));

        assertThat(result.content()).isNull();
        assertThat(result.downloadUrl()).isEqualTo("https://signed");
        assertThat(result.reason()).contains("limit 100");
    }

    /** It may only lower. A tool argument must not be able to ask for a bigger answer than the
     *  deployment allows. */
    @Test
    void aPerCallCeilingCannotRaiseTheConfiguredOne() {
        head("text/plain", MAX_BYTES + 1);
        when(s3Service.getPresignedLinkByKey(any(), any(), any(), anyInt())).thenReturn("https://signed");

        McpObjectContent result =
                reader.read(gateway, "b", "a.txt", new ReadOptions(null, null, null, null, 10 * MAX_BYTES));

        assertThat(result.downloadUrl()).isEqualTo("https://signed");
        assertThat(result.reason()).contains("limit " + MAX_BYTES);
    }

    // --- readWhole -------------------------------------------------------------------------

    /** A resource read has no link to hand back, so the ceiling is a refusal. Half a file returned
     *  as if it were the file is the worse answer. */
    @Test
    void readWholeRefusesAnObjectPastTheCeilingRatherThanTruncatingIt() {
        when(gateway.getObject("b", "big.log")).thenReturn(stored("x".repeat(MAX_BYTES + 1)));

        assertThatThrownBy(() -> reader.readWhole(gateway, "b", "big.log"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("larger than the %d bytes".formatted(MAX_BYTES))
                .hasMessageContaining("read_object")
                .hasMessageContaining("create_download_link");
    }

    /** Exactly at the ceiling is not past it — the +1 probe must not turn a whole file into a
     *  refusal. */
    @Test
    void readWholeReturnsAnObjectExactlyAtTheCeiling() {
        when(gateway.getObject("b", "exact.log")).thenReturn(stored("x".repeat(MAX_BYTES)));

        assertThat(reader.readWhole(gateway, "b", "exact.log")).hasSize(MAX_BYTES);
    }

    @Test
    void readWholeReturnsAnEmptyObjectAsNoBytes() {
        when(gateway.getObject("b", "empty.log")).thenReturn(stored(""));

        assertThat(reader.readWhole(gateway, "b", "empty.log")).isEmpty();
    }

    private void head(String contentType, long size) {
        when(s3Service.getObjectMetadata(any(), any(), any()))
                .thenReturn(
                        new ObjectMeta(Map.of("Content-Type", contentType, "Content-Length", size), Map.of(), null));
    }

    /**
     * Answers range requests by slicing a real object. The fixed-window stubs the other tail tests
     * use cannot express the byte in front of the window, which is what decides its alignment.
     */
    private void object(String body) {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        head("text/plain", bytes.length);
        when(gateway.getObjectRange(eq("b"), eq("a.log"), anyLong(), anyLong())).thenAnswer(call -> {
            byte[] slice = Arrays.copyOfRange(
                    bytes, Math.toIntExact(call.getArgument(2)), Math.toIntExact(call.getArgument(3)) + 1);
            return new StoredObjectContent(new ByteArrayInputStream(slice), slice.length);
        });
    }

    private void headWithoutLength(String contentType) {
        when(s3Service.getObjectMetadata(any(), any(), any()))
                .thenReturn(new ObjectMeta(Map.of("Content-Type", contentType), Map.of(), null));
    }

    /** {@code count} copies of {@code format}, numbered when it carries a specifier. */
    private static String repeatedLines(String format, int count) {
        StringBuilder body = new StringBuilder();
        for (int line = 0; line < count; line++) {
            body.append(format.formatted(line));
        }
        return body.toString();
    }

    private static StoredObjectContent stored(String body) {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        return new StoredObjectContent(new ByteArrayInputStream(bytes), bytes.length);
    }

    private static RecordingStream failing() {
        return new RecordingStream();
    }

    /** Fails on read and records whether the reader let go of the body afterwards. */
    private static final class RecordingStream extends InputStream {

        private final AtomicBoolean released = new AtomicBoolean();

        @Override
        public int read() throws IOException {
            throw new IOException("socket closed by peer");
        }

        @Override
        public void close() {
            released.set(true);
        }
    }
}
