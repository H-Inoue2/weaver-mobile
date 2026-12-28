// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-283 単体テスト UT-01（行き先の判定）・UT-03i（消去に相乗りしない）・UT-03i2・i3（Android の確かめる先）・UT-05（どのログインを WebView にするか）。
// 設計の正: K283_詳細設計書.md §3.1・§3.2・§5・§13／K283_テスト設計.md §2。危険領域（認証）のガードだけ。

import Sso from '@constants/sso';

const {B, PURGE_KEY, flush, deferred, makeWorld, makeNet, install} = require('./k279_embed_fakes.cjs');

jest.mock('@managers/network_manager', () => ({__esModule: true, default: {getClient: jest.fn()}}));

const rules = () => require('../login/rules');

const REDIRECT = 'mmauthbeta://callback';
const GOOD = `${REDIRECT}?MMAUTHTOKEN=T&MMCSRF=C&srv=https%3A%2F%2Fmm.example.com`;

// 冷えたキャッシュでは最初の読み込み（変換）だけで 5000ms を超えるので、テストの前に済ませる
beforeAll(() => {
    rules();
    require('../embed/purge');
}, 60000);

describe('UT-01 行き先の判定（G-1）', () => {
    it.each([
        ['a 戻りの正しい形・最上位', GOOD, true, 'callback'],
        ['b 戻りの正しい形・枠の中', GOOD, false, 'block'],
        ['b 戻りの正しい形・枠が分からない', GOOD, undefined, 'block'],
        ['c 1字違いのスキーム', 'mmauthbet://callback?MMAUTHTOKEN=T', true, 'block'],
        ['d ホストの後ろに足した形', 'mmauthbeta://callback.evil.example?MMAUTHTOKEN=T', true, 'block'],
        ['e https の中に戻りの文字', 'https://evil.example/?u=mmauthbeta://callback', true, 'pass'],
        ['f http', 'http://mm.example.com/', true, 'block'],
        ['f javascript', ['javascript', 'alert(1)'].join(':'), true, 'block'],
        ['f 別のスキーム', 'mattermost://callback?MMAUTHTOKEN=T', true, 'block'],
        ['g ユーザー名つき https', 'https://user:pass@mm.example.com/', true, 'block'],
        ['h 入口の確認', 'https://team.cloudflareaccess.com/login', true, 'pass'],
        ['i about:blank・枠の中', 'about:blank', false, 'pass'],
        ['i about:srcdoc・枠の中', 'about:srcdoc', false, 'pass'],
        ['i blob・枠の中', 'blob:https://mm.example.com/x', false, 'pass'],
        ['j about:blank・最上位', 'about:blank', true, 'block'],
    ])('%s', (_name, url, isTopFrame, expected) => {
        expect(rules().classifyLoginNavigation(url, {isTopFrame, redirectUrl: REDIRECT})).toBe(expected);
    });
});

describe('UT-05 どのログインを WebView にするか（G-5）', () => {
    const base = {ssoType: Sso.GITLAB, externalBrowser: 'false', nativeEntra: false, serverUrl: 'https://mm.example.com'};

    it.each([
        ['a 基準', {}, true],
        ['c GitLab 以外の枠', {ssoType: Sso.GOOGLE}, false],
        ['d 外部ブラウザ指定', {externalBrowser: 'true'}, false],
        ['e Intune の道', {nativeEntra: true}, false],
        ['f http のサーバー', {serverUrl: 'http://mm.example.com'}, false],
    ])('%s', (_name, change, expected) => {
        expect(rules().shouldUseWebLogin({...base, ...change})).toBe(expected);
    });
});

describe('UT-03i 走っている消去に相乗りしない（I-6）', () => {
    it('先の消去の後にもう1回走り、返るのは2回目の結果', async () => {
        jest.resetModules();
        const world = makeWorld({global: {weaver_embed_redmine_urls: {'https://mm.test': B}}});
        const net = makeNet();
        install(require('../embed/deps').embedDeps, world);
        require('@managers/network_manager').default.getClient.mockImplementation(net.getClient);
        const purge = require('../embed/purge');

        // 1回目は消し残る（ng）、2回目は消える（ok）。結果の違いで、どちらが返ったかを見分ける
        world.cookies.clearAll.mockImplementationOnce(async () => {
            world.cookies.jar.all = ['left'];
            return true;
        });
        const hold = deferred();
        const unregister = purge.registerEmbed({drop: () => hold.promise});

        const first = purge.purgeAll('logout');
        await flush();
        const login = purge.purgeForLogin('https://mm.example.com');
        await flush();
        unregister();
        hold.resolve(undefined);

        expect(await world.clock.settle(first)).toMatchObject({ok: false});
        expect(await world.clock.settle(login)).toMatchObject({ok: true, after: 0});
        expect(world.cookies.clearAll).toHaveBeenCalledTimes(2);
    });
});

describe('UT-03i2・i3 Android の消去の確かめは、このサーバーの URL も数える（A-10）', () => {
    const SERVER = 'https://mm.example.com';
    const TARGET = `${SERVER}/`;

    // 覚えた土台も印もない（入れ直した直後の最初のログイン）。leftover は消した後に残るクッキー
    const purgeOnAndroid = async (leftover: Record<string, string[]>) => {
        jest.resetModules();
        const world = makeWorld({os: 'android'});
        world.cookies.jar.leftoverByUrl = leftover;
        install(require('../embed/deps').embedDeps, world);
        const purge = require('../embed/purge');
        const result = await world.clock.settle(purge.purgeForLogin(SERVER));
        return {world, result};
    };

    it('i2: 確かめる先が無くても ok。足した先は数えるだけで、印には書かない', async () => {
        const {world, result} = await purgeOnAndroid({});
        expect(result).toEqual({ok: true, before: 0, after: 0});
        expect(world.cookies.get).toHaveBeenCalledWith(TARGET);
        const marks = world.store.store.mock.calls.filter(([key]: [string]) => key === PURGE_KEY);
        expect(marks[0][1]).toEqual({v: 1, origins: []});
    });

    it('i3: 足した先にクッキーが残れば ng', async () => {
        const {result} = await purgeOnAndroid({[TARGET]: ['a']});
        expect(result).toMatchObject({ok: false, after: 1});
    });
});
