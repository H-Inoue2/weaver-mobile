// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3 単体テスト UT-31〜UT-37（設計書 §4・§5・§8.3・§10.3・§11.3）: 危険領域の判定（純粋関数。モックなし）。
// 守るもの: 許可の外の画面が埋め込みに出る／偽の知らせを受ける／前の人の画面を覆い損ねる／関係ないリンクを勝手に開く。

export {};

const {B, B2} = require('./k279_embed_fakes.cjs');

// 実装前は各テストが「Cannot find module '../embed/rules'」で落ちる（Red の理由）。
const rules = () => require('../embed/rules');

describe('UT-31 classifyNavigation（GA-1・§4.2）', () => {
    const MM = 'https://mm.test';
    const TOP = {baseUrl: B, serverUrl: MM, isTopFrame: true};
    const TOP2 = {baseUrl: B2, serverUrl: MM, isTopFrame: true};
    const SUB = {baseUrl: B, serverUrl: MM, isTopFrame: false};

    // Mattermost と Redmine が同じホストの別のパスにある構成
    const SAME_HOST = {baseUrl: B2, serverUrl: 'https://x.test', isTopFrame: true};

    const HOP = 'https://x.example/cdn-cgi/access/ltp/a?b';

    const rows: Array<[string, object, string]> = [
        [`${B}/issues/12`, TOP, 'embed'],
        ['HTTPS://Redmine.TEST:443/issues/1', TOP, 'embed'],
        [B2, TOP2, 'embed'],
        [`${B2}/issues/1`, TOP2, 'embed'],
        [`${B2}/issues/1`, SAME_HOST, 'embed'],

        ['https://acme.cloudflareaccess.com/cdn-cgi/access/login/x', TOP, 'cf'],

        ['about:blank', SUB, 'frame_ok'],
        ['about:srcdoc', SUB, 'frame_ok'],
        ['blob:https://redmine.test/u', SUB, 'frame_ok'],

        ['mattermost://', TOP, 'app'],
        ['weaver://x', TOP, 'app'],
        ['https://mm.test/team/pl/abc', TOP, 'app'],
        ['https://x.test/team/pl/abc', SAME_HOST, 'app'],

        ['https://x.test/other/1', TOP2, 'browser'],
        ['https://x.test/redmine2/', TOP2, 'browser'],
        ['https://redmine.test:8443/', TOP, 'browser'],
        ['http://redmine.test/', TOP, 'browser'],
        ['https://redmine.test.evil.test/', TOP, 'browser'],
        ['https://redmine.test@evil.test/', TOP, 'browser'],
        ['https://u:p@redmine.test/', TOP, 'browser'],
        ['https://evilcloudflareaccess.com/', TOP, 'browser'],
        ['https://cloudflareaccess.com.evil.test/', TOP, 'browser'],
        ['https://cloudflareaccess.com/', TOP, 'browser'],
        ['https://acme.cloudflareaccess.com:8443/', TOP, 'browser'],

        ['javascript:alert(1)', TOP, 'block'],
        ['intent://x', TOP, 'block'],
        ['file:///a', TOP, 'block'],
        ['data:text/html,a', TOP, 'block'],
        ['tel:1', TOP, 'block'],
        ['mailto:a@b.test', TOP, 'block'],
        ['http://[bad', TOP, 'block'],
        ['about:blank', TOP, 'block'],
        ['blob:https://redmine.test/u', TOP, 'block'],
        ['https://example.org/', SUB, 'block'],

        // 枠の中からはアプリの画面を開かない（D-89）
        ['mattermost://', SUB, 'block'],
        ['https://mm.test/team/pl/abc', SUB, 'block'],

        // §21 T-1: 入口の確認の段（直前に許した最上位が確認の画面か段の時だけ。最上位・https・/cdn-cgi/access/ の下）
        [HOP, {...TOP, after: 'cf'}, 'access_hop'],
        [HOP, {...TOP, after: 'hop'}, 'access_hop'],
        [HOP, {...TOP, after: 'other'}, 'browser'],
        [HOP, {...SUB, after: 'cf'}, 'block'],
        ['https://x.example/cdn-cgi/accessx', {...TOP, after: 'cf'}, 'browser'],
        ['http://x.example/cdn-cgi/access/ltp/a', {...TOP, after: 'cf'}, 'browser'],
        ['https://u:p@x.example/cdn-cgi/access/ltp/a', {...TOP, after: 'cf'}, 'browser'],
        ['https://x.example:8443/cdn-cgi/access/ltp/a', {...TOP, after: 'cf'}, 'browser'],
        ['https://mm.test/cdn-cgi/access/ltp/a', {...TOP, after: 'cf'}, 'access_hop'],
        [`${B}/cdn-cgi/access/ltp/a`, {...TOP, after: 'cf'}, 'embed'],
    ];

    it.each(rows)('%s %j → %s', (url, ctx, expected) => {
        expect(rules().classifyNavigation(url, ctx)).toBe(expected);
    });
});

