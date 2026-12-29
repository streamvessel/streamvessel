package com.streamvessel.be.service.storage.azure;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.model.DeleteResult;
import com.streamvessel.be.service.model.PrefixCopy;
import com.streamvessel.be.service.model.PrefixCopyResult;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.NewestVersionArchivedException;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.util.Base64Url;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.http.AbortableInputStream;
import software.amazon.awssdk.http.ExecutableHttpRequest;
import software.amazon.awssdk.http.HttpExecuteRequest;
import software.amazon.awssdk.http.HttpExecuteResponse;
import software.amazon.awssdk.http.SdkHttpClient;
import software.amazon.awssdk.http.SdkHttpFullResponse;

/** Azurite has no account with a hierarchical namespace, so its answers are written out here. */
class AzureHierarchicalAccountTest {

    private final SdkHttpClient http = mock(SdkHttpClient.class);
    private final Deque<SdkHttpFullResponse> answers = new ArrayDeque<>();
    private final List<String> sent = new ArrayList<>();
    private final AzureStorageGateway gateway = new AzureStorageGateway(
            new AzureBlobClient(
                    AzureAccount.of("acc", null, "sig=x"),
                    http,
                    Duration.ofSeconds(5),
                    Duration.ofSeconds(5),
                    Clock.systemUTC()),
            ticket -> "unused");

    @BeforeEach
    void answerInOrder() throws IOException {
        when(http.prepareRequest(any())).thenAnswer(call -> {
            HttpExecuteRequest request = call.getArgument(0);
            sent.add(
                    request.httpRequest().method() + " " + request.httpRequest().encodedPath()
                            + request.httpRequest()
                                    .firstMatchingHeader("if-match")
                                    .map(eTag -> " if-match " + eTag)
                                    .orElse(""));
            SdkHttpFullResponse answer = answers.remove();
            ExecutableHttpRequest exchange = mock(ExecutableHttpRequest.class);
            when(exchange.call())
                    .thenReturn(HttpExecuteResponse.builder()
                            .response(answer)
                            .responseBody(answer.content().orElse(null))
                            .build());
            return exchange;
        });
    }

