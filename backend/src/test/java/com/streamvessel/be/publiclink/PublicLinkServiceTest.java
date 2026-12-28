package com.streamvessel.be.publiclink;

import static com.streamvessel.be.service.storage.OwnerAccountRefusals.ARN_REFUSAL;
import static com.streamvessel.be.service.storage.OwnerAccountRefusals.refusal;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.ListPageDto;
import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.publiclink.dto.CreatePublicLinkRequest;
import com.streamvessel.be.publiclink.dto.PublicFileLinkDto;
import com.streamvessel.be.publiclink.dto.PublicLinkDto;
import com.streamvessel.be.repository.ConnectionShareRepository;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.model.ListMode;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.util.Sha256;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.web.server.ResponseStatusException;

class PublicLinkServiceTest {

    private static final Instant NOW = Instant.parse("2026-11-03T12:00:00Z");
    private static final UUID CONNECTION_ID = UUID.randomUUID();
    private static final long OWNER_ID = 7L;

    private final PublicLinkRepository repository = mock(PublicLinkRepository.class);
    private final S3ConnectionService s3ConnectionService = mock(S3ConnectionService.class);
    private final S3ConnectionRepository s3ConnectionRepository = mock(S3ConnectionRepository.class);
    private final S3ClientProvider s3ClientProvider = mock(S3ClientProvider.class);
    private final S3Service s3Service = mock(S3Service.class);
    private final EncryptorService encryptor = mock(EncryptorService.class);
    private final StorageGateway gateway = mock(StorageGateway.class);
    private final ConnectionShareRepository shares = mock(ConnectionShareRepository.class);
    private Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
    private PublicLinkService service;
    private final User owner = new User();
    private final S3ConnectionEntity connection = new S3ConnectionEntity();

