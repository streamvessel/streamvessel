package com.streamvessel.be.ee.controller;

import static com.streamvessel.be.controller.ConnectionsOpenApiCustomizer.addErrorSchemas;
import static com.streamvessel.be.controller.ConnectionsOpenApiCustomizer.refuses;

import com.streamvessel.be.controller.ConnectionsOpenApiCustomizer.Refusal;
import com.streamvessel.be.ee.provider.federation.FederatedBucketController;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.Operation;
import java.util.List;
import org.springdoc.core.customizers.OpenApiCustomizer;

/** What {@code FederatedBucketController} can't describe in its signature: the error bodies it answers. */
public class FederatedBucketOpenApiCustomizer implements OpenApiCustomizer {

    @Override
    public void customise(OpenAPI openApi) {
        addErrorSchemas(
                openApi.getComponents(),
                List.of(
                        "FederatedKeysUnavailable",
                        "InvalidBucketName",
                        "NoFederatedConnection",
                        "NoSuchBucket",
                        "AccessDenied"));
        Operation resolveBucket = openApi.getPaths()
                .get(FederatedBucketController.BASE + "/resolve")
                .getPost();
        resolveBucket
                .getResponses()
                .get("200")
                .description("The user's federated connection, on which the provider lets them open the bucket:"
                        + " the web app's /open goes on to the explorer with this connectionId and the bucket.");
        refuses(
                resolveBucket,
                "Only a provider's dedicated install serves this call; elsewhere it is a 404 {\"error\":"
                        + " \"not_found\"}, signed in or not.",
                Refusal.BUCKET_NOT_RESOLVED,
                Refusal.PROVIDER_REFUSED_OTHERWISE,
                Refusal.KEYS_UNAVAILABLE,
                Refusal.NO_ANSWER);
    }
}
