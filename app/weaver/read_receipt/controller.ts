// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-274 R2（既読表示・アプリ側）: 取得の制御（詳細設計 §4.4〜§4.6）。React に依らない。
// 契機は要求を直接出さず「予定」を入れる（予定は常に1本）。時計は予定の時刻に1つだけ掛ける。
// 取得・置き場は ./client・./store を import して使い、時刻は Date.now()・時計は setTimeout・乱数は Math.random() を直接使う。
// どの入口も戻り値なし・投げない（I-4）。
// R3: 置き場のキー（scope）は、入口へ送るチャンネル ID と分ける。スレッドの制御は返信も対象にする。

import {fetchReadCounts} from './client';
import {
    APP_JITTER_MAX,
    APP_MIN_INTERVAL,
    isReadReceiptTarget,
    pickTargetIds,
    REPEAT_LIMIT,
    repeatInterval,
    STOP_EXPIRY,
    swallow,
    type ReadCountsResult,
} from './rules';
import {ReadReceiptStore} from './store';

import type PostModel from '@typings/database/models/servers/post';

// 予定: 0本か1本。byTrigger は「契機が1つでも重なっている」印で、偽は間隔の繰り返しだけの予定
type Plan = {at: number; byTrigger: boolean};

type NewestPost = {id: string; userId: string; createAt: number};

export class ReadReceiptController {
    private readonly serverUrl: string;
    private readonly channelId: string;
    private readonly scope: string; // 置き場のキー（既定はチャンネル ID）
    private readonly allowReplies: boolean;

    // 準備（自分の ID・種別）。me が undefined のあいだは準備前で、要求は出ない
    private me: string | undefined;
    private isDirect = false;
    private active = false;

    // 最後に報告された見えている投稿（reset でも消さない）と、その中の対象の ID（「増えた」の判定用）
    private viewable: PostModel[] = [];
    private knownTargets = new Set<string>();

    private plan: Plan | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;

    // 「やめている」＝今 < stopUntil（状態でなく期限のデータ）
    private stopUntil: number | null = null;

    // 区切りの番号。reset・dispose のたびに進む。応答の反映は、要求を出したときと同じ番号のときだけ（I-3）
    private epoch = 0;
    private lastStart: number | null = null;
    private newest: NewestPost | null = null;
    private disposed = false;

    constructor(serverUrl: string, channelId: string, opts: {scope?: string; allowReplies?: boolean} = {}) {
        this.serverUrl = serverUrl;
        this.channelId = channelId;
        this.scope = opts.scope ?? channelId;
        this.allowReplies = opts.allowReplies ?? false;
    }

    setContext({me, isDirect}: {me: string; isDirect: boolean}) {
        swallow(() => {
            if (this.disposed) {
                return;
            }
            this.me = me || undefined;
            this.isDirect = isDirect;
            this.refreshTargets();
        });
    }

    setViewablePosts(posts: PostModel[]) {
        swallow(() => {
            if (this.disposed) {
                return;
            }
            this.viewable = posts;
            this.refreshTargets();
        });
    }

    setActive(active: boolean) {
        swallow(() => {
            if (this.disposed) {
                return;
            }
            const was = this.active;
            this.active = active;
            if (!active) {
                this.clearPlan();
                return;
            }
            if (!was) {
                this.trigger(false);
            }
        });
    }

    onConnected() {
        swallow(() => {
            if (!this.disposed) {
                this.trigger(true);
            }
        });
    }

    onNewestPost(post: NewestPost) {
        swallow(() => {
            if (this.disposed) {
                return;
            }
            const previous = this.newest;
            this.newest = {id: post.id, userId: post.userId, createAt: post.createAt};

            // 最初の1回は数えない。自分の投稿は数えない（送信できたときの契機は setViewablePosts で来る）
            if (previous && previous.id !== post.id && post.createAt > previous.createAt && post.userId !== this.me) {
                this.trigger(true);
            }
        });
    }

    // アプリが背景に入った。値・期限・予定を捨て、区切りを進める。
    // 残すもの: 準備・最後に報告された見えている投稿・前の要求の開始時刻・前回の先頭の投稿
    reset() {
        swallow(() => {
            if (!this.disposed) {
                this.teardown();
            }
        });
    }

    // 画面を閉じた・チャンネルやサーバーが変わった。reset と同じ後始末をして、以後は契機の入口が何もしない
    dispose() {
        swallow(() => {
            if (this.disposed) {
                return;
            }
            this.teardown();
            this.disposed = true;
        });
    }

    private teardown() {
        this.active = false;
        this.clearPlan();
        this.stopUntil = null;
        this.epoch += 1;
        ReadReceiptStore.close(this.serverUrl, this.scope);
    }

