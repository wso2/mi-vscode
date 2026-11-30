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

import org.eclipse.lemminx.customservice.synapse.parser.pom.MavenRepositoryFetcher;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertFalse;

public class MavenRepositoryFetcherTest {

    @Test
    void insecureHttpRepositoryIsSkipped(@TempDir Path tempDir) {

        // Not resolvable, so this would fail with an error rather than return false if a request were made.
        Path target = tempDir.resolve("lib-1.0.0.car");
        boolean fetched = MavenRepositoryFetcher.fetch(List.of("http://repo.example.invalid/maven/"),
                "com.example", "lib", "1.0.0", "car", target.toFile());

        assertFalse(fetched);
        assertFalse(target.toFile().exists());
    }
}
