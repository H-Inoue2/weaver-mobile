// Copyright (c) 2015-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {useNavigation} from 'expo-router';
import React, {useLayoutEffect} from 'react';

import {K279DiagOverlayScreen} from '../../weaver/embed/k279_diag_screen';

// K-279: 重ね画面のルート（診断ビルド）。ヘッダーなし・戻るスワイプ無効（埋め込みの中の左端スワイプとぶつからないように）。
export default function WeaverEmbedRoute() {
    const navigation = useNavigation();

    useLayoutEffect(() => {
        navigation.setOptions({headerShown: false, gestureEnabled: false});
    }, [navigation]);

    return (<K279DiagOverlayScreen/>);
}
