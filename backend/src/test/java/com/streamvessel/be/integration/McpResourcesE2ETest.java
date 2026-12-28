package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.resource.McpObjectResources;
import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Objects as resources, over the real transport. A resource handler is another entry point into the
 * same storage, so the assertions that matter are the authorization ones — a resource must not reach
 * a connection a tool would refuse.
 */
class McpResourcesE2ETest extends AbstractMcpToolE2ETest {

    private static final String BUCKET = "mcp-resources-e2e";
    private static final String OTHER_BUCKET = "mcp-resources-e2e-other";

    @BeforeEach
    void seedBucket() {
        freshBucket(BUCKET);
    }

    @Test
    void theServerServesTheResourceTemplateItAdvertises() {
        String token = mint(seedUser("mcp-resources-list@example.com"), McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            assertThat(client.listResourceTemplates().resourceTemplates())
                    .extracting(McpSchema.ResourceTemplate::uriTemplate)
                    .containsExactly(McpObjectResources.TEMPLATE);
            assertThat(client.listResources().resources())
                    .as("a bucket can hold millions of objects; only the template is an answer")
                    .isEmpty();
        }
    }

    /** A key contains slashes and a URI template variable cannot, so the key travels encoded. */
    @Test
    void aTextObjectComesBackAsTextUnderItsEncodedKey() {
        Long userId = seedUser("mcp-resource-read@example.com");
        seedConnection(userId, "docs-store");
        put(BUCKET, "reports/q3.csv", "a,b\n1,2\n", "text/csv");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.ReadResourceResult result =
                    client.readResource(new McpSchema.ReadResourceRequest(uri("docs-store", "reports%2Fq3.csv")));

            assertThat(result.contents())
                    .singleElement()
                    .isInstanceOfSatisfying(McpSchema.TextResourceContents.class, text -> {
                        assertThat(text.text()).isEqualTo("a,b\n1,2\n");
                        assertThat(text.mimeType()).isEqualTo("text/csv");
                    });
        }
    }

    /** Anything not text is base64, because a resource has no link to hand back instead. */
    @Test
    void aBinaryObjectComesBackAsABlob() {
        Long userId = seedUser("mcp-resource-blob@example.com");
        seedConnection(userId, "blob-store");
        put(BUCKET, "photo.png", "not really a png", "image/png");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();
            McpSchema.ReadResourceResult result =
                    client.readResource(new McpSchema.ReadResourceRequest(uri("blob-store", "photo.png")));

            assertThat(result.contents())
                    .singleElement()
                    .isInstanceOfSatisfying(McpSchema.BlobResourceContents.class, blob -> {
                        assertThat(new String(Base64.getDecoder().decode(blob.blob())))
                                .isEqualTo("not really a png");
                        assertThat(blob.mimeType()).isEqualTo("image/png");
                    });
        }
    }

    /**
     * The rule the issue was filed on: another entry point is not an exemption. A token scoped to
     * one connection must reach no further through a resource URI than through a tool.
     */
    @Test
    void aResourceCannotReachAConnectionTheTokenWasNotGiven() {
        Long userId = seedUser("mcp-resource-scope@example.com");
        UUID reachable = seedConnection(userId, "given");
        seedConnection(userId, "withheld");
        put(BUCKET, "secret.txt", "s", "text/plain");
        String scopedToOne =
                mintScoped(userId, McpScope.READ.filePermissions(), McpTestAccess.scope(reachable, "", ""));

        try (McpSyncClient client = connect(scopedToOne)) {
            client.initialize();

            assertThatThrownBy(
                            () -> client.readResource(new McpSchema.ReadResourceRequest(uri("withheld", "secret.txt"))))
                    .hasMessageContaining("No connection called");

            assertThat(client.readResource(new McpSchema.ReadResourceRequest(uri("given", "secret.txt")))
                            .contents())
                    .as("positive control: the same shape must work for the connection it was given")
                    .hasSize(1);
        }
    }

    /**
     * The scope test above proves name resolution. This one proves the other gate: a token scoped
     * to one bucket must not reach another through a URI, which goes through authorize() rather
     * than through the listing.
     */
    @Test
    void aResourceCannotReachABucketOutsideTheTokensScope() {
        Long userId = seedUser("mcp-resource-bucket-scope@example.com");
        UUID connection = seedConnection(userId, "bucket-scoped");
        put(BUCKET, "in-scope.txt", "yes", "text/plain");
        freshBucket(OTHER_BUCKET);
        put(OTHER_BUCKET, "out-of-scope.txt", "no", "text/plain");
        String scoped =
                mintScoped(userId, McpScope.READ.filePermissions(), McpTestAccess.scope(connection, BUCKET, ""));

        try (McpSyncClient client = connect(scoped)) {
            client.initialize();

            assertThatThrownBy(() -> client.readResource(new McpSchema.ReadResourceRequest(
                            "s3://bucket-scoped/%s/out-of-scope.txt".formatted(OTHER_BUCKET))))
                    .as("the bucket half of a token's scope has to hold here too")
                    .isInstanceOf(Exception.class);

            assertThat(client.readResource(new McpSchema.ReadResourceRequest(uri("bucket-scoped", "in-scope.txt")))
                            .contents())
                    .hasSize(1);
        }
    }

    /**
     * Only '/' was ever exercised. A literal '+' is the one that tells a form-decoder from a
     * percent-decoder: URLDecoder maps it to a space, so a correctly encoded key would have read a
     * different object.
     */
    @Test
    void keysThatEncodingTreatsSpeciallySurviveTheRoundTrip() {
        Long userId = seedUser("mcp-resource-encoding@example.com");
        seedConnection(userId, "encoding-store");
        put(BUCKET, "a+b.txt", "plus", "text/plain");
        put(BUCKET, "a b.txt", "space", "text/plain");
        put(BUCKET, "résumé.txt", "accented", "text/plain");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            assertThat(textAt(client, "encoding-store", "a+b.txt")).isEqualTo("plus");
            assertThat(textAt(client, "encoding-store", "a b.txt")).isEqualTo("space");
            assertThat(textAt(client, "encoding-store", "résumé.txt")).isEqualTo("accented");
        }
    }

    /** The picker's point: the caller should not have to know the key before asking for it. */
    @Test
    void completingTheKeyListsWhatIsActuallyUnderThePrefixTyped() {
        Long userId = seedUser("mcp-resource-complete@example.com");
        seedConnection(userId, "complete-store");
        put(BUCKET, "reports/q3.csv", "a", "text/csv");
        put(BUCKET, "reports/q4.csv", "a", "text/csv");
        put(BUCKET, "photos/cat.png", "a", "image/png");
        String token = mint(userId, McpScope.READ);

        try (McpSyncClient client = connect(token)) {
            client.initialize();

            List<String> keys = client.completeCompletion(new McpSchema.CompleteRequest(
                            new McpSchema.ResourceReference(McpObjectResources.TEMPLATE),
                            new McpSchema.CompleteRequest.CompleteArgument("key", "reports%2F"),
                            null,
                            new McpSchema.CompleteRequest.CompleteContext(
                                    Map.of("connection", "complete-store", "bucket", BUCKET))))
                    .completion()
                    .values();

            assertThat(keys).containsExactly("reports%2Fq3.csv", "reports%2Fq4.csv");
        }
    }

    private static String textAt(McpSyncClient client, String connection, String key) {
        McpSchema.ReadResourceResult result = client.readResource(
                new McpSchema.ReadResourceRequest(McpObjectResources.uriFor(connection, BUCKET, key)));
        return ((McpSchema.TextResourceContents) result.contents().getFirst()).text();
    }

    private static String uri(String connection, String encodedKey) {
        return "s3://%s/%s/%s".formatted(connection, BUCKET, encodedKey);
    }
}
