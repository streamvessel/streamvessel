package com.streamvessel.be.webhook;

import static com.streamvessel.be.config.OpenApiSupport.jsonOf;

import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import com.streamvessel.be.webhook.dto.WebhookErrorCode;
import com.streamvessel.be.webhook.dto.WebhookPayload;
import io.swagger.v3.core.converter.ModelConverters;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.Operation;
import io.swagger.v3.oas.models.PathItem;
import io.swagger.v3.oas.models.media.Schema;
import io.swagger.v3.oas.models.media.StringSchema;
import io.swagger.v3.oas.models.parameters.RequestBody;
import io.swagger.v3.oas.models.responses.ApiResponse;
import io.swagger.v3.oas.models.responses.ApiResponses;
import java.util.Arrays;
import java.util.stream.Stream;
import org.springdoc.core.customizers.OpenApiCustomizer;

/**
 * What the webhook controllers can't describe: the error body every call can answer with, and the
 * payload a target gets, under OpenAPI 3.1's {@code webhooks}.
 */
public class WebhookOpenApiCustomizer implements OpenApiCustomizer {

    @Override
    public void customise(OpenAPI openApi) {
        Stream.of(CodedErrorResponse.class, WebhookPayload.class)
                .forEach(type ->
                        ModelConverters.getInstance().readAll(type).forEach(openApi.getComponents()::addSchemas));
        Schema<?> error = openApi.getComponents().getSchemas().get("CodedErrorResponse");
        error.addProperty(
                "errorCode",
                new StringSchema()
                        ._enum(Arrays.stream(WebhookErrorCode.values())
                                .map(Enum::name)
                                .toList())
                        .description("Branch on this; app-wide handlers also answer 404 and SecretKeyUnreadable"));
        ApiResponse refused = new ApiResponse()
                .description("Refused; see errorCode and docs/design-notes/webhook-api.md")
                .content(jsonOf("CodedErrorResponse"));
        openApi.getPaths().values().stream()
                .flatMap(item -> item.readOperations().stream())
                .forEach(operation -> operation.getResponses().addApiResponse("4XX", refused));
        openApi.addWebhooks(
                "object.created",
                new PathItem()
                        .post(new Operation()
                                .summary("A file was added or replaced in a watched folder")
                                .description("Signed per Standard Webhooks: webhook-id, webhook-timestamp, "
                                        + "webhook-signature")
                                .requestBody(new RequestBody().content(jsonOf("WebhookPayload")))
                                .responses(new ApiResponses()
                                        .addApiResponse(
                                                "2XX",
                                                new ApiResponse().description("Accepted; anything else is retried")))));
    }
}
