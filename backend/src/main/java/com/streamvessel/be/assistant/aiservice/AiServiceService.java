package com.streamvessel.be.assistant.aiservice;

import com.streamvessel.be.assistant.aiservice.dto.AiServiceDto;
import com.streamvessel.be.assistant.aiservice.dto.AiServiceRequest;
import com.streamvessel.be.assistant.aiservice.dto.AiServiceTestResult;
import com.streamvessel.be.assistant.aiservice.dto.ModelListRequest;
import com.streamvessel.be.assistant.permission.BucketPermissionService;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.security.outbound.AiServiceEndpointPolicy;
import java.net.URI;
import java.net.URISyntaxException;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;

/**
 * The user's AI services: saved with the key encrypted, never answered back. One is the default; the
 * first one saved is, and deleting it passes the default to the oldest left.
 */
@Service
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
@RequiredArgsConstructor
public class AiServiceService {

    static final int MAX_PER_USER = 10;

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private static final ToolSpec PING_TOOL = new ToolSpec(
            "ping", "Answers that the connection works.", JSON.readTree("{\"type\":\"object\",\"properties\":{}}"));

    private final AiServiceRepository repository;
    private final EncryptorService encryptorService;
    private final AiServiceEndpointPolicy policy;
    private final AiServiceClients clients;
    private final AiServiceProperties limits;
    private final BucketPermissionService bucketPermissions;

    @Transactional(readOnly = true)
    public List<AiServiceDto> list(Long userId) {
        return repository.findByUserIdOrderByCreatedAtAsc(userId).stream()
                .map(AiServiceDto::of)
                .toList();
    }

    @Transactional
    public AiServiceDto create(Long userId, AiServiceRequest request) {
        if (repository.countByUserId(userId) >= MAX_PER_USER) {
            throw new InvalidAiServiceException("name", "At most " + MAX_PER_USER + " AI services can be saved.");
        }
        if (request.apiKey() == null || request.apiKey().isBlank()) {
            throw new InvalidAiServiceException("apiKey", "An API key is required.");
        }
        AiService service = new AiService();
        service.setUserId(userId);
        service.setSalt(encryptorService.createSalt());
        service.setCreatedAt(Instant.now());
        apply(service, request);
        List<AiService> others = repository.findByUserIdOrderByCreatedAtAsc(userId);
        service.setDefault(others.isEmpty() || Boolean.TRUE.equals(request.isDefault()));
        AiService saved = repository.save(service);
        if (saved.isDefault()) {
            clearDefaultExcept(others, saved.getId());
        }
        return AiServiceDto.of(saved);
    }

    @Transactional
    public AiServiceDto update(Long userId, UUID id, AiServiceRequest request) {
        AiService service = owned(userId, id);
        boolean newAddress = !sameAddress(service, request.kind(), baseUrl(request.kind(), request.baseUrl()));
        if (newAddress && (request.apiKey() == null || request.apiKey().isBlank())) {
            // The stored key was given for the old address; it must not follow to a new one unasked.
            throw new InvalidAiServiceException("apiKey", "Enter the key again for the new address.");
        }
        apply(service, request);
        if (Boolean.TRUE.equals(request.isDefault()) && !service.isDefault()) {
            service.setDefault(true);
            clearDefaultExcept(repository.findByUserIdOrderByCreatedAtAsc(userId), id);
        }
        return AiServiceDto.of(service);
    }

    @Transactional
    public void delete(Long userId, UUID id) {
        AiService service = owned(userId, id);
        repository.delete(service);
        bucketPermissions.forgetAiService(userId, id);
        if (service.isDefault()) {
            repository.findByUserIdOrderByCreatedAtAsc(userId).stream()
                    .filter(other -> !other.getId().equals(id))
                    .min(Comparator.comparing(AiService::getCreatedAt))
                    .ifPresent(oldest -> oldest.setDefault(true));
        }
    }

    /**
     * Asks the model to call one tool. The model is free to answer in text, so it gets a second
     * try; two text answers mean it cannot use tools, which the assistant needs: 422
     * {@code ToolsUnsupported}. An answer cut short says so instead, since that is no verdict on
     * tools. It asks for the same output room a run does, so a service that refuses that room
     * fails here rather than on the user's first message.
     */
    public AiServiceTestResult test(Long userId, UUID id) {
        AiServiceEndpoint endpoint = forRun(userId, id).endpoint();
        ChatRequest ping = new ChatRequest(
                "This is a connection test. Call the ping tool once.",
                List.of(new ChatTurn.UserText("Call the ping tool.")),
                List.of(PING_TOOL),
                limits.maxTokens());
        ModelAnswer answer = clients.send(endpoint, ping);
        if (answer.toolCalls().isEmpty() && !answer.truncated()) {
            answer = clients.send(endpoint, ping);
        }
        if (answer.toolCalls().isEmpty() && answer.truncated()) {
            throw new AiServiceException(
                    AiServiceErrorCode.AiServiceRefused,
                    null,
                    "The model's answer was cut short before it called the tool.");
        }
        if (answer.toolCalls().isEmpty()) {
            throw new AiServiceException(
                    AiServiceErrorCode.ToolsUnsupported, null, "The model answered without calling the tool.");
        }
        return new AiServiceTestResult(true, answer.model().isBlank() ? endpoint.model() : answer.model());
    }

