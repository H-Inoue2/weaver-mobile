// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-274 R2（既読表示・アプリ側）: チャンネル画面から取得の制御へ画面の状態を渡す hook（詳細設計 §4.7）。
// チャンネル（サーバー URL × チャンネル ID）ごとに制御を1つ。変わったら古い方を dispose して作り直す。
// R3: スレッド画面の一覧も呼ぶ（threadRootId あり）。下のチャンネル画面の制御とは、置き場のキーを分けて別に持つ。
// 判断は制御（controller.ts）にあり、ここは渡すだけ。上流の描画の流れの中では、hook の呼び出しと ref の初期化以外は
// 例外を握って何もしない（I-4。hook の例外はチャンネル画面全体を落とす）。制御の入口は自分で例外を握るので、そのまま呼んでよい。
// 端末DB は、自分の利用者 ID とチャンネルの種別を1回ずつ読むだけ。書かない。

import {useCallback, useEffect, useRef} from 'react';

import {General} from '@constants';
import {useServerUrl} from '@context/server';
import DatabaseManager from '@database/manager';
import {useAppState, useIsTablet} from '@hooks/device';
import WebsocketManager from '@managers/websocket_manager';
import {getChannelById} from '@queries/servers/channel';
import {getCurrentUserId} from '@queries/servers/system';
import {useCurrentScreen} from '@store/navigation_store';

import {ReadReceiptController} from './controller';
import {isReceiptScreenOnTop, swallow, threadScope} from './rules';

import type PostModel from '@typings/database/models/servers/post';
import type {ViewToken} from 'react-native';
import type {Subscription} from 'rxjs';

// 準備の読み取り（自分の利用者 ID・チャンネルの種別）。取れなかったときは何もしない（そのチャンネルでは出ない）。
// 読み終えたとき、制御が作り直されていたら（cancelled）捨てる
const prepare = async (serverUrl: string, channelId: string, controller: ReadReceiptController, state: {cancelled: boolean}) => {
    const database = DatabaseManager.serverDatabases[serverUrl]?.database;
    if (!database) {
        return;
    }
    const [me, channel] = await Promise.all([getCurrentUserId(database), getChannelById(database, channelId)]);
    if (state.cancelled || !me || !channel) {
        return;
    }
    controller.setContext({me, isDirect: channel.type === General.DM_CHANNEL});
};

const createController = (serverUrl: string, channelId: string, state: {cancelled: boolean}, threadRootId?: string) => {
    try {
        const opts = threadRootId ? {scope: threadScope(channelId, threadRootId), allowReplies: true} : undefined;
        const controller = new ReadReceiptController(serverUrl, channelId, opts);
        prepare(serverUrl, channelId, controller, state).catch(() => undefined);
        return controller;
    } catch {
        return null;
    }
};

// 再接続: 購読した時点の最初の値は数えず、その後 'connected' に変わったとき
const watchConnection = (serverUrl: string, onConnected: () => void): Subscription | undefined => {
    let initial = true;
    try {
        return WebsocketManager.observeWebsocketState(serverUrl).subscribe((connection) => {
            if (initial) {
                initial = false;
                return;
            }
            if (connection === 'connected') {
                onConnected();
            }
        });
    } catch {
        return undefined;
    }
};

// 戻り値の関数は作り直されない。見えている投稿の報告（onViewableItemsChanged の引数）を受ける
export const useWeaverReadReceipts = (channelId: string, posts: PostModel[], threadRootId?: string): ((viewableItems: ViewToken[]) => void) => {
    const serverUrl = useServerUrl();
    const appState = useAppState();
    const screen = useCurrentScreen();
    const isTablet = useIsTablet();
    const controllerRef = useRef<ReadReceiptController | null>(null);

    const active = appState === 'active' && isReceiptScreenOnTop(screen, isTablet, Boolean(threadRootId));
    const inBackground = appState === 'background';
    const newestId = posts[0]?.id;
    const newestUserId = posts[0]?.userId;
    const newestCreateAt = posts[0]?.createAt;

    // 制御の作成と準備。以下の effect は、これより後に宣言する（同じ描画の中で、作成の後に動く）
    useEffect(() => {
        const state = {cancelled: false};
        const controller = createController(serverUrl, channelId, state, threadRootId);
        controllerRef.current = controller;

        return () => {
            state.cancelled = true;
            controller?.dispose();
            if (controllerRef.current === controller) {
                controllerRef.current = null;
            }
        };
    }, [serverUrl, channelId, threadRootId]);

    // 「アプリが active」かつ「この制御の画面（チャンネルかスレッド）が一番上」
    useEffect(() => {
        controllerRef.current?.setActive(active);
    }, [serverUrl, channelId, threadRootId, active]);

    // 背景に入ったら値を捨てる（inactive は取得を止めるだけで値は残す）
    useEffect(() => {
        if (inBackground) {
            controllerRef.current?.reset();
        }
    }, [serverUrl, channelId, threadRootId, inBackground]);

    useEffect(() => {
        const subscription = watchConnection(serverUrl, () => controllerRef.current?.onConnected());

        return () => subscription?.unsubscribe();
    }, [serverUrl, channelId, threadRootId]);

    // 同じチャンネルで他人の投稿を受けた（posts の先頭が変わった）
    useEffect(() => {
        if (newestId && newestUserId !== undefined && newestCreateAt !== undefined) {
            controllerRef.current?.onNewestPost({id: newestId, userId: newestUserId, createAt: newestCreateAt});
        }
    }, [serverUrl, channelId, threadRootId, newestId, newestUserId, newestCreateAt]);

    return useCallback((viewableItems: ViewToken[]) => {
        swallow(() => {
            const visible: PostModel[] = [];
            for (const {item, isViewable} of viewableItems) {
                if (isViewable && item.type === 'post') {
                    visible.push(item.value.currentPost);
                }
            }
            controllerRef.current?.setViewablePosts(visible);
        });
    }, []);
};
