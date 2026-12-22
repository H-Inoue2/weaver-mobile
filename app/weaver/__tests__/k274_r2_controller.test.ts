// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-274 R2 単体テスト K274-R2-UT-03: ReadReceiptController（N-4。React なし）。
// 守るもの: 古い応答を捨てる（I-3）・「やめる」の期限（S-6・Q-T06）・最短間隔で3契機が1回にまとまる（S-14・I-5）・15 分で止まる（I-8）・0 件の要求を送らない（D-T02）。
// 設計: K274_R2_単体テスト設計.md §2 UT-R2-03（必要性レビュー N-R2-03・04・05 で ①-2・②-3・③・④-2・⑥-2 は削除＝欠番）、K274_R2_詳細設計書.md §3.3・§4.4〜§4.6。
// 作り: `./client` は jest.mock（偽の fetchReadCounts。要求を {時刻・channelId・postIds} で記録し、応答は台本）、`./store` は本物。
// 時間は疑似時計（queueMicrotask・nextTick は偽物にしない＝K-275 の罠）。Math.random は 0 に固定。定数は名前で参照する（値を直書きしない）。
// 時刻 t0＝最初の要求の開始＝疑似時計の BASE。calls[i].t は BASE からの経過 ms。

import {fetchReadCounts} from '../read_receipt/client';
import {ReadReceiptController} from '../read_receipt/controller';
import {APP_MIN_INTERVAL, REPEAT_LIMIT, REPEAT_STAGES, STOP_EXPIRY} from '../read_receipt/rules';
import {ReadReceiptStore} from '../read_receipt/store';

import type PostModel from '@typings/database/models/servers/post';

const {postId, fakePost, newChannelId, expectedRequestTimes, ME, OTHER} = require('./k274_fakes.cjs');

jest.mock('../read_receipt/client', () => ({fetchReadCounts: jest.fn()}));

const SERVER = 'https://weaver.example.test';
const BASE = 1800000000000;
const MINUTE = 60 * 1000;

type Result = {kind: 'counts'; counts: Record<string, unknown>} | {kind: 'unsupported'} | {kind: 'stop'} | {kind: 'later'};
type Call = {t: number; channelId: string; postIds: string[]; resolve: (r: Result) => void};
type Reply = {after: number; result: Result} | 'hold';

let calls: Call[];
let script: (i: number) => Reply;
let controllers: Array<{dispose: () => void}>;

const tick = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const toTime = (ms: number) => tick(BASE + ms - Date.now());

// 自分の対象の投稿（n 番。createAt は n が大きいほど新しい）
const own = (n: number, createAt = BASE - 3000 + (n - 1) * 1000): PostModel => fakePost({id: postId(n), createAt});

const start = async (posts: PostModel[], isDirect = false) => {
    const channelId: string = newChannelId();
    const ctl = new ReadReceiptController(SERVER, channelId);
    controllers.push(ctl);
    ctl.setContext({me: ME, isDirect});
    ctl.setActive(true);
    ctl.setViewablePosts(posts);
    await tick(0);
    return {ctl, channelId};
};

