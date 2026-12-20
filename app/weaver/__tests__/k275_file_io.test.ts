// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-275 単体テスト K275-UT-06: app/weaver/image_edit/file_io.ts の toFileUri（詳細 §4.5・D-S16）。
// iOS の view-shot は file:// の無いパスを返す。結合テストは file_io を差し替えるので、この変換の枝はここでだけ見える。
// getImageSize・getFileSize（ネイティブ呼び出し）は単体に置かない（実体は関門 G-01・総合 ST-07）。

import {toFileUri} from '../image_edit/file_io';

describe('K275-UT-06 toFileUri', () => {
    it.each([
        ['a iOS の view-shot の戻り（/ 始まり）', '/var/mobile/tmp/ReactNative/shot.jpg', 'file:///var/mobile/tmp/ReactNative/shot.jpg'],
        ['b file:// 付きは二重に付けない', 'file:///var/mobile/x.jpg', 'file:///var/mobile/x.jpg'],
        ['c content:// はそのまま', 'content://media/external/images/1', 'content://media/external/images/1'],
        ['d 空文字', '', ''],
        ['e 相対パスはそのまま', 'tmp/x.jpg', 'tmp/x.jpg'],
    ])('%s', (_name, input, expected) => {
        expect(toFileUri(input)).toBe(expected);
    });
});
