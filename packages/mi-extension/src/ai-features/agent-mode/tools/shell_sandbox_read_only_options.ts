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
 *
 * ---------------------------------------------------------------------------
 * The option parser and most option tables in this file are adapted from
 * pipit (https://github.com/IsuruMaduranga/pipit),
 * extensions/lib/shell/read-only-options.ts, used under the MIT License:
 *
 *   Copyright (c) 2026 Isuru Wijesiri
 *
 *   Permission is hereby granted, free of charge, to any person obtaining a copy
 *   of this software and associated documentation files (the "Software"), to deal
 *   in the Software without restriction, including without limitation the rights
 *   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 *   copies of the Software, and to permit persons to whom the Software is
 *   furnished to do so, subject to the following conditions:
 *
 *   The above copyright notice and this permission notice shall be included in all
 *   copies or substantial portions of the Software.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 *   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 *   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 *   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 *   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 *   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 *   SOFTWARE.
 * ---------------------------------------------------------------------------
 */

/**
 * Option allowlists for the commands the shell sandbox runs without approval. An option
 * missing from a command's table makes it require approval.
 *
 * Arities must match the real parsers (getopt, git parse-options), or an option could hide
 * inside another option's value. Options that only read files or follow symlinks are
 * allowed, since the sandbox does not gate plain reads.
 */

/**
 * - `none`: takes no value
 * - `optional`: attached only (`--abbrev=7`)
 * - `required`: attached, or else the next word
 * - `lastarg`: git's LASTARG_DEFAULT: the next word unless it starts with `-`
 */
export type Arity = 'none' | 'optional' | 'required' | 'lastarg';

export interface ReadOnlyOptionSpec {
    options: Record<string, Arity>;
    /** Accept every option as valueless. Only for commands with no writing/executing option. */
    lenient?: boolean;
    /** `-5`-style numeric options (`head -5`, `git log -3`). */
    numeric?: boolean;
    /** Max operands that are still read-only (`uniq in out` writes `out`). */
    maxPositionals?: number;
}

export interface ParsedReadOnlyOptions {
    /** Words that are not options or option values. */
    positionals: string[];
    /** Options seen, as spelled in the table. */
    seen: Set<string>;
}

export type ReadOnlyOptionCheck =
    | { ok: true; parsed: ParsedReadOnlyOptions }
    | { ok: false; reason: string };

function words(list: string): string[] {
    return list.split(/\s+/).filter(Boolean);
}

function table(
    arities: Partial<Record<Arity, string>>,
    extra: Omit<ReadOnlyOptionSpec, 'options'> = {}
): ReadOnlyOptionSpec {
    const options: Record<string, Arity> = {};
    for (const [arity, list] of Object.entries(arities) as [Arity, string][]) {
        for (const option of words(list)) {
            options[option] = arity;
        }
    }
    return { options, ...extra };
}

/** Merge option tables. Only `options` and `numeric` are carried; set other fields on the result. */
function merge(...specs: ReadOnlyOptionSpec[]): ReadOnlyOptionSpec {
    const merged: ReadOnlyOptionSpec = { options: {} };
    for (const spec of specs) {
        if (spec.maxPositionals !== undefined || spec.lenient) {
            throw new Error('merge() only merges option tables');
        }
        Object.assign(merged.options, spec.options);
        if (spec.numeric) {
            merged.numeric = true;
        }
    }
    return merged;
}

const LENIENT: ReadOnlyOptionSpec = { options: {}, lenient: true };

function stripWrappingQuotes(token: string): string {
    const trimmed = token.trim();
    if (trimmed.length >= 2) {
        if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('\'') && trimmed.endsWith('\''))) {
            return trimmed.slice(1, -1);
        }
    }
    return trimmed;
}

