// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-274 R3 単体テスト K274-R3-UT-A1・A2: スレッド画面では自分の返信にも既読を出し、チャンネル画面は変えない。
// 守るもの: FR-R3-01（スレッド画面の自分の返信）・FR-R3-05（チャンネル画面の返信は今までどおり出さない）。
// 設計: K274_R3_スレッド既読_設計.md v0.2 §6.1（N-1・N-4）・§10.2。
// 置き場は本物。スレッドのキーは設計の式 `${channelId}:${rootId}` をそのまま書く（実装の threadScope から作らない）。

import React from 'react';

import {Preferences, Screens} from '@constants';
import {renderWithIntl} from '@test/intl-test-helper';

import WeaverReadReceipt from '../components/read_receipt';
import {isReadReceiptTarget} from '../read_receipt/rules';
import {ReadReceiptStore} from '../read_receipt/store';

import type PostModel from '@typings/database/models/servers/post';

const {postId, fakePost, newChannelId, ME, OTHER} = require('./k274_fakes.cjs');
const support = require('./weaver_test_support.cjs');

const SERVER = 'https://weaver.example.test';
const theme = Preferences.THEMES.denim;
const idOf = (id: string) => `weaver.read_receipt.${id}`;
const ROOT_ID = postId(100);

const reply = (over: Partial<PostModel> = {}): PostModel => fakePost({id: postId(1), rootId: ROOT_ID, ...over});

// 置き場の key に、投稿の既読の人数 2 を入れる
const putCount = (key: string, id: string) => {
    ReadReceiptStore.open(SERVER, key, false);
    ReadReceiptStore.apply(SERVER, key, [id], {[id]: 2});
};

const renderAt = (location: string, post: PostModel) => renderWithIntl(
    <WeaverReadReceipt
        serverUrl={SERVER}
        theme={theme}
        currentUserId={ME}
        location={location}
        post={post}
    />,
    {locale: 'ja'},
);

describe('K274-R3-UT-A1 対象の判定（isReadReceiptTarget）', () => {
    it.each([
        ['自分の返信・返信を許す', ME, true, true],
        ['自分の返信・指定なし（チャンネル画面）', ME, undefined, false],
        ['他人の返信・返信を許す', OTHER, true, false],
    ] as const)('K274-R3-UT-A1 %s', (_name, userId, allowReplies, expected) => {
        const post = reply({userId});

        const actual = allowReplies === undefined ? isReadReceiptTarget(post, ME) : isReadReceiptTarget(post, ME, allowReplies);

        expect(actual).toBe(expected);
    });
});

describe('K274-R3-UT-A2 表示の部品（画面の出し分け）', () => {
    it('K274-R3-UT-A2 ① スレッド画面の自分の返信・スレッドのキーの値 2 → 「既読 2」が出る', () => {
        const ch: string = newChannelId();
        const post = reply({channelId: ch});
        putCount(`${ch}:${ROOT_ID}`, post.id);

        const screen = renderAt(Screens.THREAD, post);

        expect(screen.queryByTestId(idOf(post.id))).not.toBeNull();
        expect(support.nodeText(screen.toJSON())).toBe('既読 2');
        screen.unmount();
    });

    it('K274-R3-UT-A2 ② 同じ返信をチャンネル画面で描く・チャンネルのキーの値 2 → 何も出ない', () => {
        const ch: string = newChannelId();
        const post = reply({channelId: ch});
        putCount(ch, post.id);

        const screen = renderAt(Screens.CHANNEL, post);

        expect(screen.queryByTestId(idOf(post.id))).toBeNull();
        screen.unmount();
    });
});
