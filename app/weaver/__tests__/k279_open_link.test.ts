// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R1 単体テスト T-1・T-2（設計書 §5.1）: openLink の分岐（http/https → アプリ内ブラウザの口、それ以外・自サーバーは従来）と、開けないときの落とし先。
// 守るもの: http/https が外へ出たまま／tel: や自サーバーまでアプリ内へ行く／開けないときに何も起きない。
// 作り: 口（../in_app_browser）は jest.mock。tryOpenURL・matchDeepLink・handleDeepLink は spyOn（上流 links.test.ts と同じ書き方）。

import {createIntl} from 'react-intl';
import {Alert} from 'react-native';

import * as DeepLinkUtils from '@utils/deep_link';
import * as Links from '@utils/url/links';

import * as UrlUtils from '@utils/url';

import {openInAppBrowser} from '../in_app_browser';

jest.mock('../in_app_browser', () => ({openInAppBrowser: jest.fn()}));

const intl = createIntl({locale: 'en', messages: {}});
intl.formatMessage = jest.fn();

const SERVER = 'https://chat.example.test';
const SITE = 'https://chat.example.test';

describe('K-279 T-1 openLink の分岐', () => {
    let tryOpen: jest.SpyInstance;
    let match: jest.SpyInstance;
    let handle: jest.SpyInstance;

    beforeEach(() => {
        jest.clearAllMocks();
        tryOpen = jest.spyOn(UrlUtils, 'tryOpenURL').mockImplementation(() => undefined);
        jest.spyOn(UrlUtils, 'normalizeProtocol').mockImplementation((u: string) => u);
        match = jest.spyOn(DeepLinkUtils, 'matchDeepLink');
        handle = jest.spyOn(DeepLinkUtils, 'handleDeepLink');
    });

    const rows: Array<{name: string; link: string; matched: boolean; handleError: boolean; browser: number; tryOpenUrl?: string}> = [
        {name: 'https で自サーバーと不一致 → アプリ内ブラウザ（tryOpenURL は呼ばない）', link: 'https://other.example.test/a', matched: false, handleError: false, browser: 1},
        {name: 'tel: → 従来どおり tryOpenURL（口は呼ばない）', link: 'tel:+81312345678', matched: false, handleError: false, browser: 0, tryOpenUrl: 'tel:+81312345678'},
        {name: '自サーバーのリンクで処理成功 → どちらも呼ばない', link: 'https://chat.example.test/team/pl/abc', matched: true, handleError: false, browser: 0},
        {name: '自サーバーのリンクで処理失敗 → 口は呼ばず tryOpenURL(match.url)', link: 'https://chat.example.test/team/pl/abc', matched: true, handleError: true, browser: 0, tryOpenUrl: 'https://chat.example.test/team/pl/abc'},
    ];

    it.each(rows)('$name', async ({link, matched, handleError, browser, tryOpenUrl}) => {
        match.mockReturnValue(matched ? {type: 'permalink', url: link} : null);
        handle.mockResolvedValue({error: handleError});

        await Links.openLink(link, SERVER, SITE, intl);

        if (browser) {
            expect(openInAppBrowser).toHaveBeenCalledTimes(1);
            expect(openInAppBrowser).toHaveBeenCalledWith(link, expect.any(Function));
        } else {
            expect(openInAppBrowser).not.toHaveBeenCalled();
        }
        if (tryOpenUrl) {
            expect(tryOpen).toHaveBeenCalledTimes(1);
            expect(tryOpen).toHaveBeenCalledWith(tryOpenUrl, expect.any(Function));
        } else {
            expect(tryOpen).not.toHaveBeenCalled();
        }
    });

    it('T-2 開けないとき: 口へ渡した関数は tryOpenURL(url, 関数) を1回呼び、その関数は onOpenLinkError（Alert）を1回出す', async () => {
        const url = 'https://other.example.test/a';
        match.mockReturnValue(null);
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);

        await Links.openLink(url, SERVER, SITE, intl);
        const fallback = (openInAppBrowser as jest.Mock).mock.calls[0][1] as () => void;
        expect(tryOpen).not.toHaveBeenCalled();

        fallback();
        expect(tryOpen).toHaveBeenCalledTimes(1);
        expect(tryOpen).toHaveBeenCalledWith(url, expect.any(Function));
        expect(alert).not.toHaveBeenCalled();

        const onError = tryOpen.mock.calls[0][1] as () => void;
        onError();
        expect(alert).toHaveBeenCalledTimes(1);
    });
});
