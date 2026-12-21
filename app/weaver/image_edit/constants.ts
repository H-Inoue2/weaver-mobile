// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-275（画像を添付する前の編集）の定数。値の根拠は詳細設計 §4.1。
// 暫定の値（出力の画素数・長辺・JPEG 品質・入力の上限・短辺の下限）は、関門ビルドの実機計測の後に基本設計 §9.2 の確定値へ直す。

// 書き出し（編集後の画像）の上限
export const IMAGE_EDIT_MAX_OUTPUT_PIXELS = 4000000;
export const IMAGE_EDIT_MAX_LONG_SIDE = 4096;

// 編集に取り込む画像の上限と、縮めた後の短辺の下限
export const IMAGE_EDIT_MAX_INPUT_PIXELS = 30000000;
export const IMAGE_EDIT_MIN_SHORT_SIDE = 720;

export const IMAGE_EDIT_JPEG_QUALITY = 0.9;

// 時間切れ（ms）。寸法の取得・書き出しのどちらも、待ち続けて画面が固まらないようにする
export const IMAGE_EDIT_SIZE_TIMEOUT_MS = 5000;
export const IMAGE_EDIT_EXPORT_TIMEOUT_MS = 10000;

// ピッカー・カメラの直後に画面を開くまでの待ち（ms）。関門 M-10 が否のときだけ正の値にする
export const IMAGE_EDIT_OPEN_DELAY_MS = 0;

// 関門ビルド（実機確認）専用のデバッグ表示（詳細設計 §11.2）。関門ビルドの作業ブランチの1コミットだけ true にする。
// main に入れる前に、この定数と、image_edit.tsx の「GATE_DEBUG」の分岐・直書きの文字をすべて消す。
export const IMAGE_EDIT_GATE_DEBUG = true;

// 診断ビルド D2 専用（K-275「描いても画面に出ない」の切り分け。詳細は toolbars.tsx 末尾の IMAGE_EDIT_DIAG のブロック）。
// 画面に数字とモード・開き方の切替ボタンを出す。main に入れる前に、この定数と、下の開き方の変数と、各所の「IMAGE_EDIT_DIAG」の分岐・ブロック・パッチの診断部・診断専用ルートをすべて消す。
export const IMAGE_EDIT_DIAG = true;

// 診断の「開き方」: S＝シート（現行）／M＝シートなしのモーダル／C＝通常の全画面。「次に開くとき」の開き方を、診断の表示のボタンで切り替える（intercept.ts が読む）
export type ImageEditDiagOpening = 'S' | 'M' | 'C';
let imageEditDiagNextOpening: ImageEditDiagOpening = 'S';
export const getImageEditDiagNextOpening = (): ImageEditDiagOpening => imageEditDiagNextOpening;
export const setImageEditDiagNextOpening = (opening: ImageEditDiagOpening) => {
    imageEditDiagNextOpening = opening;
};

// 部品の初期値（DrawProvider の色）と同じ書式（カンマ＋空白）で書く
export const IMAGE_EDIT_COLORS = {
    red: 'hsl(0, 100%, 50%)',
    yellow: 'hsl(50, 100%, 50%)',
    blue: 'hsl(215, 100%, 50%)',
    black: 'hsl(0, 0%, 0%)',
    white: 'hsl(0, 0%, 100%)',
} as const;

// 表示上の pt。文字の大きさは部品が「10＋太さ×2」で決める
export const IMAGE_EDIT_WIDTHS = {
    thin: 2,
    medium: 4,
    thick: 8,
} as const;

export const IMAGE_EDIT_DEFAULT_COLOR: DrawColor = 'red';
export const IMAGE_EDIT_DEFAULT_WIDTH: DrawWidth = 'medium';

export type DrawTool = 'pen' | 'arrow' | 'text' | 'rect' | 'ellipse';
export type DrawColor = keyof typeof IMAGE_EDIT_COLORS;
export type DrawWidth = keyof typeof IMAGE_EDIT_WIDTHS;

// 画面の見た目の定数（詳細設計 §9.1・§9.2）
export const IMAGE_EDIT_LAYOUT = {
    topBarHeight: 56,
    toolBarHeight: 56,
    colorBarHeight: 48,
    bottomBarHeight: 56,
    undoDeleteWidth: 56,
} as const;
