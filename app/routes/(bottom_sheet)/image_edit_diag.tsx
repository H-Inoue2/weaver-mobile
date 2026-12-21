// Copyright (c) 2015-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React from 'react';

import ImageEditScreen from '../../weaver/screens/image_edit';

// 診断ビルド D2 専用（K-275。main に入れる前に、このファイルを消す。外す場所は toolbars.tsx の診断ブロックの先頭に列挙）。
// 開き方 M: シートなしのモーダル。ギャラリーと同じ置き場所（(bottom_sheet) の並びの既定: transparentModal・戻るスワイプ無効・アニメーションなし・見出しなし）をそのまま使う。
// 親（シート）への gestureEnabled の付け外しは、この開き方では要らないので行わない。
export default function ImageEditDiagBottomSheetRoute() {
    return (<ImageEditScreen diagOpening='M'/>);
}
