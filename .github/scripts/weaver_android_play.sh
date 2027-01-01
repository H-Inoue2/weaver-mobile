#!/usr/bin/env bash
# Weaver Android: put the submission AAB on the Google Play internal testing track (K-281),
# and promote a version that is on it to production and send it to review (K-292).
#
# Usage: weaver_android_play.sh resolve | check | upload | promote
#   resolve  verify that AAB_RUN_ID is a successful main run of weaver-android-aab.yml,
#            then write artifact= and head_sha= to GITHUB_OUTPUT
#   check    sign in and list the releases of the production and internal tracks (read only, no edit is opened).
#            Must run from main
#   upload   sign in, upload the one .aab in $RUNNER_TEMP/in, release it on the internal testing track, commit
#   promote  sign in, check that PRODUCTION_VERSION_CODE is the version on internal testing, release that one
#            versionCode on production with the release notes, commit (Play sends it to review). Must run from main.
#            No AAB is uploaded. Stops without any change when production has a release that is not
#            published or rejected, and returns success when the version is already in review or published
# Exit code: 0 = success / 1 = failure / 2 = usage error
#
# Rules:
#   - No token is ever put on a command line, printed or written to the summary. Headers and bodies that
#     carry a token go through files (-H @file, --data-binary @file). Never add tracing to this script or to curl.
#   - On failure only the HTTP status and the error message of the response are printed, not the response.
#   - The tracks and the commit behaviour are constants. No input or environment variable changes them.
#   - No automatic retry. Any failure before the commit discards the edit, so Play stays unchanged.

set +x
set -euo pipefail
umask 077

readonly TRACK='internal' # internal testing
readonly PROD_TRACK='production'
readonly STATE_PREFIX='RELEASE_LIFECYCLE_STATE_'
readonly AAB_WORKFLOW='.github/workflows/weaver-android-aab.yml'
readonly PLAY_APP='androidpublisher/v3/applications/com.metarchitect.Weaver'
readonly PLAY_API="https://androidpublisher.googleapis.com/$PLAY_APP"
readonly PLAY_UPLOAD_API="https://androidpublisher.googleapis.com/upload/$PLAY_APP"

MODE=''
WORK=''
EDIT_ID=''
COMMITTED=0
AAB=''
VERSION=''
VERSION_CODE=''
AAB_SHA256=''
WARNING=''
ALREADY=''
RELEASE_LINES=''

die() {
    printf 'weaver_android_play: %s\n' "$*" >&2
    exit 1
}

usage() {
    echo 'usage: weaver_android_play.sh resolve|check|upload|promote' >&2
    exit 2
}

# Error message of a failed response (Google API, STS or GitHub). Never the whole response.
error_of() {
    jq -r '(if (.error | type) == "object" then .error.message else .error_description end) // .message // empty | tostring' "$1" 2>/dev/null | tr '\r\n' '  ' | cut -c1-500 || true
}

# request <label> <response file> <curl arguments...>
request() {
    local label=$1 out=$2 code='' rc=0
    shift 2
    : > "$out"
    code=$(curl -sS --proto '=https' --connect-timeout 20 --max-time 60 -o "$out" -w '%{http_code}' "$@") || rc=$?
    if [ "$rc" -ne 0 ] || [[ ! "$code" =~ ^2[0-9][0-9]$ ]]; then
        die "$label failed (HTTP ${code:-000}, curl exit $rc): $(error_of "$out")"
    fi
}

# auth_header <response file> <jq path of the token> <header file> <label>
auth_header() {
    jq -r "$2 | select(type == \"string\" and length > 0) | \"Authorization: Bearer \" + ." "$1" > "$3" 2>/dev/null || die "$4: unreadable response"
    [ -s "$3" ] || die "$4: no token in the response"
}

