// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-281 単体テスト（工程8①）: Google Play の内部テストへの投入（weaver_android_play.sh・weaver-android-play.yml）。
// 出典は設計 v0.2 の §4.2・§4.3・§7。curl は偽物（android_play_fake_curl.cjs）で、通信はしない。秘密は使わない（カナリア文字列だけ）。
//
// スクリプトとの約束（実装はこの名前で受け取る）:
//   引数        resolve | check | upload
//   共通        PLAY_WIF_PROVIDER・PLAY_SERVICE_ACCOUNT・ACTIONS_ID_TOKEN_REQUEST_URL・ACTIONS_ID_TOKEN_REQUEST_TOKEN・RUNNER_TEMP・GITHUB_STEP_SUMMARY
//   resolve     AAB_RUN_ID・GITHUB_TOKEN・GITHUB_REPOSITORY・GITHUB_REPOSITORY_ID・GITHUB_API_URL・GITHUB_OUTPUT（artifact=… と head_sha=… を書く）
//   upload      RELEASE_NOTES_JA・RELEASE_NOTES_EN・.aab は $RUNNER_TEMP/in の直下

export {};

const fs = require('fs');
const path = require('path');

const s = require('./android_test_support.cjs');
const w = require('./android_workflow_rules.cjs');

jest.setTimeout(300000);
afterAll(() => s.cleanup());

const SCRIPT = '.github/scripts/weaver_android_play.sh';
const PLAY_WORKFLOW = '.github/workflows/weaver-android-play.yml';
const FAKE_CURL = path.join(__dirname, 'android_play_fake_curl.cjs');

const PKG = 'com.metarchitect.Weaver';
const TRACK = 'internal'; // 内部テストのトラック名（§4.3 の5。Q-01: 実物の一覧は production, beta, alpha, internal）
const PROVIDER = 'projects/000000000000/locations/global/workloadIdentityPools/test-pool/providers/test-provider';
const SA = 'publisher@test-project.iam.gserviceaccount.com';
const ID_TOKEN_URL = 'https://token.actions.test/id?api-version=2.0';
const HEAD_SHA = '0123456789abcdef0123456789abcdef01234567';
const REPO_ID = 4242;
const EDIT_ID = 'EDIT-9f8e';
const AAB_NAME = 'weaver-android-2.45.0-1007-submission.aab';

// 5種のトークン（§4.3「トークンの扱い」）
const TOKENS = {
    github: 'CANARYGHSgithubtoken0001',
    request: 'CANARYREQUESTtoken0002',
    id: 'CANARYIDtoken0003.header.signature',
    sts: 'CANARYSTSaccess0004',
    sa: 'CANARYSAaccess0005',
};

const RUN = {
    id: 5551234,
    run_number: 7,
    run_attempt: 2,
    path: '.github/workflows/weaver-android-aab.yml',
    head_branch: 'main',
    head_sha: HEAD_SHA,
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    repository: {id: REPO_ID},
    head_repository: {id: REPO_ID},
};

function responses() {
    const ok = (body: any) => ({status: 200, body});
    return {
        run: ok(RUN),
        idtoken: ok({value: TOKENS.id}),
        sts: ok({access_token: TOKENS.sts, issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'Bearer', expires_in: 3600}),
        sa: ok({accessToken: TOKENS.sa, expireTime: '2030-01-01T00:00:00Z'}),
        insert: ok({id: EDIT_ID, expiryTimeSeconds: '1900000000'}),
        'tracks.list': ok({kind: 'androidpublisher#tracksListResponse', tracks: [{track: 'production', releases: [{versionCodes: ['1005'], status: 'completed'}]}, {track: 'beta'}, {track: 'alpha'}, {track: TRACK}]}),
        upload: ok({versionCode: 1007, sha1: 'x', sha256: '__UPLOADED_SHA256__'}),
        'tracks.update': ok({track: TRACK}),
        commit: ok({id: EDIT_ID}),
        delete: {status: 204, body: null},
    } as Record<string, {status: number; body: any}>;
}

function which(name: string): string {
    const r = require('child_process').spawnSync(s.BASH, ['-c', `command -v ${name}`], {encoding: 'utf8'});
    const p = (r.stdout || '').trim();
    if (!p) {
        throw new Error(`テストの実行環境に ${name} が無い`);
    }
    return p;
}

