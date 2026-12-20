// Copyright (c) 2015-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {useNavigation} from 'expo-router';
import {useLayoutEffect} from 'react';

import {useWeaverMessage} from '../../weaver/messages';
import ImageEditScreen from '../../weaver/screens/image_edit';

// 画像を添付する前の編集画面のルート（K-275）。ヘッダーなし・戻るスワイプ無効（自分と親）。
// useLayoutEffect で掛ける（useEffect だとスライドインの間に、(modals) 既定の見出しが1フレーム出る）。
export default function ImageEditRoute() {
    const navigation = useNavigation();
    const t = useWeaverMessage();
    const title = t('weaver.image_edit.title');

    useLayoutEffect(() => {
        navigation.setOptions({headerShown: false, gestureEnabled: false, title});
    }, [navigation, title]);

    // チャンネルから開いたときに閉じるのは、内側の戻るスワイプではなく、外側のページシートの下スワイプ。親にも掛け、外れるときに戻す
    useLayoutEffect(() => {
        const parent = navigation.getParent?.();
        parent?.setOptions({gestureEnabled: false});
        return () => {
            parent?.setOptions({gestureEnabled: true});
        };
    }, [navigation]);

    return (<ImageEditScreen/>);
}
