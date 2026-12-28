package com.streamvessel.be.webhook.delivery;

import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;
import org.springframework.boot.autoconfigure.condition.ConditionalOnBooleanProperty;

/** Only the worker profile sets {@code app.automations.delivery.enabled}, so the API never sends a delivery. */
@Target(ElementType.TYPE)
@Retention(RetentionPolicy.RUNTIME)
@ConditionalOnSwitch(FeatureSwitch.AUTOMATIONS)
@ConditionalOnBooleanProperty("app.automations.delivery.enabled")
@interface DeliveriesEnabled {}
