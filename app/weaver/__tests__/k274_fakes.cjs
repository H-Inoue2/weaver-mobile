// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-274 R2（既読表示・アプリ側）の単体テスト（k274_r2_*.test.ts(x)）の共有部品。
// jest は __tests__ 内の .ts/.tsx をすべてテストとして拾うので .cjs にしている（接頭辞 k274_ は K-139 IT-17 の許可と同じ）。
// 設計の正: K274_R2_単体テスト設計.md §2（共通の作り）・K274_R2_詳細設計書.md §3.3（名前・型）。

// 投稿 ID: 'postid' ＋ 数字 20 桁 ＝ [a-z0-9] ちょうど 26 文字（READ_ID_PATTERN に合う）
const postId = (n) => 'postid' + String(n).padStart(20, '0');

const ME = 'meuser';
const OTHER = 'otheruser';

// PostModel の同名の欄（詳細設計 §3.3「読む欄」）。既定は「対象の投稿」（自分・ルート・通常・送信済み・未削除・ID の形が正しい）。
const fakePost = (over = {}) => ({
    id: postId(1),
    userId: ME,
    rootId: '',
    type: '',
    props: {},
    deleteAt: 0,
    createAt: 1000000,
    updateAt: 1000000,
    pendingPostId: '',
    channelId: 'channelid000000000000000a',
    ...over,
});

// 行ごとに別のチャンネル ID（置き場の入れ物・購読を持ち越さない。close は入れ物だけを消す＝設計 §3.3）
let channelCounter = 0;
const newChannelId = () => {
    channelCounter += 1;
    return 'ch' + String(channelCounter).padStart(24, '0');
};

// REPEAT_STAGES の形は設計 §3.2 に数値の表としてしか書かれていない（D-T-R2-01）。
// ここで「(経過の上限 ms, 間隔 ms) の並び」と読む（配列でもオブジェクトでも、値を宣言順に2つ）。形が違えばここだけ直す。
const stageTable = (stages) => stages.map((s) => {
    const v = Array.isArray(s) ? s : Object.values(s);
    return [v[0], v[1]];
});

// 設計 §4.5 の表（繰り返しの導き方）をそのまま写した、要求の時刻（t0＝経過 0 の最初の1回からの ms）の一覧。
// 次の時刻＝いまの経過＋その経過で引いた間隔。次の時刻が REPEAT_LIMIT 未満のときだけ足す。数は直書きしない。
const expectedRequestTimes = (stages, repeatLimit) => {
    const table = stageTable(stages);
    const times = [0];
    let t = 0;
    for (;;) {
        const row = table.find(([until]) => t < until);
        if (!row) {
            break;
        }
        const next = t + row[1];
        if (next >= repeatLimit) {
            break;
        }
        times.push(next);
        t = next;
    }
    return times;
};

module.exports = {postId, ME, OTHER, fakePost, newChannelId, stageTable, expectedRequestTimes};
