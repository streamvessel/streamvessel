package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasItems;
import static org.hamcrest.Matchers.hasKey;
import static org.hamcrest.Matchers.is;
import static org.hamcrest.Matchers.matchesPattern;
import static org.hamcrest.Matchers.not;
import static org.hamcrest.Matchers.notNullValue;
import static org.hamcrest.Matchers.nullValue;

import com.streamvessel.be.repository.entity.InvitationStatus;
import com.streamvessel.be.repository.entity.NotifyStatus;
import com.streamvessel.be.repository.entity.ShareRecipientEntity;
import io.restassured.http.ContentType;
import io.restassured.response.Response;
import io.restassured.response.ValidatableResponse;
import io.restassured.specification.RequestSpecification;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;

/**
 * User 1 shares a connection with user 2 over a real socket: scope enforcement, permission
 * levels, revocation, and the guarantee that user 2 never receives the credentials.
 */
class ConnectionSharingE2ETest extends AbstractS3E2ETest {

    private static final String OWNER = "share-owner@test.com";
    private static final String RECIPIENT = "share-recipient@test.com";
    private static final String STRANGER = "share-stranger@test.com";
    private static final String BUCKET = "sharing-bucket";

    private UUID connectionId;
    private Session ownerSession;
    private Session recipientSession;

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        Long ownerId = seedUser(OWNER);
        connectionId = seedConnection(ownerId, "shared");
        seedUser(RECIPIENT);
        ownerSession = login(OWNER);
        recipientSession = login(RECIPIENT);
        putObject("projects/alpha/clip.mp4", "alpha");
        putObject("projects/alpha-secret/leak.mp4", "secret");
    }

    @Test
    void aDeclinedShareDisappearsAndItsObjectOperations404() {
        shareScope(RECIPIENT, BUCKET, null, "READ");
        accept();
        // The positive case: without this, the 404 below would hold whether or not the recipient
        // ever declined, and the test would prove nothing about decline at all.
        onConnection(recipientSession)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200);

        decline();

        sharedListing(recipientSession)
                .when()
                .get("/api/s3/connections")
                .then()
                .statusCode(200)
                .body("find { it.connectionId == '%s' }".formatted(connectionId), nullValue());
        // The @Query filter, which a mock cannot prove: resolveAccess finds no shares and 404s.
        onConnection(recipientSession)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(404);
    }

    @Test
    void declineIsIdempotent() {
        shareScope(RECIPIENT, BUCKET, null, "READ");
        accept();

        decline();
        decline();

        sharedListing(recipientSession)
                .when()
                .get("/api/s3/connections")
                .then()
                .statusCode(200)
                .body("find { it.connectionId == '%s' }".formatted(connectionId), nullValue());
    }

    /**
     * findScope must stay unfiltered. Filtered, this re-grant misses the existing row, inserts,
     * violates uq_connection_shares_scope, and misses it again in share()'s recovery re-read —
     * whose orElseThrow turns that into a 500 for anyone not yet accepted, which after a decline
     * is exactly what a re-grant leaves the pair as.
     */
    @Test
    void aReGrantToADeclinedRecipientReOffersAndAccessStaysClosedUntilAccepted() {
        shareScope(RECIPIENT, BUCKET, null, "READ");
        decline();

        shareScope(RECIPIENT, BUCKET, null, "WRITE");

        // Re-invited, not re-admitted: a grant is an invitation, and this one has not been
        // answered yet.
        onConnection(recipientSession)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(404);

        accept();

        onConnection(recipientSession)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200);
    }

    @Test
    void aDeclineIsNotReportedToTheOwner() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        decline();

        as(ownerSession)
                .when()
                .get("/api/s3/shares")
                .then()
                .statusCode(200)
                .body("find { it.shareId == '%s' }.shareId".formatted(shareId), is(shareId))
                .body("find { it.shareId == '%s' }".formatted(shareId), not(hasKey("declined")))
                .body("find { it.shareId == '%s' }".formatted(shareId), not(hasKey("declinedAt")));
    }

    /**
     * Grant, decline, grant again must look to the owner exactly like grant, ignore, grant again,
     * whatever state the first mail landed in, and mail the recipient the same number of times.
     * In the unsent states the second grant retries the mail for both; in the sent state it mails
     * neither. A grant that mailed the declined pair because it re-offered the invitation would
     * break this.
     *
     * Suppressed and never-dispatched leave the identical ledger row (PENDING, unsent, uncounted),
     * so one seeded shape stands in for both.
     */
    @Test
    void aReGrantLooksTheSameWhetherTheRecipientDeclinedOrIgnoredFromEveryStartState() {
        for (StartState state : START_STATES) {
            String declinedRecipient = "declined-" + state.label() + "@test.com";
            String ignoredRecipient = "ignored-" + state.label() + "@test.com";
            seedUser(declinedRecipient);
            Session declinedSession = login(declinedRecipient);

            shareScope(declinedRecipient, BUCKET, "projects/alpha", "READ");
            seedNotifyState(declinedRecipient, state);
            as(declinedSession)
                    .when()
                    .delete("/api/s3/shares/received/" + connectionId)
                    .then()
                    .statusCode(204);
            shareScope(declinedRecipient, BUCKET, "projects/alpha", "WRITE");

            shareScope(ignoredRecipient, BUCKET, "projects/alpha", "READ");
            seedNotifyState(ignoredRecipient, state);
            shareScope(ignoredRecipient, BUCKET, "projects/alpha", "WRITE");

            Map<String, Object> declined = ownerView(declinedRecipient);
            Map<String, Object> ignored = ownerView(ignoredRecipient);
            // createdAt and the identity fields (recipientEmail, shareId) are excluded on
            // purpose: they legitimately differ between two different recipients and carry no
            // information about whether either one declined.
            assertThat(declined.get("notifyStatus")).as(state.label()).isEqualTo(ignored.get("notifyStatus"));
            // Both pairs are mailed by the re-grant from every unsent state, each at its own moment,
            // so compare whether a mail went out rather than the instant it did.
            assertThat(declined.get("notifiedAt") == null)
                    .as(state.label())
                    .isEqualTo(ignored.get("notifiedAt") == null);
            if (state.notifiedAt() != null) {
                assertThat(declined.get("notifiedAt")).as(state.label()).isEqualTo(ignored.get("notifiedAt"));
            }
            assertThat(declined.get("acceptedAt")).as(state.label()).isEqualTo(ignored.get("acceptedAt"));
            assertThat(capturingEmailSender.countTo(declinedRecipient))
                    .as(state.label())
                    .isEqualTo(capturingEmailSender.countTo(ignoredRecipient));
            assertThat(declined.get("bucket")).as(state.label()).isEqualTo(ignored.get("bucket"));
            assertThat(declined.get("keyPrefix")).as(state.label()).isEqualTo(ignored.get("keyPrefix"));
            assertThat(declined.get("permission")).as(state.label()).isEqualTo(ignored.get("permission"));
        }
    }

    /** One seeded ledger shape per named start state — see the test above. */
    private record StartState(String label, NotifyStatus status, Instant notifiedAt, short count, short attempts) {}

    private static final List<StartState> START_STATES = List.of(
            new StartState("sent", NotifyStatus.SENT, Instant.parse("2026-01-01T00:00:00Z"), (short) 1, (short) 1),
            new StartState("suppressed", NotifyStatus.PENDING, null, (short) 0, (short) 0),
            new StartState("failed", NotifyStatus.FAILED, null, (short) 0, (short) 1),
            new StartState("never-dispatched", NotifyStatus.PENDING, null, (short) 0, (short) 0));

    private void seedNotifyState(String recipientEmail, StartState state) {
        ShareRecipientEntity row = shareRecipientRepository
                .findByConnectionIdAndRecipientEmail(connectionId, recipientEmail)
                .orElseThrow();
        row.setNotifyStatus(state.status());
        row.setNotifiedAt(state.notifiedAt());
        row.setNotifyCount(state.count());
        row.setNotifyAttempts(state.attempts());
        shareRecipientRepository.save(row);
    }

    private Map<String, Object> ownerView(String recipientEmail) {
        return as(ownerSession)
                .when()
                .get("/api/s3/shares")
                .then()
                .statusCode(200)
                .extract()
                .jsonPath()
                .getMap("find { it.recipientEmail == '%s' }".formatted(recipientEmail));
    }

    /**
     * An exception to the rule on sharer-chosen text: the pending listing shows sharer-chosen
     * free text — the connection name and every scope's bucket and key prefix — because unlike the
     * removed declined listing, a pending row is cleared by one decline and the list is bounded, so
     * it can never become an uncleanable list, which is why the declined one is not rendered. A recipient also cannot
     * answer an invitation they cannot identify.
     */
    @Test
    void thePendingListingCarriesSharerChosenTextUntilOneDecline() {
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "READ");

        as(recipientSession)
                .when()
                .get("/api/s3/shares/received/pending")
                .then()
                .statusCode(200)
                .body("[0].connectionId", is(connectionId.toString()))
                .body("[0].ownerEmail", is(OWNER))
                .body("[0].connectionName", is("shared"))
                .body("[0].scopes[0].bucket", is(BUCKET))
                .body("[0].scopes[0].keyPrefix", is("projects/alpha/"));

        decline();

        as(recipientSession)
                .when()
                .get("/api/s3/shares/received/pending")
                .then()
                .statusCode(200)
                .body("size()", is(0));
    }

    @Test
    void aStrangerCannotDeclineAConnectionTheyHoldNoShareOn() {
        shareScope(RECIPIENT, BUCKET, null, "READ");

        seedUser(STRANGER);
        as(login(STRANGER))
                .when()
                .delete("/api/s3/shares/received/" + connectionId)
                .then()
                .statusCode(404);
    }

    /** Holding no invitation at all must 404, not 204 — otherwise accept is a share-existence
     *  probe: a caller could tell "there is a share here" from "there is none" by status code. */
    @Test
    void aStrangerCannotAcceptAConnectionTheyHoldNoShareOn() {
        shareScope(RECIPIENT, BUCKET, null, "READ");

        seedUser(STRANGER);
        as(login(STRANGER))
                .when()
                .post("/api/s3/shares/received/" + connectionId + "/accept")
                .then()
                .statusCode(404);
    }

    /** A DECLINED invitation must 404 on accept, exactly like holding none — otherwise accept
     *  becomes restore under another name, the verb this design removes. */
    @Test
    void aDeclinedInvitationCannotBeAccepted() {
        shareScope(RECIPIENT, BUCKET, null, "READ");
        decline();

        as(recipientSession)
                .when()
                .post("/api/s3/shares/received/" + connectionId + "/accept")
                .then()
                .statusCode(404);
    }

    @Test
    void aFirstGrantNotifiesTheRecipientAndASecondScopeDoesNot() {
        shareScope(RECIPIENT, BUCKET, null, "READ");

        assertThat(capturingEmailSender.count()).isEqualTo(1);
        assertThat(capturingEmailSender.last().to()).isEqualTo(RECIPIENT);
        assertThat(capturingEmailSender.last().html()).contains(OWNER);
        // The sharer's address is already in the body, so replying to the invitation reaches them.
        assertThat(capturingEmailSender.last().replyTo()).isEqualTo(OWNER);
        assertThat(capturingEmailSender.last().text()).contains(OWNER);
        // Not app.email.from: a stranger receiving an invitation should not see the sign-in address.
        assertThat(capturingEmailSender.last().from()).isEqualTo("notifications@streamvessel.test");

        // The claim would succeed on this row regardless of its status now — what stops the mail
        // is that the pair's invitation already exists, so this second scope inserts nothing. The
        // upsert path does not fire on every edit.
        shareScope(RECIPIENT, BUCKET, "projects/", "WRITE");
        assertThat(capturingEmailSender.count()).isEqualTo(1);
    }

    /**
     * V017's backfill population 3: a pair whose shares were all revoked before they ever declined
     * gets no invitation row from the backfill. This is the join between two separate proofs — that
     * such a pair gets no invitation, and that a SKIPPED ledger row is claimable by a grant — into
     * an actual mail landing.
     */
    @Test
    void aBackfilledPairWithNoInvitationIsMailedOnItsNextGrant() {
        ShareRecipientEntity legacy = new ShareRecipientEntity();
        legacy.setConnectionId(connectionId);
        legacy.setOwnerUserId(
                s3ConnectionRepository.findById(connectionId).orElseThrow().getUserId());
        legacy.setRecipientEmail(RECIPIENT);
        legacy.setCreatedAt(Instant.now());
        legacy.setNotifyStatus(NotifyStatus.SKIPPED);
        shareRecipientRepository.saveAndFlush(legacy);
        assertThat(shareInvitationRepository.findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT))
                .isEmpty();

        shareScope(RECIPIENT, BUCKET, null, "READ");

        assertThat(shareInvitationRepository.findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT))
                .isPresent();
        assertThat(capturingEmailSender.count()).isEqualTo(1);
        assertThat(capturingEmailSender.last().to()).isEqualTo(RECIPIENT);
    }

    @Test
    void theOwnerSeesTheNotificationStateOnTheirGrants() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "READ");

        as(ownerSession)
                .when()
                .get("/api/s3/shares")
                .then()
                .statusCode(200)
                .body("find { it.shareId == '%s' }.notifyStatus".formatted(shareId), is("SENT"))
                .body("find { it.shareId == '%s' }.notifiedAt".formatted(shareId), notNullValue());
    }

    @Test
    void resend404sOnAShareTheCallerDoesNotOwn() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "READ");

        as(recipientSession)
                .when()
                .post("/api/s3/shares/" + shareId + "/notify")
                .then()
                .statusCode(404);
    }

    @Test
    void resendMailsAgainForTheOwner() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        capturingEmailSender.clear();

        as(ownerSession)
                .when()
                .post("/api/s3/shares/" + shareId + "/notify")
                .then()
                .statusCode(202);

        assertThat(capturingEmailSender.count()).isEqualTo(1);
    }

    /** A recipient who declined by mistake gets the invitation again when the owner resends it. */
    @Test
    void aResendReOffersADeclinedInvitationAndMailsIt() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        decline();
        capturingEmailSender.clear();

        as(ownerSession)
                .when()
                .post("/api/s3/shares/" + shareId + "/notify")
                .then()
                .statusCode(202);

        assertThat(capturingEmailSender.count()).isEqualTo(1);
        assertThat(shareInvitationRepository
                        .findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT)
                        .orElseThrow()
                        .getStatus())
                .isEqualTo(InvitationStatus.PENDING);
    }

    /**
     * One owner cannot mail one person over and over: Resend sends at most 5 times a day. The sixth
     * is refused with a reason the owner can show, and the share stays.
     */
    @Test
    void aSixthResendTheSameDayIsRefusedAndTheShareStays() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        capturingEmailSender.clear();

        for (int i = 0; i < 5; i++) {
            resend(shareId);
        }
        as(ownerSession)
                .when()
                .post("/api/s3/shares/" + shareId + "/notify")
                .then()
                .statusCode(429)
                .header("Retry-After", notNullValue())
                .body("errorCode", equalTo("InvitationResendsUsedUpToday"));

        assertThat(capturingEmailSender.count()).isEqualTo(5);
        Map<String, Object> view = ownerView(RECIPIENT);
        assertThat(view.get("shareId")).isEqualTo(shareId);
        assertThat(view.get("invitationResendAvailableAt")).isNotNull();
    }

    /** Resend treats a declined invitation and an ignored one the same: one mail each, same view. */
    @Test
    void aResendLooksTheSameWhetherTheRecipientDeclinedOrIgnored() {
        String declinedRecipient = "resend-declined@test.com";
        String ignoredRecipient = "resend-ignored@test.com";
        seedUser(declinedRecipient);
        Session declinedSession = login(declinedRecipient);
        String declinedShare = shareScope(declinedRecipient, BUCKET, null, "READ");
        String ignoredShare = shareScope(ignoredRecipient, BUCKET, null, "READ");
        as(declinedSession)
                .when()
                .delete("/api/s3/shares/received/" + connectionId)
                .then()
                .statusCode(204);
        capturingEmailSender.clear();

        resend(declinedShare);
        resend(ignoredShare);

        assertThat(capturingEmailSender.countTo(declinedRecipient)).isEqualTo(1);
        assertThat(capturingEmailSender.countTo(ignoredRecipient)).isEqualTo(1);
        Map<String, Object> declined = ownerView(declinedRecipient);
        Map<String, Object> ignored = ownerView(ignoredRecipient);
        assertThat(declined.get("notifyStatus")).isEqualTo(ignored.get("notifyStatus"));
        assertThat(declined.get("acceptedAt")).isEqualTo(ignored.get("acceptedAt"));
    }

    /**
     * The owner removed the share and shared again: the invitation is mailed again, but counted
     * against the same 5 a day as Resend, so the loop cannot be used to flood someone.
     */
    @Test
    void removingEverythingAndSharingAgainCountsAgainstTheDailyResends() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        capturingEmailSender.clear();

        for (int i = 0; i < 5; i++) {
            revoke(shareId);
            shareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        }
        assertThat(capturingEmailSender.count()).isEqualTo(5);

        revoke(shareId);
        postShare(RECIPIENT, BUCKET, null, "READ")
                .then()
                .statusCode(200)
                .body("invitationResendAvailableAt", notNullValue())
                .body("invitationEmailWithheld", equalTo(true));
        assertThat(capturingEmailSender.count()).isEqualTo(5);
    }

    private void resend(String shareId) {
        as(ownerSession)
                .when()
                .post("/api/s3/shares/" + shareId + "/notify")
                .then()
                .statusCode(202);
    }

    @Test
    void updatingAPermissionSendsNoMail() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        capturingEmailSender.clear();

        as(ownerSession)
                .contentType(ContentType.JSON)
                .body("{\"permission\":\"WRITE\"}")
                .when()
                .put("/api/s3/shares/" + shareId)
                .then()
                .statusCode(200);

        assertThat(capturingEmailSender.count()).isZero();
    }

    // --- access changed: downgrade and revoke mail, upgrade never does --------------------

    private void changePermission(String shareId, String permission) {
        as(ownerSession)
                .contentType(ContentType.JSON)
                .body("{\"permission\":\"%s\"}".formatted(permission))
                .when()
                .put("/api/s3/shares/" + shareId)
                .then()
                .statusCode(200);
    }

    private void revoke(String shareId) {
        as(ownerSession).when().delete("/api/s3/shares/" + shareId).then().statusCode(200);
    }

    @Test
    void aDowngradeMailsAnAcceptedRecipient() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "FULL");
        accept();
        capturingEmailSender.clear();

        changePermission(shareId, "READ");

        assertThat(capturingEmailSender.count()).isEqualTo(1);
        assertThat(capturingEmailSender.last().to()).isEqualTo(RECIPIENT);
        assertThat(capturingEmailSender.last().html()).contains(OWNER).contains("changed your access");
    }

    /** Strengthens {@code updatingAPermissionSendsNoMail}: an upgrade sends nothing even once the
     *  recipient has actually accepted, not merely while their invitation is still pending. */
    @Test
    void anUpgradeSendsNoMailEvenAfterAccepting() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        accept();
        capturingEmailSender.clear();

        changePermission(shareId, "FULL");

        assertThat(capturingEmailSender.count()).isZero();
    }

    @Test
    void revokingAnAcceptedShareMailsTheRecipient() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        accept();
        capturingEmailSender.clear();

        revoke(shareId);

        assertThat(capturingEmailSender.count()).isEqualTo(1);
        assertThat(capturingEmailSender.last().to()).isEqualTo(RECIPIENT);
        assertThat(capturingEmailSender.last().html()).contains(OWNER).contains("removed your access");
    }

    @Test
    void aDowngradeToAPendingInvitationSendsNoMail() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "FULL");
        capturingEmailSender.clear();

        changePermission(shareId, "READ");

        assertThat(capturingEmailSender.count()).isZero();
    }

    @Test
    void revokingAPendingInvitationSendsNoMail() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        capturingEmailSender.clear();

        revoke(shareId);

        assertThat(capturingEmailSender.count()).isZero();
    }

    @Test
    void aDowngradeToADeclinedInvitationSendsNoMail() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "FULL");
        decline();
        capturingEmailSender.clear();

        changePermission(shareId, "READ");

        assertThat(capturingEmailSender.count()).isZero();
    }

    @Test
    void revokingADeclinedInvitationSendsNoMail() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        decline();
        capturingEmailSender.clear();

        revoke(shareId);

        assertThat(capturingEmailSender.count()).isZero();
    }

    /** Accepted, then withdrawn (decline applies no status filter, so it works on an ACCEPTED row
     *  too) — counts as gone, exactly like a pair that never answered. */
    @Test
    void aDowngradeToAPairThatAcceptedAndThenLeftSendsNoMail() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "FULL");
        accept();
        decline();
        capturingEmailSender.clear();

        changePermission(shareId, "READ");

        assertThat(capturingEmailSender.count()).isZero();
    }

    @Test
    void revokingAPairThatAcceptedAndThenLeftSendsNoMail() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        accept();
        decline();
        capturingEmailSender.clear();

        revoke(shareId);

        assertThat(capturingEmailSender.count()).isZero();
    }

    // --- access changed: a pair holding several scopes on one connection -------------------

    /** The core of the fix: the mail must describe what the recipient actually still has — through
     *  the surviving whole-bucket scope, which reaches every path the narrower "projects/alpha" one
     *  did — not what that touched scope's own new value would suggest on its own. */
    @Test
    void aDowngradeMailsTheSurvivingScopesLevelNotTheModifiedOnes() {
        String alphaShareId = shareScope(RECIPIENT, BUCKET, "projects/alpha", "FULL");
        shareScope(RECIPIENT, BUCKET, null, "WRITE");
        accept();
        capturingEmailSender.clear();

        changePermission(alphaShareId, "READ");

        assertThat(capturingEmailSender.count()).isEqualTo(1);
        assertThat(capturingEmailSender.last().html())
                .contains("changed your access")
                .contains("s3://" + BUCKET + "/projects/alpha/")
                .contains("view, download and upload files there");
    }

    /** Revoking one of two scopes that genuinely overlap lowers the recipient to whatever the wider
     *  one still grants there, not to nothing; only once that last scope is revoked too does the
     *  mail turn into a removal. */
    @Test
    void revokingOneOfTwoScopesMailsTheRemainingLevelThenRemovalOnceNoneAreLeft() {
        String alphaShareId = shareScope(RECIPIENT, BUCKET, "projects/alpha", "FULL");
        String betaShareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        accept();
        capturingEmailSender.clear();

        revoke(alphaShareId);

        assertThat(capturingEmailSender.count()).isEqualTo(1);
        assertThat(capturingEmailSender.last().html())
                .contains("changed your access")
                .contains("view and download files there");

        revoke(betaShareId);

        assertThat(capturingEmailSender.count()).isEqualTo(2);
        assertThat(capturingEmailSender.last().html()).contains("removed your access");
    }

    /** Revoking a scope that a wider, still-live scope genuinely covers must not mail — the
     *  recipient's effective access at that path is unaffected. */
    @Test
    void revokingARedundantScopeSendsNoMail() {
        String alphaShareId = shareScope(RECIPIENT, BUCKET, "projects/alpha", "READ");
        shareScope(RECIPIENT, BUCKET, null, "FULL");
        accept();
        capturingEmailSender.clear();

        revoke(alphaShareId);

        assertThat(capturingEmailSender.count()).isZero();
    }

    /** Same as above, on the downgrade path: lowering one scope while a wider one genuinely covers
     *  it at least as well leaves the recipient's effective access at that path unchanged. */
    @Test
    void aDowngradeAnotherScopeStillCoversSendsNoMail() {
        String alphaShareId = shareScope(RECIPIENT, BUCKET, "projects/alpha", "FULL");
        shareScope(RECIPIENT, BUCKET, null, "FULL");
        accept();
        capturingEmailSender.clear();

        changePermission(alphaShareId, "READ");

        assertThat(capturingEmailSender.count()).isZero();
    }

    /** Two scopes that do not overlap at all: revoking one must still mail, because the other
     *  covers none of what was lost — the hole a connection-wide comparison would leave. */
    @Test
    void revokingOneOfTwoDisjointScopesMailsTheLoss() {
        String alphaShareId = shareScope(RECIPIENT, BUCKET, "projects/alpha", "READ");
        shareScope(RECIPIENT, BUCKET, "reports", "READ");
        accept();
        capturingEmailSender.clear();

        revoke(alphaShareId);

        assertThat(capturingEmailSender.count()).isEqualTo(1);
        assertThat(capturingEmailSender.last().html())
                .contains("changed your access")
                .contains("s3://" + BUCKET + "/projects/alpha/")
                .contains("no longer have any access there");
    }

    // --- error body ------------------------------------------------------------------------------

    /** A bad grant carries its reason instead of the bare {status,error} Boot's default
     *  leaves when server.error.include-message is unset. */
    @Test
    void aRefusedShareCarriesItsReason() {
        postShare(OWNER, BUCKET, null, "READ")
                .then()
                .statusCode(400)
                .body("message", is("Cannot share a connection with yourself"));
    }

    /** The new share-endpoint advice must not leak elsewhere: this 404 comes from
     *  S3ConnectionController, not ConnectionShareController, and must stay opaque. */
    @Test
    void aRejectionOutsideTheShareEndpointsStaysOpaque() {
        as(recipientSession)
                .contentType(ContentType.JSON)
                .body("""
                      {"accessKey":"stolen","secretKey":"stolen","serviceEndpoint":"https://x","connectionName":"n"}
                      """)
                .when()
                .put("/api/s3/connections/" + connectionId)
                .then()
                .statusCode(404)
                .body("$", not(hasKey("message")));
    }

    // --- helpers -------------------------------------------------------------------------------

    private void putObject(String key, String content) {
        adminS3().putObject(b -> b.bucket(BUCKET).key(key), RequestBody.fromString(content));
    }

    // --- CORS on one bucket -------------------------------------------------------

    private static final String ALLOWED_ORIGIN = "chrome-extension://e2e-test-extension";

    private ValidatableResponse applyCors(Session session, UUID connection, String bucket) {
        return as(session)
                .header("Origin", ALLOWED_ORIGIN)
                .queryParam("bucket", bucket)
                .when()
                .post("/api/s3/connections/" + connection + "/cors")
                .then();
    }

    private ValidatableResponse checkCors(Session session, UUID connection, String bucket) {
        return as(session)
                .queryParam("bucket", bucket)
                .when()
                .get("/api/s3/connections/" + connection + "/cors")
                .then();
    }

    /** The connection is seeded with CORS off; applying to one bucket turns it back on. */
    @Test
    void anOwnerAppliesCorsToOneBucketAndTheCheckSeesIt() {
        applyCors(ownerSession, connectionId, BUCKET)
                .statusCode(200)
                .body("bucket", is(BUCKET))
                .body("status", is("CONFIGURED"));
        assertThat(s3ConnectionRepository.findById(connectionId).orElseThrow().isCorsAllowed())
                .isTrue();

        checkCors(ownerSession, connectionId, BUCKET)
                .statusCode(200)
                .body("bucket", is(BUCKET))
                .body("status", is("CONFIGURED"));
    }

    @Test
    void aRecipientChecksCorsOnTheirShareOnly() {
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "READ");
        accept();

        checkCors(recipientSession, connectionId, BUCKET)
                .statusCode(200)
                .body("bucket", is(BUCKET))
                .body("status", notNullValue());
        checkCors(recipientSession, connectionId, "another-bucket").statusCode(403);
        applyCors(recipientSession, connectionId, BUCKET).statusCode(404);
    }

    @Test
    void aStrangerNeitherChecksNorAppliesCors() {
        seedUser(STRANGER);
        Session stranger = login(STRANGER);

        checkCors(stranger, connectionId, BUCKET).statusCode(404);
        applyCors(stranger, connectionId, BUCKET).statusCode(404);
    }

    @Test
    void aMissingOrBlankBucketIsABadRequest() {
        as(ownerSession)
                .when()
                .get("/api/s3/connections/" + connectionId + "/cors")
                .then()
                .statusCode(400);
        applyCors(ownerSession, connectionId, "").statusCode(400);
    }

    @Test
    void applyingToAMissingBucketReportsTheProvidersAnswer() {
        applyCors(ownerSession, connectionId, "no-such-bucket-494")
                .statusCode(200)
                .body("status", is("FAILED"))
                .body("error", is("NoSuchBucket"))
                .body("provider.status", is(404));
        assertThat(s3ConnectionRepository.findById(connectionId).orElseThrow().isCorsAllowed())
                .isFalse();
    }

    @Test
    void aScopedConnectionReachesCorsOnlyOnItsOwnBucket() {
        UUID scoped = seedScopedConnection(
                s3ConnectionRepository.findById(connectionId).orElseThrow().getUserId(),
                "scoped",
                BUCKET + "/projects/");

        applyCors(ownerSession, scoped, BUCKET).statusCode(200).body("status", is("CONFIGURED"));
        checkCors(ownerSession, scoped, BUCKET).statusCode(200).body("status", is("CONFIGURED"));
        applyCors(ownerSession, scoped, "another-bucket").statusCode(403);
        checkCors(ownerSession, scoped, "another-bucket").statusCode(403);
    }

    private String shareScope(String recipientEmail, String bucket, String keyPrefix, String permission) {
        return postShare(recipientEmail, bucket, keyPrefix, permission)
                .then()
                .statusCode(200)
                .extract()
                .path("shareId");
    }

    private void refusedShare(String recipientEmail, String bucket, String keyPrefix) {
        postShare(recipientEmail, bucket, keyPrefix, "READ").then().statusCode(400);
    }

    private Response postShare(String recipientEmail, String bucket, String keyPrefix, String permission) {
        return as(ownerSession)
                .contentType(ContentType.JSON)
                .body("""
                      {"connectionId":"%s","recipientEmail":"%s","bucket":%s,"keyPrefix":%s,"permission":"%s"}
                      """.formatted(
                                connectionId, recipientEmail, quoteOrNull(bucket), quoteOrNull(keyPrefix), permission))
                .when()
                .post("/api/s3/shares");
    }

    private void decline() {
        as(recipientSession)
                .when()
                .delete("/api/s3/shares/received/" + connectionId)
                .then()
                .statusCode(204);
    }

    /** A grant is only an invitation now, so every test that acts on the connection as the
     *  recipient has to accept it first — this is that step. */
    private void accept() {
        accept(recipientSession, connectionId);
    }

    private void accept(Session session, UUID forConnectionId) {
        as(session)
                .when()
                .post("/api/s3/shares/received/" + forConnectionId + "/accept")
                .then()
                .statusCode(204);
    }

    private static String quoteOrNull(String value) {
        return value == null ? "null" : "\"" + value + "\"";
    }

    /** Shared connections are opt-in, so the recipient's list has to ask for them. */
    private RequestSpecification sharedListing(Session session) {
        return as(session).queryParam("include", "shared");
    }

    private RequestSpecification onConnection(Session session) {
        return as(session).queryParam("connectionId", connectionId.toString()).queryParam("bucket", BUCKET);
    }

    private static String moveCopyBody(String sourceKey, String destinationKey, boolean deleteAfterCopy) {
        return """
               {"sourceBucket":"%s","sourceKey":"%s","destinationBucket":"%s","destinationKey":"%s",
                "deleteAfterCopy":%s}
               """.formatted(BUCKET, sourceKey, BUCKET, destinationKey, deleteAfterCopy);
    }

    // --- permission levels ----------------------------------------------------------------------

    @Test
    void readShare_listsAndDownloadsButCannotWriteOrDelete() {
        shareScope(RECIPIENT, BUCKET, null, "READ");
        accept();

        onConnection(recipientSession)
                .queryParam("path", "projects/alpha")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.key", hasItem("projects/alpha/clip.mp4"));

        byte[] body = onConnection(recipientSession)
                .queryParam("key", "projects/alpha/clip.mp4")
                .when()
                .get("/api/s3/object/content")
                .then()
                .statusCode(200)
                .extract()
                .asByteArray();
        assertThat(body).isEqualTo("alpha".getBytes());

        onConnection(recipientSession)
                .queryParam("key", "projects/alpha/new.txt")
                .multiPart("file", "f.txt", "nope".getBytes(), "text/plain")
                .when()
                .post("/api/s3/object/content")
                .then()
                .statusCode(403);

        onConnection(recipientSession)
                .queryParam("key", "projects/alpha/clip.mp4")
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(403);

        assertThat(objectExists(BUCKET, "projects/alpha/clip.mp4")).isTrue();
    }

    @Test
    void writeShare_uploadsButCannotDelete() {
        shareScope(RECIPIENT, BUCKET, null, "WRITE");
        accept();

        onConnection(recipientSession)
                .queryParam("key", "projects/alpha/added.txt")
                .multiPart("file", "f.txt", "added".getBytes(), "text/plain")
                .when()
                .post("/api/s3/object/content")
                .then()
                .statusCode(200);
        assertThat(objectExists(BUCKET, "projects/alpha/added.txt")).isTrue();

        onConnection(recipientSession)
                .queryParam("key", "projects/alpha/added.txt")
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(403);
        assertThat(objectExists(BUCKET, "projects/alpha/added.txt")).isTrue();
    }

    @Test
    void fullShare_deletes() {
        shareScope(RECIPIENT, BUCKET, null, "FULL");
        accept();

        onConnection(recipientSession)
                .queryParam("key", "projects/alpha/clip.mp4")
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(200);

        assertThat(objectExists(BUCKET, "projects/alpha/clip.mp4")).isFalse();
    }

    // --- path scoping -----------------------------------------------------------------------------

    @Test
    void prefixShare_cannotReachASiblingPrefixWithTheSameLiteralStart() {
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "FULL");
        accept();

        onConnection(recipientSession)
                .queryParam("key", "projects/alpha/clip.mp4")
                .when()
                .get("/api/s3/object/content")
                .then()
                .statusCode(200);

        onConnection(recipientSession)
                .queryParam("key", "projects/alpha-secret/leak.mp4")
                .when()
                .get("/api/s3/object/content")
                .then()
                .statusCode(403);

        onConnection(recipientSession)
                .queryParam("path", "projects/alpha-secret")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(403);
    }

    @Test
    void prefixShare_isBrowsableFromTheBucketRootWithoutExposingSiblings() {
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "READ");
        accept();

        onConnection(recipientSession)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.key", hasItem("projects/"));

        onConnection(recipientSession)
                .queryParam("path", "projects")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.key", hasItem("projects/alpha/"))
                .body("items.key", not(hasItem("projects/alpha-secret/")));
    }

    @Test
    void flatListingWithoutATrailingSlash_cannotSpillIntoASiblingPrefix() {
        // S3 matches prefixes literally: an un-normalised "projects/alpha" would also return
        // "projects/alpha-secret/leak.mp4".
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "READ");
        accept();

        onConnection(recipientSession)
                .queryParam("path", "projects/alpha")
                .queryParam("mode", "all")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.key", hasItem("projects/alpha/clip.mp4"))
                .body("items.key", not(hasItem("projects/alpha-secret/leak.mp4")));
    }

    @Test
    void twoScopesOnOneConnection_areBothReachableAndIndependent() {
        putObject("reports/q1.txt", "q1");
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "READ");
        shareScope(RECIPIENT, BUCKET, "reports", "FULL");
        accept();

        onConnection(recipientSession)
                .queryParam("key", "projects/alpha/clip.mp4")
                .when()
                .get("/api/s3/object/content")
                .then()
                .statusCode(200);
        onConnection(recipientSession)
                .queryParam("key", "projects/alpha/clip.mp4")
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(403);

        onConnection(recipientSession)
                .queryParam("key", "reports/q1.txt")
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(200);
        assertThat(objectExists(BUCKET, "reports/q1.txt")).isFalse();
    }

    @Test
    void deleteByPrefix_clearsTheGrantedFolderAndLeavesTheSiblingAlone() {
        // One request fans out to N authorisation decisions (listKeys then a per-key delete), and
        // an un-normalised prefix would drag projects/alpha-secret/ into the batch and 403 the lot.
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "FULL");
        accept();

        onConnection(recipientSession)
                .queryParam("keyPrefix", "projects/alpha")
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(200);

        assertThat(objectExists(BUCKET, "projects/alpha/clip.mp4")).isFalse();
        assertThat(objectExists(BUCKET, "projects/alpha-secret/leak.mp4")).isTrue();
    }

    @Test
    void deleteFolderPage_clearsTheGrantedFolderAndLeavesTheSiblingAlone() {
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "FULL");
        accept();

        onConnection(recipientSession)
                .queryParam("keyPrefix", "projects/alpha/")
                .when()
                .delete("/api/s3/object/folder/page")
                .then()
                .statusCode(200)
                .body("deleted", is(1))
                .body("deletedKeys", contains("projects/alpha/clip.mp4"))
                .body("nextContinuationToken", nullValue());

        assertThat(objectExists(BUCKET, "projects/alpha/clip.mp4")).isFalse();
        assertThat(objectExists(BUCKET, "projects/alpha-secret/leak.mp4")).isTrue();
    }

    @Test
    void deleteFolderPage_refusesAPrefixThatIsNotAFolder() {
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "FULL");
        accept();

        onConnection(recipientSession)
                .queryParam("keyPrefix", "projects/alpha")
                .when()
                .delete("/api/s3/object/folder/page")
                .then()
                .statusCode(400);

        assertThat(objectExists(BUCKET, "projects/alpha/clip.mp4")).isTrue();
    }

    @Test
    void deleteFolderPage_refusesAFolderOutsideTheGrant() {
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "FULL");
        accept();

        onConnection(recipientSession)
                .queryParam("keyPrefix", "projects/alpha-secret/")
                .when()
                .delete("/api/s3/object/folder/page")
                .then()
                .statusCode(403);

        assertThat(objectExists(BUCKET, "projects/alpha-secret/leak.mp4")).isTrue();
    }

    @Test
    void deleteEmptiedFolders_removesNothingOnS3AndNamesTheFoldersOutsideTheGrant() {
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "FULL");
        accept();

        onConnection(recipientSession)
                .contentType(ContentType.JSON)
                .body("{\"folders\": [\"projects/alpha/\", \"projects/alpha-secret/\"]}")
                .when()
                .post("/api/s3/object/folder/emptied")
                .then()
                .statusCode(200)
                .body("kept", contains("projects/alpha-secret/"));

        assertThat(objectExists(BUCKET, "projects/alpha/clip.mp4")).isTrue();
        assertThat(objectExists(BUCKET, "projects/alpha-secret/leak.mp4")).isTrue();
    }

    @Test
    void copyIsAllowedInsideTheScopeAndMoveNeedsFullOnTheSource() {
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "WRITE");
        accept();

        as(recipientSession)
                .contentType(ContentType.JSON)
                .queryParam("connectionId", connectionId.toString())
                .body(moveCopyBody("projects/alpha/clip.mp4", "projects/alpha/copy.mp4", false))
                .when()
                .post("/api/s3/object/copy")
                .then()
                .statusCode(200);
        assertThat(objectExists(BUCKET, "projects/alpha/copy.mp4")).isTrue();

        // A copy out of the scope is a write the recipient doesn't hold.
        as(recipientSession)
                .contentType(ContentType.JSON)
                .queryParam("connectionId", connectionId.toString())
                .body(moveCopyBody("projects/alpha/clip.mp4", "projects/alpha-secret/copy.mp4", false))
                .when()
                .post("/api/s3/object/copy")
                .then()
                .statusCode(403);

        // Move = copy + delete, so WRITE isn't enough even entirely inside the scope.
        as(recipientSession)
                .contentType(ContentType.JSON)
                .queryParam("connectionId", connectionId.toString())
                .body(moveCopyBody("projects/alpha/clip.mp4", "projects/alpha/moved.mp4", true))
                .when()
                .post("/api/s3/object/copy")
                .then()
                .statusCode(403);
        assertThat(objectExists(BUCKET, "projects/alpha/clip.mp4")).isTrue();
        // 403 has to mean nothing happened. The copy half is inside the grant and would otherwise
        // have run before the delete half was refused, leaving a duplicate the caller was told
        // never to expect.
        assertThat(objectExists(BUCKET, "projects/alpha/moved.mp4")).isFalse();
    }

    @Test
    void recipientPresignedLinksExpireWithinTheHourWhereTheOwnersLastLonger() {
        // Revoking a share can't retract a URL already handed out, so a recipient's internal link
        // is capped below the owner's.
        shareScope(RECIPIENT, BUCKET, null, "READ");
        accept();

        onConnection(recipientSession)
                .queryParam("key", "projects/alpha/clip.mp4")
                .queryParam("internal", "true")
                .when()
                .get("/api/s3/object")
                .then()
                .statusCode(200)
                .body("presignedLink", containsString("X-Amz-Expires=3600"));

        onConnection(ownerSession)
                .queryParam("key", "projects/alpha/clip.mp4")
                .queryParam("internal", "true")
                .when()
                .get("/api/s3/object")
                .then()
                .statusCode(200)
                .body("presignedLink", containsString("X-Amz-Expires=10800"));
    }

    // --- the credential guarantee -------------------------------------------------------------------

    @Test
    void recipientNeverReceivesTheConnectionSecret() {
        // Both credential fields come back null. The access key *id* is still recoverable from a
        // presigned URL's X-Amz-Credential — an accepted trade; the secret is the guarantee.
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "READ");
        accept();

        as(recipientSession)
                .when()
                .get("/api/s3/connections/" + connectionId)
                .then()
                .statusCode(200)
                .body("accessKey", nullValue())
                .body("secretKey", nullValue())
                .body("owned", is(false))
                // The explorer roots itself here without ever reading scopes[].
                .body("bucketPath", is(BUCKET + "/projects/alpha/"));

        sharedListing(recipientSession)
                .when()
                .get("/api/s3/connections")
                .then()
                .statusCode(200)
                .body("find { it.connectionId == '%s' }.accessKey".formatted(connectionId), nullValue())
                .body("find { it.connectionId == '%s' }.secretKey".formatted(connectionId), nullValue())
                .body("find { it.connectionId == '%s' }.owned".formatted(connectionId), is(false))
                .body("find { it.connectionId == '%s' }.ownerEmail".formatted(connectionId), is(OWNER))
                .body("find { it.connectionId == '%s' }.permission".formatted(connectionId), is("READ"))
                .body(
                        "find { it.connectionId == '%s' }.scopes[0].keyPrefix".formatted(connectionId),
                        is("projects/alpha/"));
    }

    @Test
    void sharesAreInvisibleUntilAClientAsksForThem() {
        // A client that predates sharing renders Edit/Delete on every row it gets back; those are
        // dead buttons on someone else's connection, so it must not receive one unasked.
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "READ");
        accept();

        as(recipientSession)
                .when()
                .get("/api/s3/connections")
                .then()
                .statusCode(200)
                .body("size()", is(0));

        sharedListing(recipientSession)
                .when()
                .get("/api/s3/connections")
                .then()
                .statusCode(200)
                .body("size()", is(1));
    }

    @Test
    void listingRowsCarryTheCallersPermission() {
        // The client gates its actions from this, instead of reimplementing scope matching.
        shareScope(RECIPIENT, BUCKET, "projects/alpha", "WRITE");
        accept();

        onConnection(recipientSession)
                .queryParam("path", "projects/alpha")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.find { it.key == 'projects/alpha/clip.mp4' }.permission", is("WRITE"));

        // A folder on the chain down to the grant is browsable but permits nothing.
        onConnection(recipientSession)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                // Presence first: a null permission on a row that is simply absent reads the same.
                .body("items.findAll { it.key == 'projects/' }.size()", is(1))
                .body("items.find { it.key == 'projects/' }.permission", nullValue());

        // The owner is unrestricted everywhere.
        onConnection(ownerSession)
                .queryParam("path", "projects/alpha-secret")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.find { it.key == 'projects/alpha-secret/leak.mp4' }.permission", is("FULL"));
    }

    /**
     * The folder being looked at carries a level too, not only the rows inside it. Nothing can be
     * keyed "", so a bucket root — the first thing a recipient sees — used to report no level at
     * all and a client had to fall back to the widest level on the connection, offering actions
     * that then 403 elsewhere. The row is present whether or not the folder has a marker object.
     */
    @Test
    void aListingAlsoReportsThePermissionForTheFolderItself() {
        shareScope(RECIPIENT, BUCKET, null, "READ");
        accept();

        onConnection(recipientSession)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.find { it.key == '' }.permission", is("READ"));

        // projects/alpha/ exists only because an object lives under it — no marker to stamp.
        onConnection(recipientSession)
                .queryParam("path", "projects/alpha")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.find { it.key == 'projects/alpha/' }.permission", is("READ"));
    }

    /**
     * POST /api/s3/shares used to report whether the recipient had an account, which made
     * any authenticated user an unthrottled account-existence oracle. The field and both queries
     * behind it are gone; this is the guard that they stay gone.
     */
    @Test
    void aGrantLooksIdenticalWhetherOrNotTheRecipientHasAnAccount() {
        String registeredShareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        String strangerShareId = shareScope("no-account-anywhere@test.com", BUCKET, null, "READ");

        List<Map<String, Object>> shares = as(ownerSession)
                .when()
                .get("/api/s3/shares")
                .then()
                .statusCode(200)
                .extract()
                .jsonPath()
                .getList("$");
        Map<String, Object> registered = shares.stream()
                .filter(row -> registeredShareId.equals(row.get("shareId")))
                .findFirst()
                .orElseThrow();
        Map<String, Object> stranger = shares.stream()
                .filter(row -> strangerShareId.equals(row.get("shareId")))
                .findFirst()
                .orElseThrow();

        // Field set and null-ness, not values: shareId and recipientEmail differ by construction,
        // and a timestamp is a wall clock. Null-ness is what would leak — a field populated for
        // one address and absent for the other is a channel.
        assertThat(stranger.keySet()).isEqualTo(registered.keySet());
        for (String field : registered.keySet()) {
            if (field.equals("shareId") || field.equals("recipientEmail")) {
                continue;
            }
            assertThat(stranger.get(field) == null)
                    .as("field %s must not depend on whether the recipient has an account", field)
                    .isEqualTo(registered.get(field) == null);
        }
    }

    @Test
    void ownerListingKeepsItsExistingShape() {
        // Regression guard: the DTO change is additive, so the front end sees exactly what it did.
        shareScope(RECIPIENT, BUCKET, null, "READ");

        as(ownerSession)
                .when()
                .get("/api/s3/connections")
                .then()
                .statusCode(200)
                .body("[0].accessKey", is(MiniStackSupport.CONTAINER.getAccessKey()))
                .body("[0].secretKey", matchesPattern("\\*+"))
                .body("[0].owned", is(true))
                .body("[0].ownerEmail", nullValue());
    }

    // --- ownership boundaries ------------------------------------------------------------------------

    @Test
    void anExistingShareToSomeoneElse_doesNotLetAThirdPartyIn() {
        shareScope(RECIPIENT, BUCKET, null, "FULL");
        accept();
        seedUser(STRANGER);
        Session strangerSession = login(STRANGER);

        onConnection(strangerSession)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(404);
    }

    @Test
    void recipientCannotManageOrReconfigureTheConnection() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "FULL");
        accept();

        as(recipientSession).when().delete("/api/s3/shares/" + shareId).then().statusCode(404);
        as(recipientSession)
                .contentType(ContentType.JSON)
                .body("{\"permission\":\"READ\"}")
                .when()
                .put("/api/s3/shares/" + shareId)
                .then()
                .statusCode(404);
        as(recipientSession)
                .queryParam("connectionId", connectionId.toString())
                .when()
                .get("/api/s3/shares")
                .then()
                .statusCode(404);
        // PUT is the credential-overwrite path, so it matters most that a recipient can't reach it.
        as(recipientSession)
                .contentType(ContentType.JSON)
                .body("""
                      {"accessKey":"stolen","secretKey":"stolen","serviceEndpoint":"https://x","connectionName":"n"}
                      """)
                .when()
                .put("/api/s3/connections/" + connectionId)
                .then()
                .statusCode(404);
        assertThat(s3ConnectionRepository.findById(connectionId).orElseThrow().getAccessKey())
                .isEqualTo(MiniStackSupport.CONTAINER.getAccessKey());

        as(recipientSession)
                .when()
                .delete("/api/s3/connections/" + connectionId)
                .then()
                .statusCode(200);
        // The delete above is a no-op scoped by owner id — the connection is still there.
        assertThat(s3ConnectionRepository.findById(connectionId)).isPresent();

        // An allowed Origin gets the request past the CORS filter, so this 404 is the ownership
        // check rather than a rejected origin.
        as(recipientSession)
                .header("Origin", "chrome-extension://e2e-test-extension")
                .when()
                .post("/api/s3/connections/" + connectionId + "/cors")
                .then()
                .statusCode(404);
    }

    @Test
    void ownerManagesSharesThroughTheShareApi() {
        String shareId = shareScope(RECIPIENT, BUCKET, "projects/alpha", "READ");
        accept();

        as(ownerSession)
                .queryParam("connectionId", connectionId.toString())
                .when()
                .get("/api/s3/shares")
                .then()
                .statusCode(200)
                .body("size()", is(1))
                .body("[0].recipientEmail", is(RECIPIENT))
                .body("[0].keyPrefix", is("projects/alpha/"))
                .body("[0].permission", is("READ"));

        as(ownerSession)
                .contentType(ContentType.JSON)
                .body("{\"permission\":\"FULL\"}")
                .when()
                .put("/api/s3/shares/" + shareId)
                .then()
                .statusCode(200)
                .body("permission", is("FULL"));

        // The new level takes effect immediately.
        onConnection(recipientSession)
                .queryParam("key", "projects/alpha/clip.mp4")
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(200);

        // No connectionId: every grant the owner has made, in one call.
        as(ownerSession)
                .when()
                .get("/api/s3/shares")
                .then()
                .statusCode(200)
                .body("size()", is(1))
                .body("[0].shareId", is(shareId));
    }

    @Test
    void aWholeConnectionShareReachesEveryBucket() {
        String otherBucket = "sharing-whole-connection-bucket";
        freshBucket(otherBucket);
        adminS3().putObject(b -> b.bucket(otherBucket).key("elsewhere.txt"), RequestBody.fromString("x"));
        // Omitting `bucket` entirely is what grants the whole connection.
        shareScope(RECIPIENT, null, null, "READ");
        accept();

        as(recipientSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", otherBucket)
                .queryParam("key", "elsewhere.txt")
                .when()
                .get("/api/s3/object/content")
                .then()
                .statusCode(200);
    }

    @Test
    void recipientCannotReshareOnward() {
        shareScope(RECIPIENT, BUCKET, null, "FULL");
        accept();

        as(recipientSession)
                .contentType(ContentType.JSON)
                .body("""
                      {"connectionId":"%s","recipientEmail":"%s","permission":"FULL"}
                      """.formatted(connectionId, STRANGER))
                .when()
                .post("/api/s3/shares")
                .then()
                .statusCode(404);
    }

    // --- lifecycle -------------------------------------------------------------------------------------

    @Test
    void revokingAShare_endsAccessImmediately() {
        String shareId = shareScope(RECIPIENT, BUCKET, null, "READ");
        accept();
        onConnection(recipientSession)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200);

        as(ownerSession).when().delete("/api/s3/shares/" + shareId).then().statusCode(200);

        onConnection(recipientSession)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(404);
        sharedListing(recipientSession)
                .when()
                .get("/api/s3/connections")
                .then()
                .statusCode(200)
                .body("size()", is(0));
    }

    @Test
    void resharingTheSameScope_changesTheLevelInPlace() {
        String first = shareScope(RECIPIENT, BUCKET, "projects/alpha", "READ");
        String second = shareScope(RECIPIENT, BUCKET, "projects/alpha", "FULL");
        accept();

        assertThat(second).isEqualTo(first);
        onConnection(recipientSession)
                .queryParam("key", "projects/alpha/clip.mp4")
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(200);
    }

    @Test
    void aShareToAnUnregisteredEmail_activatesWhenThatPersonSignsUp() {
        String invited = "invited@test.com";
        shareScope(invited, BUCKET, "projects/alpha", "READ");

        seedUser(invited);
        Session invitedSession = login(invited);
        accept(invitedSession, connectionId);

        sharedListing(invitedSession)
                .when()
                .get("/api/s3/connections")
                .then()
                .statusCode(200)
                .body("find { it.connectionId == '%s' }.owned".formatted(connectionId), is(false));

        // "Activates" has to mean access actually works, not just that a row appears.
        as(invitedSession)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", "projects/alpha/clip.mp4")
                .when()
                .get("/api/s3/object/content")
                .then()
                .statusCode(200);
    }

    @Test
    void deletingTheConnection_leavesTheShareRowButHidesItFromTheRecipient() {
        shareScope(RECIPIENT, BUCKET, null, "READ");
        accept();
        onConnection(recipientSession)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200);

        as(ownerSession)
                .when()
                .delete("/api/s3/connections/" + connectionId)
                .then()
                .statusCode(200);

        // findAll(), not the recipient-side read: this is proving the row survives the delete at
        // all, even though the connection's own deletion is what now hides it below.
        assertThat(connectionShareRepository.findAll()).hasSize(1);
        // ...and the owner's own listing must not offer them an unnameable grant either.
        as(ownerSession).when().get("/api/s3/shares").then().statusCode(200).body("size()", is(0));
        sharedListing(recipientSession)
                .when()
                .get("/api/s3/connections")
                .then()
                .statusCode(200)
                .body("size()", is(0));
        onConnection(recipientSession)
                .queryParam("path", "")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(404);
    }

    /**
     * A share may not name more than its connection reaches. Refused at the API, not merely
     * absent from the dialog — the dialog is not the only way to reach POST /api/s3/shares.
     */
    @Test
    void aScopedConnectionRefusesAShareOutsideItsOwnScope() {
        var connection = s3ConnectionRepository.findById(connectionId).orElseThrow();
        connection.setBucketPath(BUCKET + "/projects/alpha/");
        s3ConnectionRepository.save(connection);

        refusedShare(RECIPIENT, "sharing-elsewhere-bucket", null);
        refusedShare(RECIPIENT, BUCKET, "projects/beta");
        // Naming the bucket claims all of it, which this connection does not have.
        refusedShare(RECIPIENT, BUCKET, null);

        as(ownerSession).when().get("/api/s3/shares").then().statusCode(200).body("size()", is(0));
    }

    @Test
    void aScopedConnectionStillSharesInsideItsOwnScope() {
        var connection = s3ConnectionRepository.findById(connectionId).orElseThrow();
        connection.setBucketPath(BUCKET + "/projects/alpha/");
        s3ConnectionRepository.save(connection);

        shareScope(RECIPIENT, BUCKET, "projects/alpha", "READ");
        accept();

        onConnection(recipientSession)
                .queryParam("key", "projects/alpha/clip.mp4")
                .when()
                .get("/api/s3/object/content")
                .then()
                .statusCode(200);
    }

    @Test
    void bucketListingIsNarrowedToTheSharedBucket() {
        String otherBucket = "sharing-other-bucket";
        freshBucket(otherBucket);
        shareScope(RECIPIENT, BUCKET, null, "READ");
        accept();

        // The owner lists live, so this asserts containment; the recipient's is the narrowing.
        as(ownerSession)
                .when()
                .get("/api/s3/connections/" + connectionId + "/buckets")
                .then()
                .statusCode(200)
                .body("$", hasItems(BUCKET, otherBucket));

        as(recipientSession)
                .when()
                .get("/api/s3/connections/" + connectionId + "/buckets")
                .then()
                .statusCode(200)
                .body("size()", is(1))
                .body("[0]", is(BUCKET));

        // bucketPath is the single root a recipient browses from.
        sharedListing(recipientSession)
                .when()
                .get("/api/s3/connections")
                .then()
                .statusCode(200)
                .body("find { it.connectionId == '%s' }.bucketPath".formatted(connectionId), is(BUCKET));
    }
}
