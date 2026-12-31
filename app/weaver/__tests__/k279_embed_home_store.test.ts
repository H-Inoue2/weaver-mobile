// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3 単体テスト UT-38〜UT-40（設計書 §5.3・§10.1〜§10.3・§11.3）: サーバーごとの状態。
// 守るもの: 前の人の番号・件数が残る／別のサーバーの値を使う／古い答えで上書きする／口の失敗でログアウトする。
// 作り: 口は NetworkManager の偽物、時計と Global は embedDeps の差し替え。モジュールのメモリは resetModules で毎回作り直す。

export {};

const {B, URLS_KEY, flush, makeWorld, makeNet, install} = require('./k279_embed_fakes.cjs');

jest.mock('@managers/network_manager', () => ({__esModule: true, default: {getClient: jest.fn()}}));
jest.mock('@actions/remote/session', () => ({forceLogoutIfNecessary: jest.fn(), logout: jest.fn()}));

const S = 'https://mm.test';
const S2 = 'https://mm2.test';
const OTHER = 'https://other.test';

const home = (over: object = {}) => ({version: 1, redmine_url: B, redmine_user_id: 7, total: '2', ...over});

function load(initial: object = {}) {
    jest.resetModules();
    const world = makeWorld({global: initial});
    const net = makeNet();
    install(require('../embed/deps').embedDeps, world);
    require('@managers/network_manager').default.getClient.mockImplementation(net.getClient);
    const session = require('@actions/remote/session');
    const store = require('../embed/home_store');
    return {world, net, store, session};
}

const ask = async (store: any, server: string, reason = 'connect') => {
    const seq = store.refresh(server, reason);
    await flush();
    return seq;
};

const rememberedRows = (world: any) => world.store.map.get(URLS_KEY) || {};

describe('UT-38 口の答えと状態（FR-02・§10.1・§10.3）', () => {
    it('200: 要求の形と、状態・覚えた場所', async () => {
        const {world, net, store} = load({[URLS_KEY]: {[OTHER]: OTHER}});
        await store.loadRemembered();
        net.set(S, home());
        await ask(store, S);

        expect(net.doFetch).toHaveBeenCalledWith(
            `${S}/plugins/com.weaver.branding/api/v1/weaver_home`,
            {method: 'get', noRetry: true, timeoutInterval: 5000},
        );
        expect(store.getHomeState(S)).toMatchObject({phase: 'ok', baseUrl: B, serverUserId: 7, total: '2'});
        expect(store.isUsable(S)).toBe(true);
        expect(rememberedRows(world)).toEqual({[S]: B, [OTHER]: OTHER});
    });

    type After = {phase: string; userId?: number; usable: boolean; remembered: boolean};
    const KEPT: After = {phase: 'ok', userId: 7, usable: true, remembered: true};
    const rows: Array<[string, (net: any) => void, After]> = [
        ['401', (net) => net.fail(S, 401), KEPT],
        ['403', (net) => net.fail(S, 403), KEPT],
        ['503', (net) => net.fail(S, 503), KEPT],
        ['時間切れ・圏外', (net) => net.fail(S), KEPT],
        ['版 2', (net) => net.set(S, home({version: 2, redmine_user_id: 8})), KEPT],
        ['200 で番号の欄なし', (net) => net.set(S, {version: 1, redmine_url: B}), {phase: 'ok', userId: undefined, usable: true, remembered: true}],
        ['404', (net) => net.fail(S, 404), {phase: 'absent', userId: 7, usable: false, remembered: false}],
        ['200 で redmine_url なし', (net) => net.set(S, {version: 1, redmine_user_id: 7}), {phase: 'unavailable', userId: 7, usable: false, remembered: false}],
    ];

    it.each(rows)('200 の後の %s', async (_name, answer, after) => {
        const {world, net, store, session} = load({[URLS_KEY]: {[OTHER]: OTHER}});
        await store.loadRemembered();
        net.set(S, home());
        await ask(store, S);
        answer(net);
        await ask(store, S);

        expect(net.doFetch).toHaveBeenCalledTimes(2);
        const state = store.getHomeState(S);
        expect(state.phase).toBe(after.phase);
        // §5.3: 200 の欄なしは番号を消し、200 以外・失敗は前の値を保つ
        expect(state.serverUserId).toBe(after.userId);
        expect(state.total).toBeUndefined();
        expect(store.isUsable(S)).toBe(after.usable);
        expect(Object.prototype.hasOwnProperty.call(rememberedRows(world), S)).toBe(after.remembered);
        expect(rememberedRows(world)[OTHER]).toBe(OTHER);
        expect(session.forceLogoutIfNecessary).not.toHaveBeenCalled();
        expect(session.logout).not.toHaveBeenCalled();
    });

    it('覚えた場所を読んだだけ（答えがまだ無い）＝unknown・使える', async () => {
        const {net, store} = load({[URLS_KEY]: {[S]: B}});
        await store.loadRemembered();

        expect(store.getHomeState(S)).toMatchObject({phase: 'unknown', baseUrl: B});
        expect(store.isUsable(S)).toBe(true);
        expect(net.doFetch).not.toHaveBeenCalled();
    });
});