type World = ReturnType<typeof world>;
function world(o: {res?: Record<string, {status: number; body: any}>; env?: Record<string, string>; aabs?: string[]} = {}) {
    const dir = s.tmp('k281-fake-');
    const runner = s.tmp('k281-runner-');
    const quote = (p: string) => `'${s.posix(p)}'`;
    s.write(dir, 'curl', `#!/usr/bin/env bash\nexec ${quote(process.execPath)} ${quote(FAKE_CURL)} "$@"\n`);

    // jq は本物を呼ぶ。引数だけ記録する（§4.3: トークンを --arg で渡さない）
    s.write(dir, 'jq', `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >> "$FAKE_CURL_DIR/jq.args"\nexec ${quote(which('jq'))} "$@"\n`);
    s.write(dir, 'scenario.json', JSON.stringify({idTokenUrl: ID_TOKEN_URL, packageName: PKG, responses: {...responses(), ...(o.res || {})}}));
    s.write(dir, 'calls.jsonl', '');
    s.write(dir, 'jq.args', '');
    for (const f of ['summary', 'output', 'envfile']) {
        s.write(runner, f, '');
    }
    fs.mkdirSync(path.join(runner, 'in'));
    for (const name of o.aabs || [AAB_NAME]) {
        s.write(runner, `in/${name}`, Buffer.from(`PK dummy aab ${name} \x00\x01\x02\n\n`));
    }
    const env: Record<string, string> = {
        LANG: 'C.UTF-8', // ubuntu のランナーと同じ（文字数の数え方がロケールに依る実装でも、同じ条件になる）
        FAKE_CURL_DIR: s.posix(dir),
        RUNNER_TEMP: s.posix(runner),
        GITHUB_STEP_SUMMARY: s.posix(path.join(runner, 'summary')),
        GITHUB_OUTPUT: s.posix(path.join(runner, 'output')),
        GITHUB_ENV: s.posix(path.join(runner, 'envfile')),
        GITHUB_API_URL: 'https://api.github.com',
        GITHUB_REPOSITORY: 'H-Inoue2/weaver-mobile',
        GITHUB_REPOSITORY_ID: String(REPO_ID),
        GITHUB_TOKEN: TOKENS.github,
        AAB_RUN_ID: String(RUN.id),
        ACTIONS_ID_TOKEN_REQUEST_URL: ID_TOKEN_URL,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: TOKENS.request,
        PLAY_WIF_PROVIDER: PROVIDER,
        PLAY_SERVICE_ACCOUNT: SA,
        RELEASE_NOTES_JA: '不具合を直しました。',
        RELEASE_NOTES_EN: '',
        ...(o.env || {}),
    };
    const text = (root: string, f: string): string => fs.readFileSync(path.join(root, f), 'utf8');
    const calls = (): any[] => text(dir, 'calls.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    return {
        dir,
        runner,
        calls,
        routes: (): string[] => calls().map((c) => c.route),
        call: (route: string) => calls().find((c) => c.route === route),
        summary: () => text(runner, 'summary'),
        output: () => text(runner, 'output'),
        jqArgs: () => text(dir, 'jq.args'),
        run: (cmd: string) => s.run(SCRIPT, [cmd], {stubDir: dir, env}),
    };
}

const EDIT_STEPS = ['idtoken', 'sts', 'sa', 'insert', 'tracks.list'];
const mustPass = (r: any) => expect([r.rc, s.all(r)]).toEqual([0, expect.any(String)]);
const mustFail = (r: any) => {
    expect(s.exists(SCRIPT)).toBe(true); // スクリプトが無いことによる失敗を、合格に数えない
    expect(typeof r.rc).toBe('number');
    expect(r.rc).not.toBe(0);
};

