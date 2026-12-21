// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-274 R2 単体テスト K274-R2-UT-04 ①②: isReadReceiptTarget・pickTargetIds（N-1 app/weaver/read_receipt/rules.ts）。
// 守るもの: 他人の投稿・形の合わない ID を送らない／出さない（FR-02・I-7・D-10）。形の合わない ID を1つでも送ると要求全体が 400 になり、アプリは 5 分やめる。
// 設計: K274_R2_単体テスト設計.md §2 UT-R2-04 ①②、K274_R2_詳細設計書.md §4.1 の表（7条件を1つずつ外した入力）。
// 陽性対照: ② が「正しい投稿は通す」を兼ねる（常に偽を返す実装は ② で落ちる）。

import {isReadReceiptTarget, pickTargetIds} from '../read_receipt/rules';

const {postId, fakePost, ME, OTHER} = require('./k274_fakes.cjs');

describe('K274-R2-UT-04 対象の投稿（rules）', () => {
    it.each<[string, Record<string, unknown>]>([
        ['①-1 他人の投稿（userId が自分でない）', {userId: OTHER}],
        ['①-2 返信（rootId が空でない）', {rootId: postId(99)}],
        ['①-3 種別が通常でない（system_join_channel）', {type: 'system_join_channel'}],
        ['①-4 Webhook の投稿（props.from_webhook=true）', {props: {from_webhook: 'true'}}],
        ['①-5 送信中（pendingPostId が自分の id。ID の形は正しい）', {pendingPostId: postId(1)}],
        ['①-6 削除済み（deleteAt が 0 でない）', {deleteAt: 1234}],
        ['①-7 ID の形が合わない（25 文字。他は正常）', {id: 'a'.repeat(25)}],
    ])('K274-R2-UT-04 %s → 偽（1条件だけ外した入力）', (_name, over) => {
        expect(isReadReceiptTarget(fakePost(over), ME)).toBe(false);
    });

    it('K274-R2-UT-04 ② 自分の対象 25 件（作成時刻はばらばらの並び）＋他人の投稿 3 件 → 作成時刻の新しい順の 20 件・他人の ID を含まない', () => {
        // 作成時刻 i*7 mod 25（7 と 25 は互いに素なので 0..24 の並べ替え）
        const mine = Array.from({length: 25}, (_v, i) => fakePost({id: postId(i + 1), createAt: 2000000 + (((i * 7) % 25) * 1000)}));
        const others = [1, 2, 3].map((n) => fakePost({id: postId(100 + n), userId: OTHER, createAt: 9000000 + n}));
        const expected = [...mine].sort((a, b) => b.createAt - a.createAt).slice(0, 20).map((p) => p.id);

        const ids: string[] = pickTargetIds([...others.slice(0, 1), ...mine, ...others.slice(1)], ME);

        expect(ids).toEqual(expected);
        expect(ids).toHaveLength(20);
        others.forEach((o) => expect(ids).not.toContain(o.id));
    });
});
