/**
 * Copyright (c) 2026, WSO2 LLC. (https://www.wso2.com/) All Rights Reserved.
 *
 * WSO2 LLC. licenses this file to you under the Apache License,
 * Version 2.0 (the "License"); you may not use this file except
 * in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied. See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

import {
    checkGitReadOnlySubcommand,
    GIT_GLOBAL_SAFE_OPTIONS,
    isGitReadOnlyFamilySubcommand,
} from './shell_sandbox_read_only_options';

/**
 * Option-level execution policy shared by the POSIX and PowerShell shell sandboxes.
 * Detects options that run programs (`executesCode`, never covered by session rules) or
 * write files (`writePaths`, subject to the mutation checks), including on commands that
 * are not read-only (`git clone -c ...`, `curl -K ...`). Read-only option allowlists live
 * in shell_sandbox_read_only_options.ts.
 */

export interface CommandExecutionPolicyResult {
    /** Can run arbitrary programs or load code. */
    executesCode: boolean;
    /** Reasons approval is required. */
    reasons: string[];
    /** File paths (raw tokens) the invocation writes to. `.` means the working directory. */
    writePaths: string[];
    /** A read-only command uses an option outside its allowlist; never covered by session rules. */
    hasUnverifiedOptions?: boolean;
}

export interface GitInvocationAnalysis extends CommandExecutionPolicyResult {
    /** The git subcommand (lower-cased), if one was found. */
    subcommand?: string;
    /** Global options given before the subcommand, e.g. `-c`, `-C`, `--no-pager`. */
    globalOptions: string[];
    /** Arguments after the subcommand. */
    subcommandArgs: string[];
    /** A recognised read-only form that may run without approval. */
    isReadOnly: boolean;
    hasUnverifiedOptions: boolean;
}

/**
 * Where git runs. A repository's .git/config can run programs (core.fsmonitor, aliases), so
 * git only counts as read-only in a repository inside the project.
 */
export interface GitInvocationContext {
    /** False after a cd that leaves the project or cannot be resolved. Defaults to true. */
    workingDirectoryInsideProject?: boolean;
    /** Whether a chain of `-C` directories ends inside the project. If absent, `-C` requires approval. */
    isChdirChainInsideProject?: (directories: string[]) => boolean;
}

interface OptionSpec {
    /** Single-character short option, e.g. `o` for `-o`. Case-sensitive. */
    short?: string;
    /** Long option name without the leading dashes, e.g. `output`. */
    long?: string;
    /** Whether the option consumes a value (attached, after `=`, or as the next token). */
    takesValue: boolean;
}

interface OptionMatch {
    spec: OptionSpec;
    token: string;
    value?: string;
}

interface CommandOptionPolicy {
    /** Options that make the command run another program or load code. */
    exec?: OptionSpec[];
    /** Options that make the command write a file. A valueless option writes into the working directory. */
    write?: OptionSpec[];
    /** Short options that take a value; cluster scanning stops at them. */
    shortOptionsWithValue?: string;
}

const COMMAND_OPTION_POLICIES: Record<string, CommandOptionPolicy> = {
    rg: {
        exec: [
            { long: 'pre', takesValue: true },
            { long: 'hostname-bin', takesValue: true },
        ],
    },
    sort: {
        exec: [{ long: 'compress-program', takesValue: true }],
        write: [{ short: 'o', long: 'output', takesValue: true }],
        shortOptionsWithValue: 'kSTt',
    },
    tree: {
        write: [
            { short: 'o', long: 'output', takesValue: true },
            // -R re-runs tree in every directory with `-o 00Tree.html`.
            { short: 'R', takesValue: false },
        ],
    },
    curl: {
        exec: [
            { short: 'K', long: 'config', takesValue: true },
            { long: 'engine', takesValue: true },
        ],
        write: [
            { short: 'o', long: 'output', takesValue: true },
            { long: 'output-dir', takesValue: true },
            { short: 'O', long: 'remote-name', takesValue: false },
            { long: 'remote-name-all', takesValue: false },
            { short: 'J', long: 'remote-header-name', takesValue: false },
            { short: 'D', long: 'dump-header', takesValue: true },
            { short: 'c', long: 'cookie-jar', takesValue: true },
            { long: 'trace', takesValue: true },
            { long: 'trace-ascii', takesValue: true },
            { long: 'stderr', takesValue: true },
            { long: 'libcurl', takesValue: true },
            { long: 'etag-save', takesValue: true },
            { long: 'hsts', takesValue: true },
            { long: 'alt-svc', takesValue: true },
        ],
        shortOptionsWithValue: 'AbCdeEFHmPQrTuUwxXyYz',
    },
    wget: {
        exec: [
            { short: 'e', long: 'execute', takesValue: true },
            { long: 'use-askpass', takesValue: true },
            { long: 'config', takesValue: true },
        ],
        write: [
            { short: 'O', long: 'output-document', takesValue: true },
            { short: 'o', long: 'output-file', takesValue: true },
            { short: 'a', long: 'append-output', takesValue: true },
            { short: 'P', long: 'directory-prefix', takesValue: true },
            { long: 'save-cookies', takesValue: true },
            { long: 'warc-file', takesValue: true },
        ],
        shortOptionsWithValue: 'ABDIiloQRTtUwXY',
    },
};