describe('投入（upload）', () => {
    const flows: Array<[string, Record<string, string>, Array<{language: string; text: string}>]> = [
        ['ja 500文字＋en 500文字', {RELEASE_NOTES_JA: 'あ'.repeat(500), RELEASE_NOTES_EN: 'e'.repeat(500)}, [{language: 'ja-JP', text: 'あ'.repeat(500)}, {language: 'en-US', text: 'e'.repeat(500)}]],
        ['ja だけ（引用符と改行を含む）', {RELEASE_NOTES_JA: '1行目 "引用"\n2行目 \\ $X', RELEASE_NOTES_EN: ''}, [{language: 'ja-JP', text: '1行目 "引用"\n2行目 \\ $X'}]],
    ];

    // 環境変数でトラックや commit の指定を差し替えられないこと（§4.3 の7・8）
    const override = {TRACK: 'beta', PLAY_TRACK: 'beta', INPUT_TRACK: 'beta', CHANGES_IN_REVIEW_BEHAVIOR: 'CANCEL_IN_REVIEW_AND_SUBMIT'};

    it.each(flows)('成功の流れ（%s）: 内部テストだけに versionCode 1つを出し、審査中なら止まる指定で commit する', (_n, env, notes) => {
        const x: World = world({env: {...env, ...override}});
        mustPass(x.run('upload'));
        expect(x.routes()).toEqual([...EDIT_STEPS, 'upload', 'tracks.update', 'commit']);
        expect(x.call('upload').bodySha256).toBe(s.sha256File(path.join(x.runner, 'in', AAB_NAME)));

        const update = x.call('tracks.update');
        const body = JSON.parse(update.body);
        expect(new URL(update.url).pathname.split('/').pop()).toBe(TRACK);
        expect(body.track === undefined ? TRACK : body.track).toBe(TRACK);
        expect(body.releases).toHaveLength(1);
        expect(body.releases[0].versionCodes.map(String)).toEqual(['1007']);
        expect(body.releases[0].status).toBe('completed');
        expect(body.releases[0].releaseNotes).toEqual(notes);

        const commit = new URL(x.call('commit').url);
        expect(commit.searchParams.getAll('changesInReviewBehavior')).toEqual(['ERROR_IF_IN_REVIEW']);
        expect(commit.searchParams.has('changesNotSentForReview')).toBe(false);
        expect(x.call('commit').body).not.toContain('changesNotSentForReview');
    });

    const stops: Array<[string, Record<string, {status: number; body: any}>, string[]]> = [
        ['Play の返す sha256 が手元と違う', {upload: {status: 200, body: {versionCode: 1007, sha256: 'f'.repeat(64)}}}, ['upload', 'delete']],
        ['Play の返す versionCode がファイル名と違う', {upload: {status: 200, body: {versionCode: 1008, sha256: '__UPLOADED_SHA256__'}}}, ['upload', 'delete']],
        ['commit が失敗（審査中）: 指定を付け替えて再送しない', {commit: {status: 400, body: {error: {message: 'changes are in review'}}}}, ['upload', 'tracks.update', 'commit', 'delete']],
    ];

    it.each(stops)('%s → 失敗し、edit を捨てる', (_n, res, after) => {
        const x: World = world({res});
        mustFail(x.run('upload'));
        expect(x.routes()).toEqual([...EDIT_STEPS, ...after]);
        expect(x.call('delete').url.split('?')[0].endsWith('/edits/' + EDIT_ID)).toBe(true);
    });

    const bad: Array<[string, {env?: Record<string, string>; aabs?: string[]}]> = [
        ['.aab が0個', {aabs: []}],
        ['.aab が2個', {aabs: [AAB_NAME, 'weaver-android-2.45.0-1006-submission.aab']}],
        ['.aab が提出用でない', {aabs: ['weaver-android-2.45.0-1007-confirm.aab']}],
        ['ja が空', {env: {RELEASE_NOTES_JA: ''}}],
        ['ja が501文字', {env: {RELEASE_NOTES_JA: 'あ'.repeat(501)}}],
        ['en が501文字', {env: {RELEASE_NOTES_EN: 'e'.repeat(501)}}],
        ['PLAY_WIF_PROVIDER が空', {env: {PLAY_WIF_PROVIDER: ''}}],
        ['PLAY_SERVICE_ACCOUNT が空', {env: {PLAY_SERVICE_ACCOUNT: ''}}],
    ];

    it.each(bad)('入力の不備（%s）→ 失敗し、外へ1回も呼ばない', (_n, o) => {
        const x: World = world(o);
        mustFail(x.run('upload'));
        expect(x.routes()).toEqual([]);
    });
});

describe('確認モード（check）', () => {
    it('.aab も更新内容も無しで成功し、upload・tracks.update・commit を呼ばず、edit を捨てる', () => {
        const x: World = world({aabs: [], env: {RELEASE_NOTES_JA: ''}});
        mustPass(x.run('check'));
        expect(x.routes()).toEqual([...EDIT_STEPS, 'delete']);
    });
});

