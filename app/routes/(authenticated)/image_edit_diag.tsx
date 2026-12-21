// Copyright (c) 2015-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {useNavigation} from 'expo-router';
import React, {useLayoutEffect} from 'react';

import ImageEditScreen from '../../weaver/screens/image_edit';

// 診断ビルド D2 専用（K-275。main に入れる前に、このファイルを消す。外す場所は toolbars.tsx の診断ブロックの先頭に列挙）。
// 開き方 C: 通常の全画面（(authenticated) の並びの既定: card・見出しなし）。戻るスワイプは現行と同じく画面側で止める。
export default function ImageEditDiagAuthenticatedRoute() {
    const navigation = useNavigation();

    useLayoutEffect(() => {
        navigation.setOptions({headerShown: false, gestureEnabled: false});
    }, [navigation]);

    return (<ImageEditScreen diagOpening='C'/>);
}
