package com.streamvessel.be.ingest;

import com.streamvessel.be.ingest.dto.CreateLogAgentRequest;
import com.streamvessel.be.ingest.dto.CreatedLogAgentDto;
import com.streamvessel.be.ingest.dto.CreatedSecretDto;
import com.streamvessel.be.ingest.dto.LogAgentDto;
import com.streamvessel.be.ingest.dto.LogAgentInstanceDto;
import com.streamvessel.be.ingest.dto.LogAgentSecretDto;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.BucketExposureService;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Sha256;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionOperations;
import org.springframework.web.server.ResponseStatusException;

/**
 * Agents and their secrets. Not {@code @Transactional}, for the reason {@link LogAgentTokenService}
 * gives: the token purge is {@code REQUIRES_NEW}. Creation alone runs in a programmatic transaction,
 * because it writes only the agent and its first secret and must not leave one without the other.
 */
@Service
@RequiredArgsConstructor
public class LogAgentService {

    private static final String CLIENT_ID_PREFIX = "sva_";
    private static final Pattern CLIENT_ID = Pattern.compile(CLIENT_ID_PREFIX + "[A-Za-z0-9_-]{22}");
    private static final String SECRET_PREFIX = "svas_";
    private static final int MAX_LIVE_SECRETS = 2;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final LogAgentRepository agents;
    private final LogAgentSecretRepository secrets;
    private final LogAgentAccessTokenRepository tokens;
    private final LogAgentInstanceRepository instances;
    private final S3ConnectionService connections;
    private final TransactionOperations transactions;
    private final Clock clock;