# ---------------------------------------------------------------- resolve
resolve() {
    [[ "${AAB_RUN_ID:-}" =~ ^[0-9]+$ ]] || die 'aab_run_id must be the numeric run ID (the number at the end of the run URL)'
    [[ "${GITHUB_REPOSITORY_ID:-}" =~ ^[0-9]+$ ]] || die 'GITHUB_REPOSITORY_ID is not set'
    [ -n "${GITHUB_TOKEN:-}" ] || die 'GITHUB_TOKEN is not set'

    printf 'Authorization: Bearer %s\n' "$GITHUB_TOKEN" > "$WORK/github.hdr"
    request 'run lookup' "$WORK/run.json" -H "@$WORK/github.hdr" -H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: 2022-11-28' "$GITHUB_API_URL/repos/$GITHUB_REPOSITORY/actions/runs/$AAB_RUN_ID"

    # Prints "ok" only when every condition holds, so an empty or unreadable response fails.
    local verdict
    verdict=$(jq -r --arg path "$AAB_WORKFLOW" --argjson repo "$GITHUB_REPOSITORY_ID" '
        def whole: type == "number" and . > 0 and . == floor;
        [
            if (.path | type) == "string" and (.path | split("@")[0]) == $path then empty else "path" end,
            if .head_branch == "main" then empty else "head_branch" end,
            if .event == "workflow_dispatch" then empty else "event" end,
            if .status == "completed" then empty else "status" end,
            if .conclusion == "success" then empty else "conclusion" end,
            if .repository.id == $repo and .head_repository.id == $repo then empty else "repository" end,
            if (.run_number | whole) and (.run_attempt | whole) then empty else "run_number/run_attempt" end,
            if (.head_sha | type) == "string" and (.head_sha | test("\\A[0-9a-f]{40}\\z")) then empty else "head_sha" end
        ] | if length == 0 then "ok" else join(", ") end' "$WORK/run.json") || die 'unexpected run information'
    [ "$verdict" = 'ok' ] || die "run $AAB_RUN_ID cannot be uploaded (mismatch: ${verdict:-no run information})"

    # The submission artifact of the latest attempt only.
    jq -r '"artifact=weaver-android-aab-\(.run_number)-a\(.run_attempt)-submission", "head_sha=\(.head_sha)"' "$WORK/run.json" >> "$GITHUB_OUTPUT"
}

# ---------------------------------------------------------------- input checks (before any call to Google)
check_settings() {
    [ -n "${PLAY_WIF_PROVIDER:-}" ] || die 'the repository variable PLAY_WIF_PROVIDER is empty'
    [ -n "${PLAY_SERVICE_ACCOUNT:-}" ] || die 'the repository variable PLAY_SERVICE_ACCOUNT is empty'
    [ -n "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] && [ -n "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ] || die 'no ID token available (the job needs id-token: write)'
}

check_upload_input() {
    local files name
    shopt -s nullglob
    files=("$RUNNER_TEMP"/in/*.aab)
    shopt -u nullglob
    [ "${#files[@]}" -eq 1 ] || die "expected exactly one .aab in the artifact, found ${#files[@]}"
    AAB=${files[0]}
    name=${AAB##*/}
    [[ "$name" =~ ^weaver-android-([0-9]+(\.[0-9]+)*)-([0-9]+)-submission\.aab$ ]] || die "not a submission AAB: $name"
    VERSION=${BASH_REMATCH[1]}
    VERSION_CODE=${BASH_REMATCH[3]}

    # jq counts characters regardless of the locale of the runner.
    [ "$(jq -rn --arg t "${RELEASE_NOTES_JA:-}" '($t | length) > 0 and ($t | length) <= 500')" = 'true' ] || die 'release_notes_ja is required (1 to 500 characters)'
    [ "$(jq -rn --arg t "${RELEASE_NOTES_EN:-}" '($t | length) <= 500')" = 'true' ] || die 'release_notes_en is too long (500 characters at most)'

    AAB_SHA256=$(sha256sum < "$AAB" | cut -d ' ' -f 1)
}

# ---------------------------------------------------------------- Google
# GitHub ID token -> STS (Workload Identity Federation) -> short-lived token of the service account.
sign_in() {
    local audience
    audience=$(jq -rn --arg v "https://iam.googleapis.com/$PLAY_WIF_PROVIDER" '$v | @uri')
    printf 'Authorization: bearer %s\n' "$ACTIONS_ID_TOKEN_REQUEST_TOKEN" > "$WORK/request.hdr"
    request 'ID token request' "$WORK/idtoken.json" -H "@$WORK/request.hdr" "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=$audience"

    jq --arg audience "//iam.googleapis.com/$PLAY_WIF_PROVIDER" 'select((.value | type) == "string" and (.value | length) > 0) | {
        grantType: "urn:ietf:params:oauth:grant-type:token-exchange",
        audience: $audience,
        scope: "https://www.googleapis.com/auth/cloud-platform",
        requestedTokenType: "urn:ietf:params:oauth:token-type:access_token",
        subjectTokenType: "urn:ietf:params:oauth:token-type:jwt",
        subjectToken: .value
    }' "$WORK/idtoken.json" > "$WORK/sts.body" 2>/dev/null || die 'ID token request: unreadable response'
    [ -s "$WORK/sts.body" ] || die 'ID token request: no token in the response'

    request 'token exchange (STS)' "$WORK/sts.json" -H 'Content-Type: application/json' --data-binary "@$WORK/sts.body" 'https://sts.googleapis.com/v1/token'
    auth_header "$WORK/sts.json" '.access_token' "$WORK/sts.hdr" 'token exchange (STS)'

    request 'service account token' "$WORK/sa.json" -H "@$WORK/sts.hdr" -H 'Content-Type: application/json' \
        --data-binary '{"scope":["https://www.googleapis.com/auth/androidpublisher"],"lifetime":"600s"}' \
        "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/$PLAY_SERVICE_ACCOUNT:generateAccessToken"
    auth_header "$WORK/sa.json" '.accessToken' "$WORK/play.hdr" 'service account token'
}