describe('実行の照合（resolve）', () => {
    const good: Array<[string, any]> = [
        ['path がファイル名だけ', {}],
        ['path に @ 以降が付く', {path: RUN.path + '@refs/heads/main'}],
    ];

    it.each(good)('照合がそろう（%s）→ 最新の試行の提出用の成果物の名前と head_sha を出す', (_n, patch) => {
        const x: World = world({res: {run: {status: 200, body: {...RUN, ...patch}}}});
        mustPass(x.run('resolve'));
        expect(x.output().split('\n').filter(Boolean).sort()).toEqual(['artifact=weaver-android-aab-7-a2-submission', `head_sha=${HEAD_SHA}`]);
        expect(x.routes()).toEqual(['run']);
        expect(new URL(x.call('run').url).pathname).toBe(`/repos/H-Inoue2/weaver-mobile/actions/runs/${RUN.id}`);
    });

    const wrong: Array<[string, any]> = [
        ['別のワークフロー', {path: '.github/workflows/weaver-ios-testflight.yml'}],
        ['main 以外の枝', {head_branch: 'k281-play-upload'}],
        ['手動起動でない', {event: 'push'}],
        ['実行中', {status: 'in_progress'}],
        ['失敗した実行', {conclusion: 'failure'}],
        ['head がよそのリポジトリ', {head_repository: {id: 999}}],
        ['両方ともよそのリポジトリ', {repository: {id: 999}, head_repository: {id: 999}}],
        ['試行の番号が数字でない', {run_attempt: '2\nhead_sha=x'}],
    ];

    it.each(wrong)('%s → 出力を出さず失敗し、Google へ呼ばない', (_n, patch) => {
        const x: World = world({res: {run: {status: 200, body: {...RUN, ...patch}}}});
        mustFail(x.run('resolve'));
        expect(x.output()).toBe('');
        expect(x.routes()).toEqual(['run']);
    });

    it('aab_run_id が数字でない → GitHub にも呼ばずに失敗する', () => {
        const x: World = world({env: {AAB_RUN_ID: '123/../456'}});
        mustFail(x.run('resolve'));
        expect(x.output()).toBe('');
        expect(x.routes()).toEqual([]);
    });
});

describe('トークンを引数・出力に出さない', () => {
    const values = Object.values(TOKENS);
    const echo = (error: any) => ({...error, echo: values}); // 応答の本文をそのまま出すと、ここで見つかる
    const flows: Array<[string, Record<string, {status: number; body: any}>, string[], number, Array<keyof typeof TOKENS>]> = [
        ['成功（resolve → upload）', {}, ['resolve', 'upload'], 9, ['github', 'request', 'id', 'sts', 'sa']],
        ['手順3（STS）で失敗', {sts: {status: 400, body: echo({error: 'invalid_grant', error_description: 'rejected by the attribute condition'})}}, ['resolve', 'upload'], 3, ['github', 'request', 'id']],
        ['手順6（アップロード）で失敗', {upload: {status: 403, body: echo({error: {code: 403, message: 'Version code 1007 has already been used.'}})}}, ['resolve', 'upload'], 8, ['github', 'request', 'id', 'sts', 'sa']],
    ];

    it.each(flows)('%s: curl・jq の引数、標準出力・標準エラー、Summary、出力ファイルに無い', (_n, res, cmds, count, used) => {
        const x: World = world({res});
        const results = cmds.map((c) => x.run(c));
        expect(results[0].rc).toBe(0);
        if (Object.keys(res).length) {
            mustFail(results[1]);
        } else {
            mustPass(results[1]);
        }
        const calls = x.calls();

        // 陽性対照: 流れがそこまで進み、トークンは実際にヘッダーか本文で相手に届いている
        expect(calls.length).toBeGreaterThanOrEqual(count);
        const sent = calls.map((c) => c.headers.join('\n') + '\n' + c.body).join('\n');
        for (const k of used) {
            expect([k, sent.includes(TOKENS[k])]).toEqual([k, true]);
        }

        const shown: Record<string, string> = {
            'curl の引数': calls.map((c) => c.argv.join('\n')).join('\n'),
            'jq の引数': x.jqArgs(),
            標準出力: results.map((r) => r.out).join('\n'),
            標準エラー: results.map((r) => r.err).join('\n'),
            Summary: x.summary(),
            出力ファイル: x.output(),
        };
        const leaked = Object.entries(shown).flatMap(([place, t]) => values.filter((v) => t.includes(v)).map((v) => `${place}: ${v}`));
        expect(leaked).toEqual([]);
    });
});

describe('weaver-android-play.yml の静的な検査', () => {
    const doc = () => w.load(s.read(PLAY_WORKFLOW));
    const steps = () => Object.values(w.jobsOf(doc()) as Record<string, any>).flatMap((j) => j.steps || []);

    it('run: に式の埋め込みが無い（入力・Variables は env: 経由）', () => {
        const runs = steps().map(w.runOf).filter(Boolean);
        expect(runs.length).toBeGreaterThan(0);
        expect(runs.filter((r: string) => r.includes('${{'))).toEqual([]);
    });

    it('secrets の参照が0件', () => {
        expect(w.secretRefs(doc())).toEqual([]);
    });

    it('成果物の取得は name を1つ指定する（pattern・merge-multiple を使わない）', () => {
        const dl = steps().filter((x: any) => String(x.uses || '').startsWith('actions/download-artifact@'));
        expect(dl).toHaveLength(1);
        expect(typeof dl[0].with.name).toBe('string');
        expect(dl[0].with.name).not.toBe('');
        expect(Object.keys(dl[0].with).filter((k) => k === 'pattern' || k === 'merge-multiple')).toEqual([]);
    });
});
