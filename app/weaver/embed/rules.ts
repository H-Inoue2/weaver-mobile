// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: アプリ内の埋め込み（ワークフロー・カレンダー）の純粋な規則と定数（K279_R3R4_詳細設計書 §4・§5・§8.3・§10.3・§11.3）。
// 行き先の許可・知らせの受け口・本人の照合は危険領域。文字列の前方一致では比べず、URL を解析して比べる。

import {URL} from 'react-native-url-polyfill';

export const PLUGIN_ID = 'com.weaver.branding';
export const HOME_PATH = '/api/v1/weaver_home';
export const MSG_MAX = 256;
export const WORKFLOW_PATH = '/weaver_workflow';
export const CALENDAR_PATH = '/calendar';
export const COUNSELING_PATH = '/calendar/slots'; // K-288: カウンセリング予約
export const ACCESS_PATH = '/cdn-cgi/access/'; // 入口の確認が配下のホストに予約している道

export const THROTTLE_MS = 30000;
export const DONE_WAIT_MS = 1000;
export const NOTIFY_WAIT_MS = 10000;
export const PURGE_LIMIT_MS = 5000;
export const DROP_LIMIT_MS = 1000;
export const OPEN_DEBOUNCE_MS = 1000;
export const OPENING_LIMIT_MS = 3000;
export const NOTIFY_DEDUPE_MS = 10000;
export const CRASH_WINDOW_MS = 60000;
export const MISMATCH_LIMIT = 3;
export const HOP_WAIT_MS = 10000;

export type NavClass = 'embed' | 'cf' | 'frame_ok' | 'access_hop' | 'app' | 'browser' | 'block';
export type NavAfter = 'cf' | 'hop' | 'other'; // 直前に許した最上位（確認の画面・段・その他）
export type NavAction = 'pass' | 'refuse' | 'wait' | 'timeout';
export type DoneKind = 'approve' | 'approve_final' | 'send_back' | 'reject' | 'submit' | 'resubmit';
export type RejectReason = 'not_ascii' | 'too_long' | 'not_json' | 'bad_mark' | 'bad_ready' | 'bad_done' | 'bad_type';
export type EmbedPhase = 'checking' | 'loading_first' | 'shown' | 'offline' | 'covering' | 'blocked';
export type HomePhase = 'unknown' | 'ok' | 'absent' | 'unavailable';
export type OS = 'ios' | 'android';

const BASE_MAX = 2048;
const USER_ID_MAX = 2147483647;
const CF_SUFFIX = '.cloudflareaccess.com';

// 受ける完了の種類と一言の対応（1つの表。表に無い種類は受けない）
const DONE_KEYS = {
    approve: 'weaver.embed.done.approved',
    approve_final: 'weaver.embed.done.approved',
    send_back: 'weaver.embed.done.sent_back',
    reject: 'weaver.embed.done.rejected',
    submit: 'weaver.embed.done.submitted',
    resubmit: 'weaver.embed.done.submitted',
} as const;

type ParsedUrl = {
    protocol: string;
    username: string;
    password: string;
    host: string;
    hostname: string;
    port: string;
    pathname: string;
    search: string;
    hash: string;
};

const parseUrl = (text: string): ParsedUrl | undefined => {
    try {
        return new URL(text) as unknown as ParsedUrl;
    } catch {
        return undefined;
    }
};

// 使っている URL の部品（react-native-url-polyfill の中身）はホストを小文字にしないので、自分でそろえる。
// 英大文字だけを直す（全角などを ASCII へ寄せて、別のホストを同じと扱わないため）。
const lowerAscii = (text: string) => text.replace(/[A-Z]/g, (c) => c.toLowerCase());

const hostOf = (url: ParsedUrl) => lowerAscii(url.host);

const trimSlashes = (path: string) => path.replace(/\/+$/, '');

const isPlainHttps = (url: ParsedUrl) => url.protocol === 'https:' && !url.username && !url.password;

export const normalizeBaseUrl = (text: string): string | undefined => {
    if (!text || text.length > BASE_MAX) {
        return undefined;
    }
    const url = parseUrl(text);
    if (!url || !isPlainHttps(url) || !url.hostname || url.search || url.hash) {
        return undefined;
    }
    return `https://${hostOf(url)}${trimSlashes(url.pathname)}`;
};

