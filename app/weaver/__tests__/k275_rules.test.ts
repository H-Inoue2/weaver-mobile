// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-275（画像を添付する前の編集）単体テスト K275-UT-01〜05。対象: app/weaver/image_edit/rules.ts（純関数）。
// 正は詳細設計 K275_詳細設計書.md v0.2 §6.1〜6.3・6.5。期待値は設計書の表から手計算した具体値（実装から写していない）。
// 1ID＝1つのデータ駆動の表。部品（svg-draw）・ネイティブには依存しない。

import {
    buildEditedName,
    countMarks,
    decideImageEdit,
    hasRedaction,
    sameDrawItems,
    shouldOpenImageEdit,
    toSnapshotSize,
} from '../image_edit/rules';

type Files = Parameters<typeof shouldOpenImageEdit>[0];

const file = (over: Record<string, unknown>) => ({localPath: '/p/a.jpg', name: 'a.jpg', mime_type: 'image/jpeg', size: 1000, clientId: 'c1', ...over});

describe('K275-UT-01 shouldOpenImageEdit（詳細 §6.1。結合 IT-01 は配線だけ）', () => {
    const rows: Array<[string, unknown[], boolean]> = [
        ['a image/jpeg', [file({})], true],
        ['b image/heic', [file({mime_type: 'image/heic', name: 'a.heic'})], true],
        ['c image/svg+xml（許可リストを持たない）', [file({mime_type: 'image/svg+xml', name: 'a.svg'})], true],
        ['d IMAGE/JPEG（大文字）', [file({mime_type: 'IMAGE/JPEG'})], true],
        ['e image/jpeg; charset=binary', [file({mime_type: 'image/jpeg; charset=binary'})], true],
        ['f image/gif', [file({mime_type: 'image/gif', name: 'a.gif'})], false],
        ['g IMAGE/GIF（大文字でも除く）', [file({mime_type: 'IMAGE/GIF', name: 'a.gif'})], false],
        ['h video/mp4', [file({mime_type: 'video/mp4', name: 'a.mp4'})], false],
        ['i application/pdf', [file({mime_type: 'application/pdf', name: 'a.pdf'})], false],
        ['j MIME 空・a.jpg', [file({mime_type: '', name: 'a.jpg'})], true],
        ['k MIME 空・a.pdf', [file({mime_type: '', name: 'a.pdf'})], false],
        ['l MIME 空・拡張子なし IMG', [file({mime_type: '', name: 'IMG'})], false],
        ['m octet-stream・a.jpg', [file({mime_type: 'application/octet-stream', name: 'a.jpg'})], true],
        ['n octet-stream・a.pdf', [file({mime_type: 'application/octet-stream', name: 'a.pdf'})], false],
        ['o 画像2件', [file({}), file({localPath: '/p/b.jpg', name: 'b.jpg'})], false],
        ['p 画像＋動画', [file({}), file({mime_type: 'video/mp4', name: 'b.mp4', localPath: '/p/b.mp4'})], false],
        ['q 0件', [], false],
        ['r localPath が空', [file({localPath: ''})], false],
    ];
    it.each(rows)('%s', (_name, files, expected) => {
        expect(shouldOpenImageEdit(files as unknown as Files)).toBe(expected);
    });
});

