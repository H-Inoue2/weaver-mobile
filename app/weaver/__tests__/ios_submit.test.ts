// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-292 単体テスト（工程8①）: App Store への提出（weaver_ios_submit.sh）。
// 出典は設計 §0（合格条件 R1〜R7）・§2.1（A1〜A5・B1〜B6）・§3・§5.1（iOS 8本）・§9（E7 の行・スクリプトの約束・応答の形）。
// 実装のファイルは見ずに、設計だけから書いた。curl は偽物（ios_submit_fake_curl.cjs）で、通信はしない。
// 秘密は使わない: 署名の鍵はテストの中で作る使い捨ての鍵、審査用アカウント・連絡先は目印の文字列（CANARY…）。
//
// スクリプトとの約束（§9.1。実装はこの名前で受け取る）:
//   引数   check | submit。終了コード 0=成功・1=失敗・2=使い方の誤り
//   共通   GITHUB_REF・RUNNER_TEMP・GITHUB_STEP_SUMMARY・APPSTORE_PRIVATE_KEY・APPSTORE_KEY_ID・APPSTORE_ISSUER_ID
//   submit BUILD_RUN_ID・VERSION・RELEASE_NOTES_JA・RELEASE_NOTES_EN・GITHUB_TOKEN・GITHUB_REPOSITORY・GITHUB_REPOSITORY_ID・GITHUB_API_URL
//
// 偽の API が返す応答は §9.2 の形。書き込みは「GET 以外」（App Store の POST・PATCH）で数える（GitHub への呼び出しは GET だけ）。

export {};

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const s = require('./android_test_support.cjs');

jest.setTimeout(300000);
afterAll(() => s.cleanup());

const SCRIPT = '.github/scripts/weaver_ios_submit.sh';
const FAKE_CURL = path.join(__dirname, 'ios_submit_fake_curl.cjs');

const APP_ID = '6817801067';
const KEY_ID = 'TESTKEY123';
const ISSUER = '11111111-2222-4333-8444-555555555555';
const REPO = 'test-owner/weaver-mobile';
const REPO_ID = 4242;
const HEAD_SHA = '0123456789abcdef0123456789abcdef01234567';
const RUN_ID = 7770001;
const BUILD_NO = '51';
const VERSION = '2.45.10';
const JA = '不具合を直しました。';
const EN = 'Bug fixes.';

// 目印の文字列（出てはいけないもの。本物ではない）
const CANARY = {
    github: 'CANARYGHSgithubtoken0001',
    demoName: 'CANARYdemoaccountname0002',
    demoPass: 'CANARYdemopassword0003',
    first: 'CANARYcontactfirst0004',
    last: 'CANARYcontactlast0005',
    phone: '+0-CANARY-0006',
    email: 'canary0007@example.invalid',
    notes: 'CANARYreviewnotes0008',
};

// 署名の鍵（使い捨て。.p8 と同じ PKCS#8 の PEM）
const KEYS = crypto.generateKeyPairSync('ec', {
    namedCurve: 'P-256',
    privateKeyEncoding: {type: 'pkcs8', format: 'pem'},
    publicKeyEncoding: {type: 'spki', format: 'pem'},
});

// ---- 偽の API の応答（§9.2 の形） ----
const ok = (body: any, status = 200) => ({status, body});

const RUN = {
    id: RUN_ID,
    run_number: Number(BUILD_NO),
    run_attempt: 1,
    path: '.github/workflows/weaver-ios-testflight.yml',
    head_branch: 'main',
    head_sha: HEAD_SHA,
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    repository: {id: REPO_ID},
    head_repository: {id: REPO_ID},
};

function jobsBody(over: Record<string, string> = {}) {
    const names = ['Set up job', 'Checkout', 'Summary (submission build)', 'Upload to TestFlight', 'Post Checkout'];
    return {
        total_count: 1,
        jobs: [{id: 1, name: 'Archive, Sign & Upload to TestFlight', status: 'completed', conclusion: 'success', steps: names.map((name, i) => ({name, number: i + 1, status: 'completed', conclusion: over[name] || 'success'}))}],
    };
}