open_edit() {
    local id names others
    request 'edits.insert' "$WORK/insert.json" -H "@$WORK/play.hdr" -H 'Content-Type: application/json' --data-binary '{}' "$PLAY_API/edits"
    id=$(jq -r '.id | select(type == "string")' "$WORK/insert.json")
    [[ "$id" =~ ^[A-Za-z0-9_-]+$ ]] || die 'edits.insert: no usable edit id in the response'
    EDIT_ID=$id

    request 'edits.tracks.list' "$WORK/tracks.json" -H "@$WORK/play.hdr" "$PLAY_API/edits/$EDIT_ID/tracks"
    names=$(jq -r '[.tracks[]?.track] | join(", ")' "$WORK/tracks.json")
    printf 'tracks: %s\n' "$names"
    [ "$(jq -r --arg t "$TRACK" 'any(.tracks[]?; .track == $t)' "$WORK/tracks.json")" = 'true' ] || die "the internal testing track ($TRACK) is not in the list: $names"

    # The permission reaches every testing track, so a release on another one is worth a warning (not a stop).
    others=$(jq -r --arg t "$TRACK" '[.tracks[]? | select(.track != $t and (.track | test("(\\A|:)production\\z") | not) and ((.releases // []) | length) > 0) | .track] | join(", ")' "$WORK/tracks.json")
    if [ -n "$others" ]; then
        WARNING="WARNING: releases exist on testing tracks other than internal testing: $others"
        printf '%s\n' "$WARNING"
    fi
}

upload_and_release() {
    local play_code play_sha256
    # Streamed from disk. A later --max-time replaces the default of request().
    request 'edits.bundles.upload' "$WORK/upload.json" --max-time 600 -X POST -H "@$WORK/play.hdr" -H 'Content-Type: application/octet-stream' -T "$AAB" "$PLAY_UPLOAD_API/edits/$EDIT_ID/bundles?uploadType=media"
    play_code=$(jq -r '.versionCode | tostring' "$WORK/upload.json")
    play_sha256=$(jq -r '.sha256 | tostring' "$WORK/upload.json")
    [ "$play_code" = "$VERSION_CODE" ] || die "versionCode mismatch: the file name says $VERSION_CODE, Play says $play_code"
    [ "$play_sha256" = "$AAB_SHA256" ] || die "sha256 mismatch: local $AAB_SHA256, Play $play_sha256"

    jq -n --arg track "$TRACK" --arg code "$VERSION_CODE" --arg ja "$RELEASE_NOTES_JA" --arg en "${RELEASE_NOTES_EN:-}" '{
        track: $track,
        releases: [{
            versionCodes: [$code],
            status: "completed",
            releaseNotes: ([{language: "ja-JP", text: $ja}] + (if $en == "" then [] else [{language: "en-US", text: $en}] end))
        }]
    }' > "$WORK/release.json"
    request 'edits.tracks.update' "$WORK/update.json" -X PUT -H "@$WORK/play.hdr" -H 'Content-Type: application/json' --data-binary "@$WORK/release.json" "$PLAY_API/edits/$EDIT_ID/tracks/$TRACK"

    # Without the parameter Play would cancel a review in progress and resubmit. It must stop instead.
    # The commit can take longer than the default of request(). Timing out here would report a failure and
    # try to discard an edit that Play may already have committed.
    request 'edits.commit' "$WORK/commit.json" --max-time 600 -X POST -H "@$WORK/play.hdr" -H 'Content-Type: application/json' --data-binary '' "$PLAY_API/edits/$EDIT_ID:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW"
    COMMITTED=1
}