    private void answer(int status, String body, String... headers) {
        SdkHttpFullResponse.Builder response = SdkHttpFullResponse.builder()
                .statusCode(status)
                .content(AbortableInputStream.create(new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8))));
        for (int i = 0; i < headers.length; i += 2) {
            response.putHeader(headers[i], headers[i + 1]);
        }
        answers.add(response.build());
    }

    private static String file(String name) {
        return "<Blob><Name>" + name + "</Name><Properties><Content-Length>1</Content-Length></Properties></Blob>";
    }

    private static String directory(String name) {
        return "<Blob><Name>" + name + "</Name><Properties><Content-Length>0</Content-Length></Properties>"
                + "<Metadata><hdi_isfolder>true</hdi_isfolder></Metadata></Blob>";
    }

    private static String prefix(String name) {
        return "<BlobPrefix><Name>" + name + "</Name></BlobPrefix>";
    }

    private static String list(String next, String... items) {
        return "<?xml version=\"1.0\" encoding=\"utf-8\"?><EnumerationResults><Blobs>"
                + Stream.of(items).collect(Collectors.joining()) + "</Blobs><NextMarker>" + next
                + "</NextMarker></EnumerationResults>";
    }

    private static List<String> keys(ObjectPage page) {
        return page.objects().stream().map(S3ObjectBrief::getKey).toList();
    }

    @Test
    void aDirectoryIsAFolderAndNeverAFile() {
        answer(200, list("", directory("empty"), prefix("full/"), directory("full"), file("a.txt")));
        ObjectPage page = gateway.listPage("c", "", "/", 100, null);

        assertThat(keys(page)).containsExactly("a.txt");
        assertThat(page.commonPrefixes()).containsExactlyInAnyOrder("full/", "empty/");
    }

    @Test
    void aPageOfDirectoriesAloneIsReadPast() {
        answer(200, list("more", directory("d"), directory("d/e")));
        answer(200, list("", file("d/e/f")));

        assertThat(keys(gateway.listPage("c", "d/", null, 100, null))).containsExactly("d/e/f");
    }

    @Test
    void aDirectoryIsNoObject() {
        answer(200, "", "x-ms-meta-hdi_isfolder", "true");

        assertThatThrownBy(() -> gateway.getObjectMetadata("c", "dir"))
                .isInstanceOfSatisfying(
                        StorageException.class,
                        e -> assertThat(e.getErrorCode()).isEqualTo("NoSuchKey"));
    }

    /** Its listing puts {@code d/a/x} before {@code d/a!}, the other way round from every flat account. Asked
     *  of the container: a token for one cannot reach the account's root. */
    @Test
    void resumesInTheOrderTheAccountLists() {
        answer(200, "", "x-ms-is-hns-enabled", "true");
        answer(200, list("", file("d/a/x"), file("d/a!"), file("d/b")));

        assertThat(keys(gateway.listPageAfter("c", "d/", 100, "d/a/x"))).containsExactly("d/a!", "d/b");
        assertThat(sent).first().isEqualTo("GET /c");
    }

    @Test
    void aTokenThatMayNotAskReadsTheOrderOffTheListing() {
        answer(403, "<Error><Code>AuthorizationResourceTypeMismatch</Code><Message>no</Message></Error>");
        answer(200, list("more", directory("d/a")));
        answer(200, list("", file("d/a/x"), file("d/a!"), file("d/b")));
        assertThat(keys(gateway.listPageAfter("c", "d/", 100, "d/a/x"))).containsExactly("d/a!", "d/b");

        answer(200, list("", file("d/a!"), file("d/a/x"), file("d/b")));
        assertThat(keys(gateway.listPageAfter("c", "d/", 100, "d/a!"))).containsExactly("d/a/x", "d/b");
    }

    /** {@code d} may be a file beside the folder {@code d/}. */
    @Test
    void aFileNamedAsTheFolderIsKept() {
        answer(200, list(""));
        answer(200, "");

        gateway.deleteEmptyFolders("c", "d/", null);

        assertThat(sent).containsExactly("GET /c", "HEAD /c/d");
    }

    @Test
    void removesEmptiedDirectoriesDeepestFirstAndKeepsAFullOne() {
        answer(200, list("", directory("d/a"), directory("d/a/b")));
        answer(200, "", "x-ms-meta-hdi_isfolder", "true");
        answer(202, "");
        answer(202, "");
        answer(409, "<Error><Code>DirectoryIsNotEmpty</Code><Message>no</Message></Error>");

        gateway.deleteEmptyFolders("c", "d/", null);

        assertThat(sent.subList(2, sent.size())).containsExactly("DELETE /c/d/a/b", "DELETE /c/d/a", "DELETE /c/d");
    }

    @Test
    void takesOnePageOfDirectoriesAndLeavesTheOnesThatMayHoldMoreForTheNext() {
        answer(200, list("more", directory("d/a"), directory("d/b"), directory("d/b/c")));
        answer(202, "");

        String resume = gateway.deleteEmptyFolders("c", "d/", null);

        assertThat(sent).containsExactly("GET /c", "DELETE /c/d/a");
        sent.clear();
        answer(200, list("", directory("d/b/c/e")));
        answer(200, "", "x-ms-meta-hdi_isfolder", "true");
        answer(200, "", "x-ms-meta-hdi_isfolder", "true");
        answer(404, "");
        answer(202, "");
        answer(202, "");
        answer(202, "");

        assertThat(gateway.deleteEmptyFolders("c", "d/", resume)).isNull();

        assertThat(sent)
                .containsExactly(
                        "GET /c",
                        "HEAD /c/d/b",
                        "HEAD /c/d/b/c",
                        "HEAD /c/d",
                        "DELETE /c/d/b/c/e",
                        "DELETE /c/d/b/c",
                        "DELETE /c/d/b");
    }

    private void answerHierarchical(boolean hierarchical) {
        answer(200, "", "x-ms-is-hns-enabled", String.valueOf(hierarchical));
    }

    private void answerDirectory() {
        answer(200, "", "x-ms-resource-type", "directory", "ETag", "\"dir\"");
    }

    @Test
    void removesTheFoldersAMoveEmptiedDeepestFirst() {
        answerHierarchical(true);
        answerDirectory();
        answer(202, "");
        answerDirectory();
        answer(202, "");

        assertThat(gateway.deleteEmptiedFolders("c", List.of("d/", "d/a/"))).isEmpty();

        assertThat(sent)
                .containsExactly(
                        "GET /c",
                        "HEAD /c/d/a",
                        "DELETE /c/d/a if-match \"dir\"",
                        "HEAD /c/d",
                        "DELETE /c/d if-match \"dir\"");
    }

    @Test
    void aFolderAzureWillNotDeleteStaysAndIsNamed() {
        answerHierarchical(true);
        answerDirectory();
        answer(202, "");
        answerDirectory();
        answer(409, "<Error><Code>DirectoryIsNotEmpty</Code><Message>no</Message></Error>");

        assertThat(gateway.deleteEmptiedFolders("c", List.of("d/", "d/a/"))).containsExactly("d/");
    }

    /** Someone removed the directory and wrote a file, or another directory, under its name. */
    @Test
    void whatTookTheNameOfAnEmptiedFolderIsNotDeleted() {
        answerHierarchical(true);
        answer(200, "", "x-ms-resource-type", "file", "ETag", "\"file\"");
        answerDirectory();
        answer(412, "<Error><Code>ConditionNotMet</Code><Message>no</Message></Error>");

        assertThat(gateway.deleteEmptiedFolders("c", List.of("d/", "d/a/"))).containsExactly("d/");
        assertThat(sent).containsExactly("GET /c", "HEAD /c/d/a", "HEAD /c/d", "DELETE /c/d if-match \"dir\"");
    }

    @Test
    void anEmptiedFolderAlreadyGoneIsDone() {
        answerHierarchical(true);
        answer(404, "");

        assertThat(gateway.deleteEmptiedFolders("c", List.of("d/"))).isEmpty();
    }

    @Test
    void anAccountWithoutDirectoriesIsLeftAlone() {
        answerHierarchical(false);

        assertThat(gateway.deleteEmptiedFolders("c", List.of("d/", "d/a/"))).isEmpty();
        assertThat(sent).containsExactly("GET /c");
    }

    /** A token may not read the account's kind. A flat account's own marks name no resource type. */
    @Test
    void whereAzureWillNotSayOnlyWhatItCallsADirectoryIsDeleted() {
        answer(403, "<Error><Code>AuthorizationFailure</Code><Message>no</Message></Error>");
        answer(200, "", "x-ms-meta-hdi_isfolder", "true", "ETag", "\"mark\"");

        assertThat(gateway.deleteEmptiedFolders("c", List.of("d/"))).isEmpty();
        assertThat(sent).containsExactly("GET /c", "HEAD /c/d");
    }

    /** The position comes back from the browser, which could name any other folder in it. */
    @Test
    void aPositionOutsideTheFolderDeletesNothingThere() {
        answer(200, list(""));
        answer(404, "");

        gateway.deleteEmptyFolders("c", "d/", "more\nother/folder");

        assertThat(sent).containsExactly("GET /c", "HEAD /c/d");
    }

    @Test
    void anAccountWithDirectoriesSaysItKeepsNoVersions() {
        answerHierarchical(true);

        assertThatThrownBy(() -> gateway.getBucketVersioning("logs"))
                .isInstanceOfSatisfying(StorageException.class, refusal -> {
                    assertThat(refusal.isNotImplemented()).isTrue();
                    assertThat(refusal.getMessage()).contains("hierarchical namespace");
                });
    }

    @Test
    void aRefusedVersionListingSaysWhyWhereTheAccountHasDirectories() {
        answer(400, "", "x-ms-error-code", "InvalidQueryParameterValue");
        answerHierarchical(true);

        assertThatThrownBy(() -> gateway.listKeyVersionsPage("logs", "a.txt", 10, null, null))
                .isInstanceOfSatisfying(
                        StorageException.class,
                        refusal -> assertThat(refusal.getMessage()).contains("hierarchical namespace"));
    }

    /** One old version is asked for, and the server answers as one that knows no versions would. */
    @Test
    void theCurrentFileIsNeverPassedOffAsAnOldVersion() {
        String version = "2026-01-01T00:00:00.1234567Z";
        answer(200, "current", "x-ms-version-id", "2026-02-02T00:00:00.1234567Z");
        answer(200, "", "ETag", "\"1\"");
        answer(200, "", "x-ms-version-id", "2026-02-02T00:00:00.1234567Z");
        answer(200, "", "x-ms-version-id", "2026-02-02T00:00:00.1234567Z");

        assertThatThrownBy(() -> gateway.getObjectVersion("logs", "a.txt", version))
                .isInstanceOfSatisfying(
                        StorageException.class,
                        refusal -> assertThat(refusal.getStatusCode()).isEqualTo(404));
        assertThatThrownBy(() -> gateway.getObjectVersionMetadata("logs", "a.txt", version))
                .isInstanceOf(StorageException.class);
        sent.clear();
        assertThatThrownBy(() -> gateway.deleteObjectVersion("logs", "a.txt", version, FileOperation.all()))
                .isInstanceOf(StorageException.class);
        assertThat(sent).containsExactly("HEAD /logs/a.txt", "HEAD /logs/a.txt");
    }

    @Test
    void anArchivedVersionIsNotCopiedBack() {
        String listed = "<Blob><Name>a.txt</Name><VersionId>2026-01-01T00:00:00.1234567Z</VersionId>"
                + "<Properties><Content-Length>1</Content-Length><AccessTier>Archive</AccessTier></Properties></Blob>";
        answer(200, list("", listed));
        answer(200, list("", listed));
        String deletion = gateway.listKeyVersionsPage("logs", "a.txt", 1, null, null)
                .versions()
                .getFirst()
                .versionId();
        sent.clear();

        assertThatThrownBy(() -> gateway.removeDeleteMarker("logs", "a.txt", deletion))
                .isInstanceOf(NewestVersionArchivedException.class);
        assertThat(sent).containsExactly("GET /logs");
    }

    /** One such file must not keep the rest of its deleted folder from coming back. */
    @Test
    void aFileWithAnyNumberOfVersionsStillShowsItsTop() {
        String version = "<Blob><Name>a.txt</Name><VersionId>2026-01-01T00:00:00.%07dZ</VersionId>"
                + "<Properties><Content-Length>1</Content-Length></Properties></Blob>";
        for (int page = 0; page <= 50; page++) {
            StringBuilder listed = new StringBuilder();
            for (int i = 0; i < 1000; i++) {
                listed.append(version.formatted(page * 1000 + i));
            }
            answer(200, list(page < 50 ? "more" : "", listed.toString()));
        }

        assertThat(gateway.listKeyVersionsPage("logs", "a.txt", 2, null, null).versions())
                .extracting(ObjectVersion::versionId)
                .containsExactly("deleted", "2026-01-01T00:00:00.0050999Z");
    }

    @Test
    void aFolderPositionWithoutItsVersionIsRefused() {
        String forged = Base64Url.encode(
                "{\"key\":\"a\",\"told\":false,\"newest\":{\"key\":\"a\"}}".getBytes(StandardCharsets.UTF_8));
        answer(200, "", "x-ms-is-hns-enabled", "false");

        assertThatThrownBy(() -> gateway.listVersionsPage("logs", "", "/", 10, forged, null))
                .isInstanceOfSatisfying(
                        StorageException.class,
                        refusal -> assertThat(refusal.getStatusCode()).isEqualTo(400));
    }

    @Test
    void aBusyAccountIsAskedAgain() {
        answer(503, "<Error><Code>ServerBusy</Code><Message>later</Message></Error>");
        answer(200, list("", file("a")));

        assertThat(keys(gateway.listPage("c", "", null, 100, null))).containsExactly("a");
    }

    @Test
    void refusesADocumentTypeInAnAnswer() {
        answer(200, "<!DOCTYPE x [<!ENTITY e SYSTEM \"file:///etc/passwd\">]><x>&e;</x>");

        assertThatThrownBy(() -> gateway.listPage("c", "", null, 100, null)).isInstanceOf(StorageException.class);
    }

    private final S3Service s3Service = new S3Service();

    /** An AI app deletes and moves a folder in one call, so the directories go with it. */
    @Test
    void aFolderDeletedInOneCallLeavesNoDirectories() {
        answer(200, list("", directory("d/a"), file("d/a/x")));
        answer(202, "");
        answer(200, list("", directory("d/a")));
        answerDirectoryMark();
        answer(202, "");
        answer(202, "");

        DeleteResult result = s3Service.deleteObjectsByPrefixPaged(gateway, "c", "d/", 100, count -> {});

        assertThat(result.deleted()).isEqualTo(1);
        assertThat(sent)
                .containsExactly("GET /c", "DELETE /c/d/a/x", "GET /c", "HEAD /c/d", "DELETE /c/d/a", "DELETE /c/d");
    }

    @Test
    void aFolderMovedInOneCallLeavesNoDirectories() {
        answer(200, list("", directory("d/a"), file("d/a/x")));
        answer(202, "", "x-ms-copy-status", "success");
        answer(202, "");
        answerHierarchical(true);
        answerDirectory();
        answer(202, "");
        answerDirectory();
        answer(202, "");

        s3Service.copyObjectsByPrefixPaged(gateway, new PrefixCopy("c", "d/", "c", "e/", true), 100, count -> {});

        assertThat(sent)
                .containsExactly(
                        "GET /c",
                        "PUT /c/e/a/x",
                        "DELETE /c/d/a/x",
                        "GET /c",
                        "HEAD /c/d/a",
                        "DELETE /c/d/a if-match \"dir\"",
                        "HEAD /c/d",
                        "DELETE /c/d if-match \"dir\"");
    }

    /** The files have moved by then; an answer that the move failed would be wrong. */
    @Test
    void aDirectoryThatCannotBeRemovedDoesNotFailTheMove() {
        answer(200, list("", file("d/x")));
        answer(202, "", "x-ms-copy-status", "success");
        answer(202, "");
        answerHierarchical(true);
        answer(403, "");

        PrefixCopyResult result = s3Service.copyObjectsByPrefixPaged(
                gateway, new PrefixCopy("c", "d/", "c", "e/", true), 100, count -> {});

        assertThat(result.copied()).isEqualTo(1);
        assertThat(result.foldersLeft()).isTrue();
    }

    /** No blob can be reached under such a folder, and a scope check reads only how the name begins. */
    @Test
    void aFolderPathThatClimbsIsNotListed() {
        for (String prefix : List.of("d/../e/", "../", "d/./", "d/..\\e/")) {
            assertThatThrownBy(() -> gateway.listPage("c", prefix, "/", 100, null))
                    .isInstanceOfSatisfying(
                            StorageException.class,
                            e -> assertThat(e.getErrorCode()).isEqualTo("InvalidBlobName"));
        }
        answer(200, list("", file("d/..rc")));
        assertThat(keys(gateway.listPage("c", "d/..", null, 100, null))).containsExactly("d/..rc");
    }

    private void answerDirectoryMark() {
        answer(200, "", "x-ms-meta-hdi_isfolder", "true");
    }
}
