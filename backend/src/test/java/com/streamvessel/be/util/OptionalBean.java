package com.streamvessel.be.util;

import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.support.StaticListableBeanFactory;

/** An {@link ObjectProvider} for a hand-built service: of one bean, or of none, as in a build without it. */
public final class OptionalBean {

    private OptionalBean() {}

    public static <T> ObjectProvider<T> of(Class<T> type, T bean) {
        StaticListableBeanFactory beans = new StaticListableBeanFactory();
        beans.addBean("bean", bean);
        return beans.getBeanProvider(type);
    }

    public static <T> ObjectProvider<T> none(Class<T> type) {
        return new StaticListableBeanFactory().getBeanProvider(type);
    }
}
