#!/usr/bin/env bash
# Weaver iOS: send a TestFlight build to App Store review, or show the state of the versions (K-292).
#
# Usage: weaver_ios_submit.sh check | submit
#   check    read only: the state and build of every App Store version, and the listing languages
#   submit   verify that BUILD_RUN_ID is the successful TestFlight upload of a main run and that the build has VERSION,
#            then create or reuse the App Store version, attach the build, write the release notes (whatsNew)
#            and send it to review (released automatically after approval)
# Both modes run from main only. Exit code: 0 = success / 1 = failure / 2 = usage error
#
# Rules:
#   - Every check that only reads runs before the first write. A check that fails stops the script with nothing written.
#   - No key or token is ever put on a command line, printed or written to the summary. Headers and bodies go through
#     files (-H @file, --data-binary @file). Never add tracing to this script or to curl.
#   - Responses are never printed. Only the error messages of a failed App Store Connect call are (errors[].detail and
#     the details inside errors[].meta.associatedErrors). Contact data, the review account and the review notes are
#     read only for an empty check and never printed. This repository is public and so are the logs.
#   - No automatic retry. If the script stops halfway, run it again with the same input: what it left is reused.

set +x
set -euo pipefail
umask 077

readonly APP_ID='6817801067'
readonly ASC_API='https://api.appstoreconnect.apple.com/v1'
readonly TESTFLIGHT_WORKFLOW='.github/workflows/weaver-ios-testflight.yml'
# Step names of weaver-ios-testflight.yml. If they are renamed this script stops (safe side).
readonly STEP_GUARD='Summary (submission build)'
readonly STEP_UPLOAD='Upload to TestFlight'

# ES256 (ieee-p1363) token of App Store Connect. The key, key ID and issuer ID come from the environment.
readonly SIGN_JS='
const crypto = require("crypto");
const b64u = (b) => Buffer.from(b).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const head = {alg: "ES256", kid: process.env.APPSTORE_KEY_ID, typ: "JWT"};
const body = {iss: process.env.APPSTORE_ISSUER_ID, iat: now, exp: now + 600, aud: "appstoreconnect-v1"};
const input = b64u(JSON.stringify(head)) + "." + b64u(JSON.stringify(body));
const sig = crypto.sign("sha256", Buffer.from(input), {key: process.env.APPSTORE_PRIVATE_KEY, dsaEncoding: "ieee-p1363"});
process.stdout.write(input + "." + b64u(sig));
'

MODE=''
WORK=''
SHOW_VERSION=''
BUILD_NUMBER=''
HEAD_SHA=''
BUILD_ID=''
VERSION_ID=''
SUBMISSION_ID=''
ALREADY=''
SUBMITTED=0
SUB_STATE=''
VERSION_LINES=''
LOCALES_LINE=''
EN_EMPTY=true

die() {
    printf 'weaver_ios_submit: %s\n' "$*" >&2
    exit 1
}

usage() {
    echo 'usage: weaver_ios_submit.sh check|submit' >&2
    exit 2
}

# Error messages of a failed response (App Store Connect or GitHub), cut short. Never the whole response.
error_of() {
    jq -r '[(.errors[]? | .detail, ((.meta.associatedErrors // {}) | to_entries[]? | .value[]? | .detail)), .message] | map(select(type == "string")) | join(" / ")' "$1" 2>/dev/null | tr '\r\n' '  ' | cut -c1-500 || true
}

# request <label> <response file> <curl arguments...>
request() {
    local label=$1 out=$2 code='' rc=0
    shift 2
    : > "$out"
    code=$(curl -sS --globoff --proto '=https' --connect-timeout 20 --max-time 60 -o "$out" -w '%{http_code}' "$@") || rc=$?
    if [ "$rc" -ne 0 ] || [[ ! "$code" =~ ^2[0-9][0-9]$ ]]; then
        die "$label failed (HTTP ${code:-000}, curl exit $rc): $(error_of "$out")"
    fi
}

# asc <label> <response file> <method> <url> [body file]
asc() {
    local label=$1 out=$2 method=$3 url=$4 body=${5:-}
    if [ -n "$body" ]; then
        request "$label" "$out" -X "$method" -H "@$WORK/asc.hdr" -H 'Content-Type: application/json' --data-binary "@$body" "$url"
    else
        request "$label" "$out" -H "@$WORK/asc.hdr" "$url"
    fi
}

