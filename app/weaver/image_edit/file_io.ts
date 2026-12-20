// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

import {File} from 'expo-file-system';
import {Image} from 'react-native';

import {pathWithPrefix} from '@utils/file';

// ネイティブに触れる薄い層（詳細設計 §4.5）。テストはここを差し替える。

// '/' で始まるパスにだけ file:// を付ける（iOS の view-shot は file:// の無いパスを返す）。content:// などはそのまま
export function toFileUri(localPath: string): string {
    return localPath.startsWith('/') ? pathWithPrefix('file://', localPath) : localPath;
}

// 画像の寸法。失敗・時間切れは reject
export function getImageSize(uri: string, timeoutMs: number): Promise<{width: number; height: number}> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('getImageSize timeout')), timeoutMs);
        Image.getSize(uri).then(
            (size) => {
                clearTimeout(timer);
                resolve({width: size.width, height: size.height});
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

// ファイルの実サイズ（byte）。存在しない・例外・0 以下は null
export function getFileSize(uri: string): number | null {
    try {
        const file = new File(uri);
        if (!file.exists) {
            return null;
        }
        const size = file.size;
        return typeof size === 'number' && size > 0 ? size : null;
    } catch {
        return null;
    }
}
