package com.streamvessel.be.ee.provider.signer;

import com.streamvessel.be.ee.ConditionalOnEnterprise;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;
import org.springframework.boot.autoconfigure.condition.ConditionalOnBooleanProperty;

/** Built only while bridge mode ({@code provider.bridge.enabled}) and the Enterprise features are on, in every role. */
@Retention(RetentionPolicy.RUNTIME)
@Target({ElementType.TYPE, ElementType.METHOD})
@ConditionalOnEnterprise
@ConditionalOnBooleanProperty("provider.bridge.enabled")
public @interface ConditionalOnBridgeMode {}
