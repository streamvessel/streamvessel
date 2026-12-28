package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.storage.ClientLeaser;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.V2StorageGateway;
import java.lang.reflect.Field;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;
import software.amazon.awssdk.regions.Region;

class S3ClientProviderRoleTest {

    /** Custom endpoint, so presigning is local: no GetBucketLocation, no network. */
    private static final String ENDPOINT = "http://127.0.0.1:9000";

    private static final String ROLE = "arn:aws:iam::123456789012:role/SV";
    private static final Pattern EXPIRES = Pattern.compile("X-Amz-Expires=(\\d+)");

    private final ConnectionSecrets connectionSecrets = mock(ConnectionSecrets.class);
    private final RoleSessionOpener roleSessionOpener = mock(RoleSessionOpener.class);
    private final AtomicInteger sessionsClosed = new AtomicInteger();
    private final S3ClientProvider provider = new S3ClientProvider(
            connectionSecrets, new StorageEndpointPolicy(true), null, roleSessionOpener, null, Clock.systemUTC());

    private S3ConnectionEntity connection() {
        when(connectionSecrets.secretKeyOf(any())).thenReturn("secret");
        when(roleSessionOpener.keysFor(any(), any(), any(), any())).thenCallRealMethod();
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(UUID.randomUUID());
        connection.setAccessKey("k");
        connection.setServiceEndpoint(ENDPOINT);
        return connection;
    }

    private S3ConnectionEntity onARoleExpiringIn(Duration remaining) {
        S3ConnectionEntity connection = connection();
        connection.setAssumeRole(true);
        connection.setRoleArn(ROLE);
        connection.setExternalId("ext");
        when(roleSessionOpener.open(any(), any(), any(), any(), any()))
                .thenAnswer(call -> new S3ClientProvider.ConnectionCredentials(
                        () -> AwsSessionCredentials.builder()
                                .accessKeyId("temp-key")
                                .secretAccessKey("temp-secret")
                                .sessionToken("temp-token")
                                .expirationTime(Instant.now().plus(remaining))
                                .build(),
                        sessionsClosed::incrementAndGet));
        return connection;
    }

    private static long expiresSecondsOf(String presignedUrl) {
        Matcher matcher = EXPIRES.matcher(presignedUrl);
        assertThat(matcher.find())
                .as("presigned URL declares no lifetime: %s", presignedUrl)
                .isTrue();
        return Long.parseLong(matcher.group(1));
    }

    @Test
    void aDownloadLinkIsCutBackToWhatTheSessionHasLeft() {
        StorageGateway gateway = provider.getStorageGateway(onARoleExpiringIn(Duration.ofMinutes(30)), null);

        String url = gateway.presignGet("bucket", "clip.mp4", 180, null, null);

        assertThat(expiresSecondsOf(url))
                .isBetween(
                        Duration.ofMinutes(28).toSeconds(),
                        Duration.ofMinutes(30).toSeconds());
    }

    /** Part URLs are signed for twelve hours, which no default role session survives. */
    @Test
    void anUploadPartUrlIsCutBackTheSameWay() {
        StorageGateway gateway = provider.getStorageGateway(onARoleExpiringIn(Duration.ofHours(1)), null);

        String url = gateway.presignUploadPart("bucket", "clip.mp4", "upload-1", 1, 720);

        assertThat(expiresSecondsOf(url))
                .isLessThanOrEqualTo(Duration.ofHours(1).toSeconds());
    }

    @Test
    void aShorterRequestIsLeftAloneWhenTheSessionOutlivesIt() {
        StorageGateway gateway = provider.getStorageGateway(onARoleExpiringIn(Duration.ofHours(12)), null);

        String url = gateway.presignPut("bucket", "clip.mp4", 15);

        assertThat(expiresSecondsOf(url)).isEqualTo(Duration.ofMinutes(15).toSeconds());
    }