    /** The AI service a run calls: the one named, or the user's default. The key is decrypted here. */
    @Transactional(readOnly = true)
    public RunAiService forRun(Long userId, UUID idOrDefault) {
        AiService service = idOrDefault != null
                ? owned(userId, idOrDefault)
                : repository.findByUserIdOrderByCreatedAtAsc(userId).stream()
                        .filter(AiService::isDefault)
                        .findFirst()
                        .orElseThrow(AiServiceRequiredException::new);
        return new RunAiService(service.getId(), sentTo(service), endpointOf(service, service.getModel()));
    }

    private static String sentTo(AiService service) {
        return switch (service.getKind()) {
            case ANTHROPIC -> "Anthropic";
            case OPENAI -> "OpenAI";
            case OPENAI_COMPATIBLE -> {
                String host = service.getBaseUrl() == null
                        ? null
                        : URI.create(service.getBaseUrl()).getHost();
                yield host == null ? service.getName() : host;
            }
        };
    }

    /**
     * Where to ask for the list of models, with which key: the one the user typed, else the stored
     * key of the service named, used only while the kind and URL are still the ones it was given for.
     * The URL passes the same checks as a saved one. The model is not needed to list.
     */
    @Transactional(readOnly = true)
    public AiServiceEndpoint listingEndpoint(Long userId, ModelListRequest request) {
        String baseUrl = baseUrl(request.kind(), request.baseUrl());
        URI url = baseUrl == null ? null : URI.create(baseUrl);
        if (request.apiKey() != null && !request.apiKey().isBlank()) {
            return AiServiceEndpoint.of(
                    request.kind(), url, null, request.apiKey().strip());
        }
        if (request.serviceId() == null) {
            throw new InvalidAiServiceException("apiKey", "An API key is required.");
        }
        AiService service = owned(userId, request.serviceId());
        if (!sameAddress(service, request.kind(), baseUrl)) {
            throw new InvalidAiServiceException("apiKey", "Enter the key again for the new address.");
        }
        return endpointOf(service, null);
    }

    /** A stored key belongs to the kind and address it was given for. */
    private static boolean sameAddress(AiService service, AiServiceKind kind, String baseUrl) {
        return service.getKind() == kind && Objects.equals(service.getBaseUrl(), baseUrl);
    }

    /** The service's own address and stored key, decrypted here. */
    private AiServiceEndpoint endpointOf(AiService service, String model) {
        return AiServiceEndpoint.of(
                service.getKind(),
                service.getBaseUrl() == null ? null : URI.create(service.getBaseUrl()),
                model,
                encryptorService.decrypt(service.getApiKey(), service.getSalt()));
    }

    private AiService owned(Long userId, UUID id) {
        return repository
                .findByIdAndUserId(id, userId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "AI service not found"));
    }

    private void apply(AiService service, AiServiceRequest request) {
        service.setKind(request.kind());
        service.setName(request.name().strip());
        service.setModel(request.model().strip());
        service.setBaseUrl(baseUrl(request.kind(), request.baseUrl()));
        if (request.apiKey() != null && !request.apiKey().isBlank()) {
            String key = request.apiKey().strip();
            service.storeKey(encryptorService.encrypt(key, service.getSalt()), key, Instant.now());
        }
    }

    private String baseUrl(AiServiceKind kind, String given) {
        String raw = given == null ? "" : given.strip();
        if (kind != AiServiceKind.OPENAI_COMPATIBLE) {
            if (!raw.isEmpty()) {
                throw new InvalidAiServiceException("baseUrl", "Only an OpenAI-compatible service takes a URL.");
            }
            return null;
        }
        if (raw.isEmpty()) {
            throw new InvalidAiServiceException("baseUrl", "An OpenAI-compatible service needs its URL.");
        }
        URI uri;
        try {
            uri = new URI(raw);
        } catch (URISyntaxException e) {
            throw new InvalidAiServiceException("baseUrl", "The URL is not valid.");
        }
        policy.refusal(uri).ifPresent(reason -> {
            throw new InvalidAiServiceException("baseUrl", reason);
        });
        return raw;
    }

    private static void clearDefaultExcept(List<AiService> services, UUID keep) {
        services.stream().filter(other -> !other.getId().equals(keep)).forEach(other -> other.setDefault(false));
    }
}
