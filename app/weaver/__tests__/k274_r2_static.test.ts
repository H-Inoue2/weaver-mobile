// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-274 R2 単体テスト K274-R2-UT-06: 静的な検査（ソースを読む。k114_static と同じ型）。
// 守るもの: 既読表示のコードが、端末DB に書かない・既読にしない・強制ログアウトを呼ばない（NFR-02・I-1・A06-a）。
// 主張は「書く手段を import していない」でなく「禁止の指定子・識別子がコードに 0 件」（詳細設計 §4.3 I-1・§9.1。`@database/manager` 経由の書き込みは指定子だけでは止まらない）。
// モックもインポートも使わない別ファイル（K-39 の「実行不能」の罠を避ける）。コメントは検査から除く。
// 設計: K274_R2_単体テスト設計.md §2 UT-R2-06。

export {};

const support = require('./weaver_test_support.cjs');

const FILES = [
    'app/weaver/read_receipt/rules.ts',
    'app/weaver/read_receipt/store.ts',
    'app/weaver/read_receipt/client.ts',
    'app/weaver/read_receipt/controller.ts',
    'app/weaver/read_receipt/use_read_receipts.ts',
    'app/weaver/components/read_receipt.tsx',
];

const FORBIDDEN_IDENTIFIERS = ['forceLogoutIfNecessary', 'logout', 'markChannelAsRead', 'batchRecords', 'operator'];

// import / require / 動的 import の指定子
const specifiers = (code: string): string[] => [...code.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g)].map((m) => m[1]);

describe('K274-R2-UT-06 禁止の指定子・識別子', () => {
    it('K274-R2-UT-06 6 ファイルが実在し、禁止の指定子・識別子・.write( がコードに 0 件', () => {
        const missing = FILES.filter((f) => !support.exists(f));
        expect(missing).toEqual([]);

        const violations: string[] = [];
        for (const f of FILES) {
            const code: string = support.stripComments(support.read(f));
            for (const spec of specifiers(code)) {
                if (spec.startsWith('@actions/') || spec.includes('@database/operator')) {
                    violations.push(`${f}: import ${spec}`);
                }
            }
            for (const id of FORBIDDEN_IDENTIFIERS) {
                if (new RegExp(`\\b${id}\\b`).test(code)) {
                    violations.push(`${f}: 識別子 ${id}`);
                }
            }
            if (code.includes('.write(')) {
                violations.push(`${f}: .write(`);
            }
        }
        expect(violations).toEqual([]);
    });
});