/** Tools whose options or config can run local programs (ProxyCommand, `nc -e`, nmap scripts). */
const REMOTE_EXECUTION_CAPABLE_COMMANDS = new Set([
    'ftp',
    'nc',
    'ncat',
    'netcat',
    'nmap',
    'scp',
    'sftp',
    'ssh',
    'telnet',
]);

// ---------------------------------------------------------------------------
// Git
// ---------------------------------------------------------------------------

/** Subcommands that modify the repository or working tree. */
export const GIT_MUTATION_SUBCOMMANDS = new Set([
    'add',
    'am',
    'apply',
    'archive',
    'bundle',
    'checkout',
    'cherry-pick',
    'clean',
    'clone',
    'commit',
    'fetch',
    'filter-branch',
    'format-patch',
    'gc',
    'init',
    'maintenance',
    'merge',
    'mv',
    'notes',
    'pack-refs',
    'prune',
    'pull',
    'push',
    'rebase',
    'repack',
    'replace',
    'reset',
    'restore',
    'revert',
    'rm',
    'sparse-checkout',
    'stash',
    'submodule',
    'switch',
    'symbolic-ref',
    'update-index',
    'update-ref',
    'worktree',
]);

export const GIT_DESTRUCTIVE_SUBCOMMANDS = new Set([
    'checkout',
    'clean',
    'reset',
    'restore',
    'rm',
    'switch',
]);

/** Subcommands whose purpose includes running user-supplied programs. */
const GIT_EXECUTING_SUBCOMMANDS = new Set([
    'bisect',
    'credential',
    'daemon',
    'difftool',
    'filter-branch',
    'help',
    'hook',
    'instaweb',
    'mergetool',
    'send-email',
    'submodule',
    'web--browse',
]);

/** Other built-ins; any unknown subcommand is treated as an alias or external program. */
const GIT_OTHER_BUILTIN_SUBCOMMANDS = new Set([
    'bugreport',
    'check-mailmap',
    'check-ref-format',
    'checkout-index',
    'column',
    'commit-graph',
    'commit-tree',
    'fsck',
    'hash-object',
    'index-pack',
    'interpret-trailers',
    'ls-remote',
    'merge-file',
    'merge-tree',
    'mktag',
    'mktree',
    'multi-pack-index',
    'pack-objects',
    'prune-packed',
    'read-tree',
    'request-pull',
    'rerere',
    'stripspace',
    'unpack-objects',
    'var',
    'verify-commit',
    'verify-pack',
    'verify-tag',
    'write-tree',
]);

/** Options of any subcommand that make git run an external program. */
const GIT_EXECUTING_OPTIONS: OptionSpec[] = [
    { long: 'ext-diff', takesValue: false },
    { long: 'upload-pack', takesValue: true },
    { long: 'receive-pack', takesValue: true },
    { long: 'exec', takesValue: true },
];

/** Subcommand-specific options that run an external program. */
const GIT_SUBCOMMAND_EXECUTING_OPTIONS: Record<string, { options: OptionSpec[]; shortOptionsWithValue: string }> = {
    grep: {
        options: [{ short: 'O', long: 'open-files-in-pager', takesValue: false }],
        shortOptionsWithValue: 'ABCefm',
    },
    rebase: {
        options: [{ short: 'x', takesValue: true }],
        shortOptionsWithValue: 'sX',
    },
    // `git clone -c core.hooksPath=... <url>` and `--template=<dir>` install hooks that run on checkout.
    clone: {
        options: [
            { short: 'u', takesValue: true },
            { short: 'c', long: 'config', takesValue: true },
            { long: 'template', takesValue: true },
        ],
        shortOptionsWithValue: 'bjo',
    },
    init: {
        options: [{ long: 'template', takesValue: true }],
        shortOptionsWithValue: '',
    },
};

const GIT_WRITE_SUBCOMMAND_OPTIONS: OptionSpec[] = [
    { long: 'output', takesValue: true },
];

