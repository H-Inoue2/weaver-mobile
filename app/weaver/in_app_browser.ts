// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R1: 投稿・DM のリンクを、アプリの上に重ねたブラウザ（iPhone＝Safari の部品、Android＝Chrome のカスタムタブ）で開く口。
// 決まりの正は設計書 §2.3 R-1〜R-8。React に依らない。`@utils/url/links` は読まない（links.ts が本ファイルを読むため循環になる）。
// 同期で戻り、例外を外へ出さない。開けないときは fallback（従来の外のブラウザ → それも失敗ならエラー表示）を1回だけ呼ぶ。

import * as WebBrowser from 'expo-web-browser';
import {Linking, Platform} from 'react-native';
import {Notifications} from 'react-native-notifications';

import {logWarning} from '@utils/log';

// R-5: 直前の呼び出しからこの間隔（ms）より短い呼び出しは捨てる（「開いている間」の旗は持たない）。
const MIN_INTERVAL_MS = 1000;
let lastOpenedAt = -Infinity;

type Removable = {remove: () => void};

// ログは固定の文言だけ。URL・例外の文面は出さない（NFR-03）。
const warn = (what: string) => logWarning(`K-279: ${what}`);

const callFallback = (fallback: () => void) => {
    try {
        fallback();
    } catch {
        warn('fallback failed');
    }
};

const dismissSafely = () => {
    try {
        WebBrowser.dismissBrowser();
    } catch {
        // 開いていないと部品が例外を出す。ここでは握る。
    }
};

// R-6: iPhone だけ。表示中に通知を開いた・URL が届いたら、かぶさった画面を閉じる。戻り値は購読を外す関数。
const watchAppCalls = (): () => void => {
    if (Platform.OS !== 'ios') {
        return () => undefined;
    }

    let active = true;
    const subs: Removable[] = [];
    const onCalled = () => {
        if (active) {
            dismissSafely();
        }
    };

    try {
        // 通知の completion は呼ばない（上流の受け手が呼ぶ）。
        subs.push(Notifications.events().registerNotificationOpened(onCalled) as Removable);
        subs.push(Linking.addEventListener('url', onCalled) as Removable);
    } catch {
        warn('subscribe failed');
    }

    return () => {
        active = false;
        subs.forEach((s) => {
            try {
                s.remove();
            } catch {
                // 外せなくても、active が偽なので何もしない。
            }
        });
    };
};

export function openInAppBrowser(url: string, fallback: () => void): void {
    const now = Date.now();
    if (now - lastOpenedAt < MIN_INTERVAL_MS) {
        return;
    }
    lastOpenedAt = now;

    let opening: Promise<unknown> | undefined;
    try {
        if (typeof WebBrowser.openBrowserAsync !== 'function') {
            callFallback(fallback);
            return;
        }
        const result: unknown = WebBrowser.openBrowserAsync(url, {createTask: false, showTitle: true});
        if (result && typeof (result as Promise<unknown>).then === 'function') {
            opening = result as Promise<unknown>;
        }
    } catch {
        warn('open failed');
        callFallback(fallback);
        return;
    }

    if (!opening) {
        warn('open returned no promise');
        callFallback(fallback);
        return;
    }

    const unwatch = watchAppCalls();
    opening.then(
        () => {
            unwatch();
        },
        () => {
            unwatch();
            warn('open rejected');
            callFallback(fallback);
        },
    );
}
