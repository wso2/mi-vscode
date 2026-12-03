/*
 * Copyright (c) 2026, WSO2 LLC. (http://www.wso2.com).
 *
 * All rights reserved. This program and the accompanying materials
 * are made available under the terms of the Eclipse Public License v2.0
 * which accompanies this distribution, and is available at
 * http://www.eclipse.org/legal/epl-v20.html
 *
 * SPDX-License-Identifier: EPL-2.0
 *
 * Contributors:
 *     WSO2 LLC - support for WSO2 Micro Integrator Configuration
 */
package org.eclipse.lemminx.synapse.parser;

import com.sun.net.httpserver.HttpServer;
import org.eclipse.lemminx.customservice.synapse.parser.pom.MavenRepository;
import org.eclipse.lemminx.customservice.synapse.parser.pom.MavenRepositoryFetcher;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

public class MavenRepositoryFetcherTest {

    private static final String ARTIFACT_PATH = "/repo/com/example/lib/1.0.0/lib-1.0.0.car";

    private HttpServer server;
    private final AtomicInteger requests = new AtomicInteger();

    @BeforeEach
    void startServer() throws IOException {

        // // Listen on all addresses so the same server can be reached via localhost and via the machine's network IP.
        server = HttpServer.create(new InetSocketAddress(0), 0);
        server.createContext("/repo/", exchange -> {
            requests.incrementAndGet();
            if (ARTIFACT_PATH.equals(exchange.getRequestURI().getPath())) {
                byte[] body = "car".getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(200, body.length);
                try (OutputStream out = exchange.getResponseBody()) {
                    out.write(body);
                }
            } else {
                exchange.sendResponseHeaders(404, -1);
            }
            exchange.close();
        });
        server.start();
    }

    @AfterEach
    void stopServer() {

        server.stop(0);
    }

    @Test
    void insecureHttpRepositoryIsNotContacted(@TempDir Path tempDir) throws IOException {

        String host = findNonLoopbackAddress();
        assumeTrue(host != null, "No non-loopback IPv4 address available");
        Path target = tempDir.resolve("lib-1.0.0.car");

        boolean fetched = MavenRepositoryFetcher.fetch(List.of(repository(repositoryUrl(host))), "com.example", "lib", "1.0.0",
                "car", target.toFile());

        assertFalse(fetched);
        assertFalse(Files.exists(target));
        assertEquals(0, requests.get());
    }

    @Test
    void localhostHttpRepositoryIsAllowed(@TempDir Path tempDir) {

        Path target = tempDir.resolve("lib-1.0.0.car");

        boolean fetched = MavenRepositoryFetcher.fetch(List.of(repository(repositoryUrl("localhost"))), "com.example", "lib",
                "1.0.0", "car", target.toFile());

        assertTrue(fetched);
        assertTrue(Files.isRegularFile(target));
        assertEquals(1, requests.get());
    }

    @Test
    void snapshotResolvedFromLegacyMetadata(@TempDir Path tempDir) throws IOException {

        Path versionDir = Files.createDirectories(tempDir.resolve("repo/com/example/lib/1.0.0-SNAPSHOT"));
        Files.writeString(versionDir.resolve("maven-metadata.xml"),
                "<metadata><versioning><snapshot><timestamp>20260101.101010</timestamp>"
                        + "<buildNumber>3</buildNumber></snapshot></versioning></metadata>");
        Files.writeString(versionDir.resolve("lib-1.0.0-20260101.101010-3.car"), "car");
        Path target = tempDir.resolve("lib-1.0.0-SNAPSHOT.car");

        boolean fetched = MavenRepositoryFetcher.fetch(List.of(repository(tempDir.resolve("repo").toUri().toString())),
                "com.example", "lib", "1.0.0-SNAPSHOT", "car", target.toFile());

        assertTrue(fetched);
        assertTrue(Files.isRegularFile(target));
    }

    @Test
    void snapshotVersionWithEmptyClassifierIsUsed(@TempDir Path tempDir) throws IOException {

        Path versionDir = Files.createDirectories(tempDir.resolve("repo/com/example/lib/1.0.0-SNAPSHOT"));
        Files.writeString(versionDir.resolve("maven-metadata.xml"),
                "<metadata><versioning><snapshotVersions><snapshotVersion><classifier></classifier>"
                        + "<extension>car</extension><value>1.0.0-20260101.101010-4</value></snapshotVersion>"
                        + "</snapshotVersions></versioning></metadata>");
        Files.writeString(versionDir.resolve("lib-1.0.0-20260101.101010-4.car"), "car");
        Path target = tempDir.resolve("lib-1.0.0-SNAPSHOT.car");

        boolean fetched = MavenRepositoryFetcher.fetch(List.of(repository(tempDir.resolve("repo").toUri().toString())),
                "com.example", "lib", "1.0.0-SNAPSHOT", "car", target.toFile());

        assertTrue(fetched);
        assertTrue(Files.isRegularFile(target));
    }

    @Test
    void releaseIsNotFetchedFromSnapshotOnlyRepository(@TempDir Path tempDir) throws IOException {

        MavenRepository snapshots = fileRepository(tempDir, "snapshots", "1.0.0", "from-snapshots", false, true);
        MavenRepository releases = fileRepository(tempDir, "releases", "1.0.0", "from-releases", true, false);
        Path target = tempDir.resolve("lib-1.0.0.car");

        assertTrue(MavenRepositoryFetcher.fetch(List.of(snapshots, releases), "com.example", "lib", "1.0.0", "car",
                target.toFile()));
        assertEquals("from-releases", Files.readString(target));
    }

    @Test
    void snapshotIsNotFetchedFromReleaseOnlyRepository(@TempDir Path tempDir) throws IOException {

        MavenRepository releases = fileRepository(tempDir, "releases", "1.0.0-SNAPSHOT", "from-releases", true,
                false);
        Path target = tempDir.resolve("lib-1.0.0-SNAPSHOT.car");

        assertFalse(MavenRepositoryFetcher.fetch(List.of(releases), "com.example", "lib", "1.0.0-SNAPSHOT", "car",
                target.toFile()));
    }

    private static MavenRepository fileRepository(Path tempDir, String name, String version, String content,
                                                  boolean releases, boolean snapshots) throws IOException {

        Path versionDir = Files.createDirectories(tempDir.resolve(name).resolve("com/example/lib").resolve(version));
        Files.writeString(versionDir.resolve("lib-" + version + ".car"), content);
        return new MavenRepository(name, tempDir.resolve(name).toUri().toString(), releases, snapshots);
    }

    private static MavenRepository repository(String url) {

        return new MavenRepository("test", url, true, true);
    }

    private String repositoryUrl(String host) {

        return "http://" + host + ":" + server.getAddress().getPort() + "/repo/";
    }

    private static String findNonLoopbackAddress() throws IOException {

        for (NetworkInterface networkInterface : Collections.list(NetworkInterface.getNetworkInterfaces())) {
            if (!networkInterface.isUp() || networkInterface.isLoopback()) {
                continue;
            }
            for (InetAddress address : Collections.list(networkInterface.getInetAddresses())) {
                if (address instanceof Inet4Address && !address.isLoopbackAddress()) {
                    return address.getHostAddress();
                }
            }
        }
        return null;
    }
}
