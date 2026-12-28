package com.streamvessel.be.ee.provider.signer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.ee.ConditionalOnEnterprise;
import com.streamvessel.be.ee.provider.ProviderStorageFacts;
import com.streamvessel.be.install.ProviderFront;
import com.streamvessel.be.service.FederatedKeySource;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/** The shared install: bridge mode is off, so nothing that signs exists and the issuer is not served. */
@SpringBootTest(classes = StreamVesselApplication.class)
class BridgeModeOffTest {

    @Autowired
    private WebApplicationContext context;

    @Test
    void nothingThatSignsIsBuilt() {
        assertThat(context.getBeanNamesForType(WebIdentityTokenSigner.class)).isEmpty();
        assertThat(context.getBeanNamesForType(SigningKeyring.class)).isEmpty();
        assertThat(context.getBeanNamesForType(IssuerController.class)).isEmpty();
        assertThat(context.getBeanNamesForAnnotation(ConditionalOnEnterprise.class))
                .isEmpty();
        assertThat(context.getBeanNamesForType(ProviderStorageFacts.class)).isEmpty();
        assertThat(context.getBeanNamesForType(FederatedKeySource.class)).isEmpty();
        assertThat(context.getBeanNamesForType(ProviderFront.class)).isEmpty();
    }

    /** Catches a class in {@code ee/} that forgot its condition, which would run without the license accepted. */
    @Test
    void noBeanComesFromTheEnterpriseCode() {
        assertThat(context.getBeanDefinitionNames())
                .filteredOn(name -> {
                    Class<?> type = context.getType(name);
                    return type != null
                            && type != SigningKeyRepository.class
                            && type.getName().startsWith(ConditionalOnEnterprise.class.getPackageName() + ".");
                })
                .isEmpty();
    }

    @Test
    void theIssuerIsNotServed() throws Exception {
        var mvc = MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build();
        for (String path : new String[] {IssuerController.DISCOVERY, IssuerController.JWKS}) {
            assertThat(mvc.perform(get(path)).andReturn().getResponse().getStatus())
                    .as(path)
                    .isNotEqualTo(200);
        }
    }
}