# ---------------------------------------------------------------- check (read only) and promote (K-292)
# Runs before any call to Google. upload is not checked here: Google's own condition already refuses it outside main.
require_main() {
    [ "${GITHUB_REF:-}" = 'refs/heads/main' ] || die 'this mode runs from main only (GITHUB_REF is not refs/heads/main)'
}

# The releases of a track and their review state. No edit is opened, so this can run while a version is in review.
read_releases() {
    request "tracks.$1.releases" "$2" -H "@$WORK/play.hdr" "$PLAY_API/tracks/$1/releases"
}

# One line per release: "- <track>: <versionCodes> <state>". Only digits and state names reach the output.
release_lines() {
    jq -r --arg t "$1" '.releases[]? | "- \($t): \([.activeArtifacts[]?.versionCode | select(type == "number" or type == "string") | tostring] | join(",")) \(.releaseLifecycleState // "unknown")"' "$2" | tr -cd '0-9A-Za-z_:,\n -'
}

show_releases() {
    local t lines
    for t in "$PROD_TRACK" "$TRACK"; do
        read_releases "$t" "$WORK/rel-$t.json"
        lines=$(release_lines "$t" "$WORK/rel-$t.json") || die "tracks.$t.releases: unreadable response"
        if [ -n "$lines" ]; then
            printf '%s\n' "$lines"
            RELEASE_LINES+="$lines"$'\n'
        else
            printf -- '- %s: no releases\n' "$t"
        fi
    done
}

check_promote_input() {
    [[ "${PRODUCTION_VERSION_CODE:-}" =~ ^[1-9][0-9]{0,9}$ ]] || die 'production_version_code must be the versionCode (digits only)'
    VERSION_CODE=$PRODUCTION_VERSION_CODE
    [ -z "${AAB_RUN_ID:-}" ] || die 'aab_run_id and production_version_code cannot be used together'
    # jq counts characters regardless of the locale of the runner. Only spaces and line breaks count as empty.
    [ "$(jq -rn --arg t "${RELEASE_NOTES_JA:-}" '($t | gsub("[\\s\u3000]"; "") | length) > 0 and ($t | length) <= 500')" = 'true' ] || die 'release_notes_ja is required (1 to 500 characters, not only spaces)'
    [ "$(jq -rn --arg t "${RELEASE_NOTES_EN:-}" '($t | length) <= 500')" = 'true' ] || die 'release_notes_en is too long (500 characters at most)'
}

# "proceed", "submitted <state>" or "blocked <reason>", from the releases of the production track.
production_verdict() {
    jq -r --arg code "$PRODUCTION_VERSION_CODE" --arg p "$STATE_PREFIX" '
        [.releases[]? | {codes: [.activeArtifacts[]?.versionCode | tostring], state: (.releaseLifecycleState // "unknown")}] as $all
        | ($all | map(select(any(.codes[]; . == $code)))) as $mine
        | ($mine | map(select(.state == $p + "IN_REVIEW" or .state == $p + "PUBLISHED"))) as $done
        | ($all | map(select(.state != $p + "PUBLISHED" and .state != $p + "NOT_APPROVED"))) as $busy
        | if ($done | length) > 0 then "submitted " + $done[0].state
          elif ($mine | length) > 0 then "blocked: this versionCode is already on production (" + $mine[0].state + ")"
          elif ($busy | length) > 0 then "blocked: another release is on production (" + $busy[0].state + "). Run again after it is finished"
          else "proceed" end' "$1" | tr -cd '0-9A-Za-z_:,.() \n'
}

promote() {
    local verdict
    check_promote_input
    check_settings
    sign_in

    read_releases "$PROD_TRACK" "$WORK/rel-$PROD_TRACK.json"
    verdict=$(production_verdict "$WORK/rel-$PROD_TRACK.json") || die 'production releases: unreadable response'
    case "$verdict" in
        proceed) ;;
        'submitted '*)
            ALREADY=${verdict#submitted }
            printf 'already submitted: %s\n' "$ALREADY"
            return 0
            ;;
        'blocked: '*) die "${verdict#blocked: }" ;;
        *) die 'production releases: no verdict' ;;
    esac

    open_edit
    [ "$(jq -r --arg t "$TRACK" --arg c "$PRODUCTION_VERSION_CODE" 'any(.tracks[]?; .track == $t and any(.releases[]?; .status == "completed" and any(.versionCodes[]?; tostring == $c)))' "$WORK/tracks.json")" = 'true' ] \
        || die "versionCode $PRODUCTION_VERSION_CODE is not the completed release of internal testing, nothing was changed"

    jq -n --arg track "$PROD_TRACK" --arg code "$PRODUCTION_VERSION_CODE" --arg ja "$RELEASE_NOTES_JA" --arg en "${RELEASE_NOTES_EN:-}" '{
        track: $track,
        releases: [{
            versionCodes: [$code],
            status: "completed",
            releaseNotes: ([{language: "ja-JP", text: $ja}] + (if ($en | gsub("[\\s\u3000]"; "") | length) == 0 then [] else [{language: "en-US", text: $en}] end))
        }]
    }' > "$WORK/release.json"
    request 'edits.tracks.update' "$WORK/update.json" -X PUT -H "@$WORK/play.hdr" -H 'Content-Type: application/json' --data-binary "@$WORK/release.json" "$PLAY_API/edits/$EDIT_ID/tracks/$PROD_TRACK"

    # Same as upload: stop instead of cancelling a review in progress. The error leaves the edit to cleanup().
    request 'edits.commit' "$WORK/commit.json" --max-time 600 -X POST -H "@$WORK/play.hdr" -H 'Content-Type: application/json' --data-binary '' "$PLAY_API/edits/$EDIT_ID:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW"
    COMMITTED=1
}

