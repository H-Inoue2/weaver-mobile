// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-274 R2（既読表示・アプリ側）: 入口 /plugins/com.weaver.branding/api/v1/read_counts の呼び出し（詳細設計 §4.3）。
// 上流の remote action の型（失敗を catch して強制ログアウトの判定へ回す）を通らない。クライアントの doFetch を直接呼び、
// どの失敗も自分で受けて4種類の結果に畳み、必ず値で返す（投げない）。401 でもログアウトしない（S-6・FR-07・I-1）。

import NetworkManager from '@managers/network_manager';

import {
    classifyFailure,
    parseReadCounts,
    READ_COUNTS_PATH,
    READ_PLUGIN_ID,
    READ_REQUEST_TIMEOUT,
    type ReadCountsResult,
} from './rules';

export type {ReadCountsResult};

export const fetchReadCounts = async (serverUrl: string, channelId: string, postIds: string[]): Promise<ReadCountsResult> => {
    try {
        const client = NetworkManager.getClient(serverUrl);

        // noRetry: 下の層の自動再試行を止める。「あとで」の後に同じ要求が自動で繰り返されると、すぐ取り直さない（S-14）に反し、
        // 要求が最大4倍になる（I-9）。
        const body = await client.doFetch(
            `${client.getPluginRoute(READ_PLUGIN_ID)}${READ_COUNTS_PATH}`,
            {
                method: 'post',
                body: {channel_id: channelId, post_ids: postIds},
                noRetry: true,
                timeoutInterval: READ_REQUEST_TIMEOUT,
            },
        );
        return parseReadCounts(body);
    } catch (error) {
        return {kind: classifyFailure(error)};
    }
};
