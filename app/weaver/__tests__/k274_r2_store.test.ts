// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-274 R2 単体テスト K274-R2-UT-02: 置き場 ReadReceiptStore（N-2。本物）。
// 守るもの: 「増える向きだけ」（S-9・NFR-01）・不正な値と上限超を入れない・要求していない ID に値を作らない・閉じた後は入れない（I-2）。
// 設計: K274_R2_単体テスト設計.md §2 UT-R2-02（必要性レビュー N-R2-01・02 で ⑦⑧ は削除＝欠番）、K274_R2_詳細設計書.md §4.2。
// 行ごとに別のチャンネル ID を使う（入れ物を持ち越さない）。①は変異を掛けない（M-1 欠番）が、応答の順が入れ替わる競合は実機で再現できないので Red・Green で一度は見る。

import {ReadReceiptStore} from '../read_receipt/store';

const {postId, newChannelId} = require('./k274_fakes.cjs');

const S = 'https://weaver.example.test';
const A = postId(1);
const B = postId(2);
const C = postId(3);
const X = postId(9);

const open = () => {
    const ch: string = newChannelId();
    ReadReceiptStore.open(S, ch, false);
    return ch;
};

describe('K274-R2-UT-02 置き場（ReadReceiptStore）', () => {
    it('K274-R2-UT-02 ① 3 の後に 2 → 3 のまま（下がらない）', () => {
        const ch = open();
        ReadReceiptStore.apply(S, ch, [A], {[A]: 3});
        ReadReceiptStore.apply(S, ch, [A], {[A]: 2});

        expect(ReadReceiptStore.getCount(S, ch, A)).toBe(3);
    });

    it('K274-R2-UT-02 ② 値なしの A に 1 → 1', () => {
        const ch = open();
        ReadReceiptStore.apply(S, ch, [A], {[A]: 1});

        expect(ReadReceiptStore.getCount(S, ch, A)).toBe(1);
    });

    it.each<[string, unknown]>([
        ['③-1 文字列 "3"', '3'],
        ['③-2 負の数 -1', -1],
        ['③-3 小数 1.5', 1.5],
        ['③-4 2^53（上限 READ_MAX_COUNT 超の代表。整数なので上限の検査だけが止める）', Number.MAX_SAFE_INTEGER + 1],
    ])('K274-R2-UT-02 %s → 入らない（値なしのまま）', (_name, bad) => {
        const ch = open();
        ReadReceiptStore.apply(S, ch, [A], {[A]: bad});

        expect(ReadReceiptStore.getCount(S, ch, A)).toBeUndefined();
    });

    it('K274-R2-UT-02 ④ 要求 [A,B,C]・counts={A:2}（B は事前に 1）→ A=2・B=1（変わらない・NaN にならない）・C=値なし', () => {
        const ch = open();
        ReadReceiptStore.apply(S, ch, [B], {[B]: 1});
        ReadReceiptStore.apply(S, ch, [A, B, C], {[A]: 2});

        expect(ReadReceiptStore.getCount(S, ch, A)).toBe(2);
        expect(ReadReceiptStore.getCount(S, ch, B)).toBe(1);
        expect(ReadReceiptStore.getCount(S, ch, C)).toBeUndefined();
    });

    it('K274-R2-UT-02 ⑤ 要求 [A]・counts={A:2, X:5} → A=2・X=値なし（要求していない ID は入らない）', () => {
        const ch = open();
        ReadReceiptStore.apply(S, ch, [A], {[A]: 2, [X]: 5});

        expect(ReadReceiptStore.getCount(S, ch, A)).toBe(2);
        expect(ReadReceiptStore.getCount(S, ch, X)).toBeUndefined();
    });

    it('K274-R2-UT-02 ⑥ close の後の apply → 何も入らない・投げない', () => {
        const ch = open();
        ReadReceiptStore.close(S, ch);

        expect(() => ReadReceiptStore.apply(S, ch, [A], {[A]: 2})).not.toThrow();
        expect(ReadReceiptStore.getCount(S, ch, A)).toBeUndefined();
    });
});