    // 見えている投稿から対象を数え直す。前に無かった ID が増えたときだけ「すぐ」。0 件になったら予定を消す
    private refreshTargets() {
        const me = this.me;
        const targets = me ? this.viewable.filter((post) => isReadReceiptTarget(post, me, this.allowReplies)).map((post) => post.id) : [];
        const added = targets.some((id) => !this.knownTargets.has(id));
        this.knownTargets = new Set(targets);
        if (targets.length === 0) {
            this.clearPlan();
            return;
        }
        if (added) {
            this.trigger(false);
        }
    }

    private isStopped(now: number) {
        return this.stopUntil !== null && now < this.stopUntil;
    }

    // 予定を入れてよいか: 準備済み・active・やめていない・対象 1 件以上。外れたら契機は捨てる
    private canPlan(now: number) {
        return !this.disposed && this.me !== undefined && this.active && !this.isStopped(now) && pickTargetIds(this.viewable, this.me, this.allowReplies).length > 0;
    }

    // jitter: 「ずらして」（今＋乱数×APP_JITTER_MAX）。そうでなければ「すぐ」。どちらも前の要求の開始＋APP_MIN_INTERVAL より前なら、その時刻まで遅らせる
    private trigger(jitter: boolean) {
        const now = Date.now();
        if (!this.canPlan(now)) {
            return;
        }
        let at = jitter ? now + (Math.random() * APP_JITTER_MAX) : now;
        if (this.lastStart !== null) {
            at = Math.max(at, this.lastStart + APP_MIN_INTERVAL);
        }
        this.setPlan(at, true);
    }

    // 既に予定があれば、at は早い方・byTrigger は真（間に来た契機は1回にまとまる）
    private setPlan(at: number, byTrigger: boolean) {
        const merged: Plan = this.plan ? {at: Math.min(this.plan.at, at), byTrigger: this.plan.byTrigger || byTrigger} : {at, byTrigger};
        this.plan = merged;
        if (this.timer !== null) {
            clearTimeout(this.timer);
        }
        this.timer = setTimeout(this.fire, Math.max(0, Math.ceil(merged.at - Date.now())));
    }

    private clearPlan() {
        this.plan = null;
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
    }

    private fire = () => {
        this.timer = null;
        swallow(() => this.dispatch());
    };

    // 時計が来た（§4.5）
    private dispatch() {
        const plan = this.plan;
        this.plan = null;
        if (!plan) {
            return;
        }
        const now = Date.now();
        if (!this.canPlan(now)) {
            return;
        }
        const ids = pickTargetIds(this.viewable, this.me, this.allowReplies);
        const base = this.viewable.find((post) => post.id === ids[0]);
        if (!base) {
            return;
        }
        if (!plan.byTrigger && !this.shouldRepeat(base)) {
            return;
        }

        ReadReceiptStore.open(this.serverUrl, this.scope, this.isDirect);
        this.lastStart = now;

        // 次の繰り返しは、結果を待たずに、この開始時刻から予定する（失敗の後もすぐには取り直さない）
        this.planNextRepeat(now, base);
        this.request(ids, this.epoch);
    }

    // 続ける条件: 1対1 でない、または基準の投稿（対象のうち最も新しいもの）の値が無いか 0
    private shouldRepeat(base: PostModel) {
        return !this.isDirect || (ReadReceiptStore.getCount(this.serverUrl, this.scope, base.id) ?? 0) === 0;
    }

    private planNextRepeat(start: number, base: PostModel) {
        if (!this.shouldRepeat(base)) {
            return;
        }
        const elapsedAt = (t: number) => Math.max(0, t - base.createAt);
        const interval = repeatInterval(elapsedAt(start));
        if (interval === null) {
            return;
        }
        const next = start + interval;
        if (elapsedAt(next) >= REPEAT_LIMIT) {
            return;
        }
        this.setPlan(next, false);
    }

    private async request(ids: string[], epoch: number) {
        let result: ReadCountsResult;
        try {
            result = await fetchReadCounts(this.serverUrl, this.channelId, ids);
        } catch {
            result = {kind: 'later'};
        }

        // 応答の受け口の守りは、この区切りの照合1つだけ（I-3）
        if (epoch !== this.epoch) {
            return;
        }
        swallow(() => this.handle(result, ids));
    }

    private handle(result: ReadCountsResult, ids: string[]) {
        if (result.kind === 'counts') {
            ReadReceiptStore.apply(this.serverUrl, this.scope, ids, result.counts);
        } else if (result.kind === 'unsupported' || result.kind === 'stop') {
            // 期限の起点は、応答を処理した時刻
            this.stopUntil = Date.now() + STOP_EXPIRY;
            this.clearPlan();
        }

        // later は何もしない（予定はそのまま）
    }
}