# Values taken from a response and used in a URL or a body must look like an ID.
valid_id() {
    [[ "$1" =~ ^[A-Za-z0-9._-]{1,100}$ ]]
}

# ---------------------------------------------------------------- input checks (before any call)
require_main() {
    [ "${GITHUB_REF:-}" = 'refs/heads/main' ] || die 'this runs from main only (GITHUB_REF is not refs/heads/main)'
}

check_settings() {
    [ -n "${APPSTORE_PRIVATE_KEY:-}" ] || die 'the secret APPSTORE_PRIVATE_KEY is empty'
    [[ "${APPSTORE_KEY_ID:-}" =~ ^[A-Za-z0-9]+$ ]] || die 'the secret APPSTORE_KEY_ID is empty or not a key ID'
    [[ "${APPSTORE_ISSUER_ID:-}" =~ ^[A-Za-z0-9-]+$ ]] || die 'the secret APPSTORE_ISSUER_ID is empty or not an issuer ID'
}

check_submit_input() {
    [[ "${BUILD_RUN_ID:-}" =~ ^[0-9]+$ ]] || die 'build_run_id must be the numeric run ID (the number at the end of the run URL)'
    [[ "${VERSION:-}" =~ ^[0-9]+(\.[0-9]+)*$ ]] || die 'version must be digits and dots only (example: 2.45.10)'
    SHOW_VERSION=$VERSION
    # jq counts characters regardless of the locale of the runner. Only spaces and line breaks count as empty.
    [ "$(jq -rn --arg t "${RELEASE_NOTES_JA:-}" '($t | gsub("[\\s　]"; "") | length) > 0 and ($t | length) <= 500')" = 'true' ] || die 'release_notes_ja is required (1 to 500 characters, not only spaces)'
    [ "$(jq -rn --arg t "${RELEASE_NOTES_EN:-}" '($t | length) <= 500')" = 'true' ] || die 'release_notes_en is too long (500 characters at most)'
    EN_EMPTY=$(jq -rn --arg t "${RELEASE_NOTES_EN:-}" '($t | gsub("[\\s　]"; "") | length) == 0')
    [[ "${GITHUB_REPOSITORY_ID:-}" =~ ^[0-9]+$ ]] || die 'GITHUB_REPOSITORY_ID is not set'
    [[ "${GITHUB_REPOSITORY:-}" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || die 'GITHUB_REPOSITORY is not set'
    [[ "${GITHUB_API_URL:-}" =~ ^https://[A-Za-z0-9./:_-]+$ ]] || die 'GITHUB_API_URL is not an https URL'
    [ -n "${GITHUB_TOKEN:-}" ] || die 'GITHUB_TOKEN is not set'
}

# ---------------------------------------------------------------- sign in (local signing, no call)
sign_in() {
    node -e "$SIGN_JS" > "$WORK/jwt" 2>/dev/null || die 'could not sign the App Store Connect token (check the key, the key ID and the issuer ID)'
    [ -s "$WORK/jwt" ] || die 'could not sign the App Store Connect token'
    { printf 'Authorization: Bearer '; cat "$WORK/jwt"; printf '\n'; } > "$WORK/asc.hdr"
    rm -f -- "$WORK/jwt"
}

# ---------------------------------------------------------------- reads
# A1: the TestFlight run. Sets BUILD_NUMBER and HEAD_SHA.
resolve_build_run() {
    local run="$GITHUB_API_URL/repos/$GITHUB_REPOSITORY/actions/runs/$BUILD_RUN_ID" verdict
    printf 'Authorization: Bearer %s\n' "$GITHUB_TOKEN" > "$WORK/github.hdr"
    request 'run lookup' "$WORK/run.json" -H "@$WORK/github.hdr" -H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: 2022-11-28' "$run"

    # Prints "ok" only when every condition holds, so an empty or unreadable response fails.
    verdict=$(jq -r --arg path "$TESTFLIGHT_WORKFLOW" --argjson repo "$GITHUB_REPOSITORY_ID" '
        def whole: type == "number" and . > 0 and . == floor;
        [
            if (.path | type) == "string" and (.path | split("@")[0]) == $path then empty else "path" end,
            if .head_branch == "main" then empty else "head_branch" end,
            if .event == "workflow_dispatch" then empty else "event" end,
            if .status == "completed" then empty else "status" end,
            if .conclusion == "success" then empty else "conclusion" end,
            if .repository.id == $repo and .head_repository.id == $repo then empty else "repository" end,
            if .run_number | whole then empty else "run_number" end,
            if (.head_sha | type) == "string" and (.head_sha | test("\\A[0-9a-f]{40}\\z")) then empty else "head_sha" end
        ] | if length == 0 then "ok" else join(", ") end' "$WORK/run.json") || die 'unexpected run information'
    [ "$verdict" = 'ok' ] || die "run $BUILD_RUN_ID is not a successful main run of the TestFlight workflow (mismatch: ${verdict:-no run information})"

    # The run built and uploaded a submission build: both steps succeeded (the artifacts are gone after 14 days).
    request 'job lookup' "$WORK/jobs.json" -H "@$WORK/github.hdr" -H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: 2022-11-28' "$run/jobs?per_page=100"
    verdict=$(jq -r --arg a "$STEP_GUARD" --arg b "$STEP_UPLOAD" '
        [.jobs[]?.steps[]? | select(.conclusion == "success") | .name] as $ok
        | ([$a, $b] - $ok) as $missing
        | if ($missing | length) == 0 then "ok" else "not successful: " + ($missing | join(", ")) end' "$WORK/jobs.json") || die 'unexpected job information'
    [ "$verdict" = 'ok' ] || die "run $BUILD_RUN_ID is not a submission build uploaded to TestFlight ($verdict)"

    BUILD_NUMBER=$(jq -r '.run_number | tostring' "$WORK/run.json")
    HEAD_SHA=$(jq -r '.head_sha' "$WORK/run.json")
}

# A2: the build with that number has the requested version and is ready. Sets BUILD_ID.
find_build() {
    local verdict
    asc 'builds' "$WORK/builds.json" GET "$ASC_API/builds?filter[app]=$APP_ID&filter[version]=$BUILD_NUMBER&include=preReleaseVersion&limit=10"
    verdict=$(jq -r --arg n "$BUILD_NUMBER" --arg v "$VERSION" '
        (.included // []) as $inc
        | if (.data | type) != "array" or (.data | length) != 1 then "expected exactly one build with this number, found \(.data | length? // 0)"
          else .data[0] as $b
            | ([$inc[] | select(.type == "preReleaseVersions" and .id == $b.relationships.preReleaseVersion.data.id) | .attributes.version] | first) as $pre
            | [
                if $b.attributes.version == $n then empty else "build number" end,
                if $pre == $v then empty else "version of the build is \($pre // "unknown"), not \($v)" end,
                if $b.attributes.processingState == "VALID" then empty else "processingState is \($b.attributes.processingState // "unknown") (wait until it is VALID)" end,
                if $b.attributes.expired != true then empty else "expired" end
              ] | if length == 0 then "ok" else join("; ") end
          end' "$WORK/builds.json" | tr -cd '0-9A-Za-z_:;,.()/ -') || die 'builds: unreadable response'
    [ "$verdict" = 'ok' ] || die "build $BUILD_NUMBER cannot be submitted: $verdict"
    BUILD_ID=$(jq -r '.data[0].id // empty' "$WORK/builds.json")
    valid_id "$BUILD_ID" || die 'builds: no usable build id in the response'
}

# A3: every App Store version of iOS, normalised into $WORK/versions.json:
# [{id, vs, state, buildId, build, locales}]
read_versions() {
    asc 'appStoreVersions' "$WORK/versions.raw" GET "$ASC_API/apps/$APP_ID/appStoreVersions?filter[platform]=IOS&include=build,appStoreVersionLocalizations&limit=200"
    jq '
        (.included // []) as $inc
        | [ .data[]? | {
              id: .id,
              vs: (.attributes.versionString // ""),
              state: (.attributes.appVersionState // "UNKNOWN"),
              buildId: (.relationships.build.data.id // null),
              locs: [.relationships.appStoreVersionLocalizations.data[]?.id]
          }
          | . + {
              build: ((.buildId as $b | [$inc[] | select(.type == "builds" and .id == $b) | .attributes.version] | first) // null),
              locales: ([.locs[] as $l | $inc[] | select(.type == "appStoreVersionLocalizations" and .id == $l) | .attributes.locale] | unique)
          } ]' "$WORK/versions.raw" > "$WORK/versions.json" || die 'appStoreVersions: unreadable response'
}

# ---------------------------------------------------------------- check mode
show_versions() {
    local lines
    read_versions
    lines=$(jq -r 'sort_by(.vs | split(".") | map(tonumber? // 0)) | .[] | "- \(.vs) (\(.build // "-")): \(.state)"' "$WORK/versions.json" | tr -cd '0-9A-Za-z_:,.() \n-') || die 'appStoreVersions: unreadable response'
    LOCALES_LINE=$(jq -r '. as $all | ((map(select(.state == "READY_FOR_DISTRIBUTION")) | if length > 0 then . else $all end) | [.[].locales[]] | unique) | if length == 0 then "-" else join(",") end' "$WORK/versions.json" | tr -cd '0-9A-Za-z,-') || die 'appStoreVersions: unreadable response'
    if [ -n "$lines" ]; then
        VERSION_LINES="$lines"$'\n'
        printf '%s\n' "$lines"
    else
        echo 'no App Store versions'
    fi
    printf 'locales: %s\n' "$LOCALES_LINE"
}

# ---------------------------------------------------------------- submit mode
# A3 verdict on the requested version: "proceed <version id or ->", "submitted <state>" or "blocked: <reason>".
version_verdict() {
    jq -r --arg v "$VERSION" --arg b "$BUILD_ID" '
        (map(select(.vs == $v)) | first) as $mine
        | (map(select(.vs != $v and .state != "READY_FOR_DISTRIBUTION" and .state != "REPLACED_WITH_NEW_VERSION"))) as $busy
        | if $mine == null or ($mine.state | IN("PREPARE_FOR_SUBMISSION", "READY_FOR_REVIEW", "DEVELOPER_REJECTED")) then
              if ($busy | length) > 0 then "blocked: version \($busy[0].vs) is not finished (\($busy[0].state)). Run again after it is finished"
              else "proceed " + ($mine.id // "-") end
          elif ($mine.state | IN("WAITING_FOR_REVIEW", "IN_REVIEW", "PENDING_APPLE_RELEASE", "PROCESSING_FOR_DISTRIBUTION", "READY_FOR_DISTRIBUTION")) then
              if $mine.buildId == $b then "submitted " + $mine.state
              else "blocked: version \($mine.vs) is \($mine.state) with another build" end
          else "blocked: version \($mine.vs) is \($mine.state)" end' "$WORK/versions.json" | tr -cd '0-9A-Za-z_:,.() -'
}

# A4: the listing languages that the release notes must cover. Only ja and en (en-*) are supported.
locale_verdict() {
    jq -r --arg v "$VERSION" --argjson enEmpty "$EN_EMPTY" '
        def en: . == "en" or startswith("en-");
        (map(select(.vs == $v)) | first) as $mine
        | ([.[] | select(.state == "READY_FOR_DISTRIBUTION") | .locales[]] + ($mine.locales // []) | unique) as $loc
        | ($loc | map(select(. != "ja" and (en | not)))) as $other
        | if ($loc | length) == 0 then "blocked: the listing languages could not be read"
          elif ($other | length) > 0 then "blocked: the listing has a language other than ja and en (\($other[0]))"
          elif ($loc | any(en)) and $enEmpty then "blocked: the listing has English, so release_notes_en is required"
          else "ok" end' "$WORK/versions.json" | tr -cd '0-9A-Za-z_:,.() -'
}

# A5: unsent submissions (drafts). "none", "draft <id> empty", "draft <id> has" (this version is in it) or "blocked: ...".
draft_verdict() {
    jq -r --arg mine "${VERSION_ID:-}" '
        (.included // []) as $inc
        | def itemver($i): ([$inc[] | select(.type == "reviewSubmissionItems" and .id == $i) | .relationships.appStoreVersion.data.id] | first);
        [ .data[]? | {
              id: .id,
              vfr: (.relationships.appStoreVersionForReview.data.id // null),
              vers: [.relationships.items.data[]?.id as $i | itemver($i)]
          } ] as $subs
        | if ($subs | length) == 0 then "none"
          elif ($subs | length) > 1 then "blocked: there is more than one unsent submission"
          else $subs[0] as $s
              | if ($s.vers | length) == 0 then "draft \($s.id) empty"
                elif $mine != "" and ($s.vers | length) == 1 and ($s.vers[0] == $mine or ($s.vers[0] == null and $s.vfr == $mine)) then "draft \($s.id) has"
                else "blocked: the unsent submission holds something other than this version" end
          end' "$1" | tr -cd '0-9A-Za-z_:,.() -'
}

# $1 = kind of the release notes that go to the locale. Prints the text for a locale code.
notes_for() {
    case "$1" in
        ja) printf '%s' "$RELEASE_NOTES_JA" ;;
        en | en-*) printf '%s' "${RELEASE_NOTES_EN:-}" ;;
        *) return 1 ;;
    esac
}

submit() {
    local verdict id loc draft_state

    check_submit_input
    check_settings
    sign_in
    resolve_build_run
    find_build
    read_versions

    verdict=$(version_verdict) || die 'appStoreVersions: unreadable response'
    case "$verdict" in
        'proceed '*) VERSION_ID=${verdict#proceed } ;;
        'submitted '*)
            ALREADY=${verdict#submitted }
            printf 'already submitted: %s\n' "$ALREADY"
            return 0
            ;;
        'blocked: '*) die "${verdict#blocked: }" ;;
        *) die 'appStoreVersions: no verdict' ;;
    esac
    [ "$VERSION_ID" = '-' ] && VERSION_ID=''
    if [ -n "$VERSION_ID" ]; then valid_id "$VERSION_ID" || die 'appStoreVersions: no usable version id in the response'; fi

    verdict=$(locale_verdict) || die 'appStoreVersions: unreadable response'
    [ "$verdict" = 'ok' ] || die "${verdict#blocked: }"

    asc 'reviewSubmissions' "$WORK/drafts.json" GET "$ASC_API/reviewSubmissions?filter[app]=$APP_ID&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW&include=items,appStoreVersionForReview&limit=10"
    draft_state=$(draft_verdict "$WORK/drafts.json") || die 'reviewSubmissions: unreadable response'
    case "$draft_state" in
        none) ;;
        'draft '*' empty' | 'draft '*' has')
            SUBMISSION_ID=${draft_state#draft }
            SUBMISSION_ID=${SUBMISSION_ID%% *}
            valid_id "$SUBMISSION_ID" || die 'reviewSubmissions: no usable submission id in the response'
            ;;
        'blocked: '*) die "${draft_state#blocked: }" ;;
        *) die 'reviewSubmissions: no verdict' ;;
    esac

    # ---- from here on, App Store Connect is written
    # B1: the version (only when it does not exist yet)
    if [ -z "$VERSION_ID" ]; then
        jq -n --arg v "$VERSION" --arg app "$APP_ID" '{data: {type: "appStoreVersions", attributes: {platform: "IOS", versionString: $v}, relationships: {app: {data: {type: "apps", id: $app}}}}}' > "$WORK/body.json"
        asc 'appStoreVersions.create' "$WORK/created.json" POST "$ASC_API/appStoreVersions" "$WORK/body.json"
        VERSION_ID=$(jq -r '.data.id // empty' "$WORK/created.json")
        valid_id "$VERSION_ID" || die 'appStoreVersions.create: no usable version id in the response'
    fi

    # B2: release after approval, and the build (this also swaps the build of a version that is not sent yet)
    jq -n --arg id "$VERSION_ID" --arg b "$BUILD_ID" '{data: {type: "appStoreVersions", id: $id, attributes: {releaseType: "AFTER_APPROVAL"}, relationships: {build: {data: {type: "builds", id: $b}}}}}' > "$WORK/body.json"
    asc 'appStoreVersions.update' "$WORK/updated.json" PATCH "$ASC_API/appStoreVersions/$VERSION_ID" "$WORK/body.json"

    # B3: release notes of every language
    asc 'appStoreVersionLocalizations' "$WORK/locs.json" GET "$ASC_API/appStoreVersions/$VERSION_ID/appStoreVersionLocalizations?limit=200"
    jq -r '.data[]? | "\(.id) \(.attributes.locale)"' "$WORK/locs.json" > "$WORK/locs.txt" || die 'appStoreVersionLocalizations: unreadable response'
    [ -s "$WORK/locs.txt" ] || die 'the version has no localizations'
    while IFS=' ' read -r id loc <&3; do
        valid_id "$id" && valid_id "$loc" || die 'appStoreVersionLocalizations: unusable id or language in the response'
        notes_for "$loc" > "$WORK/notes.txt" || die "the version has a language other than ja and en ($loc)"
        jq -n --arg id "$id" --rawfile t "$WORK/notes.txt" '{data: {type: "appStoreVersionLocalizations", id: $id, attributes: {whatsNew: $t}}}' > "$WORK/body.json"
        asc "appStoreVersionLocalizations.update ($loc)" "$WORK/loc-updated.json" PATCH "$ASC_API/appStoreVersionLocalizations/$id" "$WORK/body.json"
    done 3< "$WORK/locs.txt"

    # B4: a review account must be set (the app needs a login, so an empty one is always rejected). The value is not printed.
    asc 'appStoreReviewDetail' "$WORK/review.json" GET "$ASC_API/appStoreVersions/$VERSION_ID/appStoreReviewDetail"
    [ "$(jq -r '((.data.attributes.demoAccountName // "") | type == "string" and (gsub("[\\s\u3000]"; "") | length) > 0)' "$WORK/review.json")" = 'true' ] || die 'the review account of the version is empty (set it in App Store Connect, then run again)'

    # B5: the unsent submission (draft) with this version in it
    if [ -z "$SUBMISSION_ID" ]; then
        jq -n --arg app "$APP_ID" '{data: {type: "reviewSubmissions", attributes: {platform: "IOS"}, relationships: {app: {data: {type: "apps", id: $app}}}}}' > "$WORK/body.json"
        asc 'reviewSubmissions.create' "$WORK/submission.json" POST "$ASC_API/reviewSubmissions" "$WORK/body.json"
        SUBMISSION_ID=$(jq -r '.data.id // empty' "$WORK/submission.json")
        valid_id "$SUBMISSION_ID" || die 'reviewSubmissions.create: no usable submission id in the response'
        draft_state='draft - empty'
    fi
    case "$draft_state" in
        *' has') ;;
        *)
            jq -n --arg s "$SUBMISSION_ID" --arg v "$VERSION_ID" '{data: {type: "reviewSubmissionItems", relationships: {reviewSubmission: {data: {type: "reviewSubmissions", id: $s}}, appStoreVersion: {data: {type: "appStoreVersions", id: $v}}}}}' > "$WORK/body.json"
            asc 'reviewSubmissionItems.create' "$WORK/item.json" POST "$ASC_API/reviewSubmissionItems" "$WORK/body.json"
            ;;
    esac

    # B6: the only call that sends it to review
    jq -n --arg s "$SUBMISSION_ID" '{data: {type: "reviewSubmissions", id: $s, attributes: {submitted: true}}}' > "$WORK/body.json"
    asc 'reviewSubmissions.submit' "$WORK/sent.json" PATCH "$ASC_API/reviewSubmissions/$SUBMISSION_ID" "$WORK/body.json"
    SUBMITTED=1
    SUB_STATE=$(jq -r '.data.attributes.state // "unknown"' "$WORK/sent.json" 2>/dev/null | tr -cd 'A-Za-z_') || true
    printf 'submitted for review (state: %s)\n' "${SUB_STATE:-unknown}"
}

# ---------------------------------------------------------------- cleanup
write_summary() {
    local result='failed'
    [ "$1" -eq 0 ] && result='success'
    {
        echo "## App Store ($MODE): $result"
        echo
        if [ "$MODE" = 'submit' ]; then
            echo "- version: ${SHOW_VERSION:-unknown}"
            echo "- build: ${BUILD_NUMBER:-unknown}"
            echo "- head_sha: ${HEAD_SHA:-unknown}"
            if [ -n "$ALREADY" ]; then
                echo "- already submitted: $ALREADY"
            elif [ "$SUBMITTED" = 1 ]; then
                echo '- App Store: submitted for review'
                echo "- state: ${SUB_STATE:-unknown}"
            else
                echo '- App Store: no submission confirmed'
            fi
        else
            printf '%s' "$VERSION_LINES"
            if [ -n "$LOCALES_LINE" ]; then echo "- locales: $LOCALES_LINE"; fi
            echo '- App Store: nothing changed (check only)'
        fi
    } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
}

cleanup() {
    local rc=$?
    set +e
    write_summary "$rc"
    if [ -n "$WORK" ]; then rm -rf -- "$WORK"; fi
    exit "$rc"
}

# ---------------------------------------------------------------- main
[ "$#" -eq 1 ] || usage
case "$1" in
    check | submit) MODE=$1 ;;
    *) usage ;;
esac
[ -n "${RUNNER_TEMP:-}" ] || die 'RUNNER_TEMP is not set'
trap cleanup EXIT
WORK=$(mktemp -d "$RUNNER_TEMP/weaver-ios-submit.XXXXXX")

require_main
case "$MODE" in
    check)
        check_settings
        sign_in
        show_versions
        ;;
    submit)
        submit
        ;;
esac
