// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-283: アプリの WebView で行うログインの判定（詳細設計 §3。危険領域＝認証）。副作用のない関数だけ。

import {URL} from 'react-native-url-polyfill';

import Sso from '@constants/sso';
import {sanitizeUrl} from '@utils/url';

import type {OS} from '../embed/rules';

export type LoginNavigation = 'callback' | 'pass' | 'block';

export type LoginCallback =
    | {kind: 'code'; code: string}
    | {kind: 'token'; token: string; csrf: string}
    | {kind: 'bad'; reason: 'server' | 'values'};

// 使う部品だけの形（embed/rules.ts と同じく、URL の部品の型には頼らない）
type ParsedUrl = {
    protocol: string;
    username: string;
    password: string;
    hostname: string;
    port: string;
    pathname: string;
    searchParams: {get: (name: string) => string | null};
};

const parseUrl = (text: string): ParsedUrl | undefined => {
    try {
        return new URL(text) as unknown as ParsedUrl;
    } catch {
        return undefined;
    }
};

// 使っている URL の部品はホストを小文字にしないことがある。英大文字だけを直す
const lowerAscii = (text: string) => text.replace(/[A-Z]/g, (c) => c.toLowerCase());

// どのログインを WebView で行うか。全部を満たす時だけ（§3.1）。OS は embedSupported() ではなく os() で見る（差-1）
export const shouldUseWebLogin = (input: {
    os: OS;
    ssoType: string;
    externalBrowser: string | undefined;
    nativeEntra: boolean;
    serverUrl: string;
}): boolean => (
    input.os === 'ios' &&
    input.ssoType === Sso.GITLAB &&
    input.externalBrowser !== 'true' &&
    input.nativeEntra === false &&
    parseUrl(input.serverUrl)?.protocol === 'https:'
);

// 行き先の判定（§3.2 の表の順）。比べるのは解析した部品で、文字列の前方一致は使わない
export const classifyLoginNavigation = (
    url: string,
    {isTopFrame, redirectUrl}: {isTopFrame?: boolean; redirectUrl: string},
): LoginNavigation => {
    const target = parseUrl(url);
    const redirect = parseUrl(redirectUrl);
    if (!target || !redirect) {
        return 'block';
    }
    const noUser = !target.username && !target.password;

    if (
        isTopFrame === true &&
        lowerAscii(target.protocol) === lowerAscii(redirect.protocol) &&
        target.hostname === redirect.hostname &&
        noUser && !target.port &&
        (target.pathname === '' || target.pathname === '/')
    ) {
        return 'callback';
    }
    if (target.protocol === 'https:' && noUser) {
        return 'pass';
    }
    if (isTopFrame !== true) {
        const about = target.protocol === 'about:' && (target.pathname === 'blank' || target.pathname === 'srcdoc');
        if (about || target.protocol === 'blob:') {
            return 'pass';
        }
    }
    return 'block';
};

// 戻りの解析（§3.3）。上流と違い、srv が無い戻りは通さない。返す合言葉は呼んだ側の局所の変数だけに置く（I-4）
export const parseLoginCallback = (url: string, serverUrl: string): LoginCallback => {
    const params = parseUrl(url)?.searchParams;
    if (!params) {
        return {kind: 'bad', reason: 'values'};
    }
    const srv = params.get('srv');
    if (!srv || sanitizeUrl(srv) !== sanitizeUrl(serverUrl)) {
        return {kind: 'bad', reason: 'server'};
    }
    const code = params.get('login_code');
    if (code) {
        return {kind: 'code', code};
    }
    const token = params.get('MMAUTHTOKEN');
    const csrf = params.get('MMCSRF');
    if (token && csrf) {
        return {kind: 'token', token, csrf};
    }
    return {kind: 'bad', reason: 'values'};
};

// 帯に出すホスト名。https の時だけで、パスとクエリは返さない（NFR-02）
export const displayHost = (url: string): string | undefined => {
    const target = parseUrl(url);
    if (!target || target.protocol !== 'https:' || !target.hostname) {
        return undefined;
    }
    return lowerAscii(target.hostname);
};
