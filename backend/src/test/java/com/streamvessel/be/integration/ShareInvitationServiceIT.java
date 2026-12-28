package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.repository.ShareInvitationRepository;
import com.streamvessel.be.repository.entity.InvitationStatus;
import com.streamvessel.be.repository.entity.ShareInvitationEntity;
import com.streamvessel.be.service.share.ShareInvitationService;
import com.streamvessel.be.service.share.ShareProperties;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.test.context.ActiveProfiles;

/**
 * The three invitation writes against real PostgreSQL: each row-count outcome lives inside
 * {@code @Query} text, so a mock-backed test cannot go red when that text is mutated. Mirrors
 * {@code ConnectionShareConcurrencyIT}'s pattern for racing REQUIRES_NEW writes.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class ShareInvitationServiceIT extends AbstractPostgresIT {

    private static final Long OWNER_ID = 424242L;
    private static final String RECIPIENT = "invitee@example.com";

    @Autowired
    private ShareInvitationService invitationService;

    @Autowired
    private ShareInvitationRepository invitationRepository;

    @Autowired
    private ShareProperties properties;

    @Autowired
    private Clock clock;

    private UUID connectionId;

    private Logger logger;
    private Level originalLevel;
    private ListAppender<ILoggingEvent> events;

    @BeforeEach
    void setUp() {
        invitationRepository.deleteAll();
        connectionId = UUID.randomUUID();
    }

    @BeforeEach
    void attachLogCapture() {
        logger = (Logger) LoggerFactory.getLogger(ShareInvitationService.class);
        originalLevel = logger.getLevel();
        logger.setLevel(Level.DEBUG);
        events = startedAppenderOn(logger);
    }

    private static ListAppender<ILoggingEvent> startedAppenderOn(Logger target) {
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        target.addAppender(appender);
        return appender;
    }

    @AfterEach
    void detachLogCapture() {
        logger.detachAppender(events);
        logger.setLevel(originalLevel);
    }

    @Test
    void aFirstGrantInsertsAPendingInvitation() {
        boolean inserted = invitationService.grant(OWNER_ID, connectionId, RECIPIENT);

        assertThat(inserted).isTrue();
        ShareInvitationEntity row = invitationRepository
                .findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT)
                .orElseThrow();
        assertThat(row.getStatus()).isEqualTo(InvitationStatus.PENDING);
        assertThat(row.getInvitationCount()).isEqualTo((short) 1);
        assertThat(row.getOwnerUserId()).isEqualTo(OWNER_ID);
        assertThat(row.getAcceptedAt()).isNull();
        assertThat(row.getRespondedAt()).isNull();
    }

    @Test
    void aGrantToAPendingPairChangesNothing() {
        invitationService.grant(OWNER_ID, connectionId, RECIPIENT);

        boolean inserted = invitationService.grant(OWNER_ID, connectionId, RECIPIENT);

        assertThat(inserted).isFalse();
        ShareInvitationEntity after = invitationRepository
                .findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT)
                .orElseThrow();
        assertThat(after.getStatus()).isEqualTo(InvitationStatus.PENDING);
        assertThat(after.getInvitationCount()).isEqualTo((short) 1);
        assertThat(invitationRepository.findAll()).hasSize(1);
    }

    @Test
    void aGrantToAnAcceptedPairChangesNothing() {
        invitationService.grant(OWNER_ID, connectionId, RECIPIENT);
        invitationService.accept(connectionId, RECIPIENT);
        Instant acceptedAt = invitationRepository
                .findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT)
                .orElseThrow()
                .getAcceptedAt();

        boolean inserted = invitationService.grant(OWNER_ID, connectionId, RECIPIENT);

        assertThat(inserted).isFalse();
        ShareInvitationEntity after = invitationRepository
                .findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT)
                .orElseThrow();
        assertThat(after.getStatus()).isEqualTo(InvitationStatus.ACCEPTED);
        assertThat(after.getAcceptedAt()).isEqualTo(acceptedAt);
        assertThat(after.getInvitationCount()).isEqualTo((short) 1);
        assertThat(invitationRepository.findAll()).hasSize(1);
    }

    @Test
    void aGrantToADeclinedPairReOffersItAndCountsIt() {
        invitationService.grant(OWNER_ID, connectionId, RECIPIENT);
        invitationService.decline(connectionId, RECIPIENT);

        boolean inserted = invitationService.grant(OWNER_ID, connectionId, RECIPIENT);

        // A grant's re-offer is silent: only the owner's resend mails it.
        assertThat(inserted).isFalse();
        ShareInvitationEntity after = invitationRepository
                .findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT)
                .orElseThrow();
        assertThat(after.getStatus()).isEqualTo(InvitationStatus.PENDING);
        assertThat(after.getInvitationCount()).isEqualTo((short) 2);
        assertThat(after.getRespondedAt()).isNull();
        assertThat(invitationRepository.findAll()).hasSize(1);
    }

    @Test
    void acceptingStampsAcceptedAtOnce() {
        invitationService.grant(OWNER_ID, connectionId, RECIPIENT);

        boolean accepted = invitationService.accept(connectionId, RECIPIENT);

        assertThat(accepted).isTrue();
        ShareInvitationEntity row = invitationRepository
                .findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT)
                .orElseThrow();
        assertThat(row.getStatus()).isEqualTo(InvitationStatus.ACCEPTED);
        assertThat(row.getAcceptedAt()).isNotNull();
        assertThat(row.getRespondedAt()).isNotNull();
    }

    @Test
    void acceptingAgainKeepsTheFirstAcceptedAt() throws InterruptedException {
        invitationService.grant(OWNER_ID, connectionId, RECIPIENT);
        invitationService.accept(connectionId, RECIPIENT);
        Instant firstAcceptedAt = invitationRepository
                .findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT)
                .orElseThrow()
                .getAcceptedAt();
        // Lets the clock move so a COALESCE that quietly re-stamped would be observable.
        Thread.sleep(5);

        boolean accepted = invitationService.accept(connectionId, RECIPIENT);

        assertThat(accepted).isTrue();
        ShareInvitationEntity row = invitationRepository
                .findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT)
                .orElseThrow();
        assertThat(row.getAcceptedAt()).isEqualTo(firstAcceptedAt);
    }

    @Test
    void aDeclinedInvitationCannotBeAccepted() {
        invitationService.grant(OWNER_ID, connectionId, RECIPIENT);
        invitationService.decline(connectionId, RECIPIENT);

        boolean accepted = invitationService.accept(connectionId, RECIPIENT);

        assertThat(accepted).isFalse();
        ShareInvitationEntity row = invitationRepository
                .findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT)
                .orElseThrow();
        assertThat(row.getStatus()).isEqualTo(InvitationStatus.DECLINED);
        assertThat(row.getAcceptedAt()).isNull();
    }

    @Test
    void decliningFromAcceptedLeavesAcceptedAtIntact() {
        invitationService.grant(OWNER_ID, connectionId, RECIPIENT);
        invitationService.accept(connectionId, RECIPIENT);
        Instant acceptedAt = invitationRepository
                .findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT)
                .orElseThrow()
                .getAcceptedAt();

        boolean declined = invitationService.decline(connectionId, RECIPIENT);

        assertThat(declined).isTrue();
        ShareInvitationEntity row = invitationRepository
                .findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT)
                .orElseThrow();
        assertThat(row.getStatus()).isEqualTo(InvitationStatus.DECLINED);
        assertThat(row.getAcceptedAt()).isEqualTo(acceptedAt);
    }

    @Test
    void theCeilingRefusesSilentlyAndWritesNoInvitation() {
        int max = properties.maxInvitationsPerPair();
        ShareInvitationEntity atCeiling = new ShareInvitationEntity();
        atCeiling.setConnectionId(connectionId);
        atCeiling.setRecipientEmail(RECIPIENT);
        atCeiling.setOwnerUserId(OWNER_ID);
        atCeiling.setStatus(InvitationStatus.DECLINED);
        atCeiling.setCreatedAt(Instant.now());
        atCeiling.setRespondedAt(Instant.now());
        atCeiling.setInvitationCount((short) max);
        invitationRepository.saveAndFlush(atCeiling);

        boolean inserted = invitationService.grant(OWNER_ID, connectionId, RECIPIENT);

        assertThat(inserted).isFalse();
        ShareInvitationEntity after = invitationRepository
                .findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT)
                .orElseThrow();
        assertThat(after.getStatus()).isEqualTo(InvitationStatus.DECLINED);
        assertThat(after.getInvitationCount()).isEqualTo((short) max);
        assertThat(invitationRepository.findAll()).hasSize(1);
    }

    @Test
    void theCeilingRefusalIsLoggedAtWarn() {
        int max = properties.maxInvitationsPerPair();
        ShareInvitationEntity atCeiling = new ShareInvitationEntity();
        atCeiling.setConnectionId(connectionId);
        atCeiling.setRecipientEmail(RECIPIENT);
        atCeiling.setOwnerUserId(OWNER_ID);
        atCeiling.setStatus(InvitationStatus.DECLINED);
        atCeiling.setCreatedAt(Instant.now());
        atCeiling.setRespondedAt(Instant.now());
        atCeiling.setInvitationCount((short) max);
        invitationRepository.saveAndFlush(atCeiling);
        // A fresh instance, not the shared bean: ceilingRefusalLog throttles to one WARN a minute
        // and is reused across this whole test class, so the shared bean's state would depend on
        // execution order and wall-clock timing.
        ShareInvitationService freshService = new ShareInvitationService(invitationRepository, properties, clock);

        freshService.grant(OWNER_ID, connectionId, RECIPIENT);

        List<ILoggingEvent> warnings = events.list.stream()
                .filter(event -> event.getLevel() == Level.WARN)
                .toList();
        assertThat(warnings).hasSize(1);
        assertThat(warnings.get(0).getFormattedMessage()).doesNotContain(RECIPIENT);
    }

    @Test
    void twoConcurrentFirstGrantsLandOnOneRow() throws Exception {
        try (ExecutorService pool = Executors.newFixedThreadPool(2)) {
            List<Future<Boolean>> results = pool.invokeAll(List.of(
                    () -> invitationService.grant(OWNER_ID, connectionId, RECIPIENT),
                    () -> invitationService.grant(OWNER_ID, connectionId, RECIPIENT)));
            long inserted =
                    results.stream().filter(ShareInvitationServiceIT::get).count();
            assertThat(inserted).isEqualTo(1);
        }
        List<ShareInvitationEntity> rows = invitationRepository.findAll();
        assertThat(rows).hasSize(1);
        assertThat(rows.get(0).getInvitationCount()).isEqualTo((short) 1);
    }

    @Test
    void twoConcurrentReOffersIncrementExactlyOnce() throws Exception {
        invitationService.grant(OWNER_ID, connectionId, RECIPIENT);
        invitationService.decline(connectionId, RECIPIENT);

        try (ExecutorService pool = Executors.newFixedThreadPool(2)) {
            List<Future<Boolean>> results = pool.invokeAll(List.of(
                    () -> invitationService.grant(OWNER_ID, connectionId, RECIPIENT),
                    () -> invitationService.grant(OWNER_ID, connectionId, RECIPIENT)));
            // Neither inserts: the pair already has a row, so both resolve through the flip.
            assertThat(results.stream().filter(ShareInvitationServiceIT::get).count())
                    .isZero();
        }
        List<ShareInvitationEntity> rows = invitationRepository.findAll();
        assertThat(rows).hasSize(1);
        assertThat(rows.get(0).getStatus()).isEqualTo(InvitationStatus.PENDING);
        // Without the row lock the flip's WHERE clause guards, both threads could read DECLINED
        // and both increment, spending two of the pair's five re-offers on one grant.
        assertThat(rows.get(0).getInvitationCount()).isEqualTo((short) 2);
    }

    @Test
    void aGrantToAnInvitedPairRaisesNoConstraintViolation() {
        invitationService.grant(OWNER_ID, connectionId, RECIPIENT);
        Logger jdbcErrors = (Logger) LoggerFactory.getLogger("org.hibernate.orm.jdbc.error");
        ListAppender<ILoggingEvent> jdbcEvents = startedAppenderOn(jdbcErrors);
        try {
            // Proves the logger name is live, so the empty assertion below can fail.
            assertThatThrownBy(() -> invitationRepository.saveAndFlush(duplicateOfTheInvitation()))
                    .isInstanceOf(DataIntegrityViolationException.class);
            assertThat(jdbcEvents.list).isNotEmpty();
            jdbcEvents.list.clear();

            invitationService.grant(OWNER_ID, connectionId, RECIPIENT);
        } finally {
            jdbcErrors.detachAppender(jdbcEvents);
        }

        // Hibernate's error log would carry the recipient's address.
        assertThat(jdbcEvents.list).isEmpty();
    }

    private ShareInvitationEntity duplicateOfTheInvitation() {
        ShareInvitationEntity row = new ShareInvitationEntity();
        row.setConnectionId(connectionId);
        row.setOwnerUserId(OWNER_ID);
        row.setRecipientEmail(RECIPIENT);
        row.setStatus(InvitationStatus.PENDING);
        row.setCreatedAt(clock.instant());
        return row;
    }

    private static <T> T get(Future<T> future) {
        try {
            return future.get();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
