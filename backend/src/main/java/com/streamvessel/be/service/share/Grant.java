package com.streamvessel.be.service.share;

import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.util.BucketPath;
import java.util.EnumSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Everything one user may do on one connection: the set of scopes shared with them. Empty means
 * no access at all. Where scopes overlap the most permissive one wins.
 */
public record Grant(List<ShareScope> scopes) {

    /** No access at all. */
    public static final Grant NONE = new Grant(List.of());

    /**
     * Every bucket, every key, at {@code FULL} with all of history — "not restricted", as a grant that can be
     * intersected with another. Distinct from {@link #NONE}, which permits nothing: composing
     * restrictions needs the two to be different values rather than one empty list meaning both.
     */
    public static final Grant UNRESTRICTED = new Grant(List.of(ShareScope.place("", "")));

    /**
     * An owner's own connection scope, expressed as a grant so a {@code bucketPath}-restricted
     * connection is enforced by the same code that enforces a share rather than by a second set of
     * per-endpoint checks. {@code FULL} with all of history because the restriction is about *where*, not about what;
     * {@link #UNRESTRICTED} when the connection carries no scope, so the result composes.
     */
    public static Grant ofConnectionScope(BucketPath scope) {
        return scope.isScoped() ? new Grant(List.of(ShareScope.place(scope.bucket(), scope.prefix()))) : UNRESTRICTED;
    }

    /**
     * This grant as it can actually be exercised on a connection restricted to {@code scope}. A
     * share made before the connection was narrowed still names more than it reaches, and
     * reporting that would root the recipient somewhere nothing opens.
     */
    public Grant within(BucketPath scope) {
        if (!scope.isScoped()) {
            return this;
        }
        return new Grant(scopes.stream()
                .map(s -> s.within(scope))
                .flatMap(Optional::stream)
                .toList());
    }

    /**
     * This grant as it can be exercised under {@code other} as well: a scope survives only where
     * both cover it, at the lower of the two permissions. Every pair is considered, so a token
     * scoped to two buckets keeps whichever of them a share also grants.
     */
    public Grant intersect(Grant other) {
        return new Grant(scopes.stream()
                .flatMap(s -> other.scopes.stream().map(s::intersect).flatMap(Optional::stream))
                .toList());
    }

    /**
     * The most this grant allows anywhere on the connection — the badge a listing shows, not the
     * basis of any decision, which is {@link #effectivePermission} per path. {@code FULL} for
     * {@link #UNRESTRICTED}, whose one wildcard scope already says so.
     */
    public SharePermission highestPermission() {
        return scopes.stream().map(ShareScope::permission).reduce(null, SharePermission::higher);
    }

    /** The most history this grant allows anywhere on the connection; a badge, like {@link #highestPermission}. */
    public HistoryAccess highestHistory() {
        return scopes.stream().map(ShareScope::history).reduce(HistoryAccess.NONE, HistoryAccess::higher);
    }

    /** The most history any scope in {@code bucket} allows: what a key may do there, in some folder. */
    public HistoryAccess highestHistoryIn(String bucket) {
        return scopes.stream()
                .filter(s -> s.coversBucket(bucket))
                .map(ShareScope::history)
                .reduce(HistoryAccess.NONE, HistoryAccess::higher);
    }

    /** The listing scopes that also show history: where a version listing may be answered from. */
    public Grant historyListing() {
        return new Grant(listing().scopes.stream()
                .filter(s -> s.history() != HistoryAccess.NONE)
                .toList());
    }

    /** The scopes that allow listing; {@link #pathsTowardScopes} on the whole grant still leads to the rest. */
    public Grant listing() {
        return new Grant(scopes.stream()
                .filter(s -> FileOperation.allowedBy(s.permission()).contains(FileOperation.LIST))
                .toList());
    }

    /** True when this grant permits nothing at all — the inert share, and the composed grant of a
     *  token scoped somewhere its connection does not reach. */
    public boolean isEmpty() {
        return scopes.isEmpty();
    }

    /** True when this grant restricts nothing, so a caller may keep the unwrapped gateway. */
    public boolean isUnrestricted() {
        return equals(UNRESTRICTED);
    }

    /** True when some scope covers {@code bucket}/{@code key} at {@code required} or above. */
    public boolean allows(String bucket, String key, SharePermission required) {
        return scopes.stream()
                .anyMatch(s -> s.coversBucket(bucket)
                        && s.coversKey(key)
                        && s.permission().covers(required));
    }

