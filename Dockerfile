# The community image: the server, serving the web app at / and the API under /be, on port 8080.
# Build it from the repository root: docker build -t streamvessel .

# The workflows pass frontend/.nvmrc's version; this default is for local builds.
ARG NODE_VERSION=26.13.0

FROM docker.io/node:${NODE_VERSION}-bookworm-slim AS web
# Only the web app is built here: no Electron or browser downloads.
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /src
# What the install reads, and nothing else, so other changes keep its layer.
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
COPY frontend/electron/package.json electron/
# Node no longer ships corepack, so pnpm comes from npm, at the version package.json pins.
# hadolint ignore=DL3016
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
RUN pnpm run build

FROM docker.io/gradle:9.9.4-jdk25 AS server
WORKDIR /home/gradle/src
# Builds an empty program first: the same task downloads every dependency, into a layer that only a
# change to the build files replaces.
COPY --chown=gradle:gradle backend/build.gradle backend/settings.gradle backend/gradle.properties ./
RUN mkdir -p src/main/java \
    && echo 'class Empty { public static void main(String[] args) {} }' > src/main/java/Empty.java \
    && gradle bootJar --no-daemon --stacktrace \
    && rm -rf src build
COPY --chown=gradle:gradle backend/ ./
# Tests run in CI, not in the image build.
RUN gradle bootJar --no-daemon --stacktrace

FROM docker.io/amazoncorretto:25-al2023-headless
# A builder with a stale copy of the floating tag would ship a JDK with a known remote code
# execution hole (CVE-2026-114938), so an older or unreadable version fails the build.
RUN java -XshowSettings:properties -version 2> /tmp/jvm-properties \
    && java_version="$(sed -n 's/^ *java\.version = //p' /tmp/jvm-properties)" \
    && printf '%s\n' 25.0.5.1 "$java_version" > /tmp/jvm-versions \
    && if ! sort -V -C /tmp/jvm-versions; then \
         echo "Runtime JDK '$java_version' predates 25.0.5.1 (CVE-2026-114938)" >&2; exit 1; \
       fi \
    && rm /tmp/jvm-properties /tmp/jvm-versions
# The management port (8081) stays internal: it is not exposed, and must never be published.
EXPOSE 8080
WORKDIR /app
COPY LICENSE.md LICENSE_AGPL LICENSE_ENTERPRISE NOTICE /app/
COPY --from=server /home/gradle/src/build/libs/be-0.0.1-SNAPSHOT.jar /app/fat/sv-be.jar
# The AOT cache is made in this stage, not in one of its own: it checks the class path's files,
# timestamps included, and a COPY between stages rewrites those on some builders. It works only for
# the extracted form of the jar.
RUN java -Djarmode=tools -jar /app/fat/sv-be.jar extract --destination /app/application \
    && rm -rf /app/fat
# Starts the server up to its refresh under the `training` profile, which needs nothing from outside,
# and records the cache. The flags and the absolute jar path must be exactly the ENTRYPOINT's, or the
# JVM drops the cache at boot without a word: the app works, but starts twice as slowly. The backend's
# DockerfileJvmFlagsTest compares them.
# -Xlog:aot=error hides about 270 expected warnings on classes that cannot be cached, so a real error
# shows. `server` comes first in the profiles: last, its blank sign-in credentials would replace the
# training profile's dummy ones.
RUN java -XX:AOTCacheOutput=/app/application/app.aot -Xlog:aot=error \
    -XX:+UseSerialGC -XX:+UseCompactObjectHeaders \
    -Xms32m -Xmx128m -XX:MinHeapFreeRatio=10 -XX:MaxHeapFreeRatio=30 \
    -XX:TieredStopAtLevel=1 -XX:TrimNativeHeapInterval=30000 \
    -XX:MaxMetaspaceSize=192m -XX:ReservedCodeCacheSize=64m -Xss512k \
    -XX:+ExitOnOutOfMemoryError -XX:+HeapDumpOnOutOfMemoryError -XX:HeapDumpPath=/tmp \
    -Dspring.profiles.active=server,training -Dspring.context.exit=onRefresh \
    -jar /app/application/sv-be.jar
# Unprivileged, by number. /app stays root-owned and read-only; the app writes only under /tmp.
RUN echo 'app:x:10001:10001::/app:/sbin/nologin' >> /etc/passwd \
    && echo 'app:x:10001:' >> /etc/group
# After the training step, so a change to the web app alone does not repeat it.
COPY --from=web /src/dist/sv /app/web
ENV APP_WEBAPP_DIR=/app/web
USER 10001:10001
# The flags fit the API in a container with 512 MB of memory and 1 CPU. DockerfileJvmFlagsTest fails
# when one goes missing.
# - SerialGC: with a heap of about 128 MB, G1's own bookkeeping costs more than it saves.
# - Xms32m and the free ratios return unused heap: about 40 MB is in use when idle, and without them
#   SerialGC keeps about 55 MB more.
# - TieredStopAtLevel=1 leaves out the second compiler, whose bursts of memory can get a small
#   container killed. It also halves the start-up time on 1 CPU.
# - TrimNativeHeapInterval returns freed native memory to the system. Together with the two above it
#   took idle memory from 334 MB to 262 MB.
# - UseCompactObjectHeaders saves about 14 MB more when idle.
# - MaxMetaspaceSize and ReservedCodeCacheSize turn a container killed for its memory into a JVM error
#   that says what ran out. The AOT cache must fit in 80% of the metaspace: 160m is too little.
# - ExitOnOutOfMemoryError: after running out of heap the JVM stays up but answers nothing, so it exits
#   and is restarted. The heap dump goes to /tmp, the only path this user may write.
ENTRYPOINT ["java", "-XX:AOTCache=/app/application/app.aot", "-XX:+UseSerialGC", "-XX:+UseCompactObjectHeaders", \
  "-Xms32m", "-Xmx128m", "-XX:MinHeapFreeRatio=10", "-XX:MaxHeapFreeRatio=30", \
  "-XX:TieredStopAtLevel=1", "-XX:TrimNativeHeapInterval=30000", \
  "-XX:MaxMetaspaceSize=192m", "-XX:ReservedCodeCacheSize=64m", "-Xss512k", \
  "-XX:+ExitOnOutOfMemoryError", "-XX:+HeapDumpOnOutOfMemoryError", "-XX:HeapDumpPath=/tmp", \
  "-jar", "/app/application/sv-be.jar"]
