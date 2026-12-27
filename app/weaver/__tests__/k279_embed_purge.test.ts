// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3 単体テスト UT-41〜UT-45（設計書 §6・§11.3）: 埋め込みのログインの消去。
// 守るもの: 前の人のログインが残る／消えていないのに「消えた」と扱う／読み込み中の画面がログインを戻す／ログアウトが止まる。
// 作り: クッキー・Global・時計は embedDeps の差し替え（偽のクッキーは値を読むと例外を投げる）。モジュールのメモリは毎回作り直す。
// UT-46（ログアウトの1か所）は k279_embed_session.test.ts（消去を偽物にするので別のファイル）。

export {};

const {B, B2, PURGE_KEY, URLS_KEY, flush, deferred, makeWorld, makeNet, install} = require('./k279_embed_fakes.cjs');

jest.mock('@managers/network_manager', () => ({__esModule: true, default: {getClient: jest.fn()}}));

const S = 'https://mm.test';
const S2 = 'https://mm2.test';
const OLD = 'https://old.test/';

function load(world: any) {
    jest.resetModules();
    const net = makeNet();
    install(require('../embed/deps').embedDeps, world);
    require('@managers/network_manager').default.getClient.mockImplementation(net.getClient);
    const store = require('../embed/home_store');
    const purge = require('../embed/purge');
    const log = require('@utils/log');
    const logs = (): string[] => [log.logInfo, log.logWarning, log.logDebug, log.logError].flatMap(
        (f: jest.Mock) => f.mock.calls.map((c) => c.join(' ')),
    );
    return {net, store, purge, logs};
}

const mark = (world: any) => world.store.map.get(PURGE_KEY) ?? null;

const addDrop = (purge: any, world: any) => {
    const d = deferred();
    const drop = jest.fn(() => {
        world.events.push('drop');
        return d.promise;
    });
    purge.registerEmbed({drop});
    return {d, drop};
};

describe('UT-41 消去の順（GA-6・§6.2・D-83）', () => {
    it.each(['ios', 'android'])('%s: 印 → 入れ物を全部捨てる → 消す → 数える → 印を下ろす。同時の呼び出しは1回', async (os) => {
        const world = makeWorld({os, global: {[URLS_KEY]: {[S]: B2}}});
        world.cookies.jar.all = ['a', 'b', 'c'];
        world.cookies.jar.byUrl = {[`${B2}/`]: ['a', 'b', 'c']};
        const {store, purge, logs} = load(world);
        await store.loadRemembered();
        const first = addDrop(purge, world);
        const second = addDrop(purge, world);

        const p = purge.purgeAll('logout');
        const q = purge.purgeAll('logout');
        await flush();
        expect(mark(world)).toEqual({v: 1, origins: expect.any(Array)});
        expect(first.drop).toHaveBeenCalledTimes(1);
        expect(second.drop).toHaveBeenCalledTimes(1);
        expect(world.cookies.clearAll).not.toHaveBeenCalled();

        first.d.resolve(undefined);
        await flush();
        expect(world.cookies.clearAll).not.toHaveBeenCalled();
        second.d.resolve(undefined);

        const result = await world.clock.settle(p);
        await world.clock.settle(q);
        expect(result).toEqual({ok: true, before: 3, after: 0});
        expect(world.cookies.clearAll).toHaveBeenCalledTimes(1);
        const [useWebKit] = world.cookies.clearAll.mock.calls[0];
        if (os === 'ios') {
            expect(useWebKit).toBe(true);
        } else {
            expect(useWebKit).not.toBe(true);
        }
        expect(world.events.indexOf(`store:${PURGE_KEY}`)).toBeLessThan(world.events.indexOf('drop'));
        expect(world.events.lastIndexOf('drop')).toBeLessThan(world.events.indexOf('clear'));
        expect(world.events.lastIndexOf('count')).toBeGreaterThan(world.events.indexOf('clear'));
        expect(world.events.lastIndexOf(`store:${PURGE_KEY}`)).toBeGreaterThan(world.events.lastIndexOf('count'));
        expect(mark(world)).toBeNull();
        expect(logs()).toContain('K-279: purge reason=logout before=3 after=0 result=ok');
    });

    it('入れ物が捨て終わらなくても 1000ms で先へ進む', async () => {
        const world = makeWorld();
        const {purge, logs} = load(world);
        addDrop(purge, world);

        const p = purge.purgeAll('logout');
        await flush();
        await world.clock.advance(999);
        expect(world.cookies.clearAll).not.toHaveBeenCalled();
        await world.clock.advance(1);
        await world.clock.settle(p);
        expect(world.cookies.clearAll).toHaveBeenCalledTimes(1);
        expect(logs()).toContain('K-279: drop timeout');
    });
});