    /** On an owned S3 connection only, inside its {@code bucketPath}. */
    public CreatedLogAgentDto create(Long userId, CreateLogAgentRequest request) {
        S3ConnectionEntity connection = connections.getConnection(userId, request.connectionId());
        if (Connector.orDefault(connection.getConnector()) != Connector.S3) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Log agents need an S3 connection");
        }
        String bucket = request.bucket().strip();
        if (!BucketExposureService.isPlainBucket(bucket)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Not a valid bucket name");
        }
        String prefix = IngestKeys.normalizePrefix(request.prefix());
        if (prefix == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Not a valid folder");
        }
        if (!insideConnection(connection, bucket, prefix)) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "The folder must be inside the connection's bucket path");
        }
        Instant now = clock.instant();
        requireFuture(request.secretExpiresAt(), now);

        LogAgent draft = new LogAgent();
        draft.setClientId(CLIENT_ID_PREFIX + Base64Url.encode(randomBytes(16)));
        draft.setUserId(userId);
        draft.setConnectionId(connection.getId());
        draft.setBucket(bucket);
        draft.setPrefix(prefix);
        draft.setName(request.name().strip());
        draft.setLimits(request.limits());
        draft.setCreatedAt(now);

        // One transaction, so a failed secret leaves no agent behind that nobody holds credentials
        // for. It touches only these two tables, never the REQUIRES_NEW token purge.
        return transactions.execute(status -> {
            LogAgent agent = agents.save(draft);
            Minted minted = mintSecret(agent.getId(), request.secretExpiresAt(), now);
            return new CreatedLogAgentDto(
                    toDto(agent, List.of(minted.secret()), List.of()), agent.getClientId(), minted.plaintext());
        });
    }

    public List<LogAgentDto> list(Long userId) {
        List<LogAgent> owned = agents.findByUserIdOrderByCreatedAtAsc(userId);
        List<UUID> ids = owned.stream().map(LogAgent::getId).toList();
        Map<UUID, List<LogAgentSecret>> secretsByAgent =
                secrets.findByAgentIdIn(ids).stream().collect(Collectors.groupingBy(LogAgentSecret::getAgentId));
        Map<UUID, List<LogAgentInstance>> instancesByAgent =
                instances.findByAgentIdIn(ids).stream().collect(Collectors.groupingBy(LogAgentInstance::getAgentId));
        return owned.stream()
                .map(agent -> toDto(
                        agent,
                        secretsByAgent.getOrDefault(agent.getId(), List.of()),
                        instancesByAgent.getOrDefault(agent.getId(), List.of())))
                .toList();
    }

    /** The rotation step: refused while two secrets are live, and on a revoked agent. */
    public CreatedSecretDto addSecret(Long userId, UUID agentId, Instant expiresAt) {
        LogAgent agent = owned(userId, agentId);
        if (agent.isRevoked()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This agent has been revoked");
        }
        Instant now = clock.instant();
        requireFuture(expiresAt, now);
        if (liveSecrets(agentId, now) >= MAX_LIVE_SECRETS) {
            throw tooManySecrets();
        }
        Minted minted = mintSecret(agentId, expiresAt, now);
        // Counted again after the insert: two concurrent requests can both pass the check above,
        // and the cap exists so that no third credential sits beside the two the customer knows.
        if (liveSecrets(agentId, now) > MAX_LIVE_SECRETS) {
            secrets.delete(minted.secret());
            throw tooManySecrets();
        }
        return new CreatedSecretDto(LogAgentSecretDto.from(minted.secret()), minted.plaintext());
    }

    /** Its tokens go with it, so a rotation takes effect on the next request rather than in 15 minutes. */
    public void deleteSecret(Long userId, UUID agentId, UUID secretId) {
        owned(userId, agentId);
        LogAgentSecret secret = secrets.findById(secretId)
                .filter(s -> s.getAgentId().equals(agentId))
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        // The secret first: a token minted in between is then refused by verify's join to the
        // secret, and the token delete only tidies up.
        secrets.delete(secret);
        tokens.deleteBySecretId(secret.getId());
    }

    /** Idempotent. Its tokens are kept to expiry, so an agent still holding one hears agent_revoked. */
    public void revoke(Long userId, UUID agentId) {
        LogAgent agent = owned(userId, agentId);
        if (!agent.isRevoked()) {
            agent.setRevokedAt(clock.instant());
            agents.save(agent);
        }
    }

    /** Whether {@code bucket}/{@code key} still lies inside what the connection's own scope reaches. */
    static boolean insideConnection(S3ConnectionEntity connection, String bucket, String key) {
        // The gateway's own composition, so this pre-check cannot disagree with what it enforces.
        return ConnectionAccess.asOwner(connection)
                .effectiveGrant(Grant.UNRESTRICTED)
                .allows(bucket, key, SharePermission.WRITE);
    }

    /** {@code sva_} and 16 random bytes, base64url, as {@link #create} mints them. */
    static boolean isWellFormedClientId(String clientId) {
        return clientId != null && CLIENT_ID.matcher(clientId).matches();
    }

    private long liveSecrets(UUID agentId, Instant now) {
        return secrets.findByAgentId(agentId).stream()
                .filter(s -> s.isLive(now))
                .count();
    }

    private static ResponseStatusException tooManySecrets() {
        return new ResponseStatusException(HttpStatus.CONFLICT, "An agent holds at most two secrets; delete one first");
    }

    private LogAgent owned(Long userId, UUID agentId) {
        return agents.findByIdAndUserId(agentId, userId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    private Minted mintSecret(UUID agentId, Instant expiresAt, Instant now) {
        String plaintext = SECRET_PREFIX + Base64Url.encode(randomBytes(32));
        LogAgentSecret secret = new LogAgentSecret();
        secret.setAgentId(agentId);
        secret.setSecretHash(Sha256.hex(plaintext));
        secret.setCreatedAt(now);
        secret.setExpiresAt(expiresAt);
        return new Minted(secrets.save(secret), plaintext);
    }

    private static void requireFuture(Instant expiresAt, Instant now) {
        if (expiresAt != null && !expiresAt.isAfter(now)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "A secret's expiry must be in the future");
        }
    }

    private static byte[] randomBytes(int length) {
        byte[] bytes = new byte[length];
        RANDOM.nextBytes(bytes);
        return bytes;
    }

    private static LogAgentDto toDto(LogAgent agent, List<LogAgentSecret> secrets, List<LogAgentInstance> instances) {
        return new LogAgentDto(
                agent.getId(),
                agent.getClientId(),
                agent.getConnectionId(),
                agent.getBucket(),
                agent.getPrefix(),
                agent.folder(),
                agent.getName(),
                agent.getLimits(),
                agent.getCreatedAt(),
                agent.getRevokedAt(),
                secrets.stream()
                        .sorted(Comparator.comparing(LogAgentSecret::getCreatedAt))
                        .map(LogAgentSecretDto::from)
                        .toList(),
                instances.stream()
                        .sorted(Comparator.comparing(LogAgentInstance::getName))
                        .map(LogAgentInstanceDto::from)
                        .toList());
    }

    private record Minted(LogAgentSecret secret, String plaintext) {
        @Override
        public String toString() {
            return "Minted[secret=" + secret.getId() + "]";
        }
    }
}
