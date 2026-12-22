// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-274 R2 単体テスト K274-R2-UT-04 ③-1・④、K274-R2-UT-05: 表示の部品 WeaverReadReceipt（N-6 app/weaver/components/read_receipt.tsx）。
// 守るもの: 1対1でないチャンネルはサーバーが返した 0 を「既読 0」と出す・応答前と1対1の 0 は出さない・誤って「既読」と出さない（FR-01）・他人の投稿に出さない（FR-02・D-10）・`{count}` を残さない（D-07）・
//          値の読み取りが投げても、その行が出ないだけで描画全体は落ちない（NFR-08・S-13・I-4）。
// 設計: K274_R2_単体テスト設計.md §2 UT-R2-04 ③-1・④・UT-R2-05（必要性レビュー N-R2-06 で ③-2〔場所がスレッド〕は削除＝欠番。実機 V-04）、
//      K274_R2_詳細設計書.md §3.3（props・ReadReceiptStore.getCount はオブジェクト経由）・§4.7。
// 置き場は本物。文言そのものの確認は実機（V-01・V-02）。

import {act, render} from '@testing-library/react-native';
import React from 'react';
import {View} from 'react-native';

import {Preferences, Screens} from '@constants';
import {renderWithIntl} from '@test/intl-test-helper';

import WeaverReadReceipt from '../components/read_receipt';
import {ReadReceiptStore} from '../read_receipt/store';

import type PostModel from '@typings/database/models/servers/post';

const {postId, fakePost, newChannelId, ME, OTHER} = require('./k274_fakes.cjs');
const support = require('./weaver_test_support.cjs');

const SERVER = 'https://weaver.example.test';
const theme = Preferences.THEMES.denim;
const idOf = (id: string) => `weaver.read_receipt.${id}`;

const receipt = (post: PostModel) => (
    <WeaverReadReceipt
        key={post.id}
        serverUrl={SERVER}
        theme={theme}
        currentUserId={ME}
        location={Screens.CHANNEL}
        post={post}
    />
);

afterEach(() => {
    jest.restoreAllMocks();
});

describe('K274-R2-UT-04 表示の部品（WeaverReadReceipt）', () => {
    it('K274-R2-UT-04 ③-1 対象の投稿 P1（応答に無い）と P2（値 1）をチャンネルで描く → P2 の testID が1つだけ（P1 は何も出ない）・文字に { } が残らない', () => {
        const ch: string = newChannelId();
        const P1 = fakePost({id: postId(1), channelId: ch});
        const P2 = fakePost({id: postId(2), channelId: ch});
        ReadReceiptStore.open(SERVER, ch, false);
        ReadReceiptStore.apply(SERVER, ch, [P1.id, P2.id], {[P2.id]: 1});

        const screen = renderWithIntl(<View>{receipt(P1)}{receipt(P2)}</View>);

        expect(screen.queryAllByTestId(/^weaver\.read_receipt\./)).toHaveLength(1);
        expect(screen.queryByTestId(idOf(P2.id))).not.toBeNull();
        expect(screen.queryByTestId(idOf(P1.id))).toBeNull();
        const text: string = support.nodeText(screen.toJSON());
        expect(text).not.toMatch(/[{}]/);
        screen.unmount();
    });

    it('K274-R2-UT-04 ④ 他人の投稿 Q の ID に値 1 が入っている → 何も描かれない（他人の投稿には出さない）', () => {
        const ch: string = newChannelId();
        const Q = fakePost({id: postId(5), userId: OTHER, channelId: ch});
        ReadReceiptStore.open(SERVER, ch, false);
        ReadReceiptStore.apply(SERVER, ch, [Q.id], {[Q.id]: 1});

        const screen = renderWithIntl(receipt(Q));

        expect(screen.queryByTestId(idOf(Q.id))).toBeNull();
        expect(screen.toJSON()).toBeNull();
        screen.unmount();
    });
});

describe('K274-R2-UT-07 既読 0 人の表示', () => {
    it.each<[string, boolean, string]>([
        ['1対1でない → 「既読 0」（読み上げ「既読 0人」）', false, '既読 0'],
        ['1対1 → 何も出ない', true, ''],
    ])('K274-R2-UT-07 応答前は何も出ない・サーバーが 0 を返した後: %s', (_name, isDirect, expected) => {
        const ch: string = newChannelId();
        const P1 = fakePost({id: postId(1), channelId: ch});
        ReadReceiptStore.open(SERVER, ch, isDirect);
        const screen = renderWithIntl(receipt(P1), {locale: 'ja'});
        expect(screen.toJSON()).toBeNull();

        act(() => ReadReceiptStore.apply(SERVER, ch, [P1.id], {[P1.id]: 0}));

        if (expected) {
            expect(support.nodeText(screen.toJSON())).toBe(expected);
            expect(screen.getByTestId(idOf(P1.id)).props.accessibilityLabel).toBe('既読 0人');
        } else {
            expect(screen.toJSON()).toBeNull();
        }
        screen.unmount();
    });
});

describe('K274-R2-UT-05 部品の境界', () => {
    it('K274-R2-UT-05 getCount が P1 のときだけ投げる → P1 の行は何も出ない・P2 の行は出る・描画全体は例外を投げない', () => {
        const ch: string = newChannelId();
        const P1 = fakePost({id: postId(1), channelId: ch});
        const P2 = fakePost({id: postId(2), channelId: ch});
        ReadReceiptStore.open(SERVER, ch, false);
        ReadReceiptStore.apply(SERVER, ch, [P1.id, P2.id], {[P1.id]: 1, [P2.id]: 1});

        const real = ReadReceiptStore.getCount.bind(ReadReceiptStore);
        jest.spyOn(ReadReceiptStore, 'getCount').mockImplementation((server: string, channel: string, id: string) => {
            if (id === P1.id) {
                throw new Error('getCount failure for P1');
            }
            return real(server, channel, id);
        });
        jest.spyOn(console, 'error').mockImplementation(() => undefined); // React が出す境界のエラー出力はこの行だけ黙らせる

        let screen: ReturnType<typeof render> | undefined;
        expect(() => {
            screen = renderWithIntl(<View>{receipt(P1)}{receipt(P2)}</View>);
        }).not.toThrow();

        expect(screen!.queryByTestId(idOf(P1.id))).toBeNull();
        expect(screen!.queryByTestId(idOf(P2.id))).not.toBeNull();
        screen!.unmount();
    });
});