beforeEach(() => {
    jest.useFakeTimers({doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'], now: BASE});
    jest.spyOn(Math, 'random').mockReturnValue(0);
    calls = [];
    controllers = [];
    script = () => 'hold';
    (fetchReadCounts as jest.Mock).mockImplementation((_server: string, channelId: string, postIds: string[]) => new Promise<Result>((resolve) => {
        const call: Call = {t: Date.now() - BASE, channelId, postIds: [...postIds], resolve};
        calls.push(call);
        const reply = script(calls.length - 1);
        if (reply !== 'hold') {
            setTimeout(() => resolve(reply.result), reply.after);
        }
    }));
});

afterEach(() => {
    controllers.forEach((c) => c.dispose());
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe('K274-R2-UT-03 制御（ReadReceiptController）', () => {
    it('K274-R2-UT-03 ①-1 reset: 古い応答 R1 は、置き場が開き直された後でも捨てる（最後の getCount＝R2 の 1。照合が無いと R1 の 3 が入る）。reset の後は値なし・要求 0 回', async () => {
        const A = postId(1);
        script = (i) => (i === 1 ? {after: 10, result: {kind: 'counts', counts: {[A]: 1}}} : 'hold'); // 疑似時計の中で作った 0ms の時計は 1ms になる（sinon）ので、10ms で返す
        const {ctl, channelId} = await start([own(1)]);
        expect(calls).toHaveLength(1); // R1（応答は握る）

        await toTime(1000);
        ctl.reset();
        ctl.setActive(true);
        await toTime(APP_MIN_INTERVAL); // 前の要求の開始＋最短間隔で R2
        expect(calls).toHaveLength(2);
        await tick(10);
        expect(ReadReceiptStore.getCount(SERVER, channelId, A)).toBe(1);

        calls[0].resolve({kind: 'counts', counts: {[A]: 3}}); // 古い応答 R1
        await tick(0);
        expect(ReadReceiptStore.getCount(SERVER, channelId, A)).toBe(1);

        ctl.reset();
        expect(ReadReceiptStore.getCount(SERVER, channelId, A)).toBeUndefined();
        const before = calls.length;
        await tick(15 * MINUTE);
        expect(calls).toHaveLength(before);
    });

    // ②: 応答は要求の 2000ms 後に stop。期限の起点は「応答を処理した時刻 t1」（要求の開始 t0 なら ②-1 の時刻は期限の後になり要求が出て破れる）
    describe('②「やめる」の期限（起点＝応答を処理した時刻 t1＝t0＋2000）', () => {
        const T1 = 2000;
        const setup = async () => {
            script = (i) => (i === 0 ? {after: T1, result: {kind: 'stop'}} : 'hold');
            const started = await start([own(1)]);
            await tick(T1); // stop の応答を処理
            expect(calls).toHaveLength(1);
            return started;
        };

        it('K274-R2-UT-03 ②-1 期限の −1ms の契機 → 追加の要求 0 回', async () => {
            const {ctl} = await setup();
            await toTime(T1 + STOP_EXPIRY - 1);
            ctl.setViewablePosts([own(1), own(2)]);
            await tick(20000);
            expect(calls).toHaveLength(1);
        });

        it('K274-R2-UT-03 ②-2 期限ちょうどの契機 → 追加の要求 1 回（期限ちょうどは通す）', async () => {
            const {ctl} = await setup();
            await toTime(T1 + STOP_EXPIRY);
            ctl.setViewablePosts([own(1), own(2)]);
            await tick(0);
            expect(calls).toHaveLength(2);
        });
    });

    it('K274-R2-UT-03 ④-1 失敗（later）の後、開始から 1/5・2/5・3/5 の契機3つは最短間隔の時刻に1回にまとまる。送る ID は自分の対象だけ・新しい順', async () => {
        const P1 = postId(1);
        script = (i) => {
            if (i === 0) {
                return {after: 100, result: {kind: 'later'}};
            }
            return i === 1 ? {after: 100, result: {kind: 'counts', counts: {[P1]: 1}}} : 'hold';
        };
        const noise: PostModel[] = [fakePost({id: postId(30), userId: OTHER}), fakePost({id: postId(31), pendingPostId: postId(31)})]; // 他人の投稿・送信中の自分の投稿
        const {ctl, channelId} = await start([own(1)]);
        expect(calls).toHaveLength(1);

        await toTime(Math.floor(APP_MIN_INTERVAL / 5));
        ctl.setViewablePosts([own(1), own(2), ...noise]);
        await toTime(Math.floor((APP_MIN_INTERVAL * 2) / 5));
        ctl.setViewablePosts([own(1), own(2), own(3), ...noise]);
        await toTime(Math.floor((APP_MIN_INTERVAL * 3) / 5));
        ctl.setViewablePosts([own(1), own(2), own(3), own(4), ...noise]);

        await toTime(APP_MIN_INTERVAL - 1);
        expect(calls).toHaveLength(1);
        await toTime(APP_MIN_INTERVAL);
        expect(calls).toHaveLength(2);
        expect(calls[1].t).toBe(APP_MIN_INTERVAL);
        expect(calls[1].postIds).toEqual([postId(4), postId(3), postId(2), postId(1)]);

        await tick(100);
        expect(ReadReceiptStore.getCount(SERVER, channelId, P1)).toBe(1);
    });

    it('K274-R2-UT-03 ⑥-1 グループ・契機なしで 20 分進める: 要求の回数は定数から計算した値・隣り合う間隔はすべて最短間隔以上・REPEAT_LIMIT 以後は 0 回', async () => {
        const A = postId(1);
        script = () => ({after: 0, result: {kind: 'counts', counts: {[A]: 1}}});
        await start([own(1, BASE)], false);
        await tick(20 * MINUTE);

        const times = calls.map((c) => c.t);
        const expected: number[] = expectedRequestTimes(REPEAT_STAGES, REPEAT_LIMIT);
        expect(expected.length).toBeGreaterThan(1);
        expect(times).toHaveLength(expected.length);
        times.slice(1).forEach((t, i) => {
            expect(t - times[i]).toBeGreaterThanOrEqual(APP_MIN_INTERVAL);
        });
        expect(times.filter((t) => t >= REPEAT_LIMIT)).toEqual([]);
    });

    it.each<[string, Record<string, unknown>]>([
        ['値なし（応答にその投稿が無い）', {}],
        ['0 人', {[postId(1)]: 0}],
    ])('K274-R2-UT-03 ⑧ 1対1・%s のあいだは取り直しを続ける', async (_name, counts) => {
        script = () => ({after: 10, result: {kind: 'counts', counts}});
        await start([own(1, BASE)], true);
        await tick(2 * MINUTE);

        expect(calls.length).toBeGreaterThan(1);
    });

    it('K274-R2-UT-03 ⑦ 見えている集合が自分の対象 → 他人の投稿だけに変わる: 要求はそれ以上出ない（合計 1 回。0 件の postIds を送らない）', async () => {
        script = (i) => (i === 0 ? {after: 100, result: {kind: 'later'}} : 'hold');
        const {ctl} = await start([own(1)]);
        expect(calls).toHaveLength(1);

        await toTime(1000);
        ctl.setViewablePosts([fakePost({id: postId(30), userId: OTHER})]);
        await tick(20 * MINUTE);

        expect(calls).toHaveLength(1);
        expect(calls.filter((c) => c.postIds.length === 0)).toEqual([]);
    });
});
