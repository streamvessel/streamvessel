package com.streamvessel.be.service.storage.azure;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.assertj.core.api.InstanceOfAssertFactories.type;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.head;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.streamvessel.be.controller.advice.StorageExceptionAdvice;
import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.CorsService;
import com.streamvessel.be.service.CorsStatus;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.BucketInfo;
import com.streamvessel.be.service.storage.CorsRule;
import com.streamvessel.be.service.storage.GuardedHttp;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.PresignedPut;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StoredObjectContent;
import com.streamvessel.be.service.storage.UploadedPart;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.apache.commons.compress.archivers.tar.TarArchiveEntry;
import org.apache.commons.compress.archivers.tar.TarArchiveOutputStream;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.Parameter;
import org.junit.jupiter.params.ParameterizedClass;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import software.amazon.awssdk.http.SdkHttpClient;

@ParameterizedClass
@EnumSource(AzureStorageGatewayIT.SignIn.class)
class AzureStorageGatewayIT {

    enum SignIn {
        ACCOUNT_KEY,
        SAS_TOKEN
    }

    /** A name with everything that has to survive the path, the signature and the XML. */
    private static final String AWKWARD = "dir ü/a+b%20&c=d#e?f<g>;'h\".txt";

    private static final UUID CONNECTION_ID = UUID.randomUUID();
    private static final String FRONT_END = "https://files.example.test";

    private static final SdkHttpClient HTTP =
            GuardedHttp.clientBuilder(new StorageEndpointPolicy(true)).build();
    private static final HttpClient BROWSER = HttpClient.newHttpClient();

    @Parameter
    SignIn signIn;

    private String container;
    private AzureStorageGateway gateway;
    private MockMvc relay;

    @AfterAll
    static void closeClient() {
        BROWSER.close();
    }

    @BeforeEach
    void newContainer() {
        AzureRelayLinks links = new AzureRelayLinks(new EncryptorService("password", 10), FRONT_END + "/", "/be");
        String secret = signIn == SignIn.ACCOUNT_KEY ? AzuriteSupport.KEY : "?" + AzuriteSupport.accountSas();
        AzureAccount account = AzureAccount.of(AzuriteSupport.ACCOUNT, AzuriteSupport.ENDPOINT, secret);
        AzureBlobClient client =
                new AzureBlobClient(account, HTTP, Duration.ofSeconds(30), Duration.ofSeconds(60), Clock.systemUTC());
        gateway = new AzureStorageGateway(client, links.linksFor(CONNECTION_ID, client.account()));

        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setConnector(Connector.AZURE);
        S3ConnectionRepository connections = mock(S3ConnectionRepository.class);
        when(connections.findById(CONNECTION_ID)).thenReturn(Optional.of(connection));
        S3ClientProvider provider = mock(S3ClientProvider.class);
        when(provider.azureRelayClient(any())).thenReturn(client);
        relay = MockMvcBuilders.standaloneSetup(
                        new AzureRelayController(links, connections, provider, Clock.systemUTC()))
                .setControllerAdvice(new StorageExceptionAdvice())
                .build();

        container = "c" + UUID.randomUUID();
        gateway.createBucket(container, "ignored");
    }

    private String write(String key, String text) {
        return write(key, text, ObjectAttributes.NONE, null);
    }

    private String write(String key, String text, ObjectAttributes attributes, String ifMatch) {
        return write(key, text.getBytes(StandardCharsets.UTF_8), attributes, ifMatch);
    }

    private String write(String key, byte[] bytes, ObjectAttributes attributes, String ifMatch) {
        return gateway.putObject(container, key, new ByteArrayInputStream(bytes), attributes, bytes.length, ifMatch);
    }