/** Global options that take a separate value. */
const GIT_GLOBAL_OPTIONS_WITH_VALUE = /^(-c|-C|--config-env|--exec-path|--git-dir|--namespace|--super-prefix|--work-tree|--attr-source)$/;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function stripWrappingQuotes(token: string): string {
    const trimmed = token.trim();
    if (trimmed.length >= 2) {
        if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('\'') && trimmed.endsWith('\''))) {
            return trimmed.slice(1, -1);
        }
    }
    return trimmed;
}

function longOptionName(token: string): string {
    const equalsIndex = token.indexOf('=');
    return (equalsIndex >= 0 ? token.slice(2, equalsIndex) : token.slice(2)).toLowerCase();
}

/**
 * Finds the given options in an argument list, including short-option clusters and
 * abbreviated long options (`--compress=...`), which getopt_long and git both accept.
 */
function scanOptions(args: string[], specs: OptionSpec[], shortOptionsWithValue = ''): OptionMatch[] {
    const matches: OptionMatch[] = [];
    for (let i = 0; i < args.length; i++) {
        const token = stripWrappingQuotes(args[i]);
        if (token === '--') {
            break;
        }

        if (token.startsWith('--') && token.length > 2) {
            const name = longOptionName(token);
            const spec = specs.find((candidate) => candidate.long !== undefined && candidate.long.startsWith(name));
            if (!spec) {
                continue;
            }
            let value: string | undefined;
            if (spec.takesValue) {
                const equalsIndex = token.indexOf('=');
                if (equalsIndex >= 0) {
                    value = token.slice(equalsIndex + 1);
                } else if (i + 1 < args.length) {
                    value = stripWrappingQuotes(args[i + 1]);
                    i++;
                }
            }
            matches.push({ spec, token, value });
            continue;
        }

        if (token.startsWith('-') && token.length > 1) {
            for (let j = 1; j < token.length; j++) {
                const character = token[j];
                const spec = specs.find((candidate) => candidate.short === character);
                if (spec) {
                    let value: string | undefined;
                    if (spec.takesValue) {
                        if (j + 1 < token.length) {
                            value = token.slice(j + 1);
                        } else if (i + 1 < args.length) {
                            value = stripWrappingQuotes(args[i + 1]);
                            i++;
                        }
                    }
                    matches.push({ spec, token, value });
                    if (spec.takesValue) {
                        break;
                    }
                    continue;
                }
                if (shortOptionsWithValue.includes(character)) {
                    if (j + 1 >= token.length) {
                        i++;
                    }
                    break;
                }
            }
        }
    }
    return matches;
}

function describeOption(match: OptionMatch): string {
    return match.token.startsWith('--') ? `--${longOptionName(match.token)}` : `-${match.spec.short}`;
}

function collectWritePaths(matches: OptionMatch[]): string[] {
    const writePaths: string[] = [];
    for (const match of matches) {
        if (!match.spec.takesValue) {
            writePaths.push('.');
        } else if (match.value !== undefined && match.value !== '-' && match.value.length > 0) {
            writePaths.push(match.value);
        }
    }
    return writePaths;
}

