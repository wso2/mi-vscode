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
package org.eclipse.lemminx.synapse.utils;

import org.eclipse.lemminx.customservice.synapse.utils.Utils;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeFalse;

public class MavenWrapperTest {

    private static final boolean IS_WINDOWS = System.getProperty("os.name").toLowerCase().contains("win");

    @TempDir
    Path root;

    @Test
    void wrapperInProjectIsFound() throws IOException {

        Path project = createProject(root.resolve("project"));
        File wrapper = createWrapper(project);

        assertEquals(wrapper.getAbsoluteFile(), Utils.findMavenWrapper(project.toString()));
    }

    @Test
    void wrapperInConsolidatedRootIsFound() throws IOException {

        Path consolidatedRoot = createProject(root.resolve("consolidated"));
        File wrapper = createWrapper(consolidatedRoot);
        Path module = createProject(consolidatedRoot.resolve("module"));

        assertEquals(wrapper.getAbsoluteFile(), Utils.findMavenWrapper(module.toString()));
    }

    @Test
    void wrapperOutsideTheMavenBuildIsIgnored() throws IOException {

        // The parent has a wrapper but no pom.xml, so it is not part of the project's build.
        createWrapper(root);
        Path project = createProject(root.resolve("project"));

        assertNull(Utils.findMavenWrapper(project.toString()));
    }

    @Test
    void noWrapperMeansNoMavenDownload() throws IOException {

        Path project = createProject(root.resolve("project"));

        assertNull(Utils.findMavenWrapper(project.toString()));
        assertFalse(Utils.downloadWithMaven("com.example", "lib", "1.0.0", "car",
                root.resolve("target").toFile(), project.toString()));
    }

    @Test
    void unresolvedVersionDoesNotRunMaven() throws IOException {

        Path project = createProject(root.resolve("project"));
        Path marker = root.resolve("maven-ran");
        createFakeWrapper(project, "touch '" + marker + "'");

        assertFalse(Utils.downloadWithMaven("com.example", "lib", "${missing.version}", "car",
                root.resolve("target").toFile(), project.toString()));
        assertFalse(Files.exists(marker));
    }

    @Test
    void mavenRunsOnRepositoriesOnlyPom() throws IOException {

        assumeFalse(IS_WINDOWS, "Uses a shell script as the Maven wrapper");
        Path project = Files.createDirectories(root.resolve("project"));
        // The project POM has an invalid dependency, which would make Maven reject it.
        Files.writeString(project.resolve("pom.xml"), "<project xmlns=\"http://maven.apache.org/POM/4.0.0\">"
                + "<properties><repo.host>repo.example.com</repo.host></properties>"
                + "<repositories><repository><id>github</id><url>https://${repo.host}/maven</url>"
                + "<snapshots><enabled>false</enabled></snapshots></repository>"
                + "</repositories><dependencies><dependency><groupId>com.example</groupId>"
                + "<artifactId>broken</artifactId><version>${undefined}</version></dependency></dependencies>"
                + "</project>");
        Path recordedPom = root.resolve("recorded-pom.xml");
        Path recordedBaseDir = root.resolve("recorded-basedir");
        createFakeWrapper(project, "cp pom.xml '" + recordedPom + "'\n"
                + "printf '%s' \"$MAVEN_BASEDIR\" > '" + recordedBaseDir + "'\n"
                + "while [ $# -gt 0 ]; do\n"
                + "  case \"$1\" in\n"
                + "    -D) case \"$2\" in outputDirectory=*) out=\"${2#outputDirectory=}\" ;; esac; shift ;;\n"
                + "  esac\n"
                + "  shift\n"
                + "done\n"
                + "touch \"$out/lib-1.0.0.car\"");
        Path target = Files.createDirectories(root.resolve("target"));

        assertTrue(Utils.downloadWithMaven("com.example", "lib", "1.0.0", "car", target.toFile(),
                project.toString()));

        String pom = Files.readString(recordedPom);
        assertTrue(pom.contains("<id>github</id><url>https://repo.example.com/maven</url>"
                + "<releases><enabled>true</enabled></releases><snapshots><enabled>false</enabled></snapshots>"), pom);
        assertFalse(pom.contains("broken"), pom);
        // The wrapper still finds the project's .mvn directory.
        assertEquals(project.toFile().getAbsolutePath(), Files.readString(recordedBaseDir));
        assertTrue(Files.isRegularFile(target.resolve("lib-1.0.0.car")));
    }

    private static void createFakeWrapper(Path directory, String body) throws IOException {

        File wrapper = directory.resolve(IS_WINDOWS ? "mvnw.cmd" : "mvnw").toFile();
        Files.writeString(wrapper.toPath(), "#!/bin/sh\n" + body + "\n");
        wrapper.setExecutable(true);
    }

    private static Path createProject(Path directory) throws IOException {

        Files.createDirectories(directory);
        Files.writeString(directory.resolve("pom.xml"), "<project/>");
        return directory;
    }

    private static File createWrapper(Path directory) throws IOException {

        File wrapper = directory.resolve(IS_WINDOWS ? "mvnw.cmd" : "mvnw").toFile();
        Files.writeString(wrapper.toPath(), "");
        wrapper.setExecutable(true);
        return wrapper;
    }
}
