package com.streamvessel.be.ee.provider.federation;

import com.streamvessel.be.ee.ConditionalOnEnterprise;
import com.streamvessel.be.provider.DedicatedInstallConfiguration;
import com.streamvessel.be.service.AuthService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Resolves a bucket from the provider's console to the connection it opens on, for the web app's
 * {@code /open?bucket=&prefix=}. Only a dedicated install serves it; elsewhere it is a 404
 * ({@code DedicatedInstallConfiguration}).
 */
@RestController
@ConditionalOnEnterprise
@RequestMapping(FederatedBucketController.BASE)
@RequiredArgsConstructor
public class FederatedBucketController {

    public static final String BASE = DedicatedInstallConfiguration.FEDERATED_BUCKETS;

    private final AuthService authService;
    private final FederatedBucketResolver resolver;

    @PostMapping("/resolve")
    public FederatedBucketConnectionDto resolveFederatedBucket(@RequestBody ResolveBucketRequest request) {
        var user = authService.getUser();
        return new FederatedBucketConnectionDto(resolver.resolve(user.getId(), request.bucket(), request.prefix()));
    }
}