# ---------------------------------------------------------------- cleanup
write_summary() {
    local result='failed'
    [ "$1" -eq 0 ] && result='success'
    {
        echo "## Google Play ($MODE): $result"
        echo
        if [ "$MODE" = 'upload' ]; then
            echo "- version: ${VERSION:-unknown}"
            echo "- versionCode: ${VERSION_CODE:-unknown}"
            echo "- head_sha: ${HEAD_SHA:-unknown}"
            echo "- AAB run: ${AAB_RUN_ID:-unknown}"
            echo "- sha256: ${AAB_SHA256:-unknown}"
            echo "- track: $TRACK (internal testing)"
            if [ "$COMMITTED" = 1 ]; then echo '- Play: committed'; else echo '- Play: no commit confirmed'; fi
        elif [ "$MODE" = 'promote' ]; then
            echo "- versionCode: ${VERSION_CODE:-unknown}"
            echo "- track: $PROD_TRACK"
            if [ -n "$ALREADY" ]; then
                echo "- already submitted: $ALREADY"
            elif [ "$COMMITTED" = 1 ]; then
                echo '- Play: committed'
            else
                echo '- Play: no commit confirmed'
            fi
        else
            printf '%s' "$RELEASE_LINES"
            echo '- Play: nothing changed (check only)'
        fi
        if [ -n "$WARNING" ]; then echo "- $WARNING"; fi
    } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
}

cleanup() {
    local rc=$? code
    set +e
    if [ -n "$EDIT_ID" ] && [ "$COMMITTED" != 1 ]; then
        code=$(curl -sS --proto '=https' --connect-timeout 20 --max-time 60 -o /dev/null -w '%{http_code}' -X DELETE -H "@$WORK/play.hdr" "$PLAY_API/edits/$EDIT_ID")
        [[ "$code" =~ ^2[0-9][0-9]$ ]] || echo "weaver_android_play: the edit could not be discarded (HTTP ${code:-000}); it expires by itself" >&2
    fi
    if [ "$MODE" != 'resolve' ]; then write_summary "$rc"; fi
    if [ -n "$WORK" ]; then rm -rf -- "$WORK"; fi
    exit "$rc"
}

# ---------------------------------------------------------------- main
[ "$#" -eq 1 ] || usage
case "$1" in
    resolve | check | upload | promote) MODE=$1 ;;
    *) usage ;;
esac
[ -n "${RUNNER_TEMP:-}" ] || die 'RUNNER_TEMP is not set'
trap cleanup EXIT
WORK=$(mktemp -d "$RUNNER_TEMP/weaver-play.XXXXXX")

case "$MODE" in
    resolve)
        resolve
        ;;
    check)
        require_main
        check_settings
        sign_in
        show_releases
        ;;
    upload)
        check_settings
        check_upload_input
        sign_in
        open_edit
        upload_and_release
        ;;
    promote)
        require_main
        promote
        ;;
esac
