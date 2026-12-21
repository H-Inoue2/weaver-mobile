// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-274 R2（既読表示・アプリ側）: 自分の投稿の本文の下に出す「既読」（詳細設計 §4.7・§5）。
// 対象でない投稿・チャンネル画面以外では、購読も描画もせず何も返さない（hook を持たない外側で判定）。
// 対象の投稿だけ、境界の内側で自分の ID の値を購読する（値が変わった行だけ描き直す。例外はその行が出ないだけ）。
// 端末DB・ネイティブの部品・useServerUrl に依らない（要るものは post.tsx から props で受ける。上流の post.test.tsx では実物が描かれる）。
// 押す・長押しの受け口は持たない（押すと、投稿全体の既存の動きになる）。

import React, {type ReactNode, useCallback, useMemo, useSyncExternalStore} from 'react';
import {useIntl} from 'react-intl';
import {Text} from 'react-native';

import {Screens} from '@constants';
import {changeOpacity} from '@utils/theme';
import {typography} from '@utils/typography';

import {isReadReceiptTarget, READ_TEXT_OPACITY, readReceiptText} from '../read_receipt/rules';
import {ReadReceiptStore} from '../read_receipt/store';

import type PostModel from '@typings/database/models/servers/post';

type Props = {
    serverUrl: string;
    theme: Theme;
    currentUserId: string | undefined;
    location: string;
    post: PostModel;
}

type RowProps = {
    serverUrl: string;
    theme: Theme;
    post: PostModel;
}

// 描画の例外を受けて何も出さない（S-13・A06-c）。一度落ちたら、その行はそのまま何も出さない
class ReadReceiptBoundary extends React.Component<{children: ReactNode}, {failed: boolean}> {
    static getDerivedStateFromError() {
        return {failed: true};
    }

    state = {failed: false};

    render() {
        return this.state.failed ? null : this.props.children;
    }
}

const ReadReceiptRow = ({serverUrl, theme, post}: RowProps) => {
    const {locale} = useIntl();
    const channelId = post.channelId;
    const postId = post.id;
    const subscribe = useCallback((listener: () => void) => ReadReceiptStore.subscribe(serverUrl, channelId, postId, listener), [serverUrl, channelId, postId]);
    const getSnapshot = useCallback(() => ReadReceiptStore.getCount(serverUrl, channelId, postId), [serverUrl, channelId, postId]);
    const count = useSyncExternalStore(subscribe, getSnapshot);
    const style = useMemo(() => ({
        ...typography('Body', 75),
        color: changeOpacity(theme.centerChannelColor, READ_TEXT_OPACITY),
        marginTop: 4,
        alignSelf: 'flex-start' as const,
    }), [theme.centerChannelColor]);

    if (count < 1) {
        return null;
    }

    const {text, label} = readReceiptText(locale, ReadReceiptStore.getIsDirect(serverUrl, channelId), count);
    return (
        <Text
            accessibilityLabel={label}
            numberOfLines={1}
            style={style}
            testID={`weaver.read_receipt.${postId}`}
        >
            {text}
        </Text>
    );
};

const WeaverReadReceipt = ({serverUrl, theme, currentUserId, location, post}: Props) => {
    let target = false;
    try {
        target = location === Screens.CHANNEL && isReadReceiptTarget(post, currentUserId);
    } catch {
        target = false;
    }
    if (!target) {
        return null;
    }

    return (
        <ReadReceiptBoundary>
            <ReadReceiptRow
                serverUrl={serverUrl}
                theme={theme}
                post={post}
            />
        </ReadReceiptBoundary>
    );
};

export default WeaverReadReceipt;