const loc = (id: string, locale: string, whatsNew = '前回の更新内容') => ({type: 'appStoreVersionLocalizations', id, attributes: {locale, whatsNew}});
const LOCALES = ['ja', 'en-US', 'en-GB'];
const locsOf = (prefix: string, locales = LOCALES) => locales.map((l) => loc(`${prefix}-${l}`, l));

type V = {id: string; vs: string; state: string; build: {id: string; no: string} | null; locs: any[]};
const B51 = {id: 'BUILD-51', no: BUILD_NO, pre: VERSION};
const B50 = {id: 'BUILD-50', no: '50', pre: '2.45.9'};
const V_PUB: V = {id: 'VER-2459', vs: '2.45.9', state: 'READY_FOR_DISTRIBUTION', build: {id: 'BUILD-50', no: '50'}, locs: locsOf('LOC-PUB')};
const exist = (state: string, build: V['build'], locs = locsOf('LOC-EX')): V => ({id: 'VER-EXIST', vs: VERSION, state, build, locs});

function versionsBody(list: V[]) {
    const included: any[] = [];
    const data = list.map((v) => {
        if (v.build) {
            included.push({type: 'builds', id: v.build.id, attributes: {version: v.build.no}});
        }
        included.push(...v.locs);
        return {
            type: 'appStoreVersions',
            id: v.id,
            attributes: {versionString: v.vs, appVersionState: v.state, platform: 'IOS'},
            relationships: {
                build: {data: v.build ? {type: 'builds', id: v.build.id} : null},
                appStoreVersionLocalizations: {data: v.locs.map((l) => ({type: l.type, id: l.id}))},
            },
        };
    });
    return {data, included};
}

type B = {id: string; no: string; pre: string; state?: string; expired?: boolean};
function buildsBody(list: B[]) {
    const included: any[] = [];
    const data = list.map((b) => {
        included.push({type: 'preReleaseVersions', id: `PRV-${b.pre}`, attributes: {version: b.pre}});
        return {
            type: 'builds',
            id: b.id,
            attributes: {version: b.no, processingState: b.state || 'VALID', expired: b.expired || false},
            relationships: {preReleaseVersion: {data: {type: 'preReleaseVersions', id: `PRV-${b.pre}`}}},
        };
    });
    return {data, included};
}

// items: 項目ごとの版の ID。null は版ではない項目（アプリ内イベントなど。relationships.appStoreVersion が無い）。
// idless: 項目（included の reviewSubmissionItems）に版の ID が無く、appStoreVersionForReview だけで分かる形（実物はこの形の可能性が高い）
type S = {id: string; state: string; items: Array<string | null>; idless?: boolean};
const SUB_OLD: S = {id: 'SUB-OLD', state: 'COMPLETE', items: ['VER-2459']};
const draft = (items: Array<string | null>, idless = false): S => ({id: 'SUB-DRAFT', state: 'READY_FOR_REVIEW', items, idless});
function submissionsBody(list: S[]) {
    const included: any[] = [];
    const data = list.map((sb) => {
        sb.items.forEach((vid, i) => {
            const relationships = vid === null ? {appEvent: {data: {type: 'appEvents', id: 'EVT-1'}}} : sb.idless ? {} : {appStoreVersion: {data: {type: 'appStoreVersions', id: vid}}};
            included.push({type: 'reviewSubmissionItems', id: `${sb.id}-ITEM${i}`, attributes: {state: 'READY_FOR_REVIEW'}, relationships});
        });
        const forReview = sb.items.find((v) => v !== null);
        return {
            type: 'reviewSubmissions',
            id: sb.id,
            attributes: {state: sb.state, platform: 'IOS', submitted: sb.state !== 'READY_FOR_REVIEW'},
            relationships: {
                items: {data: sb.items.map((_v, i) => ({type: 'reviewSubmissionItems', id: `${sb.id}-ITEM${i}`}))},
                appStoreVersionForReview: {data: forReview ? {type: 'appStoreVersions', id: forReview} : null},
            },
        };
    });
    return {data, included};
}

