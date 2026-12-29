package com.streamvessel.be.publiclink;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.publiclink.dto.AddedPublicLinkDto;
import com.streamvessel.be.publiclink.dto.CreatePublicLinkRequest;
import com.streamvessel.be.publiclink.dto.PublicFileLinkDto;
import com.streamvessel.be.publiclink.dto.PublicItemDto;
import com.streamvessel.be.publiclink.dto.PublicLinkDto;
import com.streamvessel.be.publiclink.dto.PublicLinkInfoDto;
import com.streamvessel.be.publiclink.dto.PublicListPageDto;
import com.streamvessel.be.repository.ConnectionShareRepository;
import com.streamvessel.be.repository.PublicLinkAddCount;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.model.ListMode;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Emails;
import com.streamvessel.be.util.KeyPrefixes;
import com.streamvessel.be.util.Sha256;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

/**
 * Public links: an owner's file or folder, readable by anyone holding the URL. Only the owner of a
 * connection may publish from it (a recipient of a shared connection would be publishing someone
 * else's data), and only an S3 or an Azure one, the kinds the backend reads through a gateway.
 *
 * A visitor never gets a wider gateway than the link: a folder link reads through a READ grant on
 * its prefix, intersected with the connection's own scope, and a file link only ever presigns its
 * one key. A password, when set, is traded for a grant that is an HMAC keyed by the bcrypt hash, so
 * it needs no server state, works across instances, and dies when the link does.
 */
@Service
@RequiredArgsConstructor
public class PublicLinkService {

    static final String TOKEN_PREFIX = "svpl_";
    /** One salt for every link: decrypting a list of links must not derive one key per row. */
    private static final String TOKEN_SALT = "7075626c69632d6c696e6b";

    static final Duration GRANT_LIFETIME = Duration.ofHours(12);
    static final int LINK_MINUTES = 60;
    static final int MIN_PASSWORD_LENGTH = 4;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final PublicLinkRepository repository;
    private final S3ConnectionService s3ConnectionService;
    private final S3ConnectionRepository s3ConnectionRepository;
    private final S3ClientProvider s3ClientProvider;
    private final S3Service s3Service;
    private final EncryptorService encryptorService;
    private final PasswordEncoder passwordEncoder;
    private final UnlockLimiter unlockLimiter;
    private final ConnectionShareRepository connectionShareRepository;
    private final Clock clock;

    // ---- the owner's side ----