describe('UT-42 消去の失敗（GA-6）', () => {
    const fail = async () => {
        throw new Error('failed');
    };

    type Row = {
        name: string;
        arrange: (world: any) => () => void;
        ok: boolean;
        after?: number;
        markLeft: boolean;
    };
    const rows: Row[] = [
        {
            name: '印の書き込みが例外 → 消去は続く',
            arrange: (world) => {
                world.store.store.mockImplementation(async (key: string, value: unknown) => {
                    if (key === PURGE_KEY && value !== null) {
                        throw new Error('write failed');
                    }
                    return world.store.write(key, value);
                });
                return () => world.store.store.mockImplementation(world.store.write);
            },
            ok: true,
            markLeft: false,
        },
        {
            name: '消すのが例外 → 失敗・印が残る',
            arrange: (world) => {
                world.cookies.clearAll.mockImplementation(fail);
                return () => world.cookies.clearAll.mockImplementation(world.cookies.clear);
            },
            ok: false,
            markLeft: true,
        },
        {
            name: '消した後も1件 → 失敗・印が残る',
            arrange: (world) => {
                world.cookies.jar.leftover = ['x'];
                return () => {
                    world.cookies.jar.leftover = [];
                    world.cookies.jar.all = [];
                };
            },
            ok: false,
            after: 1,
            markLeft: true,
        },
        {
            name: '数えるのが例外 → 失敗・印が残る',
            arrange: (world) => {
                const normal = world.cookies.getAll.getMockImplementation();
                world.cookies.getAll.mockImplementation(fail);
                return () => world.cookies.getAll.mockImplementation(normal);
            },
            ok: false,
            after: -1,
            markLeft: true,
        },
        {
            name: '印を下ろすのが例外 → 成功扱い',
            arrange: (world) => {
                world.store.store.mockImplementation(async (key: string, value: unknown) => {
                    if (key === PURGE_KEY && value === null) {
                        throw new Error('write failed');
                    }
                    return world.store.write(key, value);
                });
                return () => world.store.store.mockImplementation(world.store.write);
            },
            ok: true,
            markLeft: true,
        },
    ];

    it.each(rows)('$name', async ({arrange, ok, after, markLeft}) => {
        const world = makeWorld();
        world.cookies.jar.all = ['a', 'b', 'c'];
        const {purge, logs} = load(world);
        const repair = arrange(world);

        const result = await world.clock.settle(purge.purgeAll('logout'));
        expect(result.ok).toBe(ok);
        if (after !== undefined) {
            expect(result.after).toBe(after);
        }
        expect(mark(world) !== null).toBe(markLeft);
        if (after === 1) {
            expect(logs()).toContain('K-279: purge reason=logout before=3 after=1 result=ng');
        }
        if (ok && !markLeft) {
            expect(logs()).toContain('K-279: purge mark failed');
            return;
        }

        // 次の確かめで消し直して印が下りる。成功扱いで印だけ残った場合は、次の起動（作り直し）で確かめる
        repair();
        world.cookies.clearAll.mockClear();
        const next = ok ? load(world).purge : purge;
        await expect(world.clock.settle(next.ensureClean())).resolves.toBe(true);
        expect(world.cookies.clearAll).toHaveBeenCalledTimes(1);
        expect(mark(world)).toBeNull();
    });
});

describe('UT-43 ensureClean（GA-6・§6.3・D-79）', () => {
    it('印が無ければ消さない', async () => {
        const world = makeWorld();
        const {purge} = load(world);

        await expect(world.clock.settle(purge.ensureClean())).resolves.toBe(true);
        expect(world.cookies.clearAll).not.toHaveBeenCalled();
    });

    it('印があれば、解決の前に消去が走る', async () => {
        const world = makeWorld({global: {[PURGE_KEY]: {v: 1, origins: []}}});
        const gate = deferred();
        world.cookies.clearAll.mockImplementation(() => gate.promise.then(world.cookies.clear));
        const {purge} = load(world);

        let done = false;
        const p = purge.ensureClean().then((v: boolean) => {
            done = true;
            return v;
        });
        await flush();
        expect(world.cookies.clearAll).toHaveBeenCalledTimes(1);
        expect(done).toBe(false);
        gate.resolve(undefined);
        await expect(world.clock.settle(p)).resolves.toBe(true);
    });

    it('前の消去が失敗（印はメモリだけ）でも消し直す', async () => {
        const world = makeWorld();
        world.store.store.mockImplementation(async () => {
            throw new Error('write failed');
        });
        world.cookies.clearAll.mockImplementation(async () => {
            throw new Error('clear failed');
        });
        const {purge} = load(world);
        await world.clock.settle(purge.purgeAll('logout'));
        expect(mark(world)).toBeNull();

        world.store.store.mockImplementation(world.store.write);
        world.cookies.clearAll.mockImplementation(world.cookies.clear);
        world.cookies.clearAll.mockClear();
        await expect(world.clock.settle(purge.ensureClean())).resolves.toBe(true);
        expect(world.cookies.clearAll).toHaveBeenCalledTimes(1);
    });

    it('印が読めない時は「印あり」と扱う', async () => {
        const world = makeWorld();
        world.store.load.mockImplementation(async (key: string) => {
            if (key === PURGE_KEY) {
                throw new Error('read failed');
            }
            return world.store.read(key);
        });
        const {purge} = load(world);

        await world.clock.settle(purge.ensureClean());
        expect(world.cookies.clearAll).toHaveBeenCalledTimes(1);
    });
});