const reviewDetail = (attrs: Record<string, any> = {}) => ({
    data: {
        type: 'appStoreReviewDetails',
        id: 'RD-1',
        attributes: {contactFirstName: CANARY.first, contactLastName: CANARY.last, contactPhone: CANARY.phone, contactEmail: CANARY.email, demoAccountRequired: true, demoAccountName: CANARY.demoName, demoAccountPassword: CANARY.demoPass, notes: CANARY.notes, ...attrs},
    },
});

type Opts = {
    env?: Record<string, string>;
    run?: Record<string, any>;
    jobs?: Record<string, string>;
    builds?: B[];
    versions?: V[];
    subs?: S[];
    locs?: any[];
    review?: any;
    submitState?: string;
    res?: Record<string, any>;
};

function responses(o: Opts) {
    return {
        run: ok({...RUN, ...(o.run || {})}),
        jobs: ok(jobsBody(o.jobs)),
        builds: ok(buildsBody(o.builds || [B51, B50])),
        versions: ok(versionsBody(o.versions || [V_PUB])),
        submissions: ok(submissionsBody(o.subs || [SUB_OLD])),
        'version.create': ok({data: {type: 'appStoreVersions', id: 'VER-NEW', attributes: {versionString: VERSION, appVersionState: 'PREPARE_FOR_SUBMISSION', platform: 'IOS'}}}, 201),
        'version.update': ok({data: {type: 'appStoreVersions', id: '__ID__', attributes: {versionString: VERSION, releaseType: 'AFTER_APPROVAL', appVersionState: 'PREPARE_FOR_SUBMISSION'}}}),
        'loc.list': ok({data: o.locs || locsOf('LOC-NEW')}),
        'loc.update': ok({data: {type: 'appStoreVersionLocalizations', id: '__ID__'}}),
        reviewdetail: ok(o.review || reviewDetail()),
        'sub.create': ok({data: {type: 'reviewSubmissions', id: 'SUB-NEW', attributes: {state: 'READY_FOR_REVIEW', platform: 'IOS', submitted: false}}}, 201),
        'item.create': ok({data: {type: 'reviewSubmissionItems', id: 'ITEM-NEW'}}, 201),
        'sub.submit': ok({data: {type: 'reviewSubmissions', id: '__ID__', attributes: {state: o.submitState || 'WAITING_FOR_REVIEW', submitted: true}}}),
        ...(o.res || {}),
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
function world(o: Opts = {}) {
    const dir = s.tmp('k292-fake-');
    const runner = s.tmp('k292-runner-');
    const quote = (p: string) => `'${s.posix(p)}'`;
    s.write(dir, 'curl', `#!/usr/bin/env bash\nexec ${quote(process.execPath)} ${quote(FAKE_CURL)} "$@"\n`);
    // jq・node は本物を呼ぶ。引数だけ記録する（秘密・審査用アカウントを引数に載せないことの検査）
    for (const [name, real] of [['jq', which('jq')], ['node', process.execPath]]) {
        s.write(dir, name, `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >> "$FAKE_CURL_DIR/${name}.args"\nexec ${quote(real)} "$@"\n`);
        s.write(dir, `${name}.args`, '');
    }
    s.write(dir, 'scenario.json', JSON.stringify({appId: APP_ID, repo: REPO, keyId: KEY_ID, issuer: ISSUER, publicKey: KEYS.publicKey, responses: responses(o)}));
    s.write(dir, 'calls.jsonl', '');
    for (const f of ['summary', 'output']) {
        s.write(runner, f, '');
    }
    const env: Record<string, string> = {
        LANG: 'C.UTF-8', // ubuntu のランナーと同じ（文字数の数え方がロケールに依る実装でも、同じ条件になる）
        FAKE_CURL_DIR: s.posix(dir),
        RUNNER_TEMP: s.posix(runner),
        GITHUB_STEP_SUMMARY: s.posix(path.join(runner, 'summary')),
        GITHUB_OUTPUT: s.posix(path.join(runner, 'output')),
        GITHUB_REF: 'refs/heads/main',
        GITHUB_API_URL: 'https://api.github.com',
        GITHUB_REPOSITORY: REPO,
        GITHUB_REPOSITORY_ID: String(REPO_ID),
        GITHUB_TOKEN: CANARY.github,
        APPSTORE_PRIVATE_KEY: KEYS.privateKey,
        APPSTORE_KEY_ID: KEY_ID,
        APPSTORE_ISSUER_ID: ISSUER,
        BUILD_RUN_ID: String(RUN_ID),
        VERSION,
        RELEASE_NOTES_JA: JA,
        RELEASE_NOTES_EN: EN,
        ...(o.env || {}),
    };
    const text = (root: string, f: string): string => fs.readFileSync(path.join(root, f), 'utf8');
    const calls = (): any[] => text(dir, 'calls.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    return {
        calls,
        routes: (): string[] => calls().map((c) => c.route),
        call: (route: string) => calls().find((c) => c.route === route),
        callsOf: (route: string) => calls().filter((c) => c.route === route),
        summary: () => text(runner, 'summary'),
        lines: () => text(runner, 'summary').split('\n'),
        output: () => text(runner, 'output'),
        args: (name: string) => text(dir, `${name}.args`),
        run: (cmd: string, unset: string[] = []) => s.run(SCRIPT, [cmd], {stubDir: dir, env, unsetEnv: unset}),
    };
}

// 走らせて、偽の API が「知らない呼び先・展開エラー・署名の不合格」を1件も受けていないことまで確かめる（黙って成功・失敗にしない）
function go(x: World, cmd: string, unset: string[] = []) {
    const r = x.run(cmd, unset);
    expect(x.calls().filter((c) => c.route === 'unknown' || c.route === 'globerror').map((c) => `${c.route}: ${c.method} ${c.url}`)).toEqual([]);
    expect(x.calls().filter((c) => c.auth && !c.auth.ok).map((c) => `${c.route}: ${c.auth.reason}`)).toEqual([]);
    return r;
}

const mustPass = (r: any) => expect([r.rc, s.all(r)]).toEqual([0, expect.any(String)]);
const mustFail = (r: any, rc = 1) => {
    expect(s.exists(SCRIPT)).toBe(true); // スクリプトが無いことによる失敗を、合格に数えない
    expect([r.rc, s.all(r).trim() === '']).toEqual([rc, false]); // 終了コードと、ログに理由が出ていること
};
const writes = (x: World) => x.calls().filter((c) => c.method !== 'GET').map((c) => c.route);
// 書き込みの並び（言語ごとの loc.update は連続を1つにまとめ、件数は別に数える）
const shape = (x: World) => writes(x).filter((r, i, a) => !(r === 'loc.update' && a[i - 1] === 'loc.update'));
const body = (c: any) => JSON.parse(c.body);
const idOf = (c: any) => new URL(c.url).pathname.split('/').pop();
const locTexts = (x: World) => Object.fromEntries(x.callsOf('loc.update').map((c) => [idOf(c), body(c).data.attributes.whatsNew]));
const failedHeading = (x: World, kind = 'submit') => expect(x.lines()[0]).toBe(`## App Store (${kind}): failed`);

describe('提出（submit）', () => {
    it('1 成功（新しい版・ja 500文字）: 照合のあと B1〜B6 の順に書き込み、版・ビルド・承認後に自動公開・提出済みを送る', () => {
        const ja500 = 'あ'.repeat(496) + '"\n\\$'; // 引用符・改行・バックスラッシュ・$ を含めて500文字
        expect([...ja500]).toHaveLength(500);
        const en500 = 'e'.repeat(500);
        const x = world({env: {RELEASE_NOTES_JA: ja500, RELEASE_NOTES_EN: en500}});
        mustPass(go(x, 'submit'));

        // 照合（GitHub の実行・ステップ、ビルド、版、下書き）は、最初の書き込みの前にすべて済む
        const routes = x.routes();
        const first = x.calls().findIndex((c) => c.method !== 'GET');
        for (const r of ['run', 'jobs', 'builds', 'versions', 'submissions']) {
            expect([r, routes.indexOf(r) >= 0 && routes.indexOf(r) < first]).toEqual([r, true]);
        }
        expect(new URL(x.call('run').url).pathname).toBe(`/repos/${REPO}/actions/runs/${RUN_ID}`);
        expect(new URL(x.call('jobs').url).pathname).toBe(`/repos/${REPO}/actions/runs/${RUN_ID}/jobs`);
        expect(new URL(x.call('builds').url).searchParams.get('filter[version]')).toBe(BUILD_NO);

        expect(shape(x)).toEqual(['version.create', 'version.update', 'loc.update', 'sub.create', 'item.create', 'sub.submit']);
        expect(x.callsOf('loc.update')).toHaveLength(3);

        const created = body(x.call('version.create')).data;
        expect([created.type, created.attributes.versionString, created.attributes.platform]).toEqual(['appStoreVersions', VERSION, 'IOS']);
        expect(created.relationships.app.data).toEqual({type: 'apps', id: APP_ID}); // 公式 API の必須項目（設計 B1 には書かれていない）

        // B2: 承認後に自動公開と build の紐づけを、1回の PATCH で
        const upd = x.call('version.update');
        expect(new URL(upd.url).pathname).toBe('/v1/appStoreVersions/VER-NEW');
        const ub = body(upd).data;
        expect([ub.type, ub.id, ub.attributes.releaseType]).toEqual(['appStoreVersions', 'VER-NEW', 'AFTER_APPROVAL']);
        expect(ub.relationships.build.data).toEqual({type: 'builds', id: 'BUILD-51'});

        // B3: 更新内容（ja は ja、英語の掲載はすべて RELEASE_NOTES_EN）
        expect(locTexts(x)).toEqual({'LOC-NEW-ja': ja500, 'LOC-NEW-en-US': en500, 'LOC-NEW-en-GB': en500});
        for (const c of x.callsOf('loc.update')) {
            expect([body(c).data.type, body(c).data.id]).toEqual(['appStoreVersionLocalizations', idOf(c)]);
        }

        // B5・B6
        const sc = body(x.call('sub.create')).data;
        expect([sc.type, sc.attributes.platform, sc.relationships.app.data]).toEqual(['reviewSubmissions', 'IOS', {type: 'apps', id: APP_ID}]);
        const item = body(x.call('item.create')).data;
        expect([item.type, item.relationships.reviewSubmission.data, item.relationships.appStoreVersion.data]).toEqual(['reviewSubmissionItems', {type: 'reviewSubmissions', id: 'SUB-NEW'}, {type: 'appStoreVersions', id: 'VER-NEW'}]);
        const sub = x.call('sub.submit');
        expect(new URL(sub.url).pathname).toBe('/v1/reviewSubmissions/SUB-NEW');
        expect([body(sub).data.type, body(sub).data.id, body(sub).data.attributes.submitted]).toEqual(['reviewSubmissions', 'SUB-NEW', true]);

        // R1: Summary（§9.1）
        const lines = x.lines();
        expect(lines[0]).toBe('## App Store (submit): success');
        for (const l of ['- version: ' + VERSION, '- build: ' + BUILD_NO, '- head_sha: ' + HEAD_SHA, '- App Store: submitted for review', '- state: WAITING_FOR_REVIEW']) {
            expect(lines).toContain(l);
        }
    });

    const exRows: Array<[string, Opts, string[], string, number]> = [
        ['版と下書きが残っている（版は未提出・下書きは空）', {versions: [V_PUB, exist('PREPARE_FOR_SUBMISSION', null)], subs: [SUB_OLD, draft([])], locs: locsOf('LOC-EX')}, ['version.update', 'loc.update', 'item.create', 'sub.submit'], 'SUB-DRAFT', 3],
        ['DEVELOPER_REJECTED の版の再提出（前の提出は終わっていて下書きは無い）', {versions: [V_PUB, exist('DEVELOPER_REJECTED', {id: 'BUILD-50', no: '50'})], subs: [SUB_OLD], locs: locsOf('LOC-EX')}, ['version.update', 'loc.update', 'sub.create', 'item.create', 'sub.submit'], 'SUB-NEW', 3],
        ['この版が入った下書きが残っている（項目に版の ID が無く appStoreVersionForReview だけで分かる形）', {versions: [V_PUB, exist('PREPARE_FOR_SUBMISSION', null)], subs: [SUB_OLD, draft(['VER-EXIST'], true)], locs: locsOf('LOC-EX')}, ['version.update', 'loc.update', 'sub.submit'], 'SUB-DRAFT', 3],
    ];

    it.each(exRows)('2 途中から再開（%s）→ 版も下書きも作り直さず、残りだけ書いて提出する', (_n, o, expected, subId, locCount) => {
        const x = world({...o, submitState: 'COMPLETING'});
        mustPass(go(x, 'submit'));
        expect(shape(x)).toEqual(expected);
        expect(x.callsOf('version.create')).toHaveLength(0);
        expect(new URL(x.call('version.update').url).pathname).toBe('/v1/appStoreVersions/VER-EXIST');
        expect(body(x.call('version.update')).data.relationships.build.data).toEqual({type: 'builds', id: 'BUILD-51'});
        expect(locTexts(x)).toEqual({'LOC-EX-ja': JA, 'LOC-EX-en-US': EN, 'LOC-EX-en-GB': EN});
        expect(x.callsOf('loc.update')).toHaveLength(locCount);
        if (expected.includes('item.create')) {
            const item = body(x.call('item.create')).data;
            expect([item.relationships.reviewSubmission.data.id, item.relationships.appStoreVersion.data.id]).toEqual([subId, 'VER-EXIST']);
        }
        expect(new URL(x.call('sub.submit').url).pathname).toBe('/v1/reviewSubmissions/' + subId);
        expect(x.lines()).toContain('- state: COMPLETING'); // B6 の応答の state をそのまま出す
    });

    const doneRows: Array<[string, V[], string]> = [
        ['審査待ち', [V_PUB, exist('WAITING_FOR_REVIEW', {id: 'BUILD-51', no: BUILD_NO}, locsOf('LOC-EX'))], 'WAITING_FOR_REVIEW'],
        ['公開済み', [{...V_PUB, state: 'REPLACED_WITH_NEW_VERSION'}, exist('READY_FOR_DISTRIBUTION', {id: 'BUILD-51', no: BUILD_NO}, locsOf('LOC-EX'))], 'READY_FOR_DISTRIBUTION'],
    ];

    it.each(doneRows)('3 提出済み・同じビルド（%s）→ 書き込み0回で成功し、提出済みと出す', (_n, versions, state) => {
        const x = world({versions});
        mustPass(go(x, 'submit'));
        expect(writes(x)).toEqual([]);
        expect(x.lines()[0]).toBe('## App Store (submit): success');
        expect(x.lines()).toContain('- already submitted: ' + state);
        expect(x.lines().filter((l) => l.includes('submitted for review'))).toEqual([]);
    });

    const stops: Array<[string, Opts, string?]> = [
        ['A1 確認用ビルド（Summary (submission build) が skipped）', {jobs: {'Summary (submission build)': 'skipped'}}],
        ['A1 TestFlight へ送っていない（Upload to TestFlight が skipped）', {jobs: {'Upload to TestFlight': 'skipped'}}],
        ['A1 失敗した実行', {run: {conclusion: 'failure'}}],
        ['A1 別のワークフロー', {run: {path: '.github/workflows/weaver-android-aab.yml'}}],
        ['A1 main 以外の枝の実行', {run: {head_branch: 'k292-store-submit'}}],
        ['A1 手動起動でない', {run: {event: 'push'}}],
        ['A1 よそのリポジトリの実行', {run: {head_repository: {id: 999}}}],
        ['A2 ビルドの版が入力と違う', {builds: [{...B51, pre: '2.45.9'}, B50]}],
        ['A2 ビルドがまだ無い（TestFlight での処理の前）', {builds: [B50]}],
        ['A2 ビルドが処理中', {builds: [{...B51, state: 'PROCESSING'}, B50]}],
        ['A3 別の版が審査中', {versions: [{...V_PUB, state: 'WAITING_FOR_REVIEW'}]}],
        ['A3 同じ版で別のビルドが審査中', {versions: [V_PUB, exist('WAITING_FOR_REVIEW', {id: 'BUILD-50', no: '50'})]}],
        ['A3 依頼の版が却下されている', {versions: [V_PUB, exist('REJECTED', {id: 'BUILD-51', no: BUILD_NO})]}, 'REJECTED'],
        ['A4 英語の掲載があるのに RELEASE_NOTES_EN が空', {env: {RELEASE_NOTES_EN: ''}}],
        ['A4 ja・en 以外の言語がある', {versions: [{...V_PUB, locs: locsOf('LOC-PUB', ['ja', 'en-US', 'fr-FR'])}]}],
        ['A5 下書きに別の版が入っている', {subs: [SUB_OLD, draft(['VER-OTHER'])]}],
        ['A5 下書きにこの版と、版ではない項目（アプリ内イベントなど）が入っている（版の ID が無い形）', {versions: [V_PUB, exist('PREPARE_FOR_SUBMISSION', null)], subs: [SUB_OLD, draft(['VER-EXIST', null], true)], locs: locsOf('LOC-EX')}],
    ];

    it.each(stops)('4 照合で止まる（%s）→ 書き込み0回・終了コード1', (_n, o, word) => {
        const x = world(o);
        const r = go(x, 'submit');
        mustFail(r, 1);
        expect(writes(x)).toEqual([]);
        failedHeading(x);
        if (word) {
            expect(s.all(r)).toContain(word); // 状態の名前を出す
        }
    });

    const inputs: Array<[string, string, Record<string, string>, number?]> = [
        ['main 以外の枝から（submit）', 'submit', {GITHUB_REF: 'refs/heads/k292-store-submit'}],
        ['main 以外の枝から（check）', 'check', {GITHUB_REF: 'refs/heads/k292-store-submit'}],
        ['BUILD_RUN_ID が数字でない', 'submit', {BUILD_RUN_ID: '123/../456'}],
        ['BUILD_RUN_ID が空', 'submit', {BUILD_RUN_ID: ''}],
        ['VERSION が空', 'submit', {VERSION: ''}],
        ['VERSION に数字とドット以外がある', 'submit', {VERSION: '2.45.10-beta'}],
        ['ja が空白・改行だけ', 'submit', {RELEASE_NOTES_JA: '  \n\t \n'}],
        ['ja が501文字', 'submit', {RELEASE_NOTES_JA: 'あ'.repeat(501)}],
        ['en が501文字', 'submit', {RELEASE_NOTES_EN: 'e'.repeat(501)}],
        ['引数が check・submit のどちらでもない', 'deploy', {}, 2],
    ];

    it.each(inputs)('5 入力で止まる（%s）→ 外へ1回も呼ばず失敗する', (_n, cmd, env, rc) => {
        const x = world({env});
        const r = go(x, cmd);
        expect(s.exists(SCRIPT)).toBe(true);
        expect(rc ? r.rc === rc : r.rc !== 0 && typeof r.rc === 'number').toBe(true); // 環境変数の不備は 1 か 2（設計に区別が無い）。引数の誤りは 2
        expect(x.routes()).toEqual([]);
    });

    const noAccount: Array<[string, any]> = [
        ['名前が空文字', reviewDetail({demoAccountName: ''})],
        ['名前が null', reviewDetail({demoAccountName: null})],
        ['審査の情報（data）が null', {data: null}],
    ];

    it.each(noAccount)('6 審査用アカウントが空（%s）→ 審査への提出（B5・B6）を呼ばず失敗する', (_n, review) => {
        const x = world({review});
        const r = go(x, 'submit');
        mustFail(r, 1);
        expect(x.callsOf('reviewdetail').length).toBeGreaterThan(0);
        expect(x.routes().filter((r2) => ['sub.create', 'item.create', 'sub.submit'].includes(r2))).toEqual([]);
        failedHeading(x);
    });
});

describe('確認モード（check）', () => {
    it('7 GET だけで、版ごとの状態と公開中の掲載言語を出す（提出用の入力・GitHub の権限は要らない）', () => {
        const versions: V[] = [
            {id: 'VER-2459', vs: '2.45.9', state: 'WAITING_FOR_REVIEW', build: {id: 'BUILD-50', no: '50'}, locs: locsOf('LOC-A', ['ja', 'en-US'])},
            {id: 'VER-2458', vs: '2.45.8', state: 'READY_FOR_DISTRIBUTION', build: {id: 'BUILD-49', no: '49'}, locs: locsOf('LOC-B', ['ja'])},
            {id: 'VER-NEW', vs: VERSION, state: 'PREPARE_FOR_SUBMISSION', build: null, locs: []},
        ];
        const x = world({versions});
        mustPass(go(x, 'check', ['BUILD_RUN_ID', 'VERSION', 'RELEASE_NOTES_JA', 'RELEASE_NOTES_EN', 'GITHUB_TOKEN', 'GITHUB_REPOSITORY', 'GITHUB_REPOSITORY_ID', 'GITHUB_API_URL']));
        expect(writes(x)).toEqual([]);
        expect(x.calls().length).toBeGreaterThan(0);
        expect(x.calls().filter((c) => c.host !== 'api.appstoreconnect.apple.com')).toEqual([]);
        expect(x.routes()).toContain('versions');
        const lines = x.lines();
        expect(lines[0]).toBe('## App Store (check): success');
        for (const l of ['- 2.45.9 (50): WAITING_FOR_REVIEW', '- 2.45.8 (49): READY_FOR_DISTRIBUTION', `- ${VERSION} (-): PREPARE_FOR_SUBMISSION`, '- locales: ja', '- App Store: nothing changed (check only)']) {
            expect(lines).toContain(l);
        }
    });
});

describe('秘密・審査用アカウントを出さない', () => {
    const fail409 = {
        status: 409,
        body: {
            errors: [{
                status: '409',
                code: 'STATE_ERROR',
                title: 'The request cannot be fulfilled.',
                detail: 'TOPDETAIL: the submission cannot be sent.',
                meta: {
                    associatedErrors: {'/v1/appStoreVersions/VER-NEW': [{code: 'ENTITY_ERROR.ATTRIBUTE.REQUIRED', detail: 'ASSOCDETAIL: the age rating question is not answered.'}]},
                    debug: {echo: [...Object.values(CANARY), KEYS.privateKey, '__JWT__']}, // 応答の本文をそのまま出すと、ここで見つかる
                },
            }],
        },
    };

    const flows: Array<[string, Opts, boolean]> = [
        ['成功', {}, true],
        ['API の失敗（B6 が 409）', {res: {'sub.submit': fail409}}, false],
    ];

    it.each(flows)('%s: curl・jq・node の引数、標準出力・標準エラー、Summary、出力ファイルに、鍵・トークン・審査用アカウント・連絡先・審査メモが無い', (_n, o, succeeds) => {
        const x = world(o);
        const r = go(x, 'submit');
        if (succeeds) {
            mustPass(r);
        } else {
            mustFail(r, 1);
        }
        const calls = x.calls();

        // 陽性対照: 流れが審査の情報の取得まで進み、GitHub のトークンと署名した JWT は実際に相手へ届いている
        expect(x.callsOf('reviewdetail').length).toBeGreaterThan(0);
        const headers = calls.flatMap((c) => c.headers).join('\n');
        expect(headers).toContain(CANARY.github);
        const jwts = [...new Set(headers.split('\n').map((h: string) => /^authorization:\s*bearer\s+(\S+)/i.exec(h)).filter((m: any) => m && m[1].split('.').length === 3).map((m: any) => m[1]))];
        expect(jwts.length).toBeGreaterThan(0);

        const pem = (KEYS.privateKey as string).split('\n').filter((l: string) => l && !l.startsWith('-----'));
        const secrets = [...Object.values(CANARY), ...jwts, ...pem];
        const shown: Record<string, string> = {
            'curl の引数': calls.map((c) => c.argv.join('\n')).join('\n'),
            'jq の引数': x.args('jq'),
            'node の引数': x.args('node'),
            標準出力: r.out,
            標準エラー: r.err,
            Summary: x.summary(),
            出力ファイル: x.output(),
        };
        const leaked = Object.entries(shown).flatMap(([place, t]) => secrets.filter((v: string) => t.includes(v)).map((v: string) => `${place}: ${v.slice(0, 24)}`));
        expect(leaked).toEqual([]);

        if (!succeeds) {
            // E7: ストアのエラー文（errors[].detail と meta.associatedErrors の detail）は出る
            expect(s.all(r)).toContain('TOPDETAIL: the submission cannot be sent.');
            expect(s.all(r)).toContain('ASSOCDETAIL: the age rating question is not answered.');
        }
    });
});