// K-288 I-3: Redmine に聞けなかった答え（workflow・calendar が無い）で3つ目を消すと、表示中の予約ページが外れて入力を失う。
describe('K-288 UT-01 カウンセリングの可否は、聞けなかった答えでは前の値を保つ（I-3）', () => {
    it('初期は偽／true を受けて真／聞けなかった答えは真のまま／聞けて欄なし・使えない・忘れるで偽', async () => {
        const {net, store} = load();
        await store.loadRemembered();
        const asked = {workflow: true, calendar: true};
        const counseling = () => store.getHomeState(S).counseling;
        const answer = async (body: object) => {
            net.set(S, body);
            await ask(store, S);
            return counseling();
        };

        expect(counseling()).toBe(false);
        expect(await answer(home({...asked, counseling: true}))).toBe(true);
        expect(await answer(home())).toBe(true);
        expect(await answer(home(asked))).toBe(false);

        expect(await answer(home({...asked, counseling: true}))).toBe(true);
        expect(await answer({version: 1, redmine_user_id: 7})).toBe(false);

        expect(await answer(home({...asked, counseling: true}))).toBe(true);
        store.forgetServerMemory(S);
        expect(counseling()).toBe(false);
        expect(await answer(home())).toBe(false);
    });
});

describe('UT-39 ログアウトで捨てる・世代の違う答え（GA-5・A7・A8・D-71）', () => {
    it('忘れた直後は空。止めていた要求の答えは反映しない。次の答えは反映する', async () => {
        const {world, net, store} = load();
        await store.loadRemembered();
        net.set(S, home({total: '5'}));
        await ask(store, S);
        const stale = net.deferOnce(S);
        store.refresh(S, 'connect');
        await flush();

        store.forgetServerMemory(S);
        let state = store.getHomeState(S);
        expect(state.phase).toBe('unknown');
        expect(state.serverUserId).toBeUndefined();
        expect(state.total).toBeUndefined();
        expect(rememberedRows(world)[S]).toBe(B);

        stale.resolve(home({total: '5'}));
        await flush();
        state = store.getHomeState(S);
        expect(state.serverUserId).toBeUndefined();
        expect(state.total).toBeUndefined();
        expect(state.phase).toBe('unknown');

        net.set(S, home({redmine_user_id: 9, total: '1'}));
        await ask(store, S);
        expect(store.getHomeState(S).serverUserId).toBe(9);
    });
});

describe('UT-40 サーバーの分離・同時に1本・間引き・done の後の答え（GA-8・NFR-11・12）', () => {
    it('① 別のサーバーの値を使わない', async () => {
        const {net, store} = load();
        net.set(S, home());
        net.set(S2, {version: 1, redmine_url: B, redmine_user_id: 9});
        await ask(store, S);
        await ask(store, S2);

        expect(store.getHomeState(S)).toMatchObject({serverUserId: 7, total: '2'});
        expect(store.getHomeState(S2).serverUserId).toBe(9);
        expect(store.getHomeState(S2).total).toBeUndefined();
    });

    it('② 走っている間の同じ契機は出さない', async () => {
        const {net, store} = load();
        net.deferOnce(S);
        store.refresh(S, 'connect');
        store.refresh(S, 'connect');
        await flush();

        expect(net.doFetch).toHaveBeenCalledTimes(1);
    });

    it('③ 前面に戻った時は 30 秒に1回', async () => {
        const {world, net, store} = load();
        net.set(S, home());
        await ask(store, S);

        await world.clock.advance(29000);
        await ask(store, S, 'foreground');
        expect(net.doFetch).toHaveBeenCalledTimes(1);

        await world.clock.advance(2000);
        await ask(store, S, 'foreground');
        expect(net.doFetch).toHaveBeenCalledTimes(2);
    });

    it('④ 要求の途中の done は次の1本を予約し、done の後の答えだけを返す', async () => {
        const {net, store} = load();
        const first = net.deferOnce(S);
        const second = net.deferOnce(S);
        store.refresh(S, 'connect');
        await flush();
        const seq = store.refresh(S, 'done');
        let total: string | undefined = 'まだ';
        store.waitForAnswerAfter(S, seq, 1000).then((t: string | undefined) => {
            total = t;
        });
        await flush();
        expect(net.doFetch).toHaveBeenCalledTimes(1);

        first.resolve(home({total: '3'}));
        await flush();
        expect(net.doFetch).toHaveBeenCalledTimes(2);
        expect(total).toBe('まだ');

        second.resolve(home({total: '2'}));
        await flush();
        expect(total).toBe('2');
    });

    it('⑤ 答えが来なければ 1000ms で空', async () => {
        const {world, net, store} = load();
        net.deferOnce(S);
        const seq = store.refresh(S, 'done');
        let settled = false;
        let total: string | undefined = 'まだ';
        store.waitForAnswerAfter(S, seq, 1000).then((t: string | undefined) => {
            settled = true;
            total = t;
        });

        await world.clock.advance(999);
        expect(settled).toBe(false);
        await world.clock.advance(1);
        expect(settled).toBe(true);
        expect(total).toBeUndefined();
    });
});