    /** A key pair does not expire, so it caps nothing — the behaviour every existing connection has. */
    @Test
    void aConnectionOnItsOwnKeyPairSignsForExactlyWhatWasAsked() {
        StorageGateway gateway = provider.getStorageGateway(connection(), null);

        String url = gateway.presignGet("bucket", "clip.mp4", 180, null, null);

        assertThat(expiresSecondsOf(url)).isEqualTo(Duration.ofMinutes(180).toSeconds());
    }

    @Test
    void aConnectionWithNoRoleNeverReachesSts() {
        provider.getStorageGateway(connection(), null);

        verify(roleSessionOpener, never()).open(any(), any(), any(), any(), any());
    }

    @Test
    void theSwitchWithoutAnArnStillAssumesARole() {
        S3ConnectionEntity connection = onARoleExpiringIn(Duration.ofHours(1));
        connection.setRoleArn(null);

        leaseFrom(provider.getStorageGateway(connection, null));

        verify(roleSessionOpener).open(any(), argThat(role -> role.roleArn() == null), any(), any(), any());
    }

    @Test
    void theSwitchOffIsNoRole() {
        S3ConnectionEntity connection = connection();
        connection.setRoleArn(ROLE);

        leaseFrom(provider.getStorageGateway(connection, null));

        verify(roleSessionOpener, never()).open(any(), any(), any(), any(), any());
    }

    @Test
    void theRoleIsAssumedWithTheConnectionsOwnKeyPairAndExternalId() {
        // Clients are built on a gateway's first call, when it leases one, not when it is made.
        provider.getStorageGateway(onARoleExpiringIn(Duration.ofHours(1)), null)
                .presignGet("bucket", "clip.mp4", 5, null, null);

        verify(roleSessionOpener)
                .open(
                        argThat(keyPair -> keyPair.accessKeyId().equals("k")
                                && keyPair.secretAccessKey().equals("secret")),
                        argThat(role -> role.roleArn().equals(ROLE) && "ext".equals(role.externalId())),
                        any(Region.class),
                        any(),
                        any());
    }

    /** The cap must survive the region-correcting wrapper a custom endpoint's lease is handed out in. */
    @Test
    void aChosenRegionOnACustomEndpointIsCappedToo() {
        S3ConnectionEntity connection = onARoleExpiringIn(Duration.ofMinutes(30));
        connection.setRegion("eu-cz-1");

        String url = provider.getStorageGateway(connection, null).presignGet("bucket", "clip.mp4", 180, null, null);

        assertThat(expiresSecondsOf(url))
                .isLessThanOrEqualTo(Duration.ofMinutes(30).toSeconds());
    }

    @Test
    void aCustomEndpointWithNoStsEndpointAsksItsOwnEndpoint() {
        leaseFrom(provider.getStorageGateway(onARoleExpiringIn(Duration.ofHours(1)), null));

        verify(roleSessionOpener).open(any(), argThat(role -> role.stsEndpoint() == null), any(), any(), eq(ENDPOINT));
    }

    /** Off AWS, STS on the storage's own address signs for the region the user chose for it. */
    @Test
    void aCustomEndpointsChosenRegionIsTheRegionStsIsAskedIn() {
        S3ConnectionEntity connection = onARoleExpiringIn(Duration.ofHours(1));
        connection.setRegion("eu-cz-1");

        leaseFrom(provider.getStorageGateway(connection, null));

        verify(roleSessionOpener).open(any(), any(), eq(Region.of("eu-cz-1")), any(), eq(ENDPOINT));
    }

    /** Bucket creation builds its own regional gateway; it must not drop back to the key pair. */
    @Test
    void theRegionalGatewayAssumesTheRoleToo() {
        S3ConnectionEntity connection = onARoleExpiringIn(Duration.ofHours(1));
        connection.setServiceEndpoint("");

        leaseFrom(provider.getRegionalStorageGateway(connection, "eu-west-2"));

        verify(roleSessionOpener)
                .open(any(), argThat(role -> role.roleArn().equals(ROLE)), any(Region.class), any(), isNull());
    }

