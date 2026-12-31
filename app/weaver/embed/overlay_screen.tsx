// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: 重ね画面（詳細設計 §2・§5.4・§7）。受け取った url は、受け取ったサーバーの土台でもう一度確かめる。

import {useNavigation} from 'expo-router';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {useIntl} from 'react-intl';
import {DeviceEventEmitter, StyleSheet} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';

import {Screens} from '@constants';
import {SNACK_BAR_TYPE} from '@constants/snack_bar';
import useAndroidHardwareBackHandler from '@hooks/android_back_handler';
import useDidMount from '@hooks/did_mount';
import {logWarning} from '@utils/log';
import {showSnackBar} from '@utils/snack_bar';
import {tryOpenURL} from '@utils/url';

import {openInAppBrowser} from '../in_app_browser';
import {getWeaverMessage, useWeaverMessage} from '../messages';

import {embedDeps} from './deps';
import EmbedBar, {useEmbedStatusText} from './embed_bar';
import {showEmbedMenu} from './embed_menu';
import {useEmbedPalette} from './embed_palette';
import EmbedView, {type EmbedViewRef} from './embed_view';
import {getHomeState, markStaleEntry, refresh, waitForAnswerAfter} from './home_store';
import {CLOSE_EVENT, closeEmbedOverlay, overlayShown} from './open';
import {classifyNavigation, DONE_WAIT_MS, doneMessageKey, titleForPath, type DoneKind} from './rules';

type Props = {
    serverUrl: string;
    url: string;
};

const CLOSE_GUARD_MS = 1000;

const styles = StyleSheet.create({
    flex: {flex: 1},
});

const openInBrowser = (url: string) => openInAppBrowser(url, () => tryOpenURL(url));

const doneText = (locale: string, kind: DoneKind, total: string | undefined) => {
    const text = getWeaverMessage(locale, doneMessageKey(kind));
    if (!total) {
        return text;
    }
    const remaining = getWeaverMessage(locale, 'weaver.embed.done.remaining').replace('{n}', total);
    return locale === 'ja' ? `${text}${remaining}` : `${text} ${remaining}`;
};

export default function OverlayScreen({serverUrl, url}: Props) {
    const t = useWeaverMessage();
    const {locale} = useIntl();
    const navigation = useNavigation();
    useEmbedStatusText('mount'); // K-289 FR-13: 表示から外れるまで、時計・電池の文字を帯の明暗に合わせる
    const palette = useEmbedPalette();
    const [baseUrl] = useState(() => {
        const base = getHomeState(serverUrl).baseUrl;
        return base && classifyNavigation(url, {baseUrl: base, serverUrl, isTopFrame: true}) === 'embed' ? base : undefined;
    });
    const [title, setTitle] = useState(() => (baseUrl ? titleForPath(url, baseUrl) : 'weaver'));
    const viewRef = useRef<EmbedViewRef>(null);
    const canGoBack = useRef(false);
    const doneHandled = useRef(false);
    const closedAt = useRef(-Infinity);

    // 2枚目を開くときは、この画面が自分だけを外す
    useEffect(() => {
        const subscription = DeviceEventEmitter.addListener(CLOSE_EVENT, () => navigation.goBack());
        return () => subscription.remove();
    }, [navigation]);

    useDidMount(() => {
        overlayShown();
        if (!baseUrl) {
            closeEmbedOverlay().
                then(() => openInBrowser(url)).
                catch(() => logWarning('K-279: close failed'));
            return;
        }
        refresh(serverUrl, 'connect');
    });

    const close = useCallback(() => {
        const now = embedDeps.now();
        if (now - closedAt.current < CLOSE_GUARD_MS) {
            return;
        }
        closedAt.current = now;
        closeEmbedOverlay();
    }, []);

    const onBack = useCallback(() => {
        if (canGoBack.current) {
            viewRef.current?.goBack();
        } else {
            close();
        }
    }, [close]);
    useAndroidHardwareBackHandler(Screens.WEAVER_EMBED, onBack);

    // 完了の知らせは1回だけ: 聞き直す → 閉じる → done の後の答えを少し待つ → 一言
    const onDone = useCallback((kind: DoneKind) => {
        if (doneHandled.current) {
            return;
        }
        doneHandled.current = true;
        const seq = refresh(serverUrl, 'done');
        markStaleEntry(serverUrl); // タブの入口の画面の数は、次に表示した時に読み直す
        const finish = async () => {
            await closeEmbedOverlay();
            const total = await waitForAnswerAfter(serverUrl, seq, DONE_WAIT_MS);
            showSnackBar({barType: SNACK_BAR_TYPE.PLUGIN_TOAST, customMessage: doneText(locale, kind, total)});
        };
        finish().catch(() => logWarning('K-279: close failed'));
    }, [serverUrl, locale]);

    const onMenu = useCallback(() => {
        showEmbedMenu({
            reloadLabel: t('weaver.embed.reload'),
            browserLabel: t('weaver.embed.open_in_browser'),
            onReload: () => viewRef.current?.reload(),
            onOpenInBrowser: () => openInBrowser(viewRef.current?.currentUrl() ?? url),
        });
    }, [t, url]);

    return (
        <SafeAreaView
            edges={['bottom', 'left', 'right']}
            style={[styles.flex, {backgroundColor: palette.page}]}
        >
            <EmbedBar
                title={t(`weaver.embed.title.${title}`)}
                leftIcon='close'
                leftLabel={t('weaver.embed.close')}
                onLeft={close}
                menuLabel={t('weaver.embed.menu')}
                onMenu={onMenu}
            />
            {baseUrl && (
                <EmbedView
                    ref={viewRef}
                    serverUrl={serverUrl}
                    baseUrl={baseUrl}
                    initialUrl={url}
                    kind='overlay'
                    onDone={onDone}
                    onTitle={setTitle}
                    onCanGoBack={(value) => {
                        canGoBack.current = value;
                    }}
                />
            )}
        </SafeAreaView>
    );
}
