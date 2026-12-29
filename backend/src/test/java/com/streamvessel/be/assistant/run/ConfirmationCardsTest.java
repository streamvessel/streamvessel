package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.assistant.aiservice.ToolCall;
import com.streamvessel.be.assistant.tool.AssistantCaller;
import com.streamvessel.be.assistant.tool.AssistantTools;
import com.streamvessel.be.assistant.tool.ToolRun;
import com.streamvessel.be.assistant.versioning.VersioningRequestService;
import com.streamvessel.be.controller.dto.BucketVersioningDto;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.storage.BucketVersioning;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.versioning.BucketVersioningService;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** What a card shows about the bucket a change affects. */
class ConfirmationCardsTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final UUID CONNECTION = UUID.fromString("11111111-1111-1111-1111-111111111111");

    private final S3ConnectionEntity connection = new S3ConnectionEntity();
    private final ConnectionShareService shares = mock(ConnectionShareService.class);
    private final BucketVersioningService versioning = mock(BucketVersioningService.class);
    private final AssistantTools tools = mock(AssistantTools.class);
    private final VersioningRequestService requests = mock(VersioningRequestService.class);
    private final ConfirmationCards cards = new ConfirmationCards(shares, versioning, requests);
    private final ChangeInspector inspector = new ChangeInspector(tools);
    private final User user = new User();

    @BeforeEach
    void setUp() {
        user.setId(42L);
        connection.setId(CONNECTION);
        connection.setUserId(42L);
        connection.setConnectionName("store");
        when(shares.resolveAccess(any(), eq(CONNECTION))).thenReturn(ConnectionAccess.asOwner(connection));
        when(tools.run(any(), any(), any())).thenReturn(new ToolRun("Refused.", true));
        when(versioning.read(any(), eq("photos"))).thenReturn(new BucketVersioningDto(BucketVersioning.NEVER_ON));
        when(versioning.read(any(), eq("archive"))).thenReturn(new BucketVersioningDto(BucketVersioning.ON));
    }

    private ConfirmChangeArgs card(String tool, String arguments) {
        ToolCall call =
                new ToolCall("c1", tool, JSON.readTree("{\"connectionId\":\"" + CONNECTION + "\"," + arguments + "}"));
        ClassifiedCall classified = ChangeClassifier.classify(call, null, java.util.Set.of());
        return cards.card(user, classified, inspector.inspect(new AssistantCaller(42L, false), classified));
    }

    @Test
    void anOverwritingCopyShowsTheDestinationsVersioning() {
        ConfirmChangeArgs card = card(
                "copy_object",
                "\"sourceBucket\":\"photos\",\"sourceKey\":\"a\",\"destinationBucket\":\"archive\","
                        + "\"destinationKey\":\"a\",\"overwrite\":true");

        assertThat(card.versioning()).isEqualTo(ConfirmCardVersioning.ON);
        assertThat(card.overwrites()).isTrue();
        assertThat(card.canTurnOnVersioning()).isFalse();
    }

    @Test
    void aMoveShowsTheSourcesVersioningAndWhetherItOverwrites() {
        String move = "\"sourceBucket\":\"photos\",\"sourceKey\":\"a\",\"destinationBucket\":\"archive\","
                + "\"destinationKey\":\"a\"";

        ConfirmChangeArgs plain = card("move_object", move);
        ConfirmChangeArgs overwriting = card("move_object", move + ",\"overwrite\":true");

        assertThat(plain.versioning()).isEqualTo(ConfirmCardVersioning.NEVER_ON);
        assertThat(plain.canTurnOnVersioning()).isTrue();
        assertThat(plain.overwrites()).isFalse();
        assertThat(overwriting.overwrites()).isTrue();
    }

    @Test
    void anAzureCardOffersNoVersioning() {
        connection.setConnector(Connector.AZURE);

        ConfirmChangeArgs card = card("delete_object", "\"bucket\":\"photos\",\"key\":\"a\"");

        assertThat(card.versioning()).isEqualTo(ConfirmCardVersioning.NOT_SUPPORTED);
        assertThat(card.canTurnOnVersioning()).isFalse();
        verifyNoInteractions(versioning);
    }

    @Test
    void aDeleteDoesNotOverwrite() {
        assertThat(card("delete_object", "\"bucket\":\"photos\",\"key\":\"a\"").overwrites())
                .isFalse();
        assertThat(card("delete_object", "\"bucket\":\"photos\",\"key\":\"a\"").keys())
                .isEqualTo(List.of("a"));
    }

    @Test
    void aFolderMoveSaysWhereItGoesAndWhatIsAlreadyThere() {
        when(tools.run(any(), eq("stat_prefix"), any())).thenAnswer(call -> {
            JsonNode args = call.getArgument(2);
            return new ToolRun(
                    args.path("prefix").asString().equals("notes/")
                            ? "{\"objects\":3,\"totalBytes\":30}"
                            : "{\"objects\":7,\"totalBytes\":70}",
                    false);
        });

        ConfirmChangeArgs card = card(
                "move_prefix",
                "\"sourceBucket\":\"photos\",\"sourcePrefix\":\"reports/2025/\",\"destinationBucket\":\"photos\","
                        + "\"destinationPrefix\":\"notes/\",\"overwrite\":true");

        assertThat(card.prefix()).isEqualTo("reports/2025/");
        assertThat(card.destinationPrefix()).isEqualTo("notes/");
        assertThat(card.destinationKey()).isNull();
        assertThat(card.objects()).isEqualTo(7L);
        assertThat(card.objectsAtDestination()).isEqualTo(3L);
    }

    @Test
    void aFileCopySaysItsDestinationKeyAndNothingIsCountedWithoutOverwrite() {
        ConfirmChangeArgs card = card(
                "copy_object",
                "\"sourceBucket\":\"photos\",\"sourceKey\":\"a.txt\",\"destinationBucket\":\"archive\","
                        + "\"destinationKey\":\"old/a.txt\"");

        assertThat(card.destinationKey()).isEqualTo("old/a.txt");
        assertThat(card.destinationPrefix()).isNull();
        assertThat(card.objectsAtDestination()).isNull();
    }

    @Test
    void anOverwritingFileCopyCountsTheFileItReplaces() {
        when(tools.run(any(), eq("get_object_metadata"), any())).thenReturn(new ToolRun("{}", false));

        ConfirmChangeArgs card = card(
                "copy_object",
                "\"sourceBucket\":\"photos\",\"sourceKey\":\"a.txt\",\"destinationBucket\":\"archive\","
                        + "\"destinationKey\":\"a.txt\",\"overwrite\":true");

        assertThat(card.objectsAtDestination()).isEqualTo(1L);
    }

    @Test
    void aRefusedReadIsUnknownAndOffersNothingTheStorageMayRefuse() {
        when(versioning.read(any(), eq("vault")))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));
        when(requests.offered(any(), any())).thenReturn(true);

        ConfirmChangeArgs card = card("delete_object", "\"bucket\":\"vault\",\"key\":\"a\"");

        assertThat(card.versioning()).isEqualTo(ConfirmCardVersioning.UNKNOWN);
        assertThat(card.canTurnOnVersioning()).isFalse();
        assertThat(card.canAskOwner()).isFalse();
    }

    @Test
    void aStorageWithoutVersioningOffersNoTurnOn() {
        when(versioning.read(any(), eq("vault"))).thenReturn(new BucketVersioningDto(BucketVersioning.NOT_SUPPORTED));

        ConfirmChangeArgs card = card("delete_object", "\"bucket\":\"vault\",\"key\":\"a\"");

        assertThat(card.versioning()).isEqualTo(ConfirmCardVersioning.NOT_SUPPORTED);
        assertThat(card.canTurnOnVersioning()).isFalse();
    }

    @Test
    void aReadThatGotNoAnswerIsUnknown() {
        when(versioning.read(any(), eq("vault")))
                .thenThrow(StorageException.client(true, "storage.example.com did not resolve", null));

        ConfirmChangeArgs card = card("delete_object", "\"bucket\":\"vault\",\"key\":\"a\"");

        assertThat(card.versioning()).isEqualTo(ConfirmCardVersioning.UNKNOWN);
        assertThat(card.canTurnOnVersioning()).isFalse();
    }
}
