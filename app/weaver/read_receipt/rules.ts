// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-274 R2（既読表示・アプリ側）: 定数と、状態を持たない判定（詳細設計 §3.2・§4.1・§4.3・§4.5・§5.2）。
// R3（スレッド画面。K274_R3_スレッド既読_設計.md §6）: 返信を対象にする指定・置き場のキー・画面の判定。
// 端末DB・通信・時計・乱数には触れない。

import {Screens} from '@constants';
import {isPostPendingOrFailed} from '@utils/post';

import {getWeaverMessage} from '../messages';

import type PostModel from '@typings/database/models/servers/post';

export const READ_PLUGIN_ID = 'com.weaver.branding';
export const READ_COUNTS_PATH = '/api/v1/read_counts';

// 1回の要求に載せる投稿の数の上限（サーバー側 readMaxPosts と同じ）
export const READ_MAX_POSTS = 20;

// 要求の最短間隔（開始から数える）とずらしの幅
export const APP_MIN_INTERVAL = 5000;
export const APP_JITTER_MAX = 3000;

// 繰り返し: (経過の上限 ms, 間隔 ms) の並び。経過がその上限未満のあいだ、その間隔で繰り返す。
// 最小の間隔（10 秒）は APP_MIN_INTERVAL 以上（I-8）。
export const REPEAT_STAGES: ReadonlyArray<readonly [number, number]> = [
    [60000, 10000],
    [300000, 30000],
    [900000, 60000],
];
export const REPEAT_LIMIT = 900000;

// 「やめる」の期間・要求の時間切れ（サーバー側の上限は3秒。中継を含めて余裕を見る）
export const STOP_EXPIRY = 300000;
export const READ_REQUEST_TIMEOUT = 10000;

// 入口が受け付ける投稿 ID の形。1つでも外れると要求全体が 400 になる（D-10）
export const READ_ID_PATTERN = /^[a-z0-9]{26}$/;

// 置き場へ入れる人数の上限（入口は 200 件超のメンバーのチャンネルを対象外にする）
export const READ_MAX_COUNT = 200;

// 「既読」の文字の濃さ（WCAG 2.2 SC 1.4.3。詳細設計 §5.3）
export const READ_TEXT_OPACITY = 0.75;

export type ReadCountsResult =
    {kind: 'counts'; counts: Record<string, unknown>} |
    {kind: 'unsupported'} |
    {kind: 'stop'} |
    {kind: 'later'};

// 上流の描画の流れの中で例外を外へ出さない（I-4）
export const swallow = (fn: () => void) => {
    try {
        fn();
    } catch {
        // 何もしない（既読が出ないだけ）
    }
};

// 取得と表示で同じ判定を使う（§4.1）。返信はスレッド画面だけが対象にする（allowReplies）
export const isReadReceiptTarget = (post: PostModel, currentUserId: string | undefined, allowReplies = false): boolean => {
    if (!currentUserId || post.userId !== currentUserId) {
        return false;
    }
    if ((post.rootId && !allowReplies) || post.type !== '') {
        return false;
    }
    if (post.props?.from_webhook === 'true' || isPostPendingOrFailed(post) || post.deleteAt !== 0) {
        return false;
    }
    return READ_ID_PATTERN.test(post.id);
};

// 送る ID: 見えている自分の対象の投稿を作成時刻の新しい順に最大 READ_MAX_POSTS 件。重複は除く
export const pickTargetIds = (posts: PostModel[], currentUserId: string | undefined, allowReplies = false): string[] => {
    const seen = new Set<string>();
    const targets = posts.filter((post) => {
        if (!isReadReceiptTarget(post, currentUserId, allowReplies) || seen.has(post.id)) {
            return false;
        }
        seen.add(post.id);
        return true;
    });
    targets.sort((a, b) => b.createAt - a.createAt);
    return targets.slice(0, READ_MAX_POSTS).map((post) => post.id);
};

// 200 の本文を4種類のどれかに畳む（§4.3 の表）
export const parseReadCounts = (body: unknown): ReadCountsResult => {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        return {kind: 'later'};
    }
    const {unsupported, counts} = body as {unsupported?: unknown; counts?: unknown};
    if (unsupported === true) {
        return {kind: 'unsupported'};
    }
    if (typeof counts === 'object' && counts !== null && !Array.isArray(counts)) {
        return {kind: 'counts', counts: counts as Record<string, unknown>};
    }
    return {kind: 'later'};
};

// 失敗の分け方（§4.3）: 状態コードが 4xx は「やめる」。それ以外（5xx・通信の失敗・時間切れ・コードなし）は「あとで」
export const classifyFailure = (error: unknown): 'stop' | 'later' => {
    const status = typeof error === 'object' && error !== null ? (error as {status_code?: unknown}).status_code : undefined;
    return typeof status === 'number' && status >= 400 && status < 500 ? 'stop' : 'later';
};

// 繰り返しの間隔。経過が REPEAT_STAGES のどの段にも入らなければ null（繰り返さない）
export const repeatInterval = (elapsed: number): number | null => {
    const stage = REPEAT_STAGES.find(([until]) => elapsed < until);
    return stage ? stage[1] : null;
};

// 「チャンネル画面が一番上」: スマホは CHANNEL、タブレットは CHANNEL_LIST（V-14）
export const isChannelOnTop = (screen: string | undefined, isTablet: boolean): boolean => {
    return screen === Screens.CHANNEL || (isTablet && screen === Screens.CHANNEL_LIST);
};

// 「画面が一番上」: スレッドの制御はスレッド画面、それ以外はチャンネル画面で見る
export const isReceiptScreenOnTop = (screen: string | undefined, isTablet: boolean, inThread: boolean): boolean => {
    return inThread ? screen === Screens.THREAD : isChannelOnTop(screen, isTablet);
};

// スレッドの値の置き場のキー。チャンネル ID は英数字だけなので、チャンネルのキーと重ならない
export const threadScope = (channelId: string, rootId: string): string => `${channelId}:${rootId}`;

// 表示の文字と読み上げ。`{count}` は文言の仕組みが置き換えないので、ここで数字にする（D-07）。
// 1対1 は「既読」だけ（読み上げもその文字）。それ以外は「既読 N」と、読み上げ用の「既読 N人」。
export const readReceiptText = (locale: string, isDirect: boolean, count: number): {text: string; label?: string} => {
    if (isDirect) {
        return {text: getWeaverMessage(locale, 'weaver.read_receipt.read')};
    }
    const n = String(count);
    return {
        text: getWeaverMessage(locale, 'weaver.read_receipt.read_count').replace('{count}', n),
        label: getWeaverMessage(locale, 'weaver.read_receipt.read_count_a11y').replace('{count}', n),
    };
};
