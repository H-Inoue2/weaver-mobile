// Copyright (c) 2015-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Modified for Weaver (K-39, 2026-10): development-only log of the launch props (to find where an invalid-link alert comes from).
// Modified for Weaver (K-172, 2026-11): also calls useWeaverNotifyDefaults (app/weaver/notify_defaults_hook.ts), which sets the default notification settings once per user.
// Modified for Weaver (K-279, 2026-12): also calls useWeaverHome (app/weaver/embed/home_hook.ts), which asks the server about the embedded Weaver screen.

import {useHardwareKeyboardEvents} from '@mattermost/hardware-keyboard';
import {useEffect, useCallback, useMemo} from 'react';
import {useIntl} from 'react-intl';
import {DeviceEventEmitter} from 'react-native';

import {autoUpdateTimezone} from '@actions/remote/user';
import {Events, Launch, Screens} from '@constants';
import {useServerUrl} from '@context/server';
import {useAppState} from '@hooks/device';
import useDidMount from '@hooks/did_mount';
import SecurityManager from '@managers/security_manager';
import {getAllServers} from '@queries/app/servers';
import {navigateToScreen, navigateToRoot} from '@screens/navigation';
import {NavigationStore} from '@store/navigation_store';
import {alertInvalidDeepLink, parseAndHandleDeepLink} from '@utils/deep_link';
import {logDebug, logError} from '@utils/log';
import {alertChannelArchived, alertChannelRemove, alertTeamRemove} from '@utils/navigation';
import {notificationError} from '@utils/notification';

import {useWeaverHome} from '../../../weaver/embed/home_hook';
import {useWeaverNotifyDefaults} from '../../../weaver/notify_defaults_hook';

import type {DeepLinkWithData, LaunchProps} from '@typings/launch';

const updateTimezoneIfNeeded = async () => {
    try {
        const servers = await getAllServers();
        for (const server of servers) {
            if (server.url && server.lastActiveAt > 0) {
                autoUpdateTimezone(server.url);
            }
        }
    } catch (e) {
        logError('Localize change', e);
    }
};

export function useHomeScreenEffects(props: LaunchProps) {
    const intl = useIntl();
    const appState = useAppState();
    const serverUrl = useServerUrl();

    useWeaverNotifyDefaults(serverUrl, appState);
    useWeaverHome(serverUrl, appState);

    useDidMount(() => {
        SecurityManager.start();
        updateTimezoneIfNeeded();
    });

    const handleFindChannels = useCallback(() => {
        if (!NavigationStore.isScreenInStack(Screens.FIND_CHANNELS)) {
            navigateToScreen(Screens.FIND_CHANNELS);
        }
    }, []);

    const events = useMemo(() => ({onFindChannels: handleFindChannels}), [handleFindChannels]);
    useHardwareKeyboardEvents(events);

    useEffect(() => {
        const notificationErrorListener = DeviceEventEmitter.addListener(Events.NOTIFICATION_ERROR, (value: 'Team' | 'Channel' | 'Post' | 'Connection') => {
            notificationError(intl, value);
        });

        const leaveTeamListener = DeviceEventEmitter.addListener(Events.LEAVE_TEAM, (displayName: string) => {
            alertTeamRemove(displayName, intl);
        });

        const leaveChannelListener = DeviceEventEmitter.addListener(Events.LEAVE_CHANNEL, (displayName: string) => {
            alertChannelRemove(displayName, intl);
        });

        const archivedChannelListener = DeviceEventEmitter.addListener(Events.CHANNEL_ARCHIVED, (displayName: string) => {
            alertChannelArchived(displayName, intl);
        });

        const crtToggledListener = DeviceEventEmitter.addListener(Events.CRT_TOGGLED, (isSameServer: boolean) => {
            if (isSameServer) {
                navigateToRoot();
            }
        });

        return () => {
            notificationErrorListener.remove();
            leaveTeamListener.remove();
            leaveChannelListener.remove();
            archivedChannelListener.remove();
            crtToggledListener.remove();
        };
    }, [intl]);

    useEffect(() => {
        if (appState === 'active') {
            autoUpdateTimezone(serverUrl);
        }
    }, [appState, serverUrl]);

    useDidMount(() => {
        if (__DEV__) {
            // Development only. The query string (login code, tokens) is never logged.
            logDebug('[weaver] home mount', props.launchType, 'launchError:', props.launchError, 'url:', (props.extra as DeepLinkWithData | undefined)?.url?.split('?')[0]);
        }

        if (props.launchType === Launch.DeepLink) {
            if (props.launchError) {
                alertInvalidDeepLink(intl);
                return;
            }

            const deepLink = props.extra as DeepLinkWithData;
            if (deepLink?.url) {
                parseAndHandleDeepLink(deepLink.url, intl, Screens.HOME, true).then((result) => {
                    if (result.error) {
                        alertInvalidDeepLink(intl);
                    }
                });
            }
        }
    });
}
