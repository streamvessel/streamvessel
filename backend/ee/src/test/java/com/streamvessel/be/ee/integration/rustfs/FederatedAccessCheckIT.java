package com.streamvessel.be.ee.integration.rustfs;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.nimbusds.jose.util.JSONObjectUtils;
import com.streamvessel.be.ee.provider.BridgeSettings;
import com.streamvessel.be.ee.provider.TestBridgeSettings;
import com.streamvessel.be.ee.provider.lookup.FederatedAccessCheck;
import com.streamvessel.be.ee.provider.lookup.FederatedAccessRevokedException;
import com.streamvessel.be.ee.provider.lookup.GoneUserReport;
import com.streamvessel.be.ee.provider.lookup.ProviderLookupFailedException;
import com.streamvessel.be.ee.provider.lookup.TradePermit;
import com.streamvessel.be.ee.provider.rustfs.RustFsStorageFacts;
import com.streamvessel.be.ee.provider.rustfs.lookup.RustFsLookup;
import com.streamvessel.be.ee.service.TradedKeys;
import com.streamvessel.be.security.identity.UserIdentityRepository;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.net.URI;
import java.text.ParseException;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * The check before each bridge-mode trade, against a real RustFS that trusts this app's
 * signer. The lookup stores no key: it trades a token it signs for itself, naming the read-only lookup
 * policy, and reads users and groups with the temporary keys.
 */
class FederatedAccessCheckIT extends AbstractBridgeModeIT {

    /** The lookup policy as RustFS names it. */
    private static final String LOOKUP_POLICY = "lookup-only";

    private static final String EDITOR_FILES = "access-editor-files";
    private static final String PAUSED_FILES = "access-paused-files";

    private static final String CAROL = "access-carol";
    private static final String DAVE = "access-dave";
    private static final String ERIN = "access-erin";
    private static final String FRANK = "access-frank";
    private static final String EDITORS = "access-editors";
    private static final String PAUSED = "access-paused";

    private RustFsLookup lookup;
    private FederatedAccessCheck check;

    @BeforeAll
    void createPoliciesUsersAndGroups() {
        try (RustFsAdmin root = RustFsSupport.rootAdmin(rustFs)) {
            assertOk(root.addPolicy(LOOKUP_POLICY, RustFsAdmin.LOOKUP_POLICY_DOCUMENT));
            assertOk(root.addPolicy(EDITOR_FILES, RustFsAdmin.bucketPolicy("access-editors-bucket")));
            assertOk(root.addPolicy(PAUSED_FILES, RustFsAdmin.bucketPolicy("access-paused-bucket")));

            // RustFS adds only existing users to a group, so the users come first.
            // Carol: readwrite directly, editors' policy through an enabled group, none from a paused one.
            assertOk(root.addUser(CAROL, "access-carol-secret"));
            assertOk(root.attachPolicyToUser("readwrite", CAROL));
            // Dave: no policy of his own, only the editors group's.
            assertOk(root.addUser(DAVE, "access-dave-secret"));
            // Erin: disabled.
            assertOk(root.addUser(ERIN, "access-erin-secret"));
            assertOk(root.attachPolicyToUser("readonly", ERIN));
            assertOk(root.setUserStatus(ERIN, "disabled"));
            // Frank: only in the paused group, so no policy at all.
            assertOk(root.addUser(FRANK, "access-frank-secret"));

            assertOk(root.addGroupMembers(EDITORS, List.of(CAROL, DAVE)));
            assertOk(root.attachPolicyToGroup(EDITOR_FILES, EDITORS));
            assertOk(root.addGroupMembers(PAUSED, List.of(CAROL, FRANK)));
            assertOk(root.attachPolicyToGroup(PAUSED_FILES, PAUSED));
            assertOk(root.setGroupStatus(PAUSED, "disabled"));
        }
        lookup = lookupNaming(LOOKUP_POLICY);
        check = new FederatedAccessCheck(lookup);
    }

    @AfterAll
    void closeTheLookup() {
        if (lookup != null) {
            lookup.close();
        }
    }

    private RustFsLookup lookupNaming(String policy) {
        return lookupNaming(policy, TestBridgeSettings.noRoot());
    }

    private RustFsLookup lookupNaming(String policy, BridgeSettings.Root root) {
        BridgeSettings bridge = TestBridgeSettings.reading(
                new BridgeSettings.Lookup(RustFsSupport.endpoint(rustFs), policy, Duration.ofMinutes(5)), root);
        // The lookup's token goes only to a listed storage host, as in production.
        StorageEndpointPolicy endpoints = new StorageEndpointPolicy(
                true, List.of(URI.create(RustFsSupport.endpoint(rustFs)).getHost()));
        return new RustFsLookup(bridge, endpoints, signer, new TradedKeys(endpoints, clock, new RustFsStorageFacts()));
    }

