// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: 埋め込みのメニュー（詳細設計 §2.7）。既存の下から出る一覧に2行。

import React from 'react';

import SlideUpPanelItem, {ITEM_HEIGHT} from '@components/slide_up_panel_item';
import {bottomSheet, dismissBottomSheet} from '@screens/navigation';
import {bottomSheetSnapPoint} from '@utils/helpers';

type Args = {
    reloadLabel: string;
    browserLabel: string;
    onReload: () => void;
    onOpenInBrowser: () => void;
};

export const showEmbedMenu = ({reloadLabel, browserLabel, onReload, onOpenInBrowser}: Args) => {
    const run = async (action: () => void) => {
        await dismissBottomSheet();
        action();
    };

    const renderContent = () => (
        <>
            <SlideUpPanelItem
                leftIcon='refresh'
                text={reloadLabel}
                onPress={() => run(onReload)}
            />
            <SlideUpPanelItem
                leftIcon='open-in-new'
                text={browserLabel}
                onPress={() => run(onOpenInBrowser)}
            />
        </>
    );

    bottomSheet(renderContent, [1, bottomSheetSnapPoint(2, ITEM_HEIGHT)]);
};