function dedupe(values: string[]): string[] {
    return Array.from(new Set(values));
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export const INLINE_ENVIRONMENT_ASSIGNMENT_REASON =
    'Inline environment variable assignments (for example GIT_PAGER=..., LD_PRELOAD=...) can make a command '
    + 'execute arbitrary programs and require approval.';

/** Finds options that run programs or write files. `tokens[0]` is the command. */
export function analyzeCommandExecutionPolicy(
    command: string,
    tokens: string[],
    gitContext: GitInvocationContext = {}
): CommandExecutionPolicyResult {
    if (command === 'git') {
        const gitAnalysis = analyzeGitInvocation(tokens, gitContext);
        return {
            executesCode: gitAnalysis.executesCode,
            reasons: gitAnalysis.reasons,
            writePaths: gitAnalysis.writePaths,
            hasUnverifiedOptions: gitAnalysis.hasUnverifiedOptions,
        };
    }

    if (REMOTE_EXECUTION_CAPABLE_COMMANDS.has(command)) {
        return {
            executesCode: true,
            reasons: [
                `"${command}" can run local programs through its options or config files `
                + '(for example ProxyCommand, -S, -e or scripts) and requires approval.',
            ],
            writePaths: [],
        };
    }

    if (command === 'uniq') {
        return { executesCode: false, reasons: [], writePaths: extractUniqWritePaths(tokens) };
    }

    const policy = COMMAND_OPTION_POLICIES[command];
    if (!policy) {
        return { executesCode: false, reasons: [], writePaths: [] };
    }

    const args = tokens.slice(1);
    const reasons: string[] = [];
    const execMatches = policy.exec ? scanOptions(args, policy.exec, policy.shortOptionsWithValue) : [];
    if (execMatches.length > 0) {
        reasons.push(
            `"${command}" option(s) ${dedupe(execMatches.map(describeOption)).join(', ')} run an external program `
            + 'and require approval.'
        );
    }

    const writeMatches = policy.write ? scanOptions(args, policy.write, policy.shortOptionsWithValue) : [];
    const writePaths = collectWritePaths(writeMatches);

    if (command === 'wget') {
        // wget saves the download into the working directory unless told to write to stdout.
        const writesDocumentElsewhere = writeMatches.some((match) =>
            match.spec.long === 'output-document' || match.spec.long === 'directory-prefix'
        );
        const isSpider = args.some((arg) => {
            const token = stripWrappingQuotes(arg);
            return token.startsWith('--') && token.length > 2 && 'spider'.startsWith(longOptionName(token));
        });
        if (!writesDocumentElsewhere && !isSpider) {
            writePaths.push('.');
        }
    }

    return {
        executesCode: execMatches.length > 0,
        reasons,
        writePaths: dedupe(writePaths),
    };
}

/** `uniq [OPTION]... [INPUT [OUTPUT]]` writes its second positional argument. */
function extractUniqWritePaths(tokens: string[]): string[] {
    const positionals: string[] = [];
    const args = tokens.slice(1);
    for (let i = 0; i < args.length; i++) {
        const token = stripWrappingQuotes(args[i]);
        if (token === '--') {
            positionals.push(...args.slice(i + 1).map(stripWrappingQuotes));
            break;
        }
        if (token.startsWith('-') && token.length > 1) {
            if (/^(-[fsw]|--skip-fields|--skip-chars|--check-chars)$/.test(token)) {
                i++;
            }
            continue;
        }
        positionals.push(token);
    }
    return positionals.length >= 2 && positionals[1] !== '-' ? [positionals[1]] : [];
}

/** Classifies a git invocation (`tokens[0]` is `git`). */
export function analyzeGitInvocation(tokens: string[], context: GitInvocationContext = {}): GitInvocationAnalysis {
    const globalOptions: string[] = [];
    const chdirTargets: string[] = [];
    const reasons: string[] = [];
    let subcommand: string | undefined;
    let subcommandArgs: string[] = [];

    const args = tokens.slice(1).map(stripWrappingQuotes);
    for (let i = 0; i < args.length; i++) {
        const token = args[i];
        if (token === '--') {
            break;
        }
        if (!token.startsWith('-')) {
            subcommand = token.toLowerCase();
            subcommandArgs = args.slice(i + 1);
            break;
        }
        globalOptions.push(token);
        // Options like -c, -C, --git-dir take a separate value; it is not the subcommand.
        if (GIT_GLOBAL_OPTIONS_WITH_VALUE.test(token) && i + 1 < args.length) {
            globalOptions.push(args[i + 1]);
            if (token === '-C') {
                chdirTargets.push(args[i + 1]);
            }
            i++;
        }
    }

    let executesCode = false;

    if (context.workingDirectoryInsideProject === false) {
        executesCode = true;
        reasons.push(
            'git runs in a directory outside the project (after cd/pushd), whose repository configuration '
            + '(core.fsmonitor, core.pager, aliases, hooks) can execute arbitrary commands; approval is required.'
        );
    }

    const chdirIsSafe = chdirTargets.length > 0
        && context.isChdirChainInsideProject !== undefined
        && context.isChdirChainInsideProject(chdirTargets);
    const unsafeGlobalOptions = globalOptions.filter((option, index) =>
        option.startsWith('-')
        && !GIT_GLOBAL_SAFE_OPTIONS.has(option)
        && !(option === '-C' && chdirIsSafe)
        && !(index > 0 && GIT_GLOBAL_OPTIONS_WITH_VALUE.test(globalOptions[index - 1]))
    );
    if (unsafeGlobalOptions.length > 0) {
        executesCode = true;
        reasons.push(
            `git global option(s) ${dedupe(unsafeGlobalOptions.map((option) => option.split('=')[0])).join(', ')} `
            + 'can override configuration (aliases, core.pager, core.fsmonitor, core.sshCommand, hooks) or point git '
            + 'at a repository outside the project, which can execute arbitrary commands; approval is required.'
        );
    }

    if (!subcommand) {
        const isVersionOnly = globalOptions.length > 0 && globalOptions.every((option) => option === '--version');
        return {
            subcommand,
            globalOptions,
            subcommandArgs,
            isReadOnly: isVersionOnly && !executesCode,
            hasUnverifiedOptions: false,
            executesCode,
            reasons: dedupe(reasons),
            writePaths: [],
        };
    }

    const isReadOnlyFamily = isGitReadOnlyFamilySubcommand(subcommand);
    const isKnownSubcommand = isReadOnlyFamily
        || GIT_MUTATION_SUBCOMMANDS.has(subcommand)
        || GIT_EXECUTING_SUBCOMMANDS.has(subcommand)
        || GIT_OTHER_BUILTIN_SUBCOMMANDS.has(subcommand);
    if (!isKnownSubcommand) {
        executesCode = true;
        reasons.push(
            `"git ${subcommand}" is not a built-in git command; it may be an alias or external git-* program `
            + 'that executes arbitrary commands, so approval is required.'
        );
    }

    if (GIT_EXECUTING_SUBCOMMANDS.has(subcommand)) {
        executesCode = true;
        reasons.push(`"git ${subcommand}" can run user-supplied programs and requires approval.`);
    }

    const subcommandExecPolicy = GIT_SUBCOMMAND_EXECUTING_OPTIONS[subcommand];
    const shortOptionsWithValue = subcommandExecPolicy?.shortOptionsWithValue ?? '';
    const execOptionMatches = [
        ...scanOptions(subcommandArgs, GIT_EXECUTING_OPTIONS, shortOptionsWithValue),
        ...(subcommandExecPolicy ? scanOptions(subcommandArgs, subcommandExecPolicy.options, shortOptionsWithValue) : []),
    ];
    if (execOptionMatches.length > 0) {
        executesCode = true;
        reasons.push(
            `git option(s) ${dedupe(execOptionMatches.map(describeOption)).join(', ')} run an external program `
            + 'and require approval.'
        );
    }

    const readOnlyCheck = isReadOnlyFamily ? checkGitReadOnlySubcommand(subcommand, subcommandArgs) : undefined;

    if (subcommand === 'config' && readOnlyCheck && !readOnlyCheck.ok) {
        executesCode = true;
        reasons.push(
            '"git config" writes can set aliases, hooks or helper commands that execute arbitrary programs; '
            + 'approval is required.'
        );
    }

    const writePaths = collectWritePaths(
        scanOptions(subcommandArgs, GIT_WRITE_SUBCOMMAND_OPTIONS, shortOptionsWithValue)
    );

    const isReadOnly = !executesCode
        && writePaths.length === 0
        && readOnlyCheck !== undefined
        && readOnlyCheck.ok;

    // Failing forms of branch/tag/stash/... are ordinary mutations, not unverified reads.
    const hasUnverifiedOptions = !executesCode
        && readOnlyCheck !== undefined
        && !readOnlyCheck.ok
        && !GIT_REF_OR_STATE_CHANGING_SUBCOMMANDS.has(subcommand);
    if (hasUnverifiedOptions && readOnlyCheck && !readOnlyCheck.ok) {
        reasons.push(`git command ${readOnlyCheck.reason}; approval is required each time.`);
    }

    return {
        subcommand,
        globalOptions,
        subcommandArgs,
        isReadOnly,
        hasUnverifiedOptions,
        executesCode,
        reasons: dedupe(reasons),
        writePaths: dedupe(writePaths),
    };
}

/** Subcommands whose non-listing forms change refs, stashes, worktrees or remotes. */
const GIT_REF_OR_STATE_CHANGING_SUBCOMMANDS = new Set([
    'branch',
    'config',
    'reflog',
    'remote',
    'stash',
    'tag',
    'worktree',
]);

/** Subcommands that modify the repository, excluding their read-only forms. */
export function isGitMutationInvocation(analysis: GitInvocationAnalysis): boolean {
    return analysis.subcommand !== undefined
        && GIT_MUTATION_SUBCOMMANDS.has(analysis.subcommand)
        && !analysis.isReadOnly;
}

export function isGitDestructiveInvocation(analysis: GitInvocationAnalysis): boolean {
    return analysis.subcommand !== undefined && GIT_DESTRUCTIVE_SUBCOMMANDS.has(analysis.subcommand);
}

/** Session rule to offer: `git <subcommand>`, never bare `git`. */
export function buildGitSuggestedPrefixRule(analysis: GitInvocationAnalysis): string[] {
    if (!analysis.subcommand
        || analysis.globalOptions.length > 0
        || analysis.executesCode
        || analysis.hasUnverifiedOptions) {
        return [];
    }
    return ['git', analysis.subcommand];
}