// 土台（同じホストとポート）の下なら、土台を除いたパスを返す。下でなければ undefined。
const pathUnderBase = (url: ParsedUrl, baseUrl: string): string | undefined => {
    const base = parseUrl(baseUrl);
    if (!base || !isPlainHttps(url) || hostOf(url) !== hostOf(base)) {
        return undefined;
    }
    const basePath = trimSlashes(base.pathname);
    if (url.pathname !== basePath && !url.pathname.startsWith(`${basePath}/`)) {
        return undefined;
    }
    return url.pathname.slice(basePath.length);
};

export const isAccessPath = (url: string): boolean => Boolean(parseUrl(url)?.pathname.startsWith(ACCESS_PATH));

const isCfHost = (hostname: string) => hostname.endsWith(CF_SUFFIX) && hostname.length > CF_SUFFIX.length;

export const classifyNavigation = (
    url: string,
    ctx: {baseUrl: string; serverUrl: string; isTopFrame: boolean; after?: NavAfter},
): NavClass => {
    const target = parseUrl(url);
    if (!target) {
        return 'block';
    }
    if (pathUnderBase(target, ctx.baseUrl) !== undefined) {
        return 'embed';
    }

    if (isPlainHttps(target) && !target.port && isCfHost(lowerAscii(target.hostname))) {
        return 'cf';
    }

    if (!ctx.isTopFrame) {
        const about = target.protocol === 'about:' && (target.pathname === 'blank' || target.pathname === 'srcdoc');
        return about || target.protocol === 'blob:' ? 'frame_ok' : 'block';
    }

    // ここから最上位だけ（枠の中からはアプリの画面もブラウザも開かない）
    // 入口の確認の段: 確認の画面か段の続きだけ。ホストは問わない（§21.2）
    if ((ctx.after === 'cf' || ctx.after === 'hop') && isPlainHttps(target) && !target.port && target.pathname.startsWith(ACCESS_PATH)) {
        return 'access_hop';
    }

    if (target.protocol === 'mattermost:' || target.protocol === 'weaver:') {
        return 'app';
    }
    const server = parseUrl(ctx.serverUrl);
    if (target.protocol === 'https:' && server?.protocol === 'https:' && hostOf(target) === hostOf(server)) {
        return 'app';
    }
    return target.protocol === 'https:' || target.protocol === 'http:' ? 'browser' : 'block';
};

const SCHEMES: Record<string, string> = {'https:': 'https', 'http:': 'http'};

// 行き先の記録の1行（§21.4）。固定の語だけで、ホスト名・パス・クエリは写さない
export const navLogLine = (
    action: NavAction,
    navClass: NavClass,
    url: string,
    ctx: {baseUrl: string; serverUrl: string; isTopFrame: boolean},
): string => {
    const target = parseUrl(url);
    const sameHost = (other: string) => {
        const parsed = parseUrl(other);
        return Boolean(target?.hostname && parsed) && hostOf(target!) === hostOf(parsed!);
    };
    let host = 'other';
    if (sameHost(ctx.baseUrl)) {
        host = 'base';
    } else if (sameHost(ctx.serverUrl)) {
        host = 'server';
    } else if (target && isCfHost(lowerAscii(target.hostname))) {
        host = 'cf';
    }
    const scheme = SCHEMES[target?.protocol ?? ''] ?? 'other';
    const path = isAccessPath(url) ? 'access' : 'other';
    return `K-279: nav ${action} ${navClass} top=${ctx.isTopFrame ? 'y' : 'n'} scheme=${scheme} host=${host} path=${path}`;
};

// iPhone は送った枠の URL、Android は origin だけ（パスが付いて来ても origin で比べる）
export const isTrustedSender = (eventUrl: string | undefined, baseUrl: string, os: OS): boolean => {
    const url = eventUrl ? parseUrl(eventUrl) : undefined;
    if (!url) {
        return false;
    }
    if (os === 'ios') {
        return pathUnderBase(url, baseUrl) !== undefined;
    }
    const base = parseUrl(baseUrl);
    return Boolean(base) && url.protocol === 'https:' && hostOf(url) === hostOf(base!);
};

const isUserId = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= USER_ID_MAX;

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOwn = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);

const hasExactKeys = (object: Record<string, unknown>, keys: string[]) =>
    Object.keys(object).length === keys.length && keys.every((key) => hasOwn(object, key));