    public PublicLinkDto create(User owner, CreatePublicLinkRequest request) {
        S3ConnectionEntity connection = s3ConnectionService.getConnection(owner.getId(), request.connectionId());
        ConnectorGuard.requireObjectStorage(connection);
        String key = request.folder() ? KeyPrefixes.toFolderPrefix(request.key()) : request.key();
        if (key.length() > ShareScope.MAX_KEY_PREFIX_LENGTH) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "The key may be at most " + ShareScope.MAX_KEY_PREFIX_LENGTH + " characters");
        }
        if (!request.folder() && (key.isEmpty() || key.endsWith("/"))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "A file link needs the file's key");
        }
        String password = request.password() == null || request.password().isBlank() ? null : request.password();
        if (password != null && password.length() < MIN_PASSWORD_LENGTH) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "A password needs at least " + MIN_PASSWORD_LENGTH + " characters");
        }

        // Reached through the owner's own gateway, so a key outside a scoped connection's path is
        // refused here exactly as browsing it would be, and a missing file is not published.
        StorageGateway gw = s3ClientProvider.getStorageGateway(connection, request.bucket());
        if (request.folder()) {
            s3Service.listPage(gw, request.bucket(), key, ListMode.CHILDREN, 1, null);
        } else {
            s3Service.getObjectMetadata(gw, request.bucket(), key);
        }

        byte[] secret = new byte[32];
        RANDOM.nextBytes(secret);
        String token = TOKEN_PREFIX + Base64Url.encode(secret);
        Instant now = clock.instant();

        PublicLink link = new PublicLink();
        link.setUserId(owner.getId());
        link.setConnectionId(connection.getId());
        link.setBucket(request.bucket());
        link.setObjectKey(key);
        link.setFolder(request.folder());
        link.setTokenHash(Sha256.hex(token));
        link.setTokenCiphertext(encryptorService.encrypt(token, TOKEN_SALT));
        link.setPasswordHash(password == null ? null : passwordEncoder.encode(password));
        link.setCreatedAt(now);
        link.setExpiresAt(request.expiresInDays() == null ? null : now.plus(Duration.ofDays(request.expiresInDays())));
        return toDto(repository.save(link), token, 0);
    }

    public List<PublicLinkDto> list(User owner, UUID connectionId) {
        List<PublicLink> links = connectionId == null
                ? repository.findAllByUserIdOrderByCreatedAtDesc(owner.getId())
                : repository.findAllByUserIdAndConnectionIdOrderByCreatedAtDesc(owner.getId(), connectionId);
        Map<UUID, Long> added = links.isEmpty()
                ? Map.of()
                : connectionShareRepository
                        .countByPublicLinkIds(
                                links.stream().map(PublicLink::getId).toList())
                        .stream()
                        .collect(Collectors.toMap(PublicLinkAddCount::publicLinkId, PublicLinkAddCount::count));
        return links.stream()
                .map(link -> toDto(
                        link,
                        encryptorService.decrypt(link.getTokenCiphertext(), TOKEN_SALT),
                        added.getOrDefault(link.getId(), 0L)))
                .toList();
    }

    private static PublicLinkDto toDto(PublicLink link, String token, long addedCount) {
        return new PublicLinkDto(
                link.getId(),
                link.getConnectionId(),
                link.getBucket(),
                link.getObjectKey(),
                link.isFolder(),
                token,
                link.hasPassword(),
                link.getCreatedAt(),
                link.getExpiresAt(),
                addedCount);
    }

    /** Revoking ends every share visitors made by adding the link, in the same transaction. */
    @Transactional
    public void revoke(User owner, UUID id) {
        PublicLink link = repository
                .lockByIdAndUserId(id, owner.getId())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Public link not found"));
        connectionShareRepository.deleteAllByPublicLinkId(link.getId());
        repository.delete(link);
    }

    // ---- a signed-in visitor's side ----

    /**
     * Adds a folder link to the visitor's own account, as a READ share of the link's folder that
     * appears under their shared connections. Everything a shared connection can do then works on
     * it (the Explorer, search, MCP) through the usual ScopedStorageGateway; the share needs no
     * invitation, since adding it is the consent, and ends with the link: revoked, it is deleted;
     * expired, the recipient-side reads drop it.
     *
     * A file link cannot be added: a share covers a folder, and the file's would expose the files
     * beside it. Adding twice answers the same share. A scope the owner already granted the
     * visitor by email is theirs that way, and is left alone.
     */
    @Transactional
    public AddedPublicLinkDto add(User visitor, String token, String grant) {
        PublicLink opened = openWithGrant(token, grant).link();
        if (!opened.isFolder()) {
            throw new PublicLinkException(HttpStatus.CONFLICT, PublicLinkException.FILE_LINK);
        }
        // Held until this transaction commits, so a revoke either runs first (the link is gone
        // and this answers not found) or waits and then deletes the share this inserts.
        PublicLink link = repository
                .lockByIdAndUserId(opened.getId(), opened.getUserId())
                .orElseThrow(PublicLinkException::notFound);
        if (link.getUserId().equals(visitor.getId())) {
            return added(link, true);
        }
        // A share is stored against the visitor's email.
        String recipient = Emails.normalized(visitor.getEmail())
                .orElseThrow(() -> new PublicLinkException(HttpStatus.CONFLICT, PublicLinkException.EMAIL_REQUIRED));
        // A folder link's key is already its prefix, slash-terminated: create() normalised it.
        String prefix = link.getObjectKey();
        var existing = connectionShareRepository.findByConnectionIdAndRecipientEmailAndBucketAndKeyPrefix(
                link.getConnectionId(), recipient, link.getBucket(), prefix);
        if (existing.isPresent() && !expiredLinkShare(existing.get())) {
            if (!link.getId().equals(existing.get().getPublicLinkId())) {
                throw new PublicLinkException(HttpStatus.CONFLICT, PublicLinkException.ALREADY_SHARED);
            }
            return added(link, false);
        }
        // A share left by another link that has since expired gives no access; this link takes it over.
        ConnectionShareEntity share = existing.orElseGet(ConnectionShareEntity::new);
        share.setConnectionId(link.getConnectionId());
        share.setOwnerUserId(link.getUserId());
        share.setRecipientEmail(recipient);
        share.setBucket(link.getBucket());
        share.setKeyPrefix(prefix);
        share.setPermission(SharePermission.READ);
        share.setCreatedAt(LocalDateTime.ofInstant(clock.instant(), ZoneOffset.UTC));
        share.setPublicLinkId(link.getId());
        share.setExpiresAt(link.getExpiresAt());
        try {
            connectionShareRepository.saveAndFlush(share);
        } catch (DataIntegrityViolationException e) {
            // A second tab adding the same link won the unique-scope race; its row is this one.
            connectionShareRepository
                    .findByConnectionIdAndRecipientEmailAndBucketAndKeyPrefix(
                            link.getConnectionId(), recipient, link.getBucket(), prefix)
                    .filter(row -> link.getId().equals(row.getPublicLinkId()))
                    .orElseThrow(() -> e);
        }
        return added(link, false);
    }

    private boolean expiredLinkShare(ConnectionShareEntity share) {
        return share.getPublicLinkId() != null
                && share.getExpiresAt() != null
                && !share.getExpiresAt().isAfter(clock.instant());
    }

    private static AddedPublicLinkDto added(PublicLink link, boolean owned) {
        return new AddedPublicLinkDto(link.getConnectionId(), link.getBucket(), link.getObjectKey(), owned);
    }

    // ---- the visitor's side ----

    /** The link's description; the name and size only once any password has been given. */
    public PublicLinkInfoDto info(String token, String grant) {
        PublicLink link = find(token);
        if (link.hasPassword() && !grantValid(link, grant)) {
            return new PublicLinkInfoDto(null, link.isFolder(), null, null, link.getExpiresAt(), true, null);
        }
        Long size = null;
        Instant lastModified = null;
        S3ConnectionEntity connection = connectionOf(link);
        if (!link.isFolder()) {
            var meta = s3Service.getObjectMetadata(gatewayOf(link, connection), link.getBucket(), link.getObjectKey());
            size = meta.contentLength();
            lastModified = meta.lastModified();
        }
        return new PublicLinkInfoDto(
                nameOf(link.getObjectKey(), link.getBucket()),
                link.isFolder(),
                size,
                lastModified,
                link.getExpiresAt(),
                false,
                ConnectorGuard.isObjectStorage(connection.getConnector()));
    }

    /** Trades the password for a grant to send back as {@code X-Link-Grant}. */
    public String unlock(String token, String password, String address) {
        PublicLink link = find(token);
        if (!link.hasPassword()) {
            return "";
        }
        String linkId = link.getId().toString();
        long wait = unlockLimiter.retryAfter(linkId, address);
        if (wait > 0) {
            throw new PublicLinkException(HttpStatus.TOO_MANY_REQUESTS, PublicLinkException.TOO_MANY_ATTEMPTS, wait);
        }
        if (password == null || !passwordEncoder.matches(password, link.getPasswordHash())) {
            unlockLimiter.recordFailure(linkId, address);
            throw new PublicLinkException(HttpStatus.UNAUTHORIZED, PublicLinkException.WRONG_PASSWORD);
        }
        long expiry = clock.instant().plus(GRANT_LIFETIME).getEpochSecond();
        return expiry + "." + sign(link, expiry);
    }

    /** One page of the shared folder, or of a folder below it; {@code path} is relative to the link. */
    public PublicListPageDto list(String token, String grant, String path, String continuationToken) {
        Opened opened = openWithGrant(token, grant);
        PublicLink link = opened.link();
        if (!link.isFolder()) {
            throw PublicLinkException.notFound();
        }
        String prefix = link.getObjectKey() + KeyPrefixes.toFolderPrefix(relative(path));
        var page = s3Service.listPage(
                opened.gateway(),
                link.getBucket(),
                prefix,
                ListMode.CHILDREN,
                S3Service.MAX_PAGE_SIZE,
                continuationToken == null || continuationToken.isBlank() ? null : continuationToken);
        List<PublicItemDto> items = page.items().stream()
                .filter(row -> !prefix.equals(row.getKey()) && row.getKey().startsWith(link.getObjectKey()))
                .map(row -> toItem(link, row))
                .toList();
        return new PublicListPageDto(items, page.nextContinuationToken());
    }

    /**
     * A presigned GET for the shared file, or for a file in the shared folder. {@code inline} asks
     * for the viewer's tab link, which is inline only for passive types.
     */
    public PublicFileLinkDto fileLink(String token, String grant, String path, boolean inline) {
        Opened opened = openWithGrant(token, grant);
        PublicLink link = opened.link();
        String key;
        if (link.isFolder()) {
            String rel = relative(path);
            if (rel.isEmpty() || rel.endsWith("/")) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "path must name a file");
            }
            key = link.getObjectKey() + rel;
        } else {
            if (path != null && !path.isEmpty()) {
                throw PublicLinkException.notFound();
            }
            key = link.getObjectKey();
        }
        StorageGateway gateway = opened.gateway();
        if (inline) {
            int minutes = s3Service.internalDownloadLinkMinutes(gateway);
            return new PublicFileLinkDto(
                    s3Service.getInternalTabLink(gateway, link.getBucket(), key, minutes), minutes);
        }
        int minutes = gateway.effectivePresignMinutes(LINK_MINUTES);
        return new PublicFileLinkDto(s3Service.getPresignedLinkByKey(gateway, link.getBucket(), key, minutes), minutes);
    }

    private static PublicItemDto toItem(PublicLink link, S3ObjectBrief row) {
        String rel = row.getKey().substring(link.getObjectKey().length());
        boolean folder = rel.endsWith("/");
        return new PublicItemDto(
                rel,
                folder,
                folder ? null : row.getSize(),
                row.getLastModified() == null ? null : row.getLastModified().toInstant());
    }

    private static String relative(String path) {
        if (path == null) {
            return "";
        }
        String rel = path.startsWith("/") ? path.substring(1) : path;
        // Keys are literal to S3, but not to every layer between it and the visitor: a server or
        // proxy that resolves dot segments would turn shared/../other into other, a key the
        // grant's prefix check has already let through. No visitor needs one, so none is taken.
        for (String segment : rel.split("/", -1)) {
            if (segment.equals(".") || segment.equals("..")) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "path must not contain . or .. segments");
            }
        }
        return rel;
    }

    static String nameOf(String key, String bucket) {
        String trimmed = KeyPrefixes.stripTrailingSlash(key);
        if (trimmed.isEmpty()) {
            return bucket;
        }
        return trimmed.substring(trimmed.lastIndexOf('/') + 1);
    }

    private PublicLink find(String token) {
        if (token == null || !token.startsWith(TOKEN_PREFIX)) {
            throw PublicLinkException.notFound();
        }
        PublicLink link = repository.findByTokenHash(Sha256.hex(token)).orElseThrow(PublicLinkException::notFound);
        if (link.isExpiredAt(clock.instant())) {
            throw new PublicLinkException(HttpStatus.GONE, PublicLinkException.EXPIRED);
        }
        return link;
    }

    private Opened openWithGrant(String token, String grant) {
        PublicLink link = find(token);
        if (link.hasPassword() && !grantValid(link, grant)) {
            throw new PublicLinkException(HttpStatus.UNAUTHORIZED, PublicLinkException.PASSWORD_REQUIRED);
        }
        return open(link);
    }

    /**
     * The gateway a visitor reads through, which masks the owner's account in every provider
     * refusal. A folder link's grant is its folder; a file link's is its bucket, since a grant
     * cannot name a single key, and {@link #fileLink} alone narrows it to the file. A link whose
     * connection is gone, or changed hands, is not found.
     */
    private Opened open(PublicLink link) {
        return new Opened(link, gatewayOf(link, connectionOf(link)));
    }

    private StorageGateway gatewayOf(PublicLink link, S3ConnectionEntity connection) {
        String prefix = link.isFolder() ? link.getObjectKey() : "";
        Grant linkGrant = new Grant(List.of(new ShareScope(link.getBucket(), prefix, SharePermission.READ)));
        return s3ClientProvider.getVisitorGateway(connection, linkGrant);
    }

    private S3ConnectionEntity connectionOf(PublicLink link) {
        return s3ConnectionRepository
                .findById(link.getConnectionId())
                .filter(c -> c.getUserId().equals(link.getUserId()))
                .orElseThrow(PublicLinkException::notFound);
    }

    private boolean grantValid(PublicLink link, String grant) {
        if (grant == null) {
            return false;
        }
        int dot = grant.indexOf('.');
        if (dot < 1) {
            return false;
        }
        long expiry;
        try {
            expiry = Long.parseLong(grant.substring(0, dot));
        } catch (NumberFormatException e) {
            return false;
        }
        if (expiry <= clock.instant().getEpochSecond()) {
            return false;
        }
        return MessageDigest.isEqual(
                sign(link, expiry).getBytes(StandardCharsets.US_ASCII),
                grant.substring(dot + 1).getBytes(StandardCharsets.US_ASCII));
    }

    /** Keyed by the bcrypt hash: secret to the server, and replaced whenever the password would be. */
    private static String sign(PublicLink link, long expiry) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(link.getPasswordHash().getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            byte[] tag = mac.doFinal((link.getId() + "|" + expiry).getBytes(StandardCharsets.UTF_8));
            return Base64Url.encode(tag);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 unavailable", e);
        }
    }

    private record Opened(PublicLink link, StorageGateway gateway) {}
}