    private String read(String key) throws IOException {
        try (StoredObjectContent content = gateway.getObject(container, key)) {
            return new String(content.content().readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private static StorageException refused(ThrowingCallable call) {
        return assertThatThrownBy(call)
                .asInstanceOf(type(StorageException.class))
                .actual();
    }

    private static List<String> keys(ObjectPage page) {
        return page.objects().stream().map(S3ObjectBrief::getKey).toList();
    }

    private record Answer(int status, String body, String eTag) {}

    /** What a browser gets from a link: from Azurite itself, or from the relay when the link leads there. */
    private Answer browse(String method, String url, Map<String, String> headers, String body) throws Exception {
        if (!url.startsWith(FRONT_END)) {
            HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(url))
                    .method(
                            method,
                            body == null
                                    ? HttpRequest.BodyPublishers.noBody()
                                    : HttpRequest.BodyPublishers.ofString(body));
            headers.forEach(request::header);
            HttpResponse<String> answer = BROWSER.send(request.build(), HttpResponse.BodyHandlers.ofString());
            return new Answer(
                    answer.statusCode(),
                    answer.body(),
                    answer.headers().firstValue("ETag").orElse(null));
        }
        MockHttpServletResponse answer = relayed(method, url, headers, body);
        return new Answer(
                answer.getStatus(), answer.getContentAsString(StandardCharsets.UTF_8), answer.getHeader("ETag"));
    }

    private MockHttpServletResponse relayed(String method, String url, Map<String, String> headers, String body)
            throws Exception {
        URI path = URI.create(url.substring((FRONT_END + "/be").length()));
        var request =
                switch (method) {
                    case "GET" -> get(path);
                    case "HEAD" -> head(path);
                    default -> put(path).content(body.getBytes(StandardCharsets.UTF_8));
                };
        headers.forEach(request::header);
        return relay.perform(request).andReturn().getResponse();
    }

    @Test
    void listsOneLevelAsFilesAndFolders() {
        write("top.txt", "1");
        write("logs/2026/a.log", "2");
        write("logs/b.log", "3");

        ObjectPage top = gateway.listPage(container, "", "/", 100, null);
        assertThat(keys(top)).containsExactly("top.txt");
        assertThat(top.commonPrefixes()).containsExactly("logs/");
        assertThat(top.nextContinuationToken()).isNull();
        assertThat(top.objects().getFirst().getSize()).isEqualTo(1);
        assertThat(top.objects().getFirst().getLastModified()).isNotNull();

        ObjectPage logs = gateway.listPage(container, "logs/", "/", 100, null);
        assertThat(keys(logs)).containsExactly("logs/b.log");
        assertThat(logs.commonPrefixes()).containsExactly("logs/2026/");
    }

    @Test
    void pagesByTokenAndResumesAfterAName() {
        for (String key : List.of("p/1", "p/2", "p/3", "p/4", "p/5")) {
            write(key, key);
        }

        List<String> all = new ArrayList<>();
        String token = null;
        do {
            ObjectPage page = gateway.listPage(container, "p/", null, 2, token);
            all.addAll(keys(page));
            token = page.nextContinuationToken();
        } while (token != null);
        assertThat(all).containsExactly("p/1", "p/2", "p/3", "p/4", "p/5");

        ObjectPage after = gateway.listPageAfter(container, "p/", 2, "p/2");
        assertThat(keys(after)).containsExactly("p/3", "p/4");
        assertThat(keys(gateway.listPageAfter(container, "p/", 2, "p/5"))).isEmpty();
    }

    @Test
    void keepsAwkwardNamesWhole() throws Exception {
        for (String key : List.of(AWKWARD, "a//b", "/leading", "folder/")) {
            write(key, "in " + key);

            assertThat(read(key)).isEqualTo("in " + key);
            assertThat(gateway.doesObjectExist(container, key)).isTrue();
            assertThat(keys(gateway.listPage(container, key, null, 10, null))).contains(key);

            Answer linked = browse("GET", gateway.presignGet(container, key, 5, null, null), Map.of(), null);
            assertThat(linked).extracting(Answer::status, Answer::body).containsExactly(200, "in " + key);

            gateway.deleteObject(container, key);
            assertThat(gateway.doesObjectExist(container, key)).isFalse();
        }
    }

    @Test
    void storesAndEditsHeadersAndMetadata() {
        write(
                "m.txt",
                "text",
                new ObjectAttributes(
                        "text/plain",
                        null,
                        "en",
                        "no-cache",
                        "attachment; filename=\"ü.txt\"",
                        Map.of("my-Note", "grün")),
                null);

        ObjectMeta meta = gateway.getObjectMetadata(container, "m.txt");
        assertThat(meta.contentType()).isEqualTo("text/plain");
        assertThat(meta.contentLanguage()).isEqualTo("en");
        assertThat(meta.cacheControl()).isEqualTo("no-cache");
        assertThat(meta.contentDisposition()).contains("filename*=UTF-8''%C3%BC.txt");
        assertThat(meta.contentLength()).isEqualTo(4);
        assertThat(meta.lastModified()).isNotNull();
        assertThat(meta.eTag()).startsWith("\"");
        assertThat(meta.userMetadata()).containsExactly(Map.entry("my_note", "grün"));

        gateway.replaceObjectMetadata(
                container, "m.txt", Map.of("other", "1"), Map.of("Content-Type", "text/csv"), null);

        ObjectMeta edited = gateway.getObjectMetadata(container, "m.txt");
        assertThat(edited.contentType()).isEqualTo("text/csv");
        assertThat(edited.cacheControl()).isNull();
        assertThat(edited.userMetadata()).containsExactly(Map.entry("other", "1"));
    }

    @Test
    void refusesMetadataNamesAzureWouldMerge() {
        ObjectAttributes merging = new ObjectAttributes(null, null, null, null, null, Map.of("a-b", "1", "a_b", "2"));

        assertThat(refused(() -> write("m.txt", "text", merging, null)).getStatusCode())
                .isEqualTo(400);
    }

    @Test
    void writesAndReadsOnlyTheRevisionNamed() throws Exception {
        String first = write("doc", "one");
        String second = write("doc", "two", ObjectAttributes.NONE, first.replace("\"", ""));

        assertThat(refused(() -> write("doc", "three", ObjectAttributes.NONE, first))
                        .isWriteConflict())
                .isTrue();
        assertThat(refused(() -> gateway.getObject(container, "doc", first)).isPreconditionFailed())
                .isTrue();
        assertThat(read("doc")).isEqualTo("two");
        try (StoredObjectContent range = gateway.getObjectRange(container, "doc", 1, 2, second)) {
            assertThat(new String(range.content().readAllBytes(), StandardCharsets.UTF_8))
                    .isEqualTo("wo");
            assertThat(range.contentLength()).isEqualTo(2);
        }
    }

    @Test
    void uploadsThroughALinkWithTheHeadersItCameWith() throws Exception {
        PresignedPut link = gateway.presignPut(
                container,
                AWKWARD,
                5,
                false,
                new ObjectAttributes("text/plain", null, null, null, null, Map.of("k", "v")));

        assertThat(browse("PUT", link.url(), link.headers(), "linked").status()).isEqualTo(201);

        assertThat(read(AWKWARD)).isEqualTo("linked");
        ObjectMeta meta = gateway.getObjectMetadata(container, AWKWARD);
        assertThat(meta.contentType()).isEqualTo("text/plain");
        assertThat(meta.userMetadata()).containsEntry("k", "v");
    }

    @Test
    void signsMetadataNamesInAzuresOrder() {
        ObjectAttributes attributes =
                new ObjectAttributes(null, null, null, null, null, Map.of("part1", "a", "part_count", "b"));
        write("a.txt", "x", attributes, null);

        assertThat(gateway.getObjectMetadata(container, "a.txt").userMetadata())
                .containsEntry("part1", "a")
                .containsEntry("part_count", "b");
    }

    @Test
    void aResumedDownloadOfAChangedFileStartsOver() throws Exception {
        String link = gateway.presignGet(container, "a.txt", 5, null, null);
        if (!link.startsWith(FRONT_END)) {
            return; // straight to Azure, which ignores If-Range
        }
        String before = write("a.txt", "0123456789");
        Map<String, String> resume = Map.of("Range", "bytes=5-", "If-Range", before);
        assertThat(browse("GET", link, resume, null).body()).isEqualTo("56789");

        write("a.txt", "abcdefghij");
        Answer changed = browse("GET", link, resume, null);
        assertThat(changed.status()).isEqualTo(200);
        assertThat(changed.body()).isEqualTo("abcdefghij");
    }

    @Test
    void aCreateOnlyLinkReplacesNothing() throws Exception {
        PresignedPut link = gateway.presignPut(container, "new", 5, true);
        assertThat(browse("PUT", link.url(), link.headers(), "first").status()).isEqualTo(201);

        Map<String, String> withoutTheCondition = Map.of("x-ms-blob-type", "BlockBlob");
        assertThat(browse("PUT", link.url(), withoutTheCondition, "second").status())
                .isBetween(400, 499);
        assertThat(read("new")).isEqualTo("first");
    }

    @Test
    void assemblesPartsFromLinksThisServerAndACopy() throws Exception {
        write("source", "0123456789");
        String uploadId = gateway.createMultipartUpload(
                container, "big", new ObjectAttributes("text/plain", null, null, null, null, Map.of("k", "v")));
        assertThat(gateway.listParts(container, "big", uploadId)).isEmpty();

        String partUrl = gateway.presignUploadPart(container, "big", uploadId, 1, 5);
        assertThat(browse("PUT", partUrl, Map.of(), "one-").status()).isEqualTo(201);
        String second = gateway.uploadPart(container, "big", uploadId, 2, "two-".getBytes(StandardCharsets.UTF_8));
        // Azurite knows no permission for a copied block under an account SAS and answers 500; Azure takes one.
        String third = signIn == SignIn.ACCOUNT_KEY
                ? gateway.uploadPartCopy(container, "big", uploadId, 3, container, "source", 3, 5)
                : gateway.uploadPart(container, "big", uploadId, 3, "345".getBytes(StandardCharsets.UTF_8));

        assertThat(gateway.listParts(container, "big", uploadId))
                .extracting(UploadedPart::partNumber, UploadedPart::size)
                .containsExactly(tuple(1, 4L), tuple(2, 4L), tuple(3, 3L));

        gateway.completeMultipartUpload(
                container,
                "big",
                uploadId,
                List.of(
                        new MultipartPart(1, gateway.partETag(container, "big", uploadId, 1)),
                        new MultipartPart(2, second),
                        new MultipartPart(3, third)));

        assertThat(read("big")).isEqualTo("one-two-345");
        ObjectMeta meta = gateway.getObjectMetadata(container, "big");
        assertThat(meta.contentType()).isEqualTo("text/plain");
        assertThat(meta.userMetadata()).containsEntry("k", "v");
        assertThat(refused(() -> gateway.listParts(container, "big", uploadId)).isNoSuchUpload())
                .isTrue();
    }

    @Test
    void anUploadsResultIsKnownUntilItsPartsAreSentAgain() throws Exception {
        String uploadId = gateway.createMultipartUpload(container, "big", ObjectAttributes.NONE);
        List<MultipartPart> parts = List.of(new MultipartPart(1, gateway.partETag(container, "big", uploadId, 1)));
        assertThat(gateway.isResultOf(container, "big", uploadId, parts)).isFalse();

        gateway.uploadPart(container, "big", uploadId, 1, new byte[] {1});
        gateway.completeMultipartUpload(container, "big", uploadId, parts);
        assertThat(gateway.isResultOf(container, "big", uploadId, parts)).isTrue();

        gateway.uploadPart(container, "big", uploadId, 1, new byte[] {2});
        assertThat(gateway.isResultOf(container, "big", uploadId, parts)).isFalse();
    }

    @Test
    void refusesToAssembleAPartThatNeverLanded() {
        String uploadId = gateway.createMultipartUpload(container, "big", ObjectAttributes.NONE);

        assertThat(refused(() -> gateway.completeMultipartUpload(
                                container, "big", uploadId, List.of(new MultipartPart(1, "x"))))
                        .getErrorCode())
                .isEqualTo("InvalidPart");
    }

    @Test
    void copiesWithHeadersAndOnlyTheRevisionNamed() throws Exception {
        String eTag = write(
                AWKWARD, "copy me", new ObjectAttributes("text/plain", null, null, null, null, Map.of("k", "v")), null);

        assertThat(gateway.copyObject(container, AWKWARD, container, "copied", null, eTag))
                .isNotNull();

        assertThat(read("copied")).isEqualTo("copy me");
        assertThat(gateway.getObjectMetadata(container, "copied").userMetadata())
                .containsEntry("k", "v");
        write(AWKWARD, "changed");
        assertThat(refused(() -> gateway.copyObject(container, AWKWARD, container, "copied", null, eTag))
                        .isPreconditionFailed())
                .isTrue();
    }

    @Test
    void refusesAVersionRatherThanReadTheCurrentFile() {
        write("v", "current");

        assertThat(refused(() -> gateway.copyObject(container, "v", "1", container, "w", null, null, null))
                        .getStatusCode())
                .isEqualTo(400);
        assertThatThrownBy(() -> gateway.getObjectVersion(container, "v", "1")).isInstanceOf(StorageException.class);
        assertThat(gateway.copyObject(container, "v", null, container, "w", null, null, null)
                        .eTag())
                .isNotBlank();
        assertThat(refused(() -> gateway.copyObject(container, "v", null, container, "w", null, null, "\"0x1\""))
                        .getStatusCode())
                .isEqualTo(412);
    }

    @Test
    void movesAFileToAnotherTier() {
        write("cold", "text");
        assertThat(gateway.getObjectMetadata(container, "cold").storageClass()).isNull();

        gateway.copyObject(container, "cold", container, "cold", "Cool", null);

        assertThat(gateway.getObjectMetadata(container, "cold").storageClass()).isEqualTo("Cool");
        assertThat(gateway.listedStorageClass(container, "cold")).isEqualTo("Cool");
    }

    @Test
    void deletesManyAndCountsAMissingOneAsGone() {
        write("d/1", "1");
        write("d/2", "2");

        var response = gateway.bulkDelete(container, List.of("d/1", "d/2", "d/missing"));

        assertThat(response.deletedKeys()).containsExactly("d/1", "d/2", "d/missing");
        assertThat(response.refused()).isEmpty();
        assertThat(gateway.listKeys(container, "d/")).isEmpty();
        gateway.deleteEmptyFolders(container, "d/", null);
    }

    @Test
    void anAccountWithoutDirectoriesLosesNothingWhenAMoveLeavesAFolder() {
        write("d", "a file with the folder's name");
        write("d/kept", "1");

        assertThat(gateway.deleteEmptiedFolders(container, List.of("d/"))).isEmpty();

        assertThat(gateway.listKeys(container, "d")).containsExactly("d", "d/kept");
    }

    @Test
    void aTokenForOneContainerDeletesAFolderPageByPage() {
        write("d/a", "1");
        write("d/b", "2");
        write("d/c", "3");
        AzureAccount account = AzureAccount.of(
                AzuriteSupport.ACCOUNT, AzuriteSupport.ENDPOINT, AzuriteSupport.containerSas(container));
        AzureStorageGateway narrow = new AzureStorageGateway(
                new AzureBlobClient(account, HTTP, Duration.ofSeconds(30), Duration.ofSeconds(60), Clock.systemUTC()),
                ticket -> "unused");

        assertThat(keys(narrow.listPageAfter(container, "d/", 2, null))).containsExactly("d/a", "d/b");
        assertThat(narrow.bulkDelete(container, List.of("d/a", "d/b")).refused())
                .isEmpty();
        assertThat(keys(narrow.listPageAfter(container, "d/", 2, "d/b"))).containsExactly("d/c");
        narrow.deleteEmptyFolders(container, "d/", null);
        assertThat(keys(gateway.listPage(container, "", null, 10, null))).containsExactly("d/c");
    }

    @Test
    void namesWhatIsMissing() {
        assertThat(gateway.listBuckets()).extracting(BucketInfo::name).contains(container);
        gateway.headBucket(container);
        assertThat(refused(() -> gateway.headBucket("nosuchcontainer")).isNoSuchBucket())
                .isTrue();
        assertThat(refused(() -> gateway.getObjectMetadata(container, "nothing"))
                        .getStatusCode())
                .isEqualTo(404);
        assertThat(refused(() -> gateway.createBucket(container, null)).getErrorCode())
                .isEqualTo("BucketAlreadyOwnedByYou");
    }

    @Test
    void leavesTheOwnersOwnCorsRuleAsItWas() {
        if (signIn == SignIn.SAS_TOKEN) {
            return; // it may not write the account's rules
        }
        CorsRule theirs = new CorsRule(
                null, List.of("GET"), List.of("*"), List.of("ETag"), List.of("https://owner.example.test"), 86400);
        gateway.putCorsRules(container, List.of(theirs));

        new CorsService(List.of("https://files.example.test")).setCors(gateway, container, "ignored");

        assertThat(gateway.getCorsRules(container)).hasSize(2).contains(theirs);
        gateway.putCorsRules(container, List.of());
    }

    @Test
    void setsTheAccountsCorsRuleOnceHoweverOftenItIsAsked() {
        CorsService cors = new CorsService(List.of("https://files.example.test"));
        boolean key = signIn == SignIn.ACCOUNT_KEY;
        CorsStatus expected = key ? CorsStatus.CONFIGURED : CorsStatus.NOT_SUPPORTED;

        assertThat(cors.setCors(gateway, container, "https://files.example.test")
                        .status())
                .isEqualTo(expected);
        assertThat(cors.setCors(gateway, container, "https://files.example.test")
                        .status())
                .isEqualTo(expected);
        assertThat(cors.checkCors(gateway, container).status()).isEqualTo(expected);

        if (key) {
            assertThat(gateway.getCorsRules(container)).hasSize(1);
        }
    }

    @Test
    void aLinkCanRenameAndRetypeWhatItServes() throws Exception {
        write("page", "<p>hi</p>");
        String url = gateway.presignGet(container, "page", 5, "attachment; filename=\"p.html\"", "text/html");

        if (signIn == SignIn.ACCOUNT_KEY) {
            HttpResponse<String> answer =
                    BROWSER.send(HttpRequest.newBuilder(URI.create(url)).build(), HttpResponse.BodyHandlers.ofString());
            assertThat(answer.headers().firstValue("Content-Type")).contains("text/html");
            assertThat(answer.headers().firstValue("Content-Disposition")).contains("attachment; filename=\"p.html\"");
            return;
        }
        MockHttpServletResponse answer = relayed("GET", url, Map.of("Range", "bytes=3-4"), null);
        assertThat(answer.getStatus()).isEqualTo(206);
        assertThat(answer.getContentAsString()).isEqualTo("hi");
        assertThat(answer.getHeader("Content-Range")).isEqualTo("bytes 3-4/9");
        assertThat(answer.getHeader("Content-Type")).startsWith("text/html");
        assertThat(answer.getHeader("Content-Disposition")).isEqualTo("attachment; filename=\"p.html\"");
        assertThat(answer.getHeader("Content-Security-Policy")).isEqualTo("sandbox");
        assertThat(relayed("GET", url, Map.of("Range", "bytes=50-60"), null).getStatus())
                .isEqualTo(416);
        assertThat(relayed("GET", url, Map.of("If-None-Match", answer.getHeader("ETag")), null)
                        .getStatus())
                .isEqualTo(304);
        assertThat(relayed("HEAD", url, Map.of(), null).getStatus()).isEqualTo(405);
        assertThat(relayed("PUT", url, Map.of(), "overwrite").getStatus()).isEqualTo(403);
    }

    private record Part(int status, byte[] body, String contentRange) {}

    /** The bytes a link gives a page that reads an archive in pieces, all of one revision. */
    private Part part(String url, String range, String revision) throws Exception {
        if (url.startsWith(FRONT_END)) {
            MockHttpServletResponse answer = relayed("GET", url, Map.of("Range", range, "If-Match", revision), null);
            return new Part(answer.getStatus(), answer.getContentAsByteArray(), answer.getHeader("Content-Range"));
        }
        HttpRequest request = HttpRequest.newBuilder(URI.create(url))
                .header("Range", range)
                .header("If-Match", revision)
                .build();
        HttpResponse<byte[]> answer = BROWSER.send(request, HttpResponse.BodyHandlers.ofByteArray());
        return new Part(
                answer.statusCode(),
                answer.body(),
                answer.headers().firstValue("Content-Range").orElse(null));
    }

    @Test
    void aLinkReadsAZipInPieces() throws Exception {
        ByteArrayOutputStream written = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(written)) {
            zip.putNextEntry(new ZipEntry("docs/a.txt"));
            zip.write("inside".getBytes(StandardCharsets.UTF_8));
        }
        byte[] bytes = written.toByteArray();
        int size = bytes.length;
        String revision = write("a.zip", bytes, ObjectAttributes.NONE, null);
        String url = gateway.presignGet(container, "a.zip", 5, null, null);

        // The end record is a zip's last 22 bytes, and says where its index starts.
        Part end = part(url, "bytes=" + (size - 22) + "-" + (size - 1), revision);
        assertThat(end.status()).isEqualTo(206);
        assertThat(end.contentRange()).isEqualTo("bytes " + (size - 22) + "-" + (size - 1) + "/" + size);
        int index = ByteBuffer.wrap(end.body()).order(ByteOrder.LITTLE_ENDIAN).getInt(16);
        Part names = part(url, "bytes=" + index + "-" + (size - 23), revision);
        assertThat(names.status()).isEqualTo(206);
        assertThat(new String(names.body(), StandardCharsets.ISO_8859_1))
                .startsWith("PK\u0001\u0002")
                .contains("docs/a.txt");

        write("a.zip", "another file");
        assertThat(part(url, "bytes=0-3", revision).status()).isEqualTo(412);
    }

    @Test
    void aLinkReadsATarWhole() throws Exception {
        ByteArrayOutputStream written = new ByteArrayOutputStream();
        try (TarArchiveOutputStream tar = new TarArchiveOutputStream(written)) {
            TarArchiveEntry entry = new TarArchiveEntry("docs/a.txt");
            entry.setSize(6);
            tar.putArchiveEntry(entry);
            tar.write("inside".getBytes(StandardCharsets.UTF_8));
            tar.closeArchiveEntry();
        }
        String revision = write("a.tar", written.toByteArray(), ObjectAttributes.NONE, null);
        String url = gateway.presignGet(container, "a.tar", 5, null, null);

        Part whole = part(url, "bytes=0-", revision);
        assertThat(whole.body()).isEqualTo(written.toByteArray());
        Part inside = part(url, "bytes=512-517", revision);
        assertThat(inside.status()).isEqualTo(206);
        assertThat(new String(inside.body(), StandardCharsets.UTF_8)).isEqualTo("inside");
    }

    @Test
    void noLinkCarriesTheConnectionsSecret() {
        String uploadId = gateway.createMultipartUpload(container, "k", ObjectAttributes.NONE);
        String secret = AzuriteSupport.accountSas().replaceAll(".*sig=", "");

        assertThat(List.of(
                        gateway.presignGet(container, "k", 5, null, null),
                        gateway.presignPut(container, "k", 5),
                        gateway.presignUploadPart(container, "k", uploadId, 1, 5)))
                .noneMatch(url -> url.contains(secret) || url.contains("srt="))
                .allMatch(url -> url.startsWith(FRONT_END + "/be/azure/blob/") == (signIn == SignIn.SAS_TOKEN));
    }
}