describe('K275-UT-02 decideImageEdit（詳細 §6.2。定数: 出力400万画素・長辺4096・入力3000万画素・出力短辺720）', () => {
    type Out = {editable: true; outWidth: number; outHeight: number} | {editable: false; reason: string};
    const ok = (outWidth: number, outHeight: number): Out => ({editable: true, outWidth, outHeight});
    const ng = (reason: string): Out => ({editable: false, reason});
    // [名前, 幅, 高さ, 期待, 出力の長辺がちょうど4096であることを個別に確かめる行か]
    const rows: Array<[string, number, number, Out, boolean]> = [
        ['a 4032×3024 総画素', 4032, 3024, ok(2309, 1732), false],
        ['b 3024×4032 向き違い', 3024, 4032, ok(1732, 2309), false],
        ['c 5712×4284 総画素', 5712, 4284, ok(2309, 1732), false],
        ['d 800×600 縮小なし', 800, 600, ok(800, 600), false],
        ['e 1170×2532 縮小なし', 1170, 2532, ok(1170, 2532), false],
        ['f 1170×5000 長辺（縦長）', 1170, 5000, ok(958, 4096), true],
        ['g 2000×2000 面積ちょうど', 2000, 2000, ok(2000, 2000), false],
        ['h 2000×2001 面積+1', 2000, 2001, ok(1999, 2000), false],
        ['i 4096×800 長辺ちょうど', 4096, 800, ok(4096, 800), false],
        ['j 6000×5000 入力ちょうど3000万', 6000, 5000, ok(2190, 1825), false],
        ['k 6000×5001 入力3000万+1', 6000, 5001, ng('too_large'), false],
        ['l 8064×6048 48MP', 8064, 6048, ng('too_large'), false],
        ['m 1440×8192 短辺ちょうど720', 1440, 8192, ok(720, 4096), true],
        ['n 1438×8192 短辺719', 1438, 8192, ng('too_small_after_scale'), false],
        ['o 1170×8000 短辺599', 1170, 8000, ng('too_small_after_scale'), false],
        ['p 600×400 縮小なしは短辺を見ない', 600, 400, ok(600, 400), false],
        ['q 1000×40000 too_large が先', 1000, 40000, ng('too_large'), false],
        ['r1 NaN×100', NaN, 100, ng('invalid'), false],
        ['r2 100×NaN', 100, NaN, ng('invalid'), false],
        ['s Infinity×Infinity（invalid が先）', Infinity, Infinity, ng('invalid'), false],
        ['t1 0×100', 0, 100, ng('invalid'), false],
        ['t2 -1×5', -1, 5, ng('invalid'), false],
        ['u 0.5×100', 0.5, 100, ng('invalid'), false],
        ['v 4097×800 長辺の境界（横長）', 4097, 800, ok(4096, 799), true],
        ['w 4237×900 浮動小数の罠', 4237, 900, ok(4096, 870), true],
    ];

    it.each(rows)('%s', (_name, w, h, expected, longSideIs4096) => {
        const r = decideImageEdit(w, h);
        expect(r).toEqual(expected);
        if (r.editable) {
            // 不変条件: 総画素数・長辺の上限を超えない。両辺 1 以上
            expect(r.outWidth * r.outHeight).toBeLessThanOrEqual(4000000);
            expect(Math.max(r.outWidth, r.outHeight)).toBeLessThanOrEqual(4096);
            expect(Math.min(r.outWidth, r.outHeight)).toBeGreaterThanOrEqual(1);
            if (longSideIs4096) {
                // 4095 を見逃さないため、長辺はちょうど 4096
                expect(Math.max(r.outWidth, r.outHeight)).toBe(4096);
            }
        }
    });
});

describe('K275-UT-03 toSnapshotSize（詳細 §6.2。丸めない）', () => {
    it.each([
        ['a 倍率3', 2309, 1732, 3, 769.6667, 577.3333],
        ['b 倍率1', 2309, 1732, 1, 2309, 1732],
        ['c 倍率2（整数に丸めない）', 2309, 1732, 2, 1154.5, 866],
    ])('%s', (_name, ow, oh, ratio, ew, eh) => {
        const r = toSnapshotSize(ow, oh, ratio);
        expect(r.width).toBeCloseTo(ew, 3);
        expect(r.height).toBeCloseTo(eh, 3);
    });
});

describe('K275-UT-04 buildEditedName（詳細 §6.3）', () => {
    it.each([
        ['a photo.heic', 'photo.heic', 'photo_edit.jpg'],
        ['b a.b.png（最後の . で切る）', 'a.b.png', 'a.b_edit.jpg'],
        ['c IMG（. なし）', 'IMG', 'IMG_edit.jpg'],
        ['d 空文字', '', 'image_edit.jpg'],
        ['e .jpg（先頭にしか . が無い）', '.jpg', 'image_edit.jpg'],
        ['f photo.（末尾の .）', 'photo.', 'photo_edit.jpg'],
        ['g 前後の空白を除く', ' my pic .png', 'my pic_edit.jpg'],
        ['h 幹が空白だけ', '  .png', 'image_edit.jpg'],
        ['i 多バイト・大文字拡張子', '日本語.JPG', '日本語_edit.jpg'],
    ])('%s', (_name, input, expected) => {
        expect(buildEditedName(input)).toBe(expected);
    });
});

