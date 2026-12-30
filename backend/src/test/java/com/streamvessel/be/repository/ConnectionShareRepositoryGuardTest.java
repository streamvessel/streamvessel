package com.streamvessel.be.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import java.lang.reflect.Method;
import java.lang.reflect.ParameterizedType;
import java.lang.reflect.Type;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.springframework.data.jpa.repository.Query;

/**
 * Access is enforced inside two queries rather than at call sites, so a <em>read</em> of what a
 * recipient may reach cannot forget it. Spring Data will happily synthesize an unfiltered query
 * from a new derived method name, so this allowlist is what makes that a build failure.
 *
 * <p>An allowlist, not a naming heuristic: {@code findScope} is recipient-scoped and must stay
 * unfiltered, so "no recipient-scoped method beyond the two filtered ones" would fail on day one
 * and invite a "fix" that 500s every re-grant to a not-yet-accepted recipient.
 */
class ConnectionShareRepositoryGuardTest {

    /** Each entry states why it is safe. */
    private static final Set<String> ALLOWED = Set.of(
            // Requires an accepted invitation: the recipient's own listing (findReceived).
            "findAllByRecipientEmail",
            // Requires an accepted invitation: resolveAccess, the hot path.
            "findAllByConnectionIdAndRecipientEmail",
            // Deliberately unfiltered: the upsert lookup, not a read of reachable shares.
            "findByConnectionIdAndRecipientEmailAndBucketAndKeyPrefix",
            // Deliberately unfiltered: a ceiling, counting what the owner currently shares.
            "countDistinctConnectionsSharedWith",
            // Deliberately unfiltered: owner-scoped, a boolean for the invitation mail decision.
            "existsByConnectionIdAndOwnerUserIdAndRecipientEmail",
            // Deliberately unfiltered: a boolean that only lets an invited address create an account.
            "existsByRecipientEmail",
            // Deliberately unfiltered by acceptance — filtered to PENDING instead, and projected
            // to PendingShareRow so it can never be handed to toGrant or ConnectionAccess.
            "findPendingByRecipientEmail",
            // Deliberately unfiltered: not a read at all — the recipient leaving, which deletes
            // the shares they added from public links and returns only a count.
            "deleteAddedFromPublicLinks");

    private static final Set<String> ACCEPTANCE_FILTERED =
            Set.of("findAllByRecipientEmail", "findAllByConnectionIdAndRecipientEmail");

    /** The only two methods allowed to hand back the raw entity — every other ALLOWED method must
     *  project, so a later change cannot quietly widen its return type into an unfiltered read. */
    private static final Set<String> MAY_RETURN_ENTITY;

    static {
        MAY_RETURN_ENTITY = new HashSet<>(ACCEPTANCE_FILTERED);
        MAY_RETURN_ENTITY.add("findByConnectionIdAndRecipientEmailAndBucketAndKeyPrefix");
    }

    @Test
    void everyRecipientScopedMethodIsAccountedFor() {
        // Name OR query text: a @Query method can filter on the recipient's email under any name,
        // in JPQL (recipientEmail) or native SQL (recipient_email) — normalising away the
        // underscore is what stops a native-query method escaping both checks.
        Set<String> found = Arrays.stream(ConnectionShareRepository.class.getDeclaredMethods())
                .filter(m -> m.getName().toLowerCase().contains("recipient") || referencesRecipientEmail(m))
                .map(Method::getName)
                .collect(Collectors.toSet());

        assertThat(found)
                .as("a new recipient-scoped repository method must decide, in writing, whether it "
                        + "requires an accepted invitation — add it to ALLOWED with a one-line reason")
                .isSubsetOf(ALLOWED);
        // Guards the query-text branch itself: this method's name contains no "recipient".
        assertThat(found).contains("countDistinctConnectionsSharedWith");
    }

    /** Enumerating the methods is not enough — the filter has to still be in them. */
    @Test
    void bothRecipientSideReadsRequireAnAcceptedInvitation() {
        for (String name : ACCEPTANCE_FILTERED) {
            Method method = Arrays.stream(ConnectionShareRepository.class.getDeclaredMethods())
                    .filter(m -> m.getName().equals(name))
                    .findFirst()
                    .orElseThrow();
            assertThat(queryOf(method))
                    .as(
                            "%s is a recipient-side read and must require an ACCEPTED invitation — "
                                    + "access is status, never accepted_at, because a withdrawal leaves the "
                                    + "timestamp behind and must not leave access live",
                            name)
                    .contains("InvitationStatus.ACCEPTED")
                    .as("%s must drop a share whose public link has expired", name)
                    .contains("s.expiresAt IS NULL OR s.expiresAt > CURRENT_TIMESTAMP");
        }
    }

    /**
     * The other escape: an ALLOWED entry records only a comment, so nothing stops a later change
     * of a projecting method's return type back to {@code ConnectionShareEntity} — which is
     * exactly the shape that grants access, unfiltered by acceptance.
     */
    @Test
    void onlyTheAcceptanceFilteredReadsAndTheUpsertLookupMayReturnTheEntity() {
        for (String name : ALLOWED) {
            if (MAY_RETURN_ENTITY.contains(name)) {
                continue;
            }
            Method method = Arrays.stream(ConnectionShareRepository.class.getDeclaredMethods())
                    .filter(m -> m.getName().equals(name))
                    .findFirst()
                    .orElseThrow();
            assertThat(returnsConnectionShareEntity(method))
                    .as(
                            "%s is not the acceptance-filtered pair or the upsert lookup, so it must "
                                    + "not return ConnectionShareEntity",
                            name)
                    .isFalse();
        }
    }

    private static boolean referencesRecipientEmail(Method method) {
        return queryOf(method).toLowerCase().replace("_", "").contains("recipientemail");
    }

    private static String queryOf(Method method) {
        Query query = method.getAnnotation(Query.class);
        return query == null ? "" : query.value();
    }

    private static boolean returnsConnectionShareEntity(Method method) {
        if (ConnectionShareEntity.class.isAssignableFrom(method.getReturnType())) {
            return true;
        }
        Type generic = method.getGenericReturnType();
        if (generic instanceof ParameterizedType parameterized) {
            for (Type argument : parameterized.getActualTypeArguments()) {
                if (argument.equals(ConnectionShareEntity.class)) {
                    return true;
                }
            }
        }
        return false;
    }
}