    /** CloudWatch signs as the role too, on the session the connection's S3 client already holds. */
    @Test
    void anotherServicesCredentialsShareTheConnectionsSession() {
        S3ConnectionEntity connection = onARoleExpiringIn(Duration.ofHours(1));
        leaseFrom(provider.getStorageGateway(connection, null));

        try (S3ClientProvider.ConnectionCredentials credentials = provider.credentialsFor(connection)) {
            assertThat(credentials.provider().resolveCredentials().accessKeyId())
                    .isEqualTo("temp-key");
        }
        verify(roleSessionOpener, times(1)).open(any(), any(), any(), any(), any());
        assertThat(sessionsClosed).hasValue(0);
    }

    @Test
    void anotherServicesCredentialsAreTheKeyPairWithoutARole() {
        try (S3ClientProvider.ConnectionCredentials credentials = provider.credentialsFor(connection())) {
            assertThat(credentials.provider().resolveCredentials().accessKeyId())
                    .isEqualTo("k");
        }
        verify(roleSessionOpener, never()).open(any(), any(), any(), any(), any());
    }

    /** The provider is what renews a session, so one per request would call AssumeRole each time. */
    @Test
    void requestsOnOneConnectionShareOneSession() {
        S3ConnectionEntity connection = onARoleExpiringIn(Duration.ofHours(1));

        leaseFrom(provider.getStorageGateway(connection, null));
        leaseFrom(provider.getStorageGateway(connection, null));

        verify(roleSessionOpener, times(1)).open(any(), any(), any(), any(), any());
    }

    /** A pre-save test's throwaway session name must not become the saved connection's identity. */
    @Test
    void aSavedConnectionDoesNotInheritTheSessionItsPreSaveTestOpened() {
        S3ConnectionEntity connection = onARoleExpiringIn(Duration.ofHours(1));
        AssumeRole unsaved = new AssumeRole(ROLE, "ext", null, AssumeRole.sessionNameFor(null));

        leaseFrom(provider.createGeneralGateway("k", "secret", ENDPOINT, null, unsaved));
        leaseFrom(provider.getStorageGateway(connection, null));

        verify(roleSessionOpener, times(2)).open(any(), any(), any(), any(), any());
    }

    @Test
    void closingTheClientClosesItsSession() {
        leaseFrom(provider.getStorageGateway(onARoleExpiringIn(Duration.ofHours(1)), null));

        provider.shutdown();

        assertThat(sessionsClosed).hasValue(1);
    }

    /** Every caller that reports a link's lifetime asks this, so it must know the session's cap. */
    @Test
    void theReportedLinkLifetimeIsTheCappedOne() {
        StorageGateway gateway = provider.getStorageGateway(onARoleExpiringIn(Duration.ofMinutes(30)), null);

        assertThat(gateway.effectivePresignMinutes(180)).isBetween(28, 30);
    }

    @Test
    void aScopedGatewayReportsTheSessionCapToo() {
        S3ConnectionEntity connection = onARoleExpiringIn(Duration.ofMinutes(30));
        connection.setBucketPath("mybucket/team/");

        assertThat(provider.getStorageGateway(connection, null).effectivePresignMinutes(180))
                .isBetween(28, 30);
    }

    /** A role decides who the caller is; the scope decides where they may go. Both, not either. */
    @Test
    void aScopedConnectionOnARoleIsStillScoped() {
        S3ConnectionEntity connection = onARoleExpiringIn(Duration.ofHours(1));
        connection.setBucketPath("mybucket/team/");

        assertThat(provider.getStorageGateway(connection, null)).isInstanceOf(ScopedStorageGateway.class);
    }

    /** Builds the gateway's client, as its first call would, without a request that leaves the box. */
    private static void leaseFrom(StorageGateway gateway) {
        try {
            Field field = V2StorageGateway.class.getDeclaredField("leaser");
            field.setAccessible(true);
            ((ClientLeaser) field.get(gateway)).lease().close();
        } catch (ReflectiveOperationException e) {
            throw new AssertionError(e);
        }
    }
}