export const parseEmbedMessage = (data: unknown):
    {ok: true; type: 'ready'; userId: number} |
    {ok: true; type: 'done'; kind: DoneKind} |
    {ok: false; reason: RejectReason} => {
    if (typeof data !== 'string' || !(/^[\x20-\x7E]*$/).test(data)) {
        return {ok: false, reason: 'not_ascii'};
    }
    if (data.length > MSG_MAX) {
        return {ok: false, reason: 'too_long'};
    }

    let message: unknown;
    try {
        message = JSON.parse(data);
    } catch {
        return {ok: false, reason: 'not_json'};
    }
    if (!isObject(message)) {
        return {ok: false, reason: 'not_json'};
    }
    if (message.weaver !== 1) {
        return {ok: false, reason: 'bad_mark'};
    }

    if (message.type === 'ready') {
        const userId = message.user_id;
        if (!hasExactKeys(message, ['weaver', 'type', 'user_id']) || !isUserId(userId)) {
            return {ok: false, reason: 'bad_ready'};
        }
        return {ok: true, type: 'ready', userId};
    }

    if (message.type === 'done') {
        const kind = message.kind;
        if (!hasExactKeys(message, ['weaver', 'type', 'kind']) || typeof kind !== 'string' || !hasOwn(DONE_KEYS, kind)) {
            return {ok: false, reason: 'bad_done'};
        }
        return {ok: true, type: 'done', kind: kind as DoneKind};
    }

    return {ok: false, reason: 'bad_type'};
};

export const doneMessageKey = (kind: DoneKind) => DONE_KEYS[kind];

export const isBadgeText = (value: unknown): value is string =>
    typeof value === 'string' && (/^[1-9][0-9]?\+?$/).test(value);

export type HomeAnswer =
    {kind: 'failed'} |
    {kind: 'unavailable'; userId?: number} |
    {kind: 'ok'; baseUrl: string; userId?: number; total?: string; workflow: boolean; calendar: boolean; counseling?: boolean};

export const parseHomeResponse = (body: unknown): HomeAnswer => {
    if (!isObject(body) || body.version !== 1) {
        return {kind: 'failed'};
    }
    const userId = isUserId(body.redmine_user_id) ? body.redmine_user_id : undefined;
    const baseUrl = typeof body.redmine_url === 'string' ? normalizeBaseUrl(body.redmine_url) : undefined;
    if (!baseUrl) {
        return {kind: 'unavailable', userId};
    }
    const both = typeof body.workflow === 'boolean' && typeof body.calendar === 'boolean';
    return {
        kind: 'ok',
        baseUrl,
        userId,
        total: isBadgeText(body.total) ? body.total : undefined,
        workflow: both ? body.workflow as boolean : true,
        calendar: both ? body.calendar as boolean : true,

        // K-288: Redmine に聞けなかった答えでは undefined（前の値を保つ）。聞けたときは true だけを true にする
        counseling: both ? body.counseling === true : undefined,
    };
};

export const isApprovalLink = (url: string, baseUrl: string): boolean => {
    const target = parseUrl(url);
    if (!target || target.search) {
        return false;
    }
    const path = pathUnderBase(target, baseUrl);
    return path !== undefined && (/^\/(issues|weaver_workflow\/requests)\/[0-9]{1,9}$/).test(path);
};

// 本文の https の URL（出てきた順）。区切りは空白と <>()[]"'、末尾の . , ) 。 、 は外す。
export const extractHttpsUrls = (message: string): string[] =>
    (message.match(/https:\/\/[^\s<>()[\]"']+/g) || []).map((url) => url.replace(/[.,)。、]+$/, ''));

export const titleForPath = (url: string, baseUrl: string): 'workflow' | 'calendar' | 'weaver' => {
    const target = parseUrl(url);
    const path = target ? pathUnderBase(target, baseUrl) : undefined;
    const startsWith = (prefix: string) => path === prefix || Boolean(path?.startsWith(`${prefix}/`));
    if (startsWith(WORKFLOW_PATH) || startsWith('/issues')) {
        return 'workflow';
    }
    return startsWith(CALENDAR_PATH) ? 'calendar' : 'weaver';
};

// ワークフローの入口の画面そのもの（末尾の / は無視。クエリと # は見ない。§10.4）
export const isWorkflowEntry = (url: string, baseUrl: string): boolean => {
    const target = parseUrl(url);
    const path = target ? pathUnderBase(target, baseUrl) : undefined;
    return path !== undefined && trimSlashes(path) === WORKFLOW_PATH;
};

export const evaluateIdentity = ({phase, pageUserId, serverUserId}: {
    phase: EmbedPhase;
    pageUserId?: number;
    serverUserId?: number;
}): 'mismatch' | 'match' | 'skip' => {
    if (phase === 'covering' || phase === 'blocked' || phase === 'offline') {
        return 'skip';
    }
    if (pageUserId === undefined || serverUserId === undefined) {
        return 'skip';
    }
    return pageUserId === serverUserId ? 'match' : 'mismatch';
};
