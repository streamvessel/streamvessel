package com.streamvessel.be.assistant.aiservice;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.assistant.aiservice.dto.AiServiceDto;
import com.streamvessel.be.assistant.aiservice.dto.AiServiceRequest;
import com.streamvessel.be.assistant.aiservice.dto.ModelListRequest;
import com.streamvessel.be.assistant.permission.BucketPermissionService;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.security.outbound.AiServiceEndpointPolicy;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class AiServiceServiceTest {

    private final List<AiService> rows = new ArrayList<>();
    private final AiServiceRepository repository = mock(AiServiceRepository.class);
    private final EncryptorService encryptor = mock(EncryptorService.class);
    private final AiServiceClients clients = mock(AiServiceClients.class);
    private final BucketPermissionService bucketPermissions = mock(BucketPermissionService.class);
    private final AiServiceService service = new AiServiceService(
            repository,
            encryptor,
            new AiServiceEndpointPolicy(List.of("vllm.internal")),
            clients,
            TestAiServiceProperties.defaults(),
            bucketPermissions);

    @BeforeEach
    void inMemoryRows() {
        when(encryptor.createSalt()).thenReturn("salt");
        when(encryptor.encrypt(any(), any())).thenAnswer(call -> "sealed:" + call.getArgument(0));
        when(encryptor.decrypt(any(), any()))
                .thenAnswer(call -> call.<String>getArgument(0).substring("sealed:".length()));
        when(repository.findByUserIdOrderByCreatedAtAsc(42L)).thenAnswer(call -> List.copyOf(rows));
        when(repository.countByUserId(42L)).thenAnswer(call -> (long) rows.size());
        when(repository.findByIdAndUserId(any(), any()))
                .thenAnswer(call -> rows.stream()
                        .filter(row -> row.getId().equals(call.getArgument(0))
                                && row.getUserId().equals(call.getArgument(1)))
                        .findFirst());
        when(repository.save(any())).thenAnswer(call -> {
            AiService row = call.getArgument(0);
            row.setId(UUID.randomUUID());
            row.setCreatedAt(Instant.ofEpochSecond(rows.size()));
            rows.add(row);
            return row;
        });
    }

    private static AiServiceRequest anthropic(String name, Boolean isDefault) {
        return new AiServiceRequest(AiServiceKind.ANTHROPIC, name, null, "claude-x", "sk-ant", isDefault);
    }

    @Test
    void theFirstAiServiceIsTheDefaultAndTheKeyIsStoredSealed() {
        AiServiceDto first = service.create(42L, anthropic("Work", null));

        assertThat(first.isDefault()).isTrue();
        assertThat(rows.getFirst().getApiKey()).isEqualTo("sealed:sk-ant");
        assertThat(AiServiceDto.class.getRecordComponents())
                .extracting(component -> component.getName())
                .doesNotContain("apiKey");
    }

    @Test
    void choosingANewDefaultClearsTheOldOne() {
        service.create(42L, anthropic("Work", null));
        service.create(42L, anthropic("Home", true));

        assertThat(rows)
                .extracting(AiService::getName, AiService::isDefault)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("Work", false),
                        org.assertj.core.groups.Tuple.tuple("Home", true));
    }

    /** A deleted AI service takes the bucket modes it was given with it. */
    @Test
    void deletingAnAiServiceForgetsWhatItWasAllowed() {
        AiServiceDto work = service.create(42L, anthropic("Work", null));

        service.delete(42L, work.id());

        verify(bucketPermissions).forgetAiService(42L, work.id());
    }

    @Test
    void deletingTheDefaultPassesItToTheOldestLeft() {
        AiServiceDto work = service.create(42L, anthropic("Work", null));
        service.create(42L, anthropic("Home", null));
        service.create(42L, anthropic("Lab", null));

        service.delete(42L, work.id());
        rows.removeIf(row -> row.getId().equals(work.id()));

        assertThat(rows)
                .extracting(AiService::getName, AiService::isDefault)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("Home", true),
                        org.assertj.core.groups.Tuple.tuple("Lab", false));
    }

    @Test
    void anUpdateWithoutAKeyKeepsTheStoredOne() {
        AiServiceDto work = service.create(42L, anthropic("Work", null));

        service.update(
                42L, work.id(), new AiServiceRequest(AiServiceKind.ANTHROPIC, "Work 2", null, "claude-y", null, null));

        assertThat(rows.getFirst().getApiKey()).isEqualTo("sealed:sk-ant");
        assertThat(rows.getFirst().getModel()).isEqualTo("claude-y");
    }

    private static final String LONG_KEY = "sk-ant-api03-0123456789abcdefWXyz";

    @Test
    void aSavedKeyAnswersItsLastFourCharactersAndWhenItWasSavedNeverTheKey() {
        AiServiceDto work = service.create(
                42L, new AiServiceRequest(AiServiceKind.ANTHROPIC, "Work", null, "claude-x", LONG_KEY, null));

        assertThat(work.keyHint()).isEqualTo("WXyz");
        assertThat(work.keySavedAt()).isNotNull();
        assertThat(rows.getFirst().getApiKeyHint()).isEqualTo("WXyz");
        assertThat(work.toString()).doesNotContain(LONG_KEY).doesNotContain("api03");
    }

    @Test
    void theHintAndDateChangeOnlyWithTheKey() {
        AiServiceDto work = service.create(
                42L, new AiServiceRequest(AiServiceKind.ANTHROPIC, "Work", null, "claude-x", LONG_KEY, null));
        rows.getFirst().setApiKeySavedAt(Instant.EPOCH);

        AiServiceDto renamed = service.update(
                42L, work.id(), new AiServiceRequest(AiServiceKind.ANTHROPIC, "Work 2", null, "claude-x", null, null));
        assertThat(renamed.keyHint()).isEqualTo("WXyz");
        assertThat(renamed.keySavedAt()).isEqualTo(Instant.EPOCH);

        AiServiceDto replaced = service.update(
                42L,
                work.id(),
                new AiServiceRequest(
                        AiServiceKind.ANTHROPIC,
                        "Work 2",
                        null,
                        "claude-x",
                        "  sk-ant-api03-zzzzzzzzzzzzzzzzzz9876 ",
                        null));
        assertThat(replaced.keyHint()).isEqualTo("9876");
        assertThat(replaced.keySavedAt()).isAfter(Instant.EPOCH);

        AiServiceDto shortKey = service.update(
                42L,
                work.id(),
                new AiServiceRequest(AiServiceKind.ANTHROPIC, "Work 2", null, "claude-x", "sk-1234", null));
        assertThat(shortKey.keyHint()).isNull();
        assertThat(shortKey.keySavedAt()).isNotNull();
    }

    @Test
    void aHintIsShownOnlyForALongKeyEndingInPlainCharacters() {
        assertThat(ApiKeyHint.of(null)).isNull();
        assertThat(ApiKeyHint.of("sk-1234")).isNull();
        assertThat(ApiKeyHint.of("x".repeat(ApiKeyHint.MIN_LENGTH - 1))).isNull();
        assertThat(ApiKeyHint.of("x".repeat(ApiKeyHint.MIN_LENGTH - 4) + "a_-9"))
                .isEqualTo("a_-9");
        assertThat(ApiKeyHint.of("x".repeat(ApiKeyHint.MIN_LENGTH) + "ab=+")).isNull();
    }

    @Test
    void someoneElsesAiServiceIsNotFound() {
        AiServiceDto work = service.create(42L, anthropic("Work", null));

        assertThatThrownBy(() -> service.delete(7L, work.id()))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND));
    }

    @Test
    void aUrlIsForAnOpenAiCompatibleServiceOnlyAndMustBePublicHttps() {
        assertThatThrownBy(() -> service.create(
                        42L, new AiServiceRequest(AiServiceKind.ANTHROPIC, "x", "https://example.com", "m", "k", null)))
                .isInstanceOfSatisfying(
                        InvalidAiServiceException.class,
                        e -> assertThat(e.field()).isEqualTo("baseUrl"));
        assertThatThrownBy(() -> service.create(
                        42L, new AiServiceRequest(AiServiceKind.OPENAI_COMPATIBLE, "x", null, "m", "k", null)))
                .isInstanceOf(InvalidAiServiceException.class);
        assertThatThrownBy(() -> service.create(
                        42L,
                        new AiServiceRequest(
                                AiServiceKind.OPENAI_COMPATIBLE, "x", "http://127.0.0.1:8000/v1", "m", "k", null)))
                .isInstanceOf(InvalidAiServiceException.class);

        AiServiceDto internal = service.create(
                42L,
                new AiServiceRequest(
                        AiServiceKind.OPENAI_COMPATIBLE, "vLLM", "http://vllm.internal:8000/v1", "m", "k", null));

        assertThat(internal.baseUrl()).isEqualTo("http://vllm.internal:8000/v1");
    }

    @Test
    void aModelThatAnswersWithoutCallingTheToolDoesNotSupportTools() {
        AiServiceDto work = service.create(42L, anthropic("Work", null));
        when(clients.send(any(), any())).thenReturn(new ModelAnswer("pong", List.of(), "claude-x", false));

        assertThatThrownBy(() -> service.test(42L, work.id()))
                .isInstanceOfSatisfying(
                        AiServiceException.class,
                        e -> assertThat(e.code()).isEqualTo(AiServiceErrorCode.ToolsUnsupported));
    }

    @Test
    void theTestAsksForPingWithTheRunsOutputRoomAndTriesTwiceBeforeSayingNoTools() {
        AiServiceDto work = service.create(42L, anthropic("Work", null));
        List<ChatRequest> sent = new ArrayList<>();
        when(clients.send(any(), any())).thenAnswer(call -> {
            sent.add(call.getArgument(1));
            return sent.size() == 1
                    ? new ModelAnswer("Pong.", List.of(), "claude-x", false)
                    : new ModelAnswer("", List.of(new ToolCall("t1", "ping", null)), "claude-x", false);
        });

        assertThat(service.test(42L, work.id()).toolsSupported()).isTrue();
        assertThat(sent).hasSize(2);
        assertThat(sent.getFirst().maxTokens()).isEqualTo(16_000);
        assertThat(sent.getFirst().tools()).extracting(ToolSpec::name).containsExactly("ping");
    }

    @Test
    void anAnswerCutShortIsNotCalledNoTools() {
        AiServiceDto work = service.create(42L, anthropic("Work", null));
        when(clients.send(any(), any())).thenReturn(new ModelAnswer("", List.of(), "claude-x", true));

        assertThatThrownBy(() -> service.test(42L, work.id()))
                .isInstanceOfSatisfying(
                        AiServiceException.class,
                        e -> assertThat(e.code()).isEqualTo(AiServiceErrorCode.AiServiceRefused));
        verify(clients, times(1)).send(any(), any());
    }

    @Test
    void aRunWithNoAiServiceIsRefusedInWords() {
        assertThatThrownBy(() -> service.forRun(42L, null)).isInstanceOf(AiServiceRequiredException.class);
    }

    @Test
    void theDefaultEndpointCarriesTheDecryptedKey() {
        service.create(42L, anthropic("Work", null));

        RunAiService run = service.forRun(42L, null);

        assertThat(run.endpoint().apiKey()).isEqualTo("sk-ant");
        assertThat(run.endpoint().baseUrl()).isEqualTo(AiServiceEndpoint.ANTHROPIC_URL);
        assertThat(run.runBy()).isEqualTo("Anthropic");
        assertThat(run.label()).isEqualTo("Work · Anthropic");
    }

    @Test
    void theStoredKeyDoesNotFollowToANewAddressUnasked() {
        AiServiceDto internal = service.create(
                42L,
                new AiServiceRequest(
                        AiServiceKind.OPENAI_COMPATIBLE, "vLLM", "http://vllm.internal:8000/v1", "m", "k", null));

        assertThatThrownBy(() -> service.update(
                        42L,
                        internal.id(),
                        new AiServiceRequest(
                                AiServiceKind.OPENAI_COMPATIBLE,
                                "vLLM",
                                "https://elsewhere.example/v1",
                                "m",
                                null,
                                null)))
                .isInstanceOfSatisfying(
                        InvalidAiServiceException.class,
                        e -> assertThat(e.field()).isEqualTo("apiKey"));

        assertThat(service.update(
                                42L,
                                internal.id(),
                                new AiServiceRequest(
                                        AiServiceKind.OPENAI_COMPATIBLE,
                                        "Renamed",
                                        "http://vllm.internal:8000/v1",
                                        "m",
                                        null,
                                        null))
                        .name())
                .isEqualTo("Renamed");
        verify(bucketPermissions, never()).forgetAiService(any(), any());
    }

    @Test
    void aNewAddressForgetsWhatTheAssistantMayRead() {
        AiServiceDto internal = service.create(
                42L,
                new AiServiceRequest(
                        AiServiceKind.OPENAI_COMPATIBLE, "vLLM", "http://vllm.internal:8000/v1", "m", "k", null));

        service.update(
                42L,
                internal.id(),
                new AiServiceRequest(
                        AiServiceKind.OPENAI_COMPATIBLE, "vLLM", "https://elsewhere.example/v1", "m", "k2", null));

        verify(bucketPermissions).forgetAiService(42L, internal.id());
    }

    @Test
    void aListIsAskedWithTheKeyTypedInTheForm() {
        AiServiceEndpoint endpoint =
                service.listingEndpoint(42L, new ModelListRequest(AiServiceKind.OPENAI, null, " sk-typed ", null));

        assertThat(endpoint.kind()).isEqualTo(AiServiceKind.OPENAI);
        assertThat(endpoint.baseUrl()).isEqualTo(AiServiceEndpoint.OPENAI_URL);
        assertThat(endpoint.apiKey()).isEqualTo("sk-typed");
    }

    @Test
    void aListIsAskedWithTheStoredKeyWhileTheAddressIsTheSame() {
        AiServiceDto saved = service.create(
                42L,
                new AiServiceRequest(
                        AiServiceKind.OPENAI_COMPATIBLE, "Lab", "http://vllm.internal/v1", "m", "sk-lab", null));

        AiServiceEndpoint endpoint = service.listingEndpoint(
                42L,
                new ModelListRequest(AiServiceKind.OPENAI_COMPATIBLE, "http://vllm.internal/v1", null, saved.id()));

        assertThat(endpoint.apiKey()).isEqualTo("sk-lab");
        assertThat(endpoint.baseUrl()).hasToString("http://vllm.internal/v1");
    }

    @Test
    void theStoredKeyNeverGoesToAnotherAddress() {
        AiServiceDto saved = service.create(
                42L,
                new AiServiceRequest(
                        AiServiceKind.OPENAI_COMPATIBLE, "Lab", "http://vllm.internal/v1", "m", "sk-lab", null));

        assertThatThrownBy(() -> service.listingEndpoint(
                        42L,
                        new ModelListRequest(
                                AiServiceKind.OPENAI_COMPATIBLE, "https://elsewhere.example/v1", null, saved.id())))
                .isInstanceOfSatisfying(
                        InvalidAiServiceException.class,
                        e -> assertThat(e.field()).isEqualTo("apiKey"));
        assertThatThrownBy(() -> service.listingEndpoint(
                        42L, new ModelListRequest(AiServiceKind.OPENAI, null, null, saved.id())))
                .isInstanceOfSatisfying(
                        InvalidAiServiceException.class,
                        e -> assertThat(e.field()).isEqualTo("apiKey"));
    }

    @Test
    void aListNeedsAKeyAndAnAddressTheServerTakes() {
        assertThatThrownBy(() ->
                        service.listingEndpoint(42L, new ModelListRequest(AiServiceKind.ANTHROPIC, null, " ", null)))
                .isInstanceOfSatisfying(
                        InvalidAiServiceException.class,
                        e -> assertThat(e.field()).isEqualTo("apiKey"));
        assertThatThrownBy(() -> service.listingEndpoint(
                        42L, new ModelListRequest(AiServiceKind.OPENAI_COMPATIBLE, "http://10.0.0.1/v1", "k", null)))
                .isInstanceOfSatisfying(
                        InvalidAiServiceException.class,
                        e -> assertThat(e.field()).isEqualTo("baseUrl"));
    }

    @Test
    void anotherUsersStoredKeyIsNotFound() {
        AiServiceDto saved = service.create(42L, anthropic("Work", null));

        assertThatThrownBy(() -> service.listingEndpoint(
                        7L, new ModelListRequest(AiServiceKind.ANTHROPIC, null, null, saved.id())))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND));
    }
}