describe('UT-32 normalizeBaseUrl（GA-1・§4.1）', () => {
    const LONG = 'https://h.test/' + 'a'.repeat(2048 - 'https://h.test/'.length);
    const rows: Array<[string, string, string | undefined]> = [
        ['大文字のホスト・既定のポート・末尾の /', 'https://Redmine.TEST:443/', B],
        ['パスの末尾の /', 'https://x.test/redmine/', B2],
        ['別のポート', 'https://h.test:8443', 'https://h.test:8443'],
        ['2048 文字', LONG, LONG],
        ['2049 文字', LONG + 'a', undefined],
        ['http', 'http://h.test', undefined],
        ['javascript', 'javascript:1', undefined],
        ['ユーザー名つき', 'https://u:p@h.test/', undefined],
        ['クエリ', 'https://h.test/?q=1', undefined],
        ['#', 'https://h.test/#a', undefined],
        ['空', '', undefined],
    ];

    it.each(rows)('%s', (_name, input, expected) => {
        expect(rules().normalizeBaseUrl(input)).toBe(expected);
    });
});

describe('UT-33 parseEmbedMessage（GA-3・§5.1）', () => {
    const ready = (userId: unknown, extra = {}) => JSON.stringify({weaver: 1, type: 'ready', user_id: userId, ...extra});
    const done = (kind: unknown, extra = {}) => JSON.stringify({weaver: 1, type: 'done', kind, ...extra});
    const padded = (length: number) => ready(7).padEnd(length, ' ');

    const accepted: Array<[string, string, object]> = [
        ['ready 7', ready(7), {ok: true, type: 'ready', userId: 7}],
        ['ready の上限', ready(2147483647), {ok: true, type: 'ready', userId: 2147483647}],
        ['256 文字ちょうど', padded(256), {ok: true, type: 'ready', userId: 7}],
        ...['approve', 'approve_final', 'send_back', 'reject', 'submit', 'resubmit'].map((kind): [string, string, object] => [
            `done ${kind}`, done(kind), {ok: true, type: 'done', kind},
        ]),
    ];

    it.each(accepted)('受理: %s', (_name, data, expected) => {
        expect(rules().parseEmbedMessage(data)).toEqual(expected);
    });

    const rejected: Array<[string, unknown, string]> = [
        ['数', 1, 'not_ascii'],
        ['null（値）', null, 'not_ascii'],
        ['object', {weaver: 1}, 'not_ascii'],
        ['全角を含む', done('あ'), 'not_ascii'],
        ['改行を含む', `${ready(7)}\n`, 'not_ascii'],
        ['257 文字', padded(257), 'too_long'],
        ['壊れた JSON', '{', 'not_json'],
        ['配列', '[]', 'not_json'],
        ['文字列', '"x"', 'not_json'],
        ['null', 'null', 'not_json'],
        ['weaver が文字列', '{"weaver":"1","type":"ready","user_id":7}', 'bad_mark'],
        ['weaver が 2', '{"weaver":2,"type":"ready","user_id":7}', 'bad_mark'],
        ['weaver なし', '{"type":"ready","user_id":7}', 'bad_mark'],
        ['user_id 0', ready(0), 'bad_ready'],
        ['user_id 負', ready(-1), 'bad_ready'],
        ['user_id 小数', ready(1.5), 'bad_ready'],
        ['user_id 文字列', ready('7'), 'bad_ready'],
        ['user_id null', ready(null), 'bad_ready'],
        ['user_id 上限超え', ready(2147483648), 'bad_ready'],
        ['user_id なし', '{"weaver":1,"type":"ready"}', 'bad_ready'],
        ['ready に余計な欄', ready(7, {n: 99}), 'bad_ready'],
        ['kind 知らない語', done('approved'), 'bad_done'],
        ['kind toString', done('toString'), 'bad_done'],
        ['kind __proto__', done('__proto__'), 'bad_done'],
        ['kind なし', '{"weaver":1,"type":"done"}', 'bad_done'],
        ['done に余計な欄', done('approve', {url: 'x'}), 'bad_done'],
        ['type 知らない語', '{"weaver":1,"type":"x"}', 'bad_type'],
        ['type なし', '{"weaver":1}', 'bad_type'],
    ];

    it.each(rejected)('捨てる: %s', (_name, data, reason) => {
        expect(rules().parseEmbedMessage(data)).toEqual({ok: false, reason});
    });
});

describe('UT-34 isTrustedSender（GA-4・§5.2。土台はパスつき）', () => {
    const cf = 'https://acme.cloudflareaccess.com/cdn-cgi/access/login/x';
    const rows: Array<['ios' | 'android', string | undefined, boolean]> = [
        ['ios', `${B2}/issues/1`, true],
        ['ios', 'https://x.test/other', false],
        ['ios', cf, false],
        ['ios', 'https://x.test:8443/redmine/issues/1', false],
        ['ios', 'https://other.test/redmine/issues/1', false],
        ['ios', '', false],
        ['ios', undefined, false],
        ['ios', 'http://[bad', false],
        ['android', 'https://x.test', true],
        ['android', 'https://x.test/other', true],
        ['android', 'http://x.test', false],
        ['android', 'https://x.test:8443', false],
        ['android', cf, false],
        ['android', 'https://other.test', false],
        ['android', '', false],
        ['android', undefined, false],
    ];

    it.each(rows)('%s %s → %s', (os, url, expected) => {
        expect(rules().isTrustedSender(url, B2, os)).toBe(expected);
    });
});

