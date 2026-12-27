// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: 通知を開いた後、ボットとの DM の稟議のリンクを重ね画面で開く（詳細設計 §8.2）。
// どこで失敗しても会話が開いたままになるだけ（今までどおり）。例外は外へ出さない。

import {General, Screens} from '@constants';
import DatabaseManager from '@database/manager';
import {getChannelById} from '@queries/servers/channel';
import {getPostById} from '@queries/servers/post';
import {getCurrentChannelId} from '@queries/servers/system';
import {getUserById} from '@queries/servers/user';
import {NavigationStore} from '@store/navigation_store';
import {logInfo} from '@utils/log';

import {embedDeps, embedSupported} from './deps';
import {getHomeState, waitUntilKnown} from './home_store';
import {openEmbedOverlay} from './open';
import {extractHttpsUrls, isApprovalLink, NOTIFY_DEDUPE_MS, NOTIFY_WAIT_MS} from './rules';

import type {Database} from '@nozbe/watermelondb';

const SCREEN_POLL_MS = 200;

// 直近に扱った投稿（起動の経路と通知の経路の両方が同じ通知で来ても1回。D-76）
let handled: {postId: string; at: number} | undefined;

const sleep = (ms: number) => new Promise<void>((resolve) => {
    embedDeps.setTimeout(resolve, ms);
});

// 会話が画面に出ているか。タブレットの会話は一覧の画面の中に出る
const isConversationShown = async (database: Database, channelId: string) => {
    const screen = NavigationStore.getVisibleScreen();
    if (screen === Screens.THREAD) {
        return true;
    }
    if (screen !== (embedDeps.isTablet() ? Screens.CHANNEL_LIST : Screens.CHANNEL)) {
        return false;
    }
    return (await getCurrentChannelId(database)) === channelId;
};

const openApproval = async (serverUrl: string, payload: NotificationData | undefined, startedAt: number) => {
    const postId = payload?.post_id;
    const channelId = payload?.channel_id;
    if (!postId || !channelId) {
        return;
    }
    const {database} = DatabaseManager.getServerDatabaseAndOperator(serverUrl);
    const channel = await getChannelById(database, channelId);
    if (channel?.type !== General.DM_CHANNEL) {
        return;
    }
    const post = await getPostById(database, postId);
    if (!post) {
        logInfo('K-279: notify post missing');
        return;
    }
    const author = await getUserById(database, post.userId);
    if (!author?.isBot) {
        return;
    }
    const urls = extractHttpsUrls(post.message);
    if (!urls.length) {
        return;
    }

    const remaining = () => NOTIFY_WAIT_MS - (embedDeps.now() - startedAt);
    let shown = await isConversationShown(database, channelId);
    while (!shown && remaining() > 0) {
        // eslint-disable-next-line no-await-in-loop
        await sleep(SCREEN_POLL_MS);
        // eslint-disable-next-line no-await-in-loop
        shown = await isConversationShown(database, channelId);
    }
    if (!shown || remaining() < 0 || !await waitUntilKnown(serverUrl, remaining())) {
        return;
    }

    // 土台は状態ができてから決まる（終了からの起動では、口の答えが後から来る）
    const {baseUrl} = getHomeState(serverUrl);
    const url = baseUrl ? urls.find((candidate) => isApprovalLink(candidate, baseUrl)) : undefined;
    if (!url) {
        return;
    }

    // 開く直前に確かめて覚える。先に覚えると、途中で終わった経路が後の経路まで止める（D-95）
    const now = embedDeps.now();
    if (handled?.postId === postId && now - handled.at < NOTIFY_DEDUPE_MS) {
        return;
    }
    handled = {postId, at: now};
    await openEmbedOverlay(serverUrl, url);
};

export const openApprovalAfterNotification = async (
    serverUrl: string,
    payload: NotificationData | undefined,
    result: {error?: unknown} | undefined,
): Promise<void> => {
    try {
        if (!embedSupported() || result?.error) {
            return;
        }
        await openApproval(serverUrl, payload, embedDeps.now());
    } catch {
        // 会話が開いたままになる
    }
};

// 終了からの起動。pending は起動の処理の戻り値（Promise でないことがある）
export const openApprovalAfterLaunch = async (
    serverUrl: string,
    payload: NotificationData | undefined,
    pending: unknown,
): Promise<void> => {
    try {
        if (!embedSupported()) {
            return;
        }
        const startedAt = embedDeps.now();
        await Promise.resolve(pending);
        await openApproval(serverUrl, payload, startedAt);
    } catch {
        // 会話が開いたままになる
    }
};