    @BeforeEach
    void setUp() {
        owner.setId(OWNER_ID);
        connection.setId(CONNECTION_ID);
        connection.setUserId(OWNER_ID);
        connection.setConnector(Connector.S3);
        when(s3ConnectionService.getConnection(OWNER_ID, CONNECTION_ID)).thenReturn(connection);
        when(s3ConnectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection));
        when(s3ClientProvider.getStorageGateway(any(S3ConnectionEntity.class), anyString()))
                .thenReturn(gateway);
        when(s3ClientProvider.getVisitorGateway(any(S3ConnectionEntity.class), any(Grant.class)))
                .thenReturn(gateway);
        when(gateway.effectivePresignMinutes(anyInt())).thenAnswer(asked -> asked.getArgument(0));
        when(encryptor.encrypt(anyString(), anyString())).thenAnswer(i -> "enc:" + i.getArgument(0));
        when(encryptor.decrypt(anyString(), anyString())).thenAnswer(i -> ((String) i.getArgument(0)).substring(4));
        when(repository.save(any(PublicLink.class))).thenAnswer(i -> {
            PublicLink link = i.getArgument(0);
            if (link.getId() == null) {
                link.setId(UUID.randomUUID());
            }
            return link;
        });
        build();
    }

    private void build() {
        service = new PublicLinkService(
                repository,
                s3ConnectionService,
                s3ConnectionRepository,
                s3ClientProvider,
                s3Service,
                encryptor,
                new BCryptPasswordEncoder(4),
                new UnlockLimiter(clock),
                shares,
                clock);
    }

    private PublicLinkDto create(String key, boolean folder, Integer days, String password) {
        return service.create(owner, new CreatePublicLinkRequest(CONNECTION_ID, "bucket", key, folder, days, password));
    }

    /** Makes the repository answer the token the way the database would. */
    private PublicLink stored(PublicLinkDto dto) {
        ArgumentCaptor<PublicLink> saved = ArgumentCaptor.forClass(PublicLink.class);
        verify(repository, org.mockito.Mockito.atLeastOnce()).save(saved.capture());
        PublicLink link = saved.getAllValues().stream()
                .filter(l -> l.getId().equals(dto.id()))
                .findFirst()
                .orElseThrow();
        when(repository.findByTokenHash(Sha256.hex(dto.token()))).thenReturn(Optional.of(link));
        when(repository.lockByIdAndUserId(link.getId(), link.getUserId())).thenReturn(Optional.of(link));
        return link;
    }

    @Test
    void createMintsAnUnguessableTokenStoredOnlyAsAHashAndCiphertext() {
        PublicLinkDto dto = create("docs/report.pdf", false, 7, null);

        PublicLink link = stored(dto);
        assertThat(dto.token()).startsWith("svpl_").hasSize(48);
        assertThat(link.getTokenHash()).isEqualTo(Sha256.hex(dto.token()));
        assertThat(link.getTokenCiphertext()).isNotEqualTo(dto.token());
        assertThat(link.getExpiresAt()).isEqualTo(NOW.plus(Duration.ofDays(7)));
        assertThat(link.getPasswordHash()).isNull();
        verify(s3Service).getObjectMetadata(gateway, "bucket", "docs/report.pdf");
    }

    @Test
    void createNormalisesAFolderToItsPrefixAndChecksItCanBeListed() {
        PublicLinkDto dto = create("photos", true, null, null);

        assertThat(dto.key()).isEqualTo("photos/");
        assertThat(dto.expiresAt()).isNull();
        verify(s3Service).listPage(gateway, "bucket", "photos/", ListMode.CHILDREN, 1, null);
    }

    @Test
    void createRefusesAFileLinkWithoutAKeyAndAShortPassword() {
        assertThatThrownBy(() -> create("", false, null, null))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
        assertThatThrownBy(() -> create("a.txt", false, null, "abc")).isInstanceOf(ResponseStatusException.class);
        verify(repository, never()).save(any());
    }

    @Test
    void createRefusesAConnectorTheBackendDoesNotReadThroughAGateway() {
        connection.setConnector(Connector.ZOOM);

        assertThatThrownBy(() -> create("a.txt", false, null, null)).isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void aFolderLinkReadsThroughAReadOnlyGrantOnItsPrefix() {
        PublicLinkDto dto = create("photos/", true, null, null);
        stored(dto);
        when(s3Service.listPage(
                        eq(gateway), eq("bucket"), eq("photos/sub/"), eq(ListMode.CHILDREN), anyInt(), isNull()))
                .thenReturn(new ListPageDto(
                        List.of(
                                new S3ObjectBrief("bucket", "photos/sub/", null, null),
                                new S3ObjectBrief("bucket", "photos/sub/deeper/", null, null),
                                new S3ObjectBrief("bucket", "photos/sub/a.jpg", 5L, Date.from(NOW))),
                        "next"));

        var page = service.list(dto.token(), null, "sub/", null);

        assertThat(page.items())
                .extracting(i -> i.path() + ":" + i.folder())
                .containsExactly("sub/deeper/:true", "sub/a.jpg:false");
        assertThat(page.nextContinuationToken()).isEqualTo("next");
        ArgumentCaptor<Grant> grant = ArgumentCaptor.forClass(Grant.class);
        verify(s3ClientProvider).getVisitorGateway(any(S3ConnectionEntity.class), grant.capture());
        assertThat(grant.getValue().allows("bucket", "photos/sub/a.jpg", SharePermission.READ))
                .isTrue();
        assertThat(grant.getValue().allows("bucket", "photos/sub/a.jpg", SharePermission.WRITE))
                .isFalse();
        assertThat(grant.getValue().allows("bucket", "photos-private/a.jpg", SharePermission.READ))
                .isFalse();
    }

    @Test
    void aFileLinkPresignsOnlyItsOwnKey() {
        PublicLinkDto dto = create("docs/report.pdf", false, null, null);
        stored(dto);
        when(s3Service.getPresignedLinkByKey(gateway, "bucket", "docs/report.pdf", PublicLinkService.LINK_MINUTES))
                .thenReturn("https://signed");

        assertThat(service.fileLink(dto.token(), null, "", false).url()).isEqualTo("https://signed");
        assertThatThrownBy(() -> service.fileLink(dto.token(), null, "other.pdf", false))
                .isInstanceOf(PublicLinkException.class);
        assertThatThrownBy(() -> service.list(dto.token(), null, "", null)).isInstanceOf(PublicLinkException.class);
    }

    /**
     * A visitor reads with the owner's credentials and holds no claim to the owner's account, so
     * every visitor read goes through the visitor gateway, which masks it; the owner's own gateway
     * serves only the owner's publish. A file link's grant is its bucket, read-only.
     */
    @Test
    void everyVisitorReadGoesThroughTheVisitorGateway() {
        PublicLinkDto file = create("docs/report.pdf", false, null, null);
        stored(file);
        when(s3Service.getObjectMetadata(gateway, "bucket", "docs/report.pdf"))
                .thenReturn(new ObjectMeta(Map.of("Content-Length", 1L), Map.of(), null));
        org.mockito.Mockito.clearInvocations(s3ClientProvider);

        service.info(file.token(), null);
        service.fileLink(file.token(), null, "", false);

        ArgumentCaptor<Grant> grant = ArgumentCaptor.forClass(Grant.class);
        verify(s3ClientProvider, org.mockito.Mockito.times(2))
                .getVisitorGateway(any(S3ConnectionEntity.class), grant.capture());
        verify(s3ClientProvider, never()).getStorageGateway(any(S3ConnectionEntity.class), anyString());
        assertThat(grant.getValue().allows("bucket", "docs/report.pdf", SharePermission.READ))
                .isTrue();
        assertThat(grant.getValue().allows("bucket", "docs/report.pdf", SharePermission.WRITE))
                .isFalse();
        assertThat(grant.getValue().allows("other-bucket", "docs/report.pdf", SharePermission.READ))
                .isFalse();
    }

    @Test
    void theOwnerPublishingALinkReadsAProviderRefusalWhole() {
        when(s3Service.getObjectMetadata(gateway, "bucket", "docs/report.pdf")).thenThrow(refusal());

        assertThatThrownBy(() -> create("docs/report.pdf", false, null, null))
                .isInstanceOfSatisfying(
                        StorageException.class,
                        e -> assertThat(e.providerError().message()).isEqualTo(ARN_REFUSAL));
    }

    /**
     * Keys that expire sooner cap the visitor's link. The lifetime is read once and the link signed
     * for it, so the answer is the lifetime the link got.
     */
    @Test
    void aFileLinkIsSignedForTheLifetimeItReports() {
        PublicLinkDto dto = create("docs/report.pdf", false, null, null);
        stored(dto);
        when(gateway.effectivePresignMinutes(PublicLinkService.LINK_MINUTES)).thenReturn(31);
        when(s3Service.getPresignedLinkByKey(gateway, "bucket", "docs/report.pdf", 31))
                .thenReturn("https://signed");
        when(s3Service.internalDownloadLinkMinutes(gateway)).thenReturn(33);
        when(s3Service.getInternalTabLink(gateway, "bucket", "docs/report.pdf", 33))
                .thenReturn("https://inline");

        assertThat(service.fileLink(dto.token(), null, "", false))
                .isEqualTo(new PublicFileLinkDto("https://signed", 31));
        assertThat(service.fileLink(dto.token(), null, "", true))
                .isEqualTo(new PublicFileLinkDto("https://inline", 33));
    }

    @Test
    void aFolderLinkPresignsAFileBelowIt() {
        PublicLinkDto dto = create("photos/", true, null, null);
        stored(dto);
        when(s3Service.internalDownloadLinkMinutes(gateway)).thenReturn(180);
        when(s3Service.getInternalTabLink(gateway, "bucket", "photos/a.jpg", 180))
                .thenReturn("https://inline");

        assertThat(service.fileLink(dto.token(), null, "a.jpg", true).url()).isEqualTo("https://inline");
        assertThatThrownBy(() -> service.fileLink(dto.token(), null, "sub/", false))
                .isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void noPathClimbsOutOfTheSharedFolderByADotSegment() {
        PublicLinkDto dto = create("photos/", true, null, null);
        stored(dto);

        for (String path : List.of("../secret.txt", "sub/../../secret.txt", "./a.jpg", "sub/..")) {
            assertThatThrownBy(() -> service.fileLink(dto.token(), null, path, false))
                    .as(path)
                    .isInstanceOf(ResponseStatusException.class);
        }
        assertThatThrownBy(() -> service.list(dto.token(), null, "../", null))
                .isInstanceOf(ResponseStatusException.class);
        verify(s3Service, never()).getPresignedLinkByKey(any(), anyString(), anyString(), anyInt());
    }

    @Test
    void anUnknownTokenIsNotFoundAndAnExpiredOneIsGone() {
        assertThatThrownBy(() -> service.info("svpl_nope", null))
                .isInstanceOfSatisfying(
                        PublicLinkException.class,
                        e -> assertThat(e.getStatus()).isEqualTo(HttpStatus.NOT_FOUND));
        assertThatThrownBy(() -> service.info("not-a-link", null)).isInstanceOf(PublicLinkException.class);

        PublicLinkDto dto = create("a.txt", false, 1, null);
        stored(dto);
        clock = Clock.fixed(NOW.plus(Duration.ofDays(1)), ZoneOffset.UTC);
        build();

        assertThatThrownBy(() -> service.info(dto.token(), null))
                .isInstanceOfSatisfying(PublicLinkException.class, e -> {
                    assertThat(e.getStatus()).isEqualTo(HttpStatus.GONE);
                    assertThat(e.getCode()).isEqualTo(PublicLinkException.EXPIRED);
                });
    }

    @Test
    void aLinkWhoseConnectionChangedHandsIsNotFound() {
        PublicLinkDto dto = create("a.txt", false, null, null);
        stored(dto);
        connection.setUserId(99L);

        assertThatThrownBy(() -> service.fileLink(dto.token(), null, "", false))
                .isInstanceOfSatisfying(
                        PublicLinkException.class,
                        e -> assertThat(e.getStatus()).isEqualTo(HttpStatus.NOT_FOUND));
    }

    @Test
    void aPasswordHidesTheNameAndEveryReadUntilItIsGiven() {
        PublicLinkDto dto = create("secret/plan.txt", false, null, "hunter22");
        stored(dto);
        when(s3Service.getObjectMetadata(gateway, "bucket", "secret/plan.txt"))
                .thenReturn(new ObjectMeta(Map.of("Content-Length", 12L), Map.of(), null));

        var locked = service.info(dto.token(), null);
        assertThat(locked.passwordRequired()).isTrue();
        assertThat(locked.name()).isNull();
        assertThatThrownBy(() -> service.fileLink(dto.token(), null, "", false))
                .isInstanceOfSatisfying(
                        PublicLinkException.class,
                        e -> assertThat(e.getCode()).isEqualTo(PublicLinkException.PASSWORD_REQUIRED));
        assertThatThrownBy(() -> service.unlock(dto.token(), "wrong", "1.2.3.4"))
                .isInstanceOfSatisfying(
                        PublicLinkException.class,
                        e -> assertThat(e.getCode()).isEqualTo(PublicLinkException.WRONG_PASSWORD));

        String grant = service.unlock(dto.token(), "hunter22", "1.2.3.4");
        var open = service.info(dto.token(), grant);

        assertThat(open.passwordRequired()).isFalse();
        assertThat(open.name()).isEqualTo("plan.txt");
        assertThat(open.size()).isEqualTo(12L);
        assertThat(service.info(dto.token(), grant + "x").passwordRequired()).isTrue();
        assertThat(service.info(dto.token(), "9999999999.forged").passwordRequired())
                .isTrue();
    }

    @Test
    void aGrantExpires() {
        PublicLinkDto dto = create("a.txt", false, null, "hunter22");
        stored(dto);
        String grant = service.unlock(dto.token(), "hunter22", "1.2.3.4");

        clock = Clock.fixed(NOW.plus(PublicLinkService.GRANT_LIFETIME), ZoneOffset.UTC);
        build();

        assertThat(service.info(dto.token(), grant).passwordRequired()).isTrue();
    }

    @Test
    void wrongPasswordsAreLimitedPerAddress() {
        PublicLinkDto dto = create("a.txt", false, null, "hunter22");
        stored(dto);
        for (int i = 0; i < UnlockLimiter.FAILURES_PER_ADDRESS; i++) {
            assertThatThrownBy(() -> service.unlock(dto.token(), "wrong", "1.2.3.4"))
                    .isInstanceOf(PublicLinkException.class);
        }

        assertThatThrownBy(() -> service.unlock(dto.token(), "hunter22", "1.2.3.4"))
                .isInstanceOfSatisfying(PublicLinkException.class, e -> {
                    assertThat(e.getStatus()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
                    assertThat(e.getRetryAfterSeconds()).isPositive();
                });
        assertThat(service.unlock(dto.token(), "hunter22", "5.6.7.8")).isNotBlank();
    }

    @Test
    void theOwnerListsTheirLinksWithTheTokenToCopyAgainAndRevokesOnlyTheirOwn() {
        PublicLinkDto dto = create("a.txt", false, null, null);
        PublicLink link = stored(dto);
        when(repository.findAllByUserIdOrderByCreatedAtDesc(OWNER_ID)).thenReturn(List.of(link));
        when(shares.countByPublicLinkIds(List.of(link.getId())))
                .thenReturn(List.of(new com.streamvessel.be.repository.PublicLinkAddCount(link.getId(), 2)));
        when(repository.lockByIdAndUserId(link.getId(), OWNER_ID)).thenReturn(Optional.of(link));

        assertThat(service.list(owner, null)).extracting(PublicLinkDto::token).containsExactly(dto.token());
        assertThat(service.list(owner, null))
                .extracting(PublicLinkDto::addedCount)
                .containsExactly(2L);

        service.revoke(owner, link.getId());
        verify(shares).deleteAllByPublicLinkId(link.getId());
        verify(repository).delete(link);
        assertThatThrownBy(() -> service.revoke(owner, UUID.randomUUID())).isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void theNameOfTheWholeBucketIsTheBucket() {
        assertThat(PublicLinkService.nameOf("", "bucket")).isEqualTo("bucket");
        assertThat(PublicLinkService.nameOf("a/b/", "bucket")).isEqualTo("b");
        assertThat(PublicLinkService.nameOf("a/c.txt", "bucket")).isEqualTo("c.txt");
    }

    // ---- adding a link to a visitor's account ----

    private User visitor() {
        User user = new User();
        user.setId(42L);
        user.setEmail("Ana@Example.com");
        return user;
    }

    @Test
    void addingAFolderLinkMakesAReadShareOfItsFolderThatEndsWithTheLink() {
        PublicLinkDto dto = create("photos/", true, 7, null);
        PublicLink link = stored(dto);
        when(shares.saveAndFlush(any(ConnectionShareEntity.class))).thenAnswer(i -> i.getArgument(0));

        var added = service.add(visitor(), dto.token(), null);

        assertThat(added.connectionId()).isEqualTo(CONNECTION_ID);
        assertThat(added.keyPrefix()).isEqualTo("photos/");
        assertThat(added.owned()).isFalse();
        ArgumentCaptor<ConnectionShareEntity> saved = ArgumentCaptor.forClass(ConnectionShareEntity.class);
        verify(shares).saveAndFlush(saved.capture());
        ConnectionShareEntity share = saved.getValue();
        assertThat(share.getRecipientEmail()).isEqualTo("ana@example.com");
        assertThat(share.getOwnerUserId()).isEqualTo(OWNER_ID);
        assertThat(share.getBucket()).isEqualTo("bucket");
        assertThat(share.getKeyPrefix()).isEqualTo("photos/");
        assertThat(share.getPermission()).isEqualTo(SharePermission.READ);
        assertThat(share.getPublicLinkId()).isEqualTo(link.getId());
        assertThat(share.getExpiresAt()).isEqualTo(link.getExpiresAt());
    }

    @Test
    void addingTheSameLinkTwiceAnswersTheSameShare() {
        PublicLinkDto dto = create("photos/", true, null, null);
        PublicLink link = stored(dto);
        ConnectionShareEntity mine = new ConnectionShareEntity();
        mine.setPublicLinkId(link.getId());
        when(shares.findByConnectionIdAndRecipientEmailAndBucketAndKeyPrefix(
                        CONNECTION_ID, "ana@example.com", "bucket", "photos/"))
                .thenReturn(Optional.of(mine));

        assertThat(service.add(visitor(), dto.token(), null).keyPrefix()).isEqualTo("photos/");
        verify(shares, never()).saveAndFlush(any());
    }

    @Test
    void aScopeTheOwnerAlreadyGrantedByEmailIsLeftAlone() {
        PublicLinkDto dto = create("photos/", true, null, null);
        stored(dto);
        when(shares.findByConnectionIdAndRecipientEmailAndBucketAndKeyPrefix(
                        CONNECTION_ID, "ana@example.com", "bucket", "photos/"))
                .thenReturn(Optional.of(new ConnectionShareEntity()));

        assertThatThrownBy(() -> service.add(visitor(), dto.token(), null))
                .isInstanceOfSatisfying(PublicLinkException.class, e -> {
                    assertThat(e.getStatus()).isEqualTo(HttpStatus.CONFLICT);
                    assertThat(e.getCode()).isEqualTo(PublicLinkException.ALREADY_SHARED);
                });
        verify(shares, never()).saveAndFlush(any());
    }

    /** A share stored against "" would match every account with no email. */
    @Test
    void aVisitorWithNoEmailCannotAddAFolderLink() {
        PublicLinkDto dto = create("photos/", true, null, null);
        stored(dto);
        User noEmail = new User();
        noEmail.setId(43L);

        assertThatThrownBy(() -> service.add(noEmail, dto.token(), null))
                .isInstanceOfSatisfying(PublicLinkException.class, e -> {
                    assertThat(e.getStatus()).isEqualTo(HttpStatus.CONFLICT);
                    assertThat(e.getCode()).isEqualTo(PublicLinkException.EMAIL_REQUIRED);
                });
        verify(shares, never()).saveAndFlush(any());
    }

    @Test
    void anAddTakesTheLinksLockSoARevokeCannotSlipBetweenItsReadAndItsInsert() {
        PublicLinkDto dto = create("photos/", true, null, null);
        PublicLink link = stored(dto);
        when(repository.lockByIdAndUserId(link.getId(), OWNER_ID)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.add(visitor(), dto.token(), null))
                .isInstanceOfSatisfying(
                        PublicLinkException.class,
                        e -> assertThat(e.getCode()).isEqualTo(PublicLinkException.NOT_FOUND));
        verify(shares, never()).saveAndFlush(any());
    }

    @Test
    void aShareLeftByAnotherLinkThatExpiredIsTakenOverByTheNewOne() {
        PublicLinkDto dto = create("photos/", true, null, null);
        PublicLink link = stored(dto);
        ConnectionShareEntity stale = new ConnectionShareEntity();
        stale.setPublicLinkId(UUID.randomUUID());
        stale.setExpiresAt(NOW.minusSeconds(1));
        when(shares.findByConnectionIdAndRecipientEmailAndBucketAndKeyPrefix(
                        CONNECTION_ID, "ana@example.com", "bucket", "photos/"))
                .thenReturn(Optional.of(stale));
        when(shares.saveAndFlush(any(ConnectionShareEntity.class))).thenAnswer(i -> i.getArgument(0));

        assertThat(service.add(visitor(), dto.token(), null).owned()).isFalse();
        verify(shares).saveAndFlush(stale);
        assertThat(stale.getPublicLinkId()).isEqualTo(link.getId());
        assertThat(stale.getExpiresAt()).isNull();
    }

    @Test
    void aFileLinkCannotBeAddedSinceAShareWouldExposeItsNeighbours() {
        PublicLinkDto dto = create("docs/report.pdf", false, null, null);
        stored(dto);

        assertThatThrownBy(() -> service.add(visitor(), dto.token(), null))
                .isInstanceOfSatisfying(
                        PublicLinkException.class,
                        e -> assertThat(e.getCode()).isEqualTo(PublicLinkException.FILE_LINK));
    }

    @Test
    void theOwnerAddingTheirOwnLinkIsToldItIsTheirs() {
        PublicLinkDto dto = create("photos/", true, null, null);
        stored(dto);

        assertThat(service.add(owner, dto.token(), null).owned()).isTrue();
        verify(shares, never()).saveAndFlush(any());
    }

    @Test
    void aPasswordLinkIsAddedOnlyWithTheGrantItsPasswordBought() {
        PublicLinkDto dto = create("photos/", true, null, "hunter22");
        stored(dto);
        when(shares.saveAndFlush(any(ConnectionShareEntity.class))).thenAnswer(i -> i.getArgument(0));

        assertThatThrownBy(() -> service.add(visitor(), dto.token(), null))
                .isInstanceOfSatisfying(
                        PublicLinkException.class,
                        e -> assertThat(e.getCode()).isEqualTo(PublicLinkException.PASSWORD_REQUIRED));
        String grant = service.unlock(dto.token(), "hunter22", "1.2.3.4");
        assertThat(service.add(visitor(), dto.token(), grant).owned()).isFalse();
    }

    @Test
    void anAzureConnectionPublishesAndSaysMcpDoesNotReachIt() {
        PublicLinkDto onS3 = create("photos/", true, null, null);
        stored(onS3);
        assertThat(service.info(onS3.token(), null).mcp()).isTrue();

        connection.setConnector(Connector.AZURE);
        PublicLinkDto onAzure = create("photos/", true, null, null);
        stored(onAzure);
        assertThat(service.info(onAzure.token(), null).mcp()).isFalse();
    }
}
