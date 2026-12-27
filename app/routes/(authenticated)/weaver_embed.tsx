// Copyright (c) 2015-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {useNavigation} from 'expo-router';
import {useLayoutEffect} from 'react';

import {usePropsFromParams} from '@hooks/props_from_params';

import OverlayScreen from '../../weaver/embed/overlay_screen';

// アプリ内の埋め込みの重ね画面のルート（K-279）。ヘッダーなし。戻るスワイプは無効（埋め込みの中の「ページを戻る」とぶつかるため）。
export default function WeaverEmbedRoute() {
    const navigation = useNavigation();
    const {serverUrl, url} = usePropsFromParams<{serverUrl: string; url: string}>();

    useLayoutEffect(() => {
        navigation.setOptions({headerShown: false, gestureEnabled: false});
    }, [navigation]);

    return (
        <OverlayScreen
            serverUrl={serverUrl}
            url={url}
        />
    );
}
