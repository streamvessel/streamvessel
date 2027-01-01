package com.streamvessel.be.assistant;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.assistant.aiservice.AiServiceKind;
import com.streamvessel.be.assistant.aiservice.ModelListSource;
import com.streamvessel.be.assistant.aiservice.dto.AiServiceAnswer;
import com.streamvessel.be.assistant.aiservice.dto.AiServiceDto;
import com.streamvessel.be.assistant.aiservice.dto.AiServiceRequest;
import com.streamvessel.be.assistant.aiservice.dto.AiServiceTestResult;
import com.streamvessel.be.assistant.aiservice.dto.ListedModel;
import com.streamvessel.be.assistant.aiservice.dto.ModelList;
import com.streamvessel.be.assistant.aiservice.dto.ModelListRequest;
import com.streamvessel.be.assistant.permission.dto.BucketPermissionDto;
import com.streamvessel.be.assistant.permission.dto.BucketPermissionRequest;
import com.streamvessel.be.assistant.run.AgUiEvent;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs;
import com.streamvessel.be.assistant.run.RunAgentInput;
import com.streamvessel.be.assistant.run.dto.QueuedMessageAccepted;
import com.streamvessel.be.assistant.run.dto.QueuedMessageRequest;
import com.streamvessel.be.assistant.run.dto.ThreadTranscript;
import com.streamvessel.be.assistant.run.dto.TranscriptMessage;
import com.streamvessel.be.assistant.run.dto.TranscriptToolCall;
import com.streamvessel.be.assistant.versioning.dto.OpenVersioningRequest;
import com.streamvessel.be.assistant.versioning.dto.VersioningRequestBody;
import com.streamvessel.be.assistant.versioning.dto.VersioningRequestSent;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.aot.DisabledInAotMode;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * docs/openapi/assistant.json is written by hand: the web panel was built against it before the
 * code, and the AG-UI event stream is not something springdoc can describe. This keeps it in step:
 * every assistant route and method is in the spec and nothing more, and each payload's fields and
 * each enum's values are the spec's.
 */
