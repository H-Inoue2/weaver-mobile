// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-289 v0.3: 仕事タブの帯・タイル・覆い・案内・読み込み中・時計の文字の色を決める、たった1つの部品（設計書 §3）。
// 他の部品（embed_bar・embed_tabs・embed_view・info_panel・work_screen・overlay_screen）は色の16進を持たず、ここから読む（FR-15・I-5）。
// 明暗の源はアプリのテーマ1つ（FR-04）。判定と混ぜ方は、他のタブと同じ既存の関数を使う。

import {useMemo} from 'react';

import {useTheme} from '@context/theme';
import {blendColors, changeOpacity, getKeyboardAppearanceFromTheme} from '@utils/theme';

export type EmbedChipKey = 'calendar' | 'workflow' | 'counseling';
export type EmbedChip = {background: string; stroke: string};

export type EmbedPalette = {
    dark: boolean;
    page: string; // 帯の地・中の地・覆い・案内の地・根元（上下の安全域を含む）
    surface: string; // タイルの地
    line: string; // 帯の下の線・タイルの枠
    text: string; // 題・左右のボタンの絵・選択中の名前・案内の文字と絵
    textMuted: string; // 選ばれていない名前・遅いときの文
    accent: string; // 選択の輪・読み込みの線・ぐるぐる
    buttonBg: string; // 案内のボタン
    buttonText: string;
    shadow: string | null; // 選ばれていないタイルの影の色（明だけ。暗は null＝影なし）
    statusText: 'light' | 'dark'; // 時計・電池の文字（帯の地の明暗に合わせる）
    chips: Record<EmbedChipKey, EmbedChip>;
};

// 印（チップ）の色。テーマには寄せない（PC の3つのタイルと同じ意味の色。設計書 §3.2・J-13）
const CHIPS_LIGHT: Record<EmbedChipKey, EmbedChip> = {
    calendar: {background: '#e8f0fa', stroke: '#1d4f91'},
    workflow: {background: '#1d4f91', stroke: '#ffffff'},
    counseling: {background: '#fbe8e4', stroke: '#a85a5a'},
};

const CHIPS_DARK: Record<EmbedChipKey, EmbedChip> = {
    calendar: {background: '#1e3350', stroke: '#8db4ec'},
    workflow: {background: '#3b6fb8', stroke: '#ffffff'},
    counseling: {background: '#3a2422', stroke: '#e6a39a'},
};

export function getEmbedPalette(theme: Theme): EmbedPalette {
    const dark = getKeyboardAppearanceFromTheme(theme) === 'dark';
    const {centerChannelBg, centerChannelColor} = theme;

    return {
        dark,
        page: dark ? centerChannelBg : blendColors(centerChannelBg, centerChannelColor, 0.05, true),
        surface: dark ? blendColors(centerChannelBg, centerChannelColor, 0.06, true) : centerChannelBg,
        line: changeOpacity(centerChannelColor, 0.16),
        text: centerChannelColor,
        textMuted: changeOpacity(centerChannelColor, 0.8),
        accent: theme.buttonBg,
        buttonBg: theme.buttonBg,
        buttonText: theme.buttonColor,
        shadow: dark ? null : '#101828',
        statusText: dark ? 'light' : 'dark',
        chips: dark ? CHIPS_DARK : CHIPS_LIGHT,
    };
}

export function useEmbedPalette(): EmbedPalette {
    const theme = useTheme();
    return useMemo(() => getEmbedPalette(theme), [theme]);
}