describe('UT-44 確かめる先（GA-6・§6.3・D-79。Android）', () => {
    const SEED = {[URLS_KEY]: {[S]: B2, [S2]: B}, [PURGE_KEY]: {v: 1, origins: [OLD]}};
    const TARGETS = [`${B2}/`, 'https://x.test/', `${B}/`, OLD];

    const run = async (world: any) => {
        const {store, purge, logs} = load(world);
        await store.loadRemembered();
        const result = await world.clock.settle(purge.ensureClean());
        return {result, logs};
    };
    const asked = (world: any) => [...new Set(world.cookies.get.mock.calls.map((c: unknown[]) => c[0]))].sort();

    it('① 覚えた土台（パスつき）と origin と、印に書いてあった先の全部を見る。全部 0 件なら成功', async () => {
        const world = makeWorld({os: 'android', global: SEED});
        const {result} = await run(world);

        expect(result).toBe(true);
        expect(asked(world)).toEqual([...TARGETS].sort());
        expect(mark(world)).toBeNull();
    });

    it('② パスつきの先だけに1件残れば失敗（印の先は持ち越す）', async () => {
        const world = makeWorld({os: 'android', global: SEED});
        world.cookies.jar.leftoverByUrl = {[`${B2}/`]: ['a']};
        const {result, logs} = await run(world);

        expect(result).toBe(false);
        expect(logs().some((l) => l.includes('after=1 result=ng'))).toBe(true);
        expect(mark(world).origins).toContain(OLD);
    });

    it('③ 1つの先が例外なら失敗', async () => {
        const world = makeWorld({os: 'android', global: SEED});
        world.cookies.get.mockImplementation(async (url: string) => {
            if (url === 'https://x.test/') {
                throw new Error('get failed');
            }
            return {};
        });
        const {result} = await run(world);

        expect(result).toBe(false);
        expect(mark(world)).not.toBeNull();
    });

    it('④ 確かめる先が0件なら失敗（何も見ずに 0 と言わない）', async () => {
        const world = makeWorld({os: 'android', global: {[PURGE_KEY]: {v: 1, origins: []}}});
        const {result} = await run(world);

        expect(result).toBe(false);
        expect(mark(world)).not.toBeNull();
    });

    it('⑤ iPhone は先が0件でも、0 件なら成功', async () => {
        const world = makeWorld({os: 'ios', global: {[PURGE_KEY]: {v: 1, origins: []}}});
        const {result} = await run(world);

        expect(result).toBe(true);
        expect(mark(world)).toBeNull();
    });
});

describe('UT-45 purgeEmbedsForLogout（FR-13・§6.5）', () => {
    const setup = async () => {
        const world = makeWorld({os: 'ios', global: {[URLS_KEY]: {[S]: B2}}});
        const loaded = load(world);
        await loaded.store.loadRemembered();
        loaded.net.set(S, {version: 1, redmine_url: B2, redmine_user_id: 7, total: '2'});
        loaded.store.refresh(S, 'connect');
        await flush();
        expect(loaded.store.getHomeState(S)).toMatchObject({serverUserId: 7, total: '2'});
        return {world, ...loaded};
    };

    it.each([true, false])('① removeServer=%s: 番号・件数は呼んだ直後に空。確かめる先に入れた後で、削除の時だけ行を消す', async (removeServer) => {
        const {world, store, purge} = await setup();

        const p = purge.purgeEmbedsForLogout(S, removeServer);
        expect(store.getHomeState(S).serverUserId).toBeUndefined();
        expect(store.getHomeState(S).total).toBeUndefined();
        await world.clock.settle(p);

        expect(world.store.store).toHaveBeenCalledWith(PURGE_KEY, {v: 1, origins: expect.arrayContaining([`${B2}/`])});
        expect(Object.prototype.hasOwnProperty.call(world.store.map.get(URLS_KEY) || {}, S)).toBe(!removeServer);
    });

    it('② 消すのが解けなくても 5000ms で返る（タイマーを残さない・印は残る）', async () => {
        const {world, purge} = await setup();
        world.cookies.clearAll.mockImplementation(() => new Promise(() => undefined));

        let done = false;
        purge.purgeEmbedsForLogout(S, false).then(() => {
            done = true;
        });
        await world.clock.advance(4999);
        expect(done).toBe(false);
        await world.clock.advance(1);
        expect(done).toBe(true);
        expect(world.clock.pending()).toBe(0);
        expect(mark(world)).not.toBeNull();
    });

    it('③ 消すのが例外でも、例外を外へ出さない', async () => {
        const {world, purge} = await setup();
        world.cookies.clearAll.mockImplementation(async () => {
            throw new Error('clear failed');
        });

        await expect(world.clock.settle(purge.purgeEmbedsForLogout(S, false))).resolves.toBeUndefined();
    });
});