describe('UT-35 parseHomeResponse（GA-9・FR-02・§10.3）', () => {
    const FULL = {version: 1, redmine_url: 'https://redmine.test/', redmine_user_id: 7, total: '2', workflow: true, calendar: false, counseling: true};
    const OK = {kind: 'ok', baseUrl: B, userId: 7, total: '2', workflow: true, calendar: false, counseling: true};
    const without = (key: string) => {
        const body: Record<string, unknown> = {...FULL};
        delete body[key];
        return body;
    };

    const rows: Array<[string, unknown, object]> = [
        ['完全', FULL, OK],
        ['版 2', {...FULL, version: 2}, {kind: 'failed'}],
        ['版が文字列', {...FULL, version: '1'}, {kind: 'failed'}],
        ['null', null, {kind: 'failed'}],
        ['配列', [], {kind: 'failed'}],
        ['redmine_url なし', without('redmine_url'), {kind: 'unavailable', userId: 7}],
        ...['http://redmine.test', 5, 'https://u:p@redmine.test', 'https://redmine.test/?q=1'].map((v): [string, unknown, object] => [
            `redmine_url ${v}`, {...FULL, redmine_url: v}, {kind: 'unavailable', userId: 7},
        ]),
        ...[0, -1, 1.5, '7', 2147483648].map((v): [string, unknown, object] => [
            `redmine_user_id ${JSON.stringify(v)}`, {...FULL, redmine_user_id: v}, {...OK, userId: undefined},
        ]),
        ...['20+', '99+'].map((v): [string, unknown, object] => [`total ${v}`, {...FULL, total: v}, {...OK, total: v}]),
        ...['0', '100', 'abc', '', '+', '<b>1</b>', null, 2].map((v): [string, unknown, object] => [
            `total ${JSON.stringify(v)}`, {...FULL, total: v}, {...OK, total: undefined},
        ]),
        ['workflow だけ偽', {...without('calendar'), workflow: false}, {...OK, workflow: true, calendar: true, counseling: undefined}],
        ['calendar だけ', without('workflow'), {...OK, workflow: true, calendar: true, counseling: undefined}],
        ['workflow が真偽でない', {...FULL, workflow: 'false'}, {...OK, workflow: true, calendar: true, counseling: undefined}],
        ['両方偽', {...FULL, workflow: false}, {...OK, workflow: false, calendar: false}],
        ['counseling なし', without('counseling'), {...OK, counseling: false}],
        ['counseling が文字列', {...FULL, counseling: 'true'}, {...OK, counseling: false}],
    ];

    it.each(rows)('%s', (_name, body, expected) => {
        expect(rules().parseHomeResponse(body)).toEqual(expected);
    });
});

describe('UT-36 isApprovalLink（GA-7・§8.3）', () => {
    const rows: Array<[string, boolean]> = [
        [`${B2}/issues/12`, true],
        [`${B2}/issues/12#note-1`, true],
        [`${B2}/weaver_workflow/requests/12#weaver-approval-panel`, true],
        [`${B2}/issues/123456789`, true],
        [`${B2}/issues/1234567890`, false],
        [`${B2}/issues/12/edit`, false],
        [`${B2}/issues/abc`, false],
        [`${B2}/projects/x`, false],
        [`${B2}/issues/12?x=1`, false],
        [`${B2}/weaver_workflow`, false],
        ['https://other.test/redmine/issues/12', false],
        ['https://x.test/issues/12', false],
        ['http://x.test/redmine/issues/12', false],
    ];

    it.each(rows)('%s → %s', (url, expected) => {
        expect(rules().isApprovalLink(url, B2)).toBe(expected);
    });
});

describe('UT-37 evaluateIdentity（GA-5・§5.3）', () => {
    const rows: Array<[number | undefined, number | undefined, string, string]> = [
        [7, 7, 'shown', 'match'],
        [7, 8, 'shown', 'mismatch'],
        [7, 8, 'loading_first', 'mismatch'],
        [undefined, 8, 'shown', 'skip'],
        [7, undefined, 'shown', 'skip'],
        [7, 8, 'covering', 'skip'],
        [7, 8, 'blocked', 'skip'],
        [7, 8, 'offline', 'skip'],
    ];

    it.each(rows)('画面 %s・サーバー %s・%s → %s', (pageUserId, serverUserId, phase, expected) => {
        expect(rules().evaluateIdentity({phase, pageUserId, serverUserId})).toBe(expected);
    });
});
