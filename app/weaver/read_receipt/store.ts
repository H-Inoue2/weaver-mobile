// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-274 R2（既読表示・アプリ側）: 値の置き場（詳細設計 §4.2）。メモリだけ。端末DB・ファイルに書かない。
// (a) 値の入れ物: サーバー × チャンネルごとに「投稿 ID → 人数」と、1対1 かの印。
// (b) 購読の登録簿: サーバー × チャンネル × 投稿 ID → 受け口の集合。(a) と別に持ち、close・open で消えない（I-11）。
//     購読が消えるのは、解除の関数を呼んだとき（行の部品が外れるとき）だけ。

import {READ_MAX_COUNT} from './rules';

type Container = {
    isDirect: boolean;
    counts: Map<string, number>;
};

type Listener = () => void;

const key = (...parts: string[]) => JSON.stringify(parts);

const containers = new Map<string, Container>();
const registry = new Map<string, Map<string, Set<Listener>>>();

const notify = (listeners: Iterable<Listener> | undefined) => {
    if (!listeners) {
        return;
    }
    for (const listener of [...listeners]) {
        try {
            listener();
        } catch {
            // 受け口の例外は他の受け口に及ぼさない
        }
    }
};

const isValidCount = (value: unknown): value is number => {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= READ_MAX_COUNT;
};

export const ReadReceiptStore = {

    // 入れ物が無ければ作る。あれば印だけ上書きする（値は残す。購読には触れない）。
    open(serverUrl: string, channelId: string, isDirect: boolean): void {
        const k = key(serverUrl, channelId);
        const existing = containers.get(k);
        if (existing) {
            existing.isDirect = isDirect;
            return;
        }
        containers.set(k, {isDirect, counts: new Map()});
    },

    // 入れ物だけを消し、そのチャンネルの購読者全員に知らせる（表示が消える）。購読は消さない。
    close(serverUrl: string, channelId: string): void {
        containers.delete(key(serverUrl, channelId));
        const byPost = registry.get(key(serverUrl, channelId));
        if (byPost) {
            for (const listeners of byPost.values()) {
                notify(listeners);
            }
        }
    },

    // 要求した ID だけを見る。整数で 0 以上 READ_MAX_COUNT 以下の値だけを、max(今の値, 応答の値) で入れる。
    // 値が無いところへの 0 も入れて知らせる（「サーバーが 0 人と答えた」と「まだ答えが無い」を分ける）。
    // 不正な値・応答に無い ID・要求していない ID は変えない。入れ物が無ければ何もしない（作らない）。
    apply(serverUrl: string, channelId: string, requestedIds: string[], counts: Record<string, unknown>): void {
        const container = containers.get(key(serverUrl, channelId));
        if (!container) {
            return;
        }
        const byPost = registry.get(key(serverUrl, channelId));
        for (const id of requestedIds) {
            if (!Object.prototype.hasOwnProperty.call(counts, id)) {
                continue;
            }
            const value = counts[id];
            if (!isValidCount(value)) {
                continue;
            }
            const current = container.counts.get(id);
            const next = current === undefined ? value : Math.max(current, value);
            if (next !== current) {
                container.counts.set(id, next);
                notify(byPost?.get(id));
            }
        }
    },

    // 値が無い（応答前・応答に無い・入れ物が無い）ときは undefined
    getCount(serverUrl: string, channelId: string, postId: string): number | undefined {
        return containers.get(key(serverUrl, channelId))?.counts.get(postId);
    },

    getIsDirect(serverUrl: string, channelId: string): boolean {
        return containers.get(key(serverUrl, channelId))?.isDirect ?? false;
    },

    // 入れ物が無くても登録できる（表示の行は、最初の要求より先に描かれる）。解除の関数を返す。
    subscribe(serverUrl: string, channelId: string, postId: string, listener: Listener): () => void {
        const k = key(serverUrl, channelId);
        let byPost = registry.get(k);
        if (!byPost) {
            byPost = new Map();
            registry.set(k, byPost);
        }
        let listeners = byPost.get(postId);
        if (!listeners) {
            listeners = new Set();
            byPost.set(postId, listeners);
        }
        listeners.add(listener);

        return () => {
            const set = registry.get(k)?.get(postId);
            if (!set) {
                return;
            }
            set.delete(listener);
            if (set.size === 0) {
                registry.get(k)?.delete(postId);
                if (registry.get(k)?.size === 0) {
                    registry.delete(k);
                }
            }
        };
    },
};
