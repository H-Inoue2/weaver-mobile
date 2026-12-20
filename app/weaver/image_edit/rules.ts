// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

import {lookupMimeType} from '@utils/file';

import {
    IMAGE_EDIT_MAX_INPUT_PIXELS,
    IMAGE_EDIT_MAX_LONG_SIDE,
    IMAGE_EDIT_MAX_OUTPUT_PIXELS,
    IMAGE_EDIT_MIN_SHORT_SIDE,
    IMAGE_EDIT_REDACT_WIDTH,
} from './constants';

// K-275 の純関数（詳細設計 §6）。React・ネイティブ・描画部品に依存しない。

type MarkItem = {type: string; text?: string};

export type ImageEditDecision =
    {editable: true; outWidth: number; outHeight: number} |
    {editable: false; reason: 'invalid' | 'too_large' | 'too_small_after_scale'};

// 編集画面を開く対象か（§6.1）: ちょうど1件・localPath あり・画像・GIF ではない。許可リストは持たない
export function shouldOpenImageEdit(files: ExtractedFileInfo[]): boolean {
    if (files.length !== 1) {
        return false;
    }
    const file = files[0];
    if (!file.localPath) {
        return false;
    }
    let mime = (file.mime_type || '').split(';')[0].trim().toLowerCase();
    if (!mime || mime === 'application/octet-stream') {
        mime = lookupMimeType(file.name || '').toLowerCase();
    }
    return mime.startsWith('image/') && mime !== 'image/gif';
}

// 元の寸法から、編集できるか・書き出す寸法（px）を決める（§6.2）
export function decideImageEdit(width: number, height: number): ImageEditDecision {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
        return {editable: false, reason: 'invalid'};
    }
    const area = width * height;
    if (area > IMAGE_EDIT_MAX_INPUT_PIXELS) {
        return {editable: false, reason: 'too_large'};
    }

    const longSide = Math.max(width, height);
    const shortSide = Math.min(width, height);
    const longTerm = IMAGE_EDIT_MAX_LONG_SIDE / longSide;
    const areaTerm = Math.sqrt(IMAGE_EDIT_MAX_OUTPUT_PIXELS / area);
    const scale = Math.min(1, longTerm, areaTerm);
    if (scale >= 1) {
        return {editable: true, outWidth: width, outHeight: height};
    }

    let outWidth: number;
    let outHeight: number;
    if (longTerm < 1 && longTerm <= areaTerm) {
        // 長辺の項で決まるとき: 長辺は定数に固定し（浮動小数の 4095.99… を避ける）、短辺は整数どうしを先に掛けてから割る
        const outShort = Math.max(1, Math.floor((shortSide * IMAGE_EDIT_MAX_LONG_SIDE) / longSide));
        if (width >= height) {
            outWidth = IMAGE_EDIT_MAX_LONG_SIDE;
            outHeight = outShort;
        } else {
            outWidth = outShort;
            outHeight = IMAGE_EDIT_MAX_LONG_SIDE;
        }
    } else {
        outWidth = Math.max(1, Math.floor(width * scale));
        outHeight = Math.max(1, Math.floor(height * scale));
    }

    if (Math.min(outWidth, outHeight) < IMAGE_EDIT_MIN_SHORT_SIDE) {
        return {editable: false, reason: 'too_small_after_scale'};
    }
    return {editable: true, outWidth, outHeight};
}

// 書き出す寸法（px）を、描画面の大きさ（pt）にする。丸めない
export function toSnapshotSize(outWidth: number, outHeight: number, pixelRatio: number) {
    return {width: outWidth / pixelRatio, height: outHeight / pixelRatio};
}

// 編集後のファイル名（§6.3）。最後の . より前＋ _edit.jpg
export function buildEditedName(originalName: string): string {
    const dot = originalName.lastIndexOf('.');
    const stem = (dot < 0 ? originalName : originalName.slice(0, dot)).trim();
    return `${stem || 'image'}_edit.jpg`;
}

// プレーンなデータ（オブジェクト・配列・数値・文字列・真偽・null/undefined）の深い比較。
// キーの順序は無視する。関数・循環は想定しない
function deepEqual(a: unknown, b: unknown): boolean {
    if (a === b) {
        return true;
    }
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
        // 数値の NaN どうしは同じ中身として扱う
        return typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b);
    }
    const aIsArray = Array.isArray(a);
    if (aIsArray !== Array.isArray(b)) {
        return false;
    }
    if (aIsArray) {
        const arrA = a as unknown[];
        const arrB = b as unknown[];
        return arrA.length === arrB.length && arrA.every((item, i) => deepEqual(item, arrB[i]));
    }
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;
    const keysA = Object.keys(objA);
    if (keysA.length !== Object.keys(objB).length) {
        return false;
    }
    return keysA.every((key) => Object.prototype.hasOwnProperty.call(objB, key) && deepEqual(objA[key], objB[key]));
}

// 描画の履歴の補いの判定（§11.3・§4.6）: 長さが等しく、各要素が構造的に等しいか。参照が同じなら即 true
export function sameDrawItems(a: readonly unknown[], b: readonly unknown[]): boolean {
    if (a === b) {
        return true;
    }
    return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
}

const isEmptyText = (item: MarkItem) => item.type === 'text' && !(item.text || '').trim();

type RedactItem = {type: string; strokeWidth?: number};

// 黒塗りがあるか（追補 R-4。J-A の判定）: type が pen で strokeWidth がちょうど黒塗りの太さの図形が1つ以上。色は見ない
// （選んで色だけ変えた帯も当たる＝安全側。細くした帯は当たらない＝画面の見た目どおり）
export function hasRedaction(doneItems: RedactItem[], currentItem: RedactItem | null): boolean {
    const items = currentItem ? [...doneItems, currentItem] : doneItems;
    return items.some((item) => item.type === 'pen' && item.strokeWidth === IMAGE_EDIT_REDACT_WIDTH);
}

// 書き込みの数（§6.5）。空・空白だけの文字は数えない
export function countMarks(doneItems: MarkItem[], currentItem: MarkItem | null): number {
    const items = currentItem ? [...doneItems, currentItem] : doneItems;
    return items.filter((item) => !isEmptyText(item)).length;
}