    /**
     * The prefix to actually list, or empty when the caller is outside every scope. A prefix
     * already inside the scope passes through untouched so partial-name search still works; the
     * folder-named-without-its-slash case is canonicalised, or S3's literal matching would spill
     * into a sibling.
     */
    public Optional<String> listablePrefix(String bucket, String prefix) {
        // A null prefix means "no filter", which is the same request as "" — and keeps the
        // Optional from carrying a null.
        String requested = prefix == null ? "" : prefix;
        if (scopes.stream().anyMatch(s -> s.coversBucket(bucket) && s.coversRawListing(requested))) {
            return Optional.of(requested);
        }
        if (scopes.stream().anyMatch(s -> s.coversBucket(bucket) && s.coversListing(requested))) {
            return Optional.of(ShareScope.normalize(requested));
        }
        return Optional.empty();
    }

    /**
     * Sub-folders of {@code prefix} that lead down to a scope, for the case where the caller is
     * listing *above* their grant. Lets a deeply-scoped share be browsed from the bucket root
     * without exposing anything the recipient doesn't already know the path of.
     */
    public List<String> pathsTowardScopes(String bucket, String prefix) {
        return scopes.stream()
                .filter(s -> s.coversBucket(bucket) && s.isBelow(prefix))
                .map(s -> s.nextSegmentFrom(prefix))
                .distinct()
                .toList();
    }

    /** True when some scope reaches {@code bucket}: it names it, or names no bucket at all. */
    public boolean coversBucket(String bucket) {
        return scopes.stream().anyMatch(s -> s.coversBucket(bucket));
    }

    /** Empty when every bucket on the connection is granted; otherwise the named buckets. */
    public Optional<Set<String>> grantedBuckets() {
        if (scopes.stream().anyMatch(s -> s.bucket().isEmpty())) {
            return Optional.empty();
        }
        return Optional.of(scopes.stream().map(ShareScope::bucket).collect(Collectors.toSet()));
    }

    /**
     * The level the caller actually holds at {@code bucket}/{@code key}, or null when no scope
     * covers it — a folder on the chain leading down to a grant, browsable but nothing more. READ
     * and WRITE_ONLY together make WRITE.
     */
    public SharePermission effectivePermission(String bucket, String key) {
        return scopes.stream()
                .filter(s -> s.coversBucket(bucket) && s.coversKey(key))
                .map(ShareScope::permission)
                .reduce(null, SharePermission::higher);
    }

    /**
     * The history held at {@code bucket}/{@code key}: of the scopes covering it, the most any one
     * allows, each already clamped to its own level. {@code NONE} where no scope covers it.
     */
    public HistoryAccess historyAt(String bucket, String key) {
        return scopes.stream()
                .filter(s -> s.coversBucket(bucket) && s.coversKey(key))
                .map(ShareScope::history)
                .reduce(HistoryAccess.NONE, HistoryAccess::higher);
    }

    /**
     * What this grant allows at {@code bucket}/{@code key}: its level's operations, plus history
     * and purge as its scopes there allow. Read only and Upload only over one place make Read and
     * write, and the Read only scope's history then lets that place restore.
     */
    public Set<FileOperation> operationsAt(String bucket, String key) {
        Set<FileOperation> operations = EnumSet.noneOf(FileOperation.class);
        operations.addAll(FileOperation.allowedBy(effectivePermission(bucket, key)));
        operations.addAll(historyAt(bucket, key).operations());
        return operations;
    }

    /**
     * The single {@code bucket/prefix/} root this grant browses from, in the form the web app
     * already understands, or empty when it spans buckets and the client should pick one first.
     *
     * <p>Several scopes inside one bucket collapse to the bucket: listing there shows only the
     * folders leading to each grant (see {@link #pathsTowardScopes}), so nothing is over-exposed.
     */
    public Optional<String> bucketPath() {
        Optional<Set<String>> buckets = grantedBuckets();
        if (buckets.isEmpty() || buckets.get().size() != 1) {
            return Optional.empty();
        }
        String bucket = buckets.get().iterator().next();
        Set<String> prefixes = scopes.stream().map(ShareScope::keyPrefix).collect(Collectors.toSet());
        String prefix = prefixes.size() == 1 ? prefixes.iterator().next() : "";
        return Optional.of(new BucketPath(bucket, prefix).normalized());
    }
}