/** Parses `args` against `spec`, refusing unknown options and excess operands. */
export function checkReadOnlyOptions(spec: ReadOnlyOptionSpec, rawArgs: readonly string[]): ReadOnlyOptionCheck {
    const args = rawArgs.map(stripWrappingQuotes);
    const parsed: ParsedReadOnlyOptions = { positionals: [], seen: new Set() };
    let endOfOptions = false;

    const takeSeparateValue = (arity: Arity, i: number): number => {
        if (arity === 'required') {
            return 1;
        }
        if (arity === 'lastarg') {
            const next = args[i + 1];
            return next === undefined || next.startsWith('-') ? 0 : 1;
        }
        return 0;
    };

    for (let i = 0; i < args.length; i++) {
        const word = args[i];
        if (endOfOptions || word === '-' || !word.startsWith('-')) {
            parsed.positionals.push(word);
            continue;
        }
        if (word === '--') {
            endOfOptions = true;
            continue;
        }
        if (spec.numeric && /^-[0-9]+$/.test(word)) {
            continue;
        }
        if (spec.lenient) {
            if (word.startsWith('--')) {
                parsed.seen.add(word.split('=', 1)[0]);
            } else {
                for (const letter of word.slice(1)) {
                    parsed.seen.add(`-${letter}`);
                }
            }
            continue;
        }

        if (word.startsWith('--')) {
            const eq = word.indexOf('=');
            const name = eq > 0 ? word.slice(0, eq) : word;
            const arity = spec.options[name];
            if (arity === undefined) {
                return { ok: false, reason: `passes ${name}, an option not known to be read-only` };
            }
            parsed.seen.add(name);
            if (eq > 0) {
                if (arity === 'none') {
                    return { ok: false, reason: `passes a value to ${name}, which takes none` };
                }
                continue;
            }
            if (arity !== 'optional') {
                i += takeSeparateValue(arity, i);
            }
            continue;
        }

        // A short cluster: `-la` is `-l -a`; a value-taking letter ends it.
        for (let j = 1; j < word.length; j++) {
            const name = `-${word[j]}`;
            const arity = spec.options[name];
            if (arity === undefined) {
                return { ok: false, reason: `passes ${name}, an option not known to be read-only` };
            }
            parsed.seen.add(name);
            if (arity === 'none') {
                continue;
            }
            const rest = word.slice(j + 1);
            if (!rest && arity !== 'optional') {
                i += takeSeparateValue(arity, i);
            }
            break;
        }
    }

    if (spec.maxPositionals !== undefined) {
        if (parsed.positionals.length > spec.maxPositionals) {
            return {
                ok: false,
                reason: `takes ${parsed.positionals.length} operands; past ${spec.maxPositionals} the command writes`,
            };
        }
        // A glob may expand into more operands.
        const glob = parsed.positionals.find((word) => /[*?[]/.test(word));
        if (glob) {
            return {
                ok: false,
                reason: `passes the glob ${glob}, which can expand past the ${spec.maxPositionals} operand(s) it may take and still only read`,
            };
        }
    }
    return { ok: true, parsed };
}

// ---------------------------------------------------------------------------
// Plain commands
// ---------------------------------------------------------------------------

const GREP = table(
    {
        none:
            '-a -b -c -E -F -G -H -h -i -I -l -L -n -o -q -r -R -s -U -v -w -x -y -z -Z -P -T --count --extended-regexp '
            + '--fixed-strings --basic-regexp --perl-regexp --with-filename --no-filename --ignore-case --no-ignore-case '
            + '--files-with-matches --files-without-match --line-number --only-matching --quiet --silent --recursive '
            + '--dereference-recursive --no-messages --binary --invert-match --word-regexp --line-regexp --null-data '
            + '--null --byte-offset --line-buffered --initial-tab',
        optional: '--color --colour',
        required:
            '-A -B -C -m -e -f -d -D --after-context --before-context --context --max-count --regexp --file --include '
            + '--exclude --exclude-dir --exclude-from --binary-files --directories --devices --label',
    },
    { numeric: true }
);

/** ripgrep without `--pre` (runs a program per file) and `--hostname-bin` (runs a program). */
const RG = table(
    {
        none:
            '-i -s -S -w -x -v -l -c -n -N -H -I -o -p -q -u -U -F -P -a -z -0 -b -h -V -L --follow --no-follow '
            + '--no-heading --heading --hidden --no-hidden --no-ignore --no-ignore-vcs --no-ignore-parent '
            + '--no-ignore-dot --no-ignore-global --no-ignore-exclude --no-ignore-files --ignore --ignore-case '
            + '--case-sensitive --smart-case --word-regexp --line-regexp --invert-match --files-with-matches '
            + '--files-without-match --count --count-matches --line-number --no-line-number --with-filename '
            + '--no-filename --only-matching --pretty --quiet --json --no-json --files --fixed-strings --pcre2 '
            + '--no-pcre2 --multiline --no-multiline --multiline-dotall --text --null --null-data --trim --vimgrep '
            + '--column --no-column --no-messages --stats --type-list --unrestricted --no-config --debug --trace '
            + '--one-file-system --binary --no-require-git --crlf --passthru --include-zero --byte-offset '
            + '--line-buffered --block-buffered --max-columns-preview --glob-case-insensitive --search-zip '
            + '--no-search-zip --sort-files --help --version',
        required:
            '-e -f -g -t -T -A -B -C -m -d -j -M -r -E --regexp --file --glob --iglob --type --type-not --type-add '
            + '--type-clear --after-context --before-context --context --max-count --max-depth --maxdepth '
            + '--max-filesize --threads --max-columns --replace --context-separator --field-match-separator '
            + '--field-context-separator --engine --encoding --path-separator --sort --sortr --color --colors '
            + '--dfa-size-limit --regex-size-limit --hyperlink-format --ignore-file --pre-glob',
    },
    { numeric: true }
);

/** sort without `-o`/`--output` (writes), `-T` (temporary files), `--compress-program` (runs a program), `--files0-from`. */
const SORT = table({
    none:
        '-b -d -f -g -i -M -h -n -R -r -V -c -C -m -s -u -z --ignore-leading-blanks --dictionary-order --ignore-case '
        + '--general-numeric-sort --ignore-nonprinting --month-sort --human-numeric-sort --numeric-sort --random-sort '
        + '--reverse --version-sort --merge --stable --unique --zero-terminated --debug',
    optional: '--check',
    required: '-k -t -S --key --field-separator --buffer-size --parallel --sort --random-source',
});

/** uniq's second operand is its output file. */
const UNIQ = table(
    {
        none: '-c -d -D -u -i -z --count --repeated --unique --ignore-case --zero-terminated',
        optional: '--all-repeated --group',
        required: '-f -s -w --skip-fields --skip-chars --check-chars',
    },
    { numeric: true, maxPositionals: 1 }
);

/** wc without `--files0-from`. */
const WC = table({
    none: '-c -l -m -w -L --bytes --chars --lines --words --max-line-length --help --version',
    optional: '--total',
});

/** du without `--files0-from`. */
const DU = table({
    none:
        '-a -A -c -h -H -k -l -L -m -g -P -s -x -0 -b -D -S --si --apparent-size --all --bytes --total --summarize '
        + '--dereference --dereference-args --no-dereference --one-file-system --human-readable --null --inodes '
        + '--count-links --separate-dirs',
    optional: '--time',
    required: '-d -B -t -I -X --max-depth --block-size --threshold --exclude --exclude-from --time-style',
});

/** tree without `-o` (writes), `-R`/`-H` (together write HTML files) and `--fromfile`. */
const TREE = table({
    none:
        '-a -d -f -l -x -i -q -N -Q -p -u -g -s -h -D -F -v -t -c -U -r -n -C -A -S -J -X -1 --prune --noreport '
        + '--si --du --dirsfirst --filesfirst --gitignore --matchdirs --ignore-case --info --inodes --device --help '
        + '--version',
    required: '-L -P -I --charset --filelimit --timefmt --sort',
});

/** Option tables for POSIX read-only commands. Commands not listed are unrestricted here. */
export const READ_ONLY_COMMAND_SPECS: Record<string, ReadOnlyOptionSpec> = {
    cat: LENIENT,
    cut: LENIENT,
    dirname: LENIENT,
    du: DU,
    echo: LENIENT,
    grep: GREP,
    egrep: GREP,
    fgrep: GREP,
    head: LENIENT,
    id: LENIENT,
    ls: LENIENT,
    pwd: LENIENT,
    readlink: LENIENT,
    realpath: LENIENT,
    rg: RG,
    sort: SORT,
    stat: LENIENT,
    tail: LENIENT,
    tree: TREE,
    uniq: UNIQ,
    wc: WC,
    which: LENIENT,
    whoami: LENIENT,
};

/** Checks a read-only command's arguments against its table; commands without one pass. */
export function checkReadOnlyCommandOptions(command: string, args: readonly string[]): ReadOnlyOptionCheck {
    const spec = READ_ONLY_COMMAND_SPECS[command];
    if (!spec) {
        return { ok: true, parsed: { positionals: [...args], seen: new Set() } };
    }
    return checkReadOnlyOptions(spec, args);
}

// ---------------------------------------------------------------------------
// Environment assignments
// ---------------------------------------------------------------------------

/** Locale and display variables, which cannot change what a command runs. */
const INERT_ASSIGNMENTS = /^(LANG|LANGUAGE|LC_[A-Z]+|TZ|NO_COLOR|FORCE_COLOR|CLICOLOR|CLICOLOR_FORCE|TERM|COLUMNS|LINES)$/;

/** Rejects path-like values: libc reads files named by `TZ=:/path` or a locale with `/`. */
function isInertValue(name: string, value: string): boolean {
    if (name === 'TZ') {
        return /^([A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+)*)?$/.test(value);
    }
    return /^[A-Za-z0-9_.,@:+-]*$/.test(value);
}

/** Whether a `NAME=value` word sets a locale/display variable to a plain value. */
export function isInertEnvironmentAssignment(word: string): boolean {
    const token = stripWrappingQuotes(word);
    const eq = token.indexOf('=');
    if (eq <= 0) {
        return false;
    }
    const name = token.slice(0, eq);
    return INERT_ASSIGNMENTS.test(name) && isInertValue(name, stripWrappingQuotes(token.slice(eq + 1)));
}

// ---------------------------------------------------------------------------
// git
// ---------------------------------------------------------------------------

/** git global options allowed before a read-only subcommand (`-C` is checked by the caller). */
export const GIT_GLOBAL_SAFE_OPTIONS = new Set([
    '--glob-pathspecs',
    '--icase-pathspecs',
    '--literal-pathspecs',
    '--no-advice',
    '--no-optional-locks',
    '--no-pager',
    '--no-replace-objects',
    '--noglob-pathspecs',
    '--version',
    '-P',
]);

const GIT_COLOR = table({ none: '--no-color', optional: '--color' });

/**
 * Diff options shared by diff, log and show, without `--output`, `--ext-diff` and `--textconv`.
 * `-O` is the order file here; in `git grep` it runs a pager, so this is not merged there.
 */
const GIT_DIFF = merge(
    GIT_COLOR,
    table({
        none:
            '-p -u -s -D -R -a -b -w -W -z -t -m -c --patch --no-patch --raw --patch-with-raw --patch-with-stat '
            + '--numstat --shortstat --cumulative --summary --name-only --name-status --no-color-moved --no-renames '
            + '--rename-empty --no-rename-empty --check --full-index --binary --find-copies-harder '
            + '--irreversible-delete --pickaxe-all --pickaxe-regex --no-relative --text --ignore-cr-at-eol '
            + '--ignore-space-at-eol --ignore-space-change --ignore-all-space --ignore-blank-lines '
            + '--function-context --exit-code --quiet --no-ext-diff --no-textconv --no-prefix --default-prefix '
            + '--ita-invisible-in-index --ita-visible-in-index --minimal --patience --histogram --compact-summary '
            + '--indent-heuristic --no-indent-heuristic --cc --dd --no-diff-merges --combined-all-paths --no-abbrev',
        optional:
            '--stat --dirstat --submodule --color-moved --word-diff --color-words --abbrev -B --break-rewrites -M '
            + '--find-renames -C --find-copies --relative --ignore-submodules',
        required:
            '-U -l -S -G -I -O --unified --rotate-to --skip-to --color-moved-ws --word-diff-regex --ws-error-highlight --diff-filter '
            + '--find-object --ignore-matching-lines --inter-hunk-context --src-prefix --dst-prefix --line-prefix '
            + '--anchored --diff-algorithm --stat-width --stat-name-width --stat-count --stat-graph-width '
            + '--output-indicator-new --output-indicator-old --output-indicator-context --diff-merges',
    })
);

/** Commit selection shared by log, shortlog and rev-list. */
const GIT_REVS = table(
    {
        none:
            '-i -E -F -P -g --all --not --all-match --invert-grep --regexp-ignore-case --extended-regexp '
            + '--fixed-strings --perl-regexp --basic-regexp --merges --no-merges --no-min-parents --no-max-parents '
            + '--first-parent --reverse --topo-order --date-order --author-date-order --follow --full-history '
            + '--simplify-merges --simplify-by-decoration --dense --sparse --left-right --left-only --right-only '
            + '--cherry-pick --cherry-mark --cherry --boundary --do-walk --walk-reflogs --reflog --bisect '
            + '--ignore-missing',
        optional: '--branches --tags --remotes --ancestry-path --no-walk',
        required:
            '-n --max-count --skip --since --after --until --before --since-as-filter --author --committer --grep '
            + '--grep-reflog --min-parents --max-parents --glob --exclude',
    },
    { numeric: true }
);

/** Commit formatting shared by log and show, without `--show-signature` (runs the configured gpg program). */
const GIT_LOG_FORMAT = table({
    none:
        '--oneline --abbrev-commit --no-abbrev-commit --no-decorate --source --graph --relative-date --parents '
        + '--children --no-notes --no-expand-tabs --log-size --mailmap --no-mailmap --use-mailmap --no-use-mailmap '
        + '--clear-decorations --no-standard-notes --standard-notes --show-pulls',
    optional: '--pretty --decorate --notes --expand-tabs --show-linear-break',
    required: '--format --date --encoding --decorate-refs --decorate-refs-exclude',
});

/** Listing options of `git branch` (a bare operand creates a branch). */
const GIT_BRANCH = table({
    none:
        '-l -a -r -v -q -i --list --all --remotes --verbose --quiet --no-color --no-column --no-abbrev '
        + '--ignore-case --omit-empty --show-current',
    optional: '--color --column --abbrev',
    required: '--points-at --sort --format',
    lastarg: '--contains --no-contains --merged --no-merged',
});

/** Listing options of `git tag`, without `-v` (runs gpg). */
const GIT_TAG = table({
    none: '-l -i --list --no-column --ignore-case --omit-empty --no-color',
    optional: '-n --color --column',
    required: '--points-at --sort --format',
    lastarg: '--contains --no-contains --merged --no-merged',
});

const GIT_BLAME = merge(
    GIT_COLOR,
    table({
        none:
            '-b -f -n -p -l -t -s -e -w -c --root --show-stats --score-debug --show-name --show-number --porcelain '
            + '--line-porcelain --incremental --show-email --reverse --first-parent --progress --no-progress '
            + '--minimal --color-lines --color-by-age',
        optional: '-M -C --abbrev',
        required: '-L --date --encoding --ignore-rev',
    })
);

const GIT_LOG = merge(GIT_REVS, GIT_LOG_FORMAT, GIT_DIFF, table({ required: '-L' }));

const GIT_DIFF_PLUMBING_EXTRA = table({
    none: '-r -t -v --root --no-commit-id --stdin --always --merge-base --cached -0 -1 -2 -3 --base --ours --theirs -q',
});

/** Read-only git subcommands and the options each may carry. */
export const GIT_READ_ONLY_SUBCOMMAND_SPECS: Record<string, ReadOnlyOptionSpec> = {
    annotate: GIT_BLAME,
    blame: GIT_BLAME,
    branch: GIT_BRANCH,
    'cat-file': table({
        none:
            '-t -s -e -p -Z --batch-all-objects --buffer --unordered --follow-symlinks --allow-unknown-type '
            + '--mailmap --no-mailmap --use-mailmap --no-use-mailmap',
        optional: '--batch --batch-check --batch-command',
    }),
    'check-attr': table({ none: '-a -z --all --cached --stdin', required: '--source' }),
    'check-ignore': table({ none: '-q -v -n -z --quiet --verbose --non-matching --no-index --stdin' }),
    cherry: table({ none: '-v', optional: '--abbrev' }),
    'count-objects': table({ none: '-v -H --verbose --human-readable' }),
    describe: table({
        none: '--all --tags --contains --exact-match --debug --long --always --first-parent',
        optional: '--dirty --broken --abbrev',
        required: '--candidates --match --exclude',
    }),
    diff: merge(GIT_DIFF, table({ none: '--cached --staged --merge-base -1 -2 -3 --base --ours --theirs' })),
    'diff-files': merge(GIT_DIFF, GIT_DIFF_PLUMBING_EXTRA),
    'diff-index': merge(GIT_DIFF, GIT_DIFF_PLUMBING_EXTRA),
    'diff-tree': merge(GIT_DIFF, GIT_LOG_FORMAT, GIT_DIFF_PLUMBING_EXTRA),
    'for-each-ref': table({
        none: '-s -p --shell --perl --python --tcl --ignore-case --omit-empty --stdin',
        required: '--count --sort --format --points-at --exclude',
        lastarg: '--contains --no-contains --merged --no-merged',
    }),
    grep: merge(
        GIT_COLOR,
        table(
            {
                none:
                    '-a -i -I -r -w -v -h -H -E -G -P -F -n -l -L -z -o -c -p -W -q --text --no-textconv --ignore-case '
                    + '--no-recursive --recursive --word-regexp --invert-match --full-name --extended-regexp '
                    + '--basic-regexp --perl-regexp --fixed-strings --line-number --column --files-with-matches '
                    + '--name-only --files-without-match --null --only-matching --count --break --heading '
                    + '--show-function --function-context --and --or --not --all-match --quiet --cached --untracked '
                    + '--no-exclude-standard --exclude-standard --recurse-submodules',
                required: '-A -B -C -m -e -f --max-depth --after-context --before-context --context --max-count --threads',
            },
            { numeric: true }
        )
    ),
    log: GIT_LOG,
    'ls-files': table({
        none:
            '-c -d -m -o -i -s -u -k -z -t -v -f --cached --deleted --modified --others --ignored --stage --unmerged '
            + '--killed --directory --no-empty-directory --eol --deduplicate --full-name --recurse-submodules --debug '
            + '--sparse --error-unmatch --exclude-standard --resolve-undo',
        optional: '--abbrev',
        required: '-x --exclude --exclude-per-directory --with-tree --format',
    }),
    'ls-tree': table({
        none: '-d -r -t -l -z --long --name-only --name-status --object-only --full-name --full-tree',
        optional: '--abbrev',
        required: '--format',
    }),
    'merge-base': table({ none: '-a --all --octopus --independent --is-ancestor --fork-point' }),
    'name-rev': table({
        none: '--tags --all --annotate-stdin --name-only --no-undefined --always',
        required: '--refs --exclude',
    }),
    'range-diff': merge(
        GIT_DIFF,
        table({ none: '--no-dual-color --left-only --right-only --no-notes', optional: '--notes', required: '--creation-factor' })
    ),
    'rev-list': merge(
        GIT_REVS,
        table({
            none: '--count --objects --objects-edge --no-object-names --parents --children --timestamp --abbrev-commit --header',
            optional: '--abbrev',
            required: '--format',
        })
    ),
    'rev-parse': table({
        none:
            '-q --verify --quiet --sq --not --symbolic --symbolic-full-name --all --show-toplevel '
            + '--show-superproject-working-tree --show-prefix --show-cdup --git-dir --git-common-dir '
            + '--absolute-git-dir --is-inside-git-dir --is-inside-work-tree --is-bare-repository '
            + '--is-shallow-repository --shared-index-path --show-ref-format --local-env-vars --revs-only --no-revs '
            + '--flags --no-flags --end-of-options',
        optional: '--abbrev-ref --short --branches --tags --remotes --show-object-format',
        required:
            '--glob --exclude --disambiguate --git-path --path-format --since --after --until --before --default --prefix',
    }),
    shortlog: merge(
        GIT_REVS,
        table({ none: '-n -s -e -c --numbered --summary --email --committer', optional: '--format -w', required: '--group' })
    ),
    show: merge(GIT_LOG_FORMAT, GIT_DIFF, table({ none: '--first-parent' })),
    'show-branch': merge(
        GIT_COLOR,
        table({
            none:
                '-a -r --all --remotes --topo-order --date-order --current --sparse --list --merge-base --independent '
                + '--no-name --sha1-name --topics',
            optional: '--more -g --reflog',
        })
    ),
    'show-ref': table({
        none: '-d -s -q --head --heads --branches --tags --dereference --verify --quiet --exists',
        optional: '--hash --abbrev --exclude-existing',
    }),
    status: table({
        none:
            '-s -b -v -z --short --branch --show-stash --long --verbose --no-column --ahead-behind --no-ahead-behind '
            + '--renames --no-renames',
        optional: '--porcelain -u --untracked-files --ignore-submodules --ignored --column --find-renames',
    }),
    tag: GIT_TAG,
    version: table({ none: '--build-options' }),
    whatchanged: GIT_LOG,
};

const GIT_CONFIG_READ = table({
    none:
        '-l -z --list --get --get-all --get-regexp --get-urlmatch --get-color --get-colorbool --global --system '
        + '--local --worktree --show-origin --show-scope --name-only --null --includes --no-includes --bool --int '
        + '--bool-or-int --path --expiry-date --all --regexp --fixed-value',
    required: '--type --default --url',
});

/** Checks a git subcommand against the read-only tables, including forms like `stash list`. */
export function checkGitReadOnlySubcommand(subcommand: string, args: readonly string[]): ReadOnlyOptionCheck {
    const unwrapped = args.map(stripWrappingQuotes);
    const fail = (reason: string): ReadOnlyOptionCheck => ({ ok: false, reason });
    const prefixed = (check: ReadOnlyOptionCheck): ReadOnlyOptionCheck =>
        check.ok ? check : fail(`runs git ${subcommand} and ${check.reason}`);

    switch (subcommand) {
        case 'stash': {
            const [action, ...rest] = unwrapped;
            if (action === 'list') {
                return prefixed(checkReadOnlyOptions(GIT_LOG, rest));
            }
            if (action === 'show') {
                return prefixed(checkReadOnlyOptions(merge(GIT_DIFF, table({ none: '--include-untracked --only-untracked' })), rest));
            }
            return fail(`runs git stash${action ? ` ${action}` : ''}, which changes the stash`);
        }
        case 'reflog': {
            const [action, ...rest] = unwrapped;
            if (action === undefined || action.startsWith('-')) {
                return prefixed(checkReadOnlyOptions(GIT_LOG, unwrapped));
            }
            if (action === 'show') {
                return prefixed(checkReadOnlyOptions(GIT_LOG, rest));
            }
            return fail(`runs git reflog ${action}, which is not a read-only form`);
        }
        case 'worktree': {
            const [action, ...rest] = unwrapped;
            if (action === 'list') {
                return prefixed(checkReadOnlyOptions(table({ none: '-v -z --porcelain --verbose', required: '--expire' }), rest));
            }
            return fail(`runs git worktree ${action ?? ''}, which is not a read-only form`);
        }
        case 'remote': {
            const [action, ...rest] = unwrapped;
            if (action === 'get-url') {
                return prefixed(checkReadOnlyOptions(table({ none: '--push --all' }, { maxPositionals: 1 }), rest));
            }
            if (unwrapped.every((arg) => arg.startsWith('-'))) {
                return prefixed(checkReadOnlyOptions(table({ none: '-v --verbose' }), unwrapped));
            }
            // `git remote show <name>` contacts the remote; everything else changes configuration.
            return fail(`runs git remote ${action}, which is not a read-only form`);
        }
        case 'config': {
            // New-style `git config get|list ...`.
            const [first, ...rest] = unwrapped;
            if (first === 'get' || first === 'list') {
                return prefixed(checkReadOnlyOptions(GIT_CONFIG_READ, rest));
            }
            const check = prefixed(checkReadOnlyOptions(GIT_CONFIG_READ, unwrapped));
            if (!check.ok) {
                return check;
            }
            const hasReadAction = [...check.parsed.seen].some((option) =>
                option === '-l' || option === '--list' || option.startsWith('--get')
            );
            // `git config <name>` reads; `git config <name> <value>` writes.
            if (!hasReadAction && (check.parsed.positionals.length !== 1
                || ['set', 'unset', 'edit', 'rename-section', 'remove-section'].includes(check.parsed.positionals[0]))) {
                return fail('runs git config without a read action, which writes configuration');
            }
            return check;
        }
        default: {
            const spec = GIT_READ_ONLY_SUBCOMMAND_SPECS[subcommand];
            if (!spec) {
                return fail(`runs git ${subcommand}, which is not a read-only subcommand`);
            }
            const check = prefixed(checkReadOnlyOptions(spec, unwrapped));
            if (!check.ok) {
                return check;
            }
            if ((subcommand === 'branch' || subcommand === 'tag')
                && check.parsed.positionals.length > 0
                && !check.parsed.seen.has('-l')
                && !check.parsed.seen.has('--list')) {
                return fail(`runs git ${subcommand} with an operand and no --list, which creates a ref`);
            }
            return check;
        }
    }
}

/** Whether `subcommand` is read-only in at least some forms. */
export function isGitReadOnlyFamilySubcommand(subcommand: string): boolean {
    return subcommand in GIT_READ_ONLY_SUBCOMMAND_SPECS
        || ['config', 'reflog', 'remote', 'stash', 'worktree'].includes(subcommand);
}
