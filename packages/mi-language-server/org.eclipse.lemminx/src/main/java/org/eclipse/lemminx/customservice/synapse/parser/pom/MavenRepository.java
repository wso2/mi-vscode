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
package org.eclipse.lemminx.customservice.synapse.parser.pom;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * A {@code <repository>} declared in a POM, with its release and snapshot policies.
 */
public final class MavenRepository {

    // A deployed snapshot, e.g. 1.0.0-20260101.101010-3
    private static final Pattern TIMESTAMPED_SNAPSHOT = Pattern.compile("^(.*)-\\d{8}\\.\\d{6}-\\d+$");
    private static final String SNAPSHOT = "SNAPSHOT";

    private final String id;
    private final String url;
    private final boolean releasesEnabled;
    private final boolean snapshotsEnabled;

    public MavenRepository(String id, String url, boolean releasesEnabled, boolean snapshotsEnabled) {

        this.id = id;
        this.url = url;
        this.releasesEnabled = releasesEnabled;
        this.snapshotsEnabled = snapshotsEnabled;
    }

    public String getId() {

        return id;
    }

    public String getUrl() {

        return url;
    }

    public boolean isReleasesEnabled() {

        return releasesEnabled;
    }

    public boolean isSnapshotsEnabled() {

        return snapshotsEnabled;
    }

    /**
     * Returns whether Maven would use this repository for the given version.
     */
    public boolean allows(String version) {

        return isSnapshot(version) ? snapshotsEnabled : releasesEnabled;
    }

    static boolean isSnapshot(String version) {

        return version != null && (version.regionMatches(true, version.length() - SNAPSHOT.length(), SNAPSHOT, 0,
                SNAPSHOT.length()) || TIMESTAMPED_SNAPSHOT.matcher(version).matches());
    }

    /**
     * Returns the directory version: {@code 1.0.0-SNAPSHOT} for a timestamped snapshot such as
     * {@code 1.0.0-20260101.101010-3}, otherwise the version itself.
     */
    static String getBaseVersion(String version) {

        Matcher matcher = TIMESTAMPED_SNAPSHOT.matcher(version);
        return matcher.matches() ? matcher.group(1) + "-" + SNAPSHOT : version;
    }
}