@SpringBootTest
@DisabledInAotMode
class AssistantOpenApiContractTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    /** Each payload record, and the schema that describes it. */
    private static final Map<Class<? extends Record>, String> PAYLOADS = Map.ofEntries(
            Map.entry(AiServiceDto.class, "AiService"),
            Map.entry(AiServiceRequest.class, "AiServiceRequest"),
            Map.entry(AiServiceTestResult.class, "AiServiceTestResult"),
            Map.entry(AiServiceAnswer.class, "AiServiceAnswer"),
            Map.entry(ModelListRequest.class, "ModelListRequest"),
            Map.entry(ModelList.class, "ModelList"),
            Map.entry(ListedModel.class, "ListedModel"),
            Map.entry(BucketPermissionDto.class, "BucketPermission"),
            Map.entry(BucketPermissionRequest.class, "BucketPermissionRequest"),
            Map.entry(VersioningRequestBody.class, "VersioningRequestBody"),
            Map.entry(VersioningRequestSent.class, "VersioningRequest"),
            Map.entry(OpenVersioningRequest.class, "OpenVersioningRequest"),
            Map.entry(ConfirmChangeArgs.class, "ConfirmChangeArgs"),
            Map.entry(ConfirmChangeArgs.CardText.class, "CardText"),
            Map.entry(ConfirmChangeArgs.CardPlace.class, "CardPlace"),
            Map.entry(ConfirmChangeArgs.CardFact.class, "CardFact"),
            Map.entry(ConfirmChangeArgs.CardList.class, "CardList"),
            Map.entry(ConfirmChangeArgs.CardChoice.class, "CardChoice"),
            Map.entry(ConfirmChangeArgs.CardOffer.class, "CardOffer"),
            Map.entry(ConfirmChangeArgs.StorageClassChange.class, "StorageClassChange"),
            Map.entry(RunAgentInput.ExplorerView.class, "ExplorerView"),
            Map.entry(RunAgentInput.ForwardedProps.class, "AssistantForwardedProps"),
            Map.entry(AgUiEvent.RunStarted.class, "RunStartedEvent"),
            Map.entry(AgUiEvent.TextMessageStart.class, "TextMessageStartEvent"),
            Map.entry(AgUiEvent.TextMessageContent.class, "TextMessageContentEvent"),
            Map.entry(AgUiEvent.TextMessageEnd.class, "TextMessageEndEvent"),
            Map.entry(AgUiEvent.ToolCallStart.class, "ToolCallStartEvent"),
            Map.entry(AgUiEvent.ToolCallArgs.class, "ToolCallArgsEvent"),
            Map.entry(AgUiEvent.ToolCallEnd.class, "ToolCallEndEvent"),
            Map.entry(AgUiEvent.ToolCallResult.class, "ToolCallResultEvent"),
            Map.entry(AgUiEvent.RunFinished.class, "RunFinishedEvent"),
            Map.entry(AgUiEvent.RunError.class, "RunErrorEvent"),
            Map.entry(AgUiEvent.Custom.class, "CustomEvent"),
            Map.entry(QueuedMessageRequest.class, "QueuedMessageRequest"),
            Map.entry(QueuedMessageAccepted.class, "QueuedMessageAccepted"),
            Map.entry(ThreadTranscript.class, "ThreadTranscript"),
            Map.entry(TranscriptMessage.class, "TranscriptMessage"),
            Map.entry(TranscriptToolCall.class, "TranscriptToolCall"),
            Map.entry(TranscriptToolCall.TranscriptFunctionCall.class, "TranscriptFunctionCall"));

    private static final Map<Class<? extends Enum<?>>, String> ENUMS = Map.of(
            AiServiceKind.class, "AiServiceKind",
            ModelListSource.class, "ModelListSource",
            ConfirmChangeArgs.CardKind.class, "CardKind",
            ConfirmChangeArgs.CardTone.class, "CardTone",
            ConfirmChangeArgs.ChoiceStyle.class, "ChoiceStyle",
            ConfirmChangeArgs.OfferType.class, "OfferType",
            ConfirmChangeArgs.Weight.class, "CardTextWeight");

    @Autowired
    @Qualifier("requestMappingHandlerMapping")
    private RequestMappingHandlerMapping mappings;

    private static JsonNode spec() throws Exception {
        return JSON.readTree(Files.readString(Path.of("docs/openapi/assistant.json")));
    }

    @Test
    void everyAssistantRouteIsInTheSpecAndNothingMore() throws Exception {
        Set<String> code = new TreeSet<>();
        mappings.getHandlerMethods()
                .keySet()
                .forEach(info -> info.getPatternValues().stream()
                        .filter(path -> path.startsWith("/api/assistant"))
                        .forEach(path -> info.getMethodsCondition()
                                .getMethods()
                                .forEach(method -> code.add(method.name().toLowerCase() + " " + path))));
        Set<String> documented = new TreeSet<>();
        spec().path("paths")
                .properties()
                .forEach(path -> path.getValue().properties().stream()
                        .map(Map.Entry::getKey)
                        .filter(method -> Set.of("get", "post", "put", "delete").contains(method))
                        .forEach(method -> documented.add(method + " " + path.getKey())));

        assertThat(code).as("assistant routes found in the code").hasSizeGreaterThan(5);
        assertThat(documented).isEqualTo(code);
    }

    @TestFactory
    Stream<DynamicTest> everyPayloadHasTheSpecsFields() throws Exception {
        JsonNode schemas = spec().path("components").path("schemas");
        return PAYLOADS.entrySet().stream()
                .map(payload -> DynamicTest.dynamicTest(payload.getValue(), () -> {
                    Set<String> fields = Arrays.stream(payload.getKey().getRecordComponents())
                            .map(component -> component.getName())
                            .collect(Collectors.toCollection(TreeSet::new));
                    Set<String> documented = new TreeSet<>(
                            schemas.path(payload.getValue()).path("properties").propertyNames());
                    assertThat(documented).as(payload.getValue()).isNotEmpty().isEqualTo(fields);
                }));
    }

    @TestFactory
    Stream<DynamicTest> everyEnumHasTheSpecsValues() throws Exception {
        JsonNode schemas = spec().path("components").path("schemas");
        return ENUMS.entrySet().stream()
                .map(enumeration -> DynamicTest.dynamicTest(enumeration.getValue(), () -> {
                    Set<String> values = Arrays.stream(enumeration.getKey().getEnumConstants())
                            .map(Enum::name)
                            .collect(Collectors.toCollection(TreeSet::new));
                    Set<String> documented = new TreeSet<>();
                    schemas.path(enumeration.getValue())
                            .path("enum")
                            .forEach(value -> documented.add(value.asString()));
                    assertThat(documented)
                            .as(enumeration.getValue())
                            .isNotEmpty()
                            .isEqualTo(values);
                }));
    }
}
