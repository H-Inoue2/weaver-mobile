// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 診断ビルド（使い捨て。main に入れない）: 下のタブの絵だけ。
// 画面の本体（k279_diag_screen.tsx）と分けるのは、タブの並びに WebView の部品を読み込ませないため。

import React from 'react';

import CompassIcon from '@components/compass_icon';
import {BOTTOM_TAB_ICON_SIZE} from '@constants/view';
import {changeOpacity} from '@utils/theme';

type Props = {
    isFocused: boolean;
    theme: Theme;
};

export default function K279DiagTabIcon({isFocused, theme}: Props) {
    return (
        <CompassIcon
            name='calendar-check-outline'
            size={BOTTOM_TAB_ICON_SIZE}
            color={isFocused ? theme.buttonBg : changeOpacity(theme.centerChannelColor, 0.48)}
        />
    );
}
