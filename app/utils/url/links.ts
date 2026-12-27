// Copyright (c) 2015-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Modified for Weaver (K-279, 2026-12): http/https links that do not open inside the app go to the in-app browser (app/weaver/in_app_browser.ts) instead of the OS default browser; if it cannot open, the previous behavior (tryOpenURL, then the error alert) follows. K-279 R3: links to the server's Weaver (Redmine) pages open in the embedded screen (app/weaver/embed/open.ts), which hands every other link to the in-app browser as before.

import {Alert} from 'react-native';

import {handleDeepLink, matchDeepLink} from '@utils/deep_link';

import {openWeaverLink} from '../../weaver/embed/open';

import {isValidUrl, normalizeProtocol, tryOpenURL} from './index';

import type {IntlShape} from 'react-intl';

export const onOpenLinkError = (intl: IntlShape) => {
    Alert.alert(
        intl.formatMessage({
            id: 'mobile.link.error.title',
            defaultMessage: 'Error',
        }),
        intl.formatMessage({
            id: 'mobile.link.error.text',
            defaultMessage: 'Unable to open the link.',
        }),
    );
};

export const openLink = async (link: string, serverUrl: string, siteURL: string, intl: IntlShape) => {
    const url = normalizeProtocol(link);
    if (!url) {
        return;
    }

    const match = matchDeepLink(url, serverUrl, siteURL);

    if (match) {
        const {error} = await handleDeepLink(match, intl);
        if (error) {
            tryOpenURL(match.url, () => {
                onOpenLinkError(intl);
            });
        }
    } else if (isValidUrl(url)) {
        openWeaverLink(url, serverUrl, () => {
            tryOpenURL(url, () => {
                onOpenLinkError(intl);
            });
        });
    } else {
        tryOpenURL(url, () => {
            onOpenLinkError(intl);
        });
    }
};
