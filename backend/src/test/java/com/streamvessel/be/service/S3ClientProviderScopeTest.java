package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * The scope is applied where a gateway is built from a stored connection, not at the call sites
 * that use one. Every S3-touching endpoint — web, MCP, CORS — resolves its gateway through here,
 * so a handler added later cannot reach the owner's credentials and forget to check the scope.
 */
class S3ClientProviderScopeTest {

    private final ConnectionSecrets connectionSecrets = mock(ConnectionSecrets.class);
    private final S3ClientProvider provider = new S3ClientProvider(connectionSecrets, new StorageEndpointPolicy(true));

    private S3ConnectionEntity connectionScopedTo(String bucketPath) {
        when(connectionSecrets.secretKeyOf(any())).thenReturn("secret");
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setAccessKey("k");
        connection.setServiceEndpoint("https://s3.example.com");
        connection.setBucketPath(bucketPath);
        return connection;
    }

    @Test
    void anUnscopedConnectionGetsItsGatewayUnwrapped() {
        StorageGateway gateway = provider.getStorageGateway(connectionScopedTo(null), null);

        assertThat(gateway).isNotInstanceOf(ScopedStorageGateway.class);
    }

    @Test
    void aScopedConnectionGetsAGatewayThatRefusesOutsideTheScope() {
        StorageGateway gateway = provider.getStorageGateway(connectionScopedTo("mybucket/team/"), null);

        assertThatThrownBy(() -> gateway.getObject("mybucket", "elsewhere/clip.mp4"))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining(ScopedStorageGateway.OUT_OF_SCOPE)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void aScopedConnectionRefusesAnotherBucketOnTheSameCredentials() {
        StorageGateway gateway = provider.getStorageGateway(connectionScopedTo("mybucket"), null);

        assertThatThrownBy(() -> gateway.getObject("other-bucket", "clip.mp4"))
                .isInstanceOf(ResponseStatusException.class);
    }

    // --- the one factory both surfaces build through -------------------------------------------

    /**
     * A whole-connection FULL share composes to a grant structurally equal to
     * {@code Grant.UNRESTRICTED}, so deciding the wrap from the composed grant's value would hand
     * a recipient the owner's raw gateway — no {@code Scoping.SHARE}, hence no presign ceiling and
     * no refusal of bucket administration. The question is who is calling.
     */
    @Test
    void aRecipientIsWrappedEvenWhenTheShareGrantsTheWholeConnection() {
        ConnectionAccess access = ConnectionAccess.asRecipient(
                connectionScopedTo(null), new Grant(List.of(new ShareScope("", "", SharePermission.FULL))), List.of());

        StorageGateway gateway = provider.getStorageGateway(access, Grant.UNRESTRICTED, null);

        assertThat(gateway)
                .isInstanceOfSatisfying(
                        ScopedStorageGateway.class,
                        recipient -> assertThat(recipient.masksOwnerAccount()).isTrue());
        assertThat(gateway.effectivePresignMinutes(7 * 24 * 60))
                .as("the share ceiling is what the wrapper is for")
                .isEqualTo(60);
    }

    /**
     * A visitor's gateway is the decorator even on an unscoped connection, since the decorator is
     * what masks the owner's account; it is narrowed to the link and composed with the
     * connection's scope, and reads under owner rules, with no recipient presign ceiling.
     */
    @Test
    void aVisitorIsAlwaysWrappedAndNarrowedToTheLinkUnderOwnerRules() {
        Grant link = new Grant(List.of(new ShareScope("mybucket", "", SharePermission.READ)));

        StorageGateway unscoped = provider.getVisitorGateway(connectionScopedTo(null), link);
        StorageGateway scoped = provider.getVisitorGateway(connectionScopedTo("mybucket/team/"), link);

        assertThat(unscoped)
                .isInstanceOfSatisfying(
                        ScopedStorageGateway.class,
                        visitor -> assertThat(visitor.masksOwnerAccount()).isTrue());
        assertThat(unscoped.effectivePresignMinutes(180)).isEqualTo(180);
        assertThatThrownBy(() -> unscoped.deleteObject("mybucket", "clip.mp4"))
                .isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> scoped.getObject("mybucket", "elsewhere/clip.mp4"))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining(ScopedStorageGateway.OUT_OF_SCOPE);
    }

    /**
     * An owner with no second restriction takes the plain path — an unscoped connection is the
     * only shape where that is observable, since a scoped one is wrapped either way.
     */
    @Test
    void anOwnerWithNoExtraRestrictionIsNotWrapped() {
        ConnectionAccess access = ConnectionAccess.asOwner(connectionScopedTo(null));

        StorageGateway gateway = provider.getStorageGateway(access, Grant.UNRESTRICTED, null);

        assertThat(gateway).isNotInstanceOf(ScopedStorageGateway.class);
    }

    /**
     * The extra is the <em>wider</em> of the two here, so only a genuine intersection refuses
     * outside the connection's own scope. An implementation that replaced rather than composed
     * would let this through.
     */
    @Test
    void anExtraRestrictionComposesWithTheConnectionScopeRatherThanReplacingIt() {
        ConnectionAccess access = ConnectionAccess.asOwner(connectionScopedTo("mybucket/team/"));
        Grant wholeBucket = new Grant(List.of(new ShareScope("mybucket", "", SharePermission.FULL)));

        StorageGateway gateway = provider.getStorageGateway(access, wholeBucket, null);

        assertThatThrownBy(() -> gateway.getObject("mybucket", "elsewhere/clip.mp4"))
                .as("the connection's own scope must survive the intersection")
                .isInstanceOf(ScopeDeniedException.class);
        assertThat(gateway.permissionAt("mybucket", "team/clip.mp4")).isEqualTo(SharePermission.FULL);
    }

    /** And narrower the other way round: the extra is what refuses. */
    @Test
    void anExtraRestrictionNarrowsAnOwnerInsideTheConnectionScope() {
        ConnectionAccess access = ConnectionAccess.asOwner(connectionScopedTo("mybucket/"));
        Grant tokenScope = new Grant(List.of(new ShareScope("mybucket", "team/", SharePermission.FULL)));

        StorageGateway gateway = provider.getStorageGateway(access, tokenScope, null);

        assertThatThrownBy(() -> gateway.getObject("mybucket", "elsewhere/clip.mp4"))
                .isInstanceOf(ScopeDeniedException.class);
    }
}
