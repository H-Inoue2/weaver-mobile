// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R4: 下のタブの絵と件数の札（詳細設計 §10.5）。聞く契機は持たず、今のサーバーの状態を読むだけ。
// 既存の札の部品は数値しか受けず 20+ を出せないので、同じ寸法の文字の札を置く（D-53）。

import React from 'react';
import {useIntl} from 'react-intl';
import {Platform, StyleSheet, Text, View} from 'react-native';

import CompassIcon from '@components/compass_icon';
import {BOTTOM_TAB_ICON_SIZE} from '@constants/view';
import {useServerUrl} from '@context/server';
import {changeOpacity} from '@utils/theme';

import {useWeaverMessage} from '../messages';

import {useHomeValue} from './home_hook';

type Props = {
    isFocused: boolean;
    theme: Theme;
};

const styles = StyleSheet.create({
    badge: {
        position: 'absolute',
        top: -1,
        left: 15,
        alignSelf: 'flex-end',
        textAlign: 'center',
        overflow: 'hidden',
        height: 20,
        minWidth: 24,
        borderRadius: 10,
        borderWidth: 2,
        paddingHorizontal: 5,
        fontSize: 11,
        lineHeight: Platform.select({android: 19, ios: 15}),
        fontFamily: 'OpenSans-Bold',
    },
    badgeOverflow: {paddingLeft: 4, paddingRight: 3},
});

export default function WorkTabIcon({isFocused, theme}: Props) {
    const serverUrl = useServerUrl();
    const total = useHomeValue(serverUrl, (state) => state.total);
    const t = useWeaverMessage();
    const {locale} = useIntl();

    let label = t('weaver.embed.tab.label');
    if (total) {
        const count = t('weaver.embed.tab.badge').replace('{n}', total);
        label = `${label}${locale === 'ja' ? '、' : ', '}${count}`;
    }

    // 読み上げ名は親のタブのボタンに集めさせる（D-59）
    return (
        <View accessibilityLabel={label}>
            <CompassIcon
                name='calendar-check-outline'
                size={BOTTOM_TAB_ICON_SIZE}
                color={isFocused ? theme.buttonBg : changeOpacity(theme.centerChannelColor, 0.48)}
            />
            {Boolean(total) && (
                <Text
                    numberOfLines={1}
                    style={[
                        styles.badge,
                        total === '99+' && styles.badgeOverflow,
                        {backgroundColor: theme.mentionBg, borderColor: theme.centerChannelBg, color: theme.mentionColor},
                    ]}
                >
                    {total}
                </Text>
            )}
        </View>
    );
}
