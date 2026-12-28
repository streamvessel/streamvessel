package com.streamvessel.be.webhook;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.webhook.dto.WebhookErrorCode;
import java.time.Instant;
import java.util.Date;
import java.util.List;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** The pattern's own matching is {@code FileNamePatternTest}'s; here, what the automation adds to it. */
class AutomationFilesTest {

    private static final String BUCKET = "media";

    private final StorageGateway gateway = mock(StorageGateway.class);

    private static S3ObjectBrief object(String key, int minute) {
        return new S3ObjectBrief(
                BUCKET, key, 1L, Date.from(Instant.parse("2026-11-08T12:00:00Z").plusSeconds(60L * minute)));
    }

    private void listing(String delimiter, List<S3ObjectBrief> objects) {
        when(gateway.listPage(
                        eq(BUCKET), eq("inbox/"), delimiter == null ? isNull() : eq(delimiter), anyInt(), isNull()))
                .thenReturn(new ObjectPage(objects, List.of(), null));
    }

    @ParameterizedTest
    @CsvSource({
        "inbox/a.pdf, true",
        "inbox/deep/a.pdf, true",
        "inbox/, false",
        "inbox/deep/, false",
        "other/a.pdf, false",
        "inboxa.pdf, false"
    })
    void withSubfoldersEveryFileUnderTheFolderIsWatched(String key, boolean matches) {
        assertThat(new AutomationFiles("inbox/", true, null).matches(key)).isEqualTo(matches);
    }

    @ParameterizedTest
    @CsvSource({"inbox/a.pdf, true", "inbox/deep/a.pdf, false"})
    void withoutSubfoldersOnlyTheFolderItselfIsWatched(String key, boolean matches) {
        assertThat(new AutomationFiles("inbox/", false, null).matches(key)).isEqualTo(matches);
    }

    @ParameterizedTest
    @CsvSource({"inbox/deep/invoice.pdf, true", "inbox/pdf/invoice.txt, false", "inbox/a.pdf/readme.txt, false"})
    void thePatternIsMatchedAgainstTheFileNameOnly(String key, boolean matches) {
        assertThat(new AutomationFiles("inbox/", true, "*.pdf").matches(key)).isEqualTo(matches);
    }

    @Test
    void theWholeBucketIsTheEmptyFolder() {
        assertThat(new AutomationFiles("", false, null).matches("a.pdf")).isTrue();
        assertThat(new AutomationFiles("", false, null).matches("x/a.pdf")).isFalse();
    }

    @Test
    void theNewestMatchingFileWins() {
        listing(
                null,
                List.of(
                        object("inbox/old.pdf", 1),
                        object("inbox/new.pdf", 2),
                        object("inbox/newer.txt", 3),
                        object("inbox/newest/", 4),
                        new S3ObjectBrief(BUCKET, "inbox/undated.pdf", 1L, null)));

        assertThat(new AutomationFiles("inbox/", true, "*.pdf").newest(gateway, BUCKET))
                .hasValueSatisfying(file -> assertThat(file.getKey()).isEqualTo("inbox/new.pdf"));
    }

    @Test
    void withoutSubfoldersOnlyTheFoldersOwnLevelIsListed() {
        listing("/", List.of(object("inbox/a.pdf", 1)));

        assertThat(new AutomationFiles("inbox/", false, null).newest(gateway, BUCKET))
                .isPresent();
        verify(gateway).listPage(eq(BUCKET), eq("inbox/"), eq("/"), anyInt(), isNull());
    }

    @Test
    void aFolderOverTheCapIsRefusedNeverHalfRead() {
        when(gateway.listPage(eq(BUCKET), eq("inbox/"), isNull(), anyInt(), any()))
                .thenAnswer(call -> new ObjectPage(
                        IntStream.range(0, call.<Integer>getArgument(3))
                                .mapToObj(i -> object("inbox/" + i, 1))
                                .toList(),
                        List.of(),
                        "more"));

        assertThatThrownBy(() -> new AutomationFiles("inbox/", true, null).newest(gateway, BUCKET))
                .isInstanceOfSatisfying(
                        WebhookException.class,
                        refused -> assertThat(refused.getCode()).isEqualTo(WebhookErrorCode.FolderTooLarge));
    }
}