describe('K275-UT-05 countMarks（詳細 §6.5。type が text で text が空・空白・未定義のものは数えない）', () => {
    type Item = {type: string; text?: string};
    const rows: Array<[string, Item[], Item | null, number]> = [
        ['a なし', [], null, 0],
        ['b 矢印（確定）＋ペン（編集中）', [{type: 'arrow'}], {type: 'pen'}, 2],
        ['c 編集中だけ', [], {type: 'pen'}, 1],
        ['d 確定済みの空の文字', [{type: 'text', text: ''}], null, 0],
        ['e 空白だけの文字', [{type: 'text', text: '  '}], null, 0],
        ['f text 未定義の文字', [{type: 'text'}], null, 0],
        ['g 編集中の空の文字', [], {type: 'text', text: ''}, 0],
        ['h 文字 a', [{type: 'text', text: 'a'}], null, 1],
        ['i text 以外は内容を見ない', [{type: 'pen', text: ''}], null, 1],
        ['j 混在（空・矢印・あ）＋編集中の改行だけ', [{type: 'text', text: ''}, {type: 'arrow'}, {type: 'text', text: 'あ'}], {type: 'text', text: '\n'}, 2],
    ];
    it.each(rows)('%s', (_name, done, current, expected) => {
        expect(countMarks(done, current)).toBe(expected);
    });
});

describe('K275-UT-07 sameDrawItems（D-01。図形配列の構造的な等しさ。部品が図形を複製しても「増えた」と見なさない）', () => {
    const pen = {type: 'pen', color: '#f00', strokeWidth: 3, points: [[1, 2], [3, 4]]};
    const clone = () => JSON.parse(JSON.stringify(pen));
    const rows: Array<[string, ReadonlyArray<unknown>, ReadonlyArray<unknown>, boolean]> = [
        ['a 同じ配列（参照が同じ）', [pen], [pen], true],
        ['b 複製（中身同じ・参照違い）', [pen], [clone()], true],
        ['c 長さ違い', [pen], [pen, clone()], false],
        ['d 文字列の1点違い（text。color も同じ分岐）', [{type: 'text', text: 'あ'}], [{type: 'text', text: 'い'}], false],
        ['e 数値の1点違い（座標・太さ）', [pen], [{...clone(), points: [[1, 2], [3, 5]]}], false],
        ['f 入れ子の配列の長さ違い', [pen], [{...clone(), points: [[1, 2]]}], false],
        ['g キー順だけ違う', [{a: 1, b: {c: 2, d: 3}}], [{b: {d: 3, c: 2}, a: 1}], true],
        ['h キーの数が違う（片方に余分なキー）', [{a: 1}], [{a: 1, b: 2}], false],
        ['i 空配列同士', [], [], true],
        ['j undefined と null は別', [{a: undefined}], [{a: null}], false],
    ];
    it.each(rows)('%s', (_name, a, b, expected) => {
        expect(sameDrawItems(a, b)).toBe(expected);
    });
});

describe('K275-UT-08 hasRedaction（追補 §2.3 R-4。J-A の判定。type が pen で strokeWidth がちょうど 24＝黒塗りの太さ。色は見ない）', () => {
    // 24 は追補 §2.1 の固定値（IMAGE_EDIT_REDACT_WIDTH）。太さ3段（2・4・8）に無い値なので、通常のペンと見分けられる
    type Item = {type: string; strokeWidth?: number; color?: string};
    const BLACK = 'hsl(0, 0%, 0%)';
    const rows: Array<[string, Item[], Item | null, boolean]> = [
        ['a 書き込みなし', [], null, false],
        ['b 確定済みの pen・24', [{type: 'pen', strokeWidth: 24, color: BLACK}], null, true],
        ['c 編集中（引数 currentItem）の pen・24 だけ', [], {type: 'pen', strokeWidth: 24, color: BLACK}, true],
        ['d pen・8（通常のペンの最大の太さ。細くした帯もここ）', [{type: 'pen', strokeWidth: 8, color: BLACK}], null, false],
        ['e pen 以外・24（矢印）', [{type: 'arrow', strokeWidth: 24}], null, false],
        ['f pen・24・赤（色は見ない。選んで色だけ変えた帯も当たる）', [{type: 'pen', strokeWidth: 24, color: 'hsl(0, 100%, 50%)'}], null, true],
    ];
    it.each(rows)('%s', (_name, done, current, expected) => {
        expect(hasRedaction(done, current)).toBe(expected);
    });
});