    @Test
    void namesTheUsersDirectPoliciesAndThoseOfHerEnabledGroups() {
        assertThat(check.check(CAROL)).isEqualTo(new TradePermit(CAROL, List.of(EDITOR_FILES, "readwrite")));
    }

    @Test
    void rootIsAUserHoldingTheConfiguredPolicyWhenTheInstallNamesIt() {
        String root = RustFsSupport.rootCredentials().accessKeyId();
        assertThat(lookup.userNames()).doesNotContain(root);
        try (RustFsLookup namingRoot = lookupNaming(LOOKUP_POLICY, new BridgeSettings.Root(root, "readwrite"))) {
            assertThat(new FederatedAccessCheck(namingRoot).check(root))
                    .isEqualTo(new TradePermit(root, List.of("readwrite")));
            assertThat(namingRoot.userNames()).contains(root, CAROL);
        }
    }

    // A setting that names a real user by mistake gives them nothing: RustFS's answer wins.
    @Test
    void aUserTheRootSettingNamesKeepsTheirOwnState() {
        try (RustFsLookup namingErin = lookupNaming(LOOKUP_POLICY, new BridgeSettings.Root(ERIN, "readwrite"))) {
            assertThatThrownBy(() -> new FederatedAccessCheck(namingErin).check(ERIN))
                    .isInstanceOfSatisfying(
                            FederatedAccessRevokedException.class,
                            revoked -> assertThat(revoked.getReason())
                                    .isEqualTo(FederatedAccessRevokedException.Reason.USER_DISABLED));
        }
    }

    @Test
    void policiesOnlyThroughAGroupAreEnough() {
        assertThat(check.check(DAVE).policies()).containsExactly(EDITOR_FILES);
    }

    @Test
    void aDisabledUserIsRefused() {
        assertRevoked(ERIN, FederatedAccessRevokedException.Reason.USER_DISABLED);
    }

    @Test
    void aUserWhoseOnlyGroupIsDisabledIsRefused() {
        assertRevoked(FRANK, FederatedAccessRevokedException.Reason.NO_POLICY);
    }

    @Test
    void aGoneUserAndTheRootUserAreRefused() {
        assertRevoked("access-nobody", FederatedAccessRevokedException.Reason.USER_GONE);
        assertRevoked("harness-root", FederatedAccessRevokedException.Reason.USER_GONE);
    }

    @Test
    void aMissingLookupPolicyIsTheAdminsToFix() {
        try (RustFsLookup refused = lookupNaming("no-such-lookup")) {
            assertThatThrownBy(() -> refused.findUser(CAROL))
                    .isInstanceOfSatisfying(
                            ProviderLookupFailedException.class,
                            failed -> assertThat(failed.getKind())
                                    .isEqualTo(ProviderLookupFailedException.Kind.LOOKUP_REFUSED));
        }
    }

    @Test
    void aDeletedUserIsReportedSoItsIdentityCanBeRetired() {
        try (RustFsAdmin root = RustFsSupport.rootAdmin(rustFs)) {
            assertOk(root.addUser("access-gone", "access-gone-secret"));
            assertOk(root.removeUser("access-gone"));
        }
        UserIdentityRepository identities = mock(UserIdentityRepository.class);
        when(identities.findSubjectsByIssuer(RustFsSupport.endpoint(rustFs))).thenReturn(List.of(CAROL, "access-gone"));

        assertThat(new GoneUserReport(lookup, identities, new SimpleMeterRegistry()).report())
                .containsExactly("access-gone");
    }

    /**
     * Why the report exists: RustFS knows a user only by name. A user deleted and created again under
     * the same name answers exactly as the first did, with no id that would tell them apart.
     */
    @Test
    void rustFsGivesAUserNoIdBeyondItsName() throws ParseException {
        try (RustFsAdmin root = RustFsSupport.rootAdmin(rustFs)) {
            assertOk(root.addUser("access-heidi", "access-heidi-secret"));
            var first = JSONObjectUtils.parse(okBody(root.userInfo("access-heidi")));
            assertOk(root.removeUser("access-heidi"));
            assertOk(root.addUser("access-heidi", "another-heidi-secret"));
            var second = JSONObjectUtils.parse(okBody(root.userInfo("access-heidi")));

            assertThat(first.keySet()).isSubsetOf("status", "policyName", "memberOf", "updatedAt");
            assertThat(second.keySet()).isEqualTo(first.keySet());
            assertThat(second.get("status")).isEqualTo(first.get("status"));
        }
    }

    private void assertRevoked(String username, FederatedAccessRevokedException.Reason reason) {
        assertThatThrownBy(() -> check.check(username))
                .isInstanceOfSatisfying(
                        FederatedAccessRevokedException.class,
                        revoked -> assertThat(revoked.getReason()).isEqualTo(reason));
    }

    private static String okBody(RustFsAdmin.Answer answer) {
        assertOk(answer);
        return answer.body();
    }

    private static void assertOk(RustFsAdmin.Answer answer) {
        assertThat(answer.status()).as(answer.body()).isEqualTo(200);
    }
}
