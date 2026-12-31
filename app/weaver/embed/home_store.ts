// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: サーバーごとの状態（詳細設計 §5.3・§10.1・§10.2）。メモリに持ち、覚えるのは Redmine の土台の URL だけ（Global 表）。
// モジュールのメモリはログアウトでは消えないので、forgetServerMemory で捨て、世代番号で古い要求の答えを捨てる（D-71）。

import {logWarning} from '@utils/log';

import {embedDeps} from './deps';
import {fetchWeaverHome, type HomeFetchResult} from './home_client';
import {type HomePhase, normalizeBaseUrl, parseHomeResponse, THROTTLE_MS} from './rules';

export const URLS_KEY = 'weaver_embed_redmine_urls';

export type HomeState = {
    phase: HomePhase;
    baseUrl?: string;
    serverUserId?: number;
    total?: string;
    workflow: boolean;
    calendar: boolean;
    counseling: boolean; // K-288: 分からないうちは false
    requesting: boolean;
    seq: number;
    appliedSeq: number;
    generation: number;
    staleEntry: boolean; // 完了の後、タブの入口の画面の数が古い（§10.4）
};

export type RefreshReason = 'connect' | 'foreground' | 'tab_focus' | 'done';

type Waiter = {seq: number; resolve: (total: string | undefined) => void};

type Entry = Omit<HomeState, 'baseUrl'> & {
    lastStartAt?: number;
    pendingDone: boolean;
    waiters: Set<Waiter>;
    listeners: Set<(state: HomeState) => void>;
};

const entries = new Map<string, Entry>();

// 覚えた Redmine の場所（全サーバー分）。baseUrl はここが唯一の持ち主。
const remembered = new Map<string, string>();

// このメモリで答えを得た・消したサーバー（後から読み込んだ保存の値で上書きしない）
const touched = new Set<string>();

let loading: Promise<void> | undefined;
let loaded = false;
let writing: Promise<unknown> = Promise.resolve();

const entryOf = (serverUrl: string): Entry => {
    let entry = entries.get(serverUrl);
    if (!entry) {
        entry = {
            phase: 'unknown',
            workflow: true,
            calendar: true,
            counseling: false,
            requesting: false,
            seq: 0,
            appliedSeq: 0,
            generation: 0,
            staleEntry: false,
            pendingDone: false,
            waiters: new Set(),
            listeners: new Set(),
        };
        entries.set(serverUrl, entry);
    }
    return entry;
};

export const getHomeState = (serverUrl: string): HomeState => {
    const entry = entries.get(serverUrl);
    return {
        phase: entry?.phase ?? 'unknown',
        baseUrl: remembered.get(serverUrl),
        serverUserId: entry?.serverUserId,
        total: entry?.total,
        workflow: entry?.workflow ?? true,
        calendar: entry?.calendar ?? true,
        counseling: entry?.counseling ?? false,
        requesting: entry?.requesting ?? false,
        seq: entry?.seq ?? 0,
        appliedSeq: entry?.appliedSeq ?? 0,
        generation: entry?.generation ?? 0,
        staleEntry: entry?.staleEntry ?? false,
    };
};

export const isUsable = (serverUrl: string): boolean => {
    const {phase, baseUrl} = getHomeState(serverUrl);
    return (phase === 'ok' || phase === 'unknown') && Boolean(baseUrl);
};

// このサーバーで、口の答えか覚えた場所のどちらかがある
export const hasState = (serverUrl: string): boolean => {
    const {phase, baseUrl} = getHomeState(serverUrl);
    return phase !== 'unknown' || Boolean(baseUrl);
};

export const getRememberedBases = (): string[] => [...new Set(remembered.values())];

const notify = (serverUrl: string) => {
    const listeners = entries.get(serverUrl)?.listeners;
    if (!listeners?.size) {
        return;
    }
    const state = getHomeState(serverUrl);
    [...listeners].forEach((listener) => listener(state));
};

export const subscribeHome = (serverUrl: string, listener: (state: HomeState) => void): (() => void) => {
    const {listeners} = entryOf(serverUrl);
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

const readRemembered = async () => {
    try {
        const stored = await embedDeps.readGlobal(URLS_KEY) as Record<string, unknown> | undefined | null;
        Object.entries(stored || {}).forEach(([serverUrl, value]) => {
            const baseUrl = typeof value === 'string' ? normalizeBaseUrl(value) : undefined;
            if (baseUrl && !touched.has(serverUrl)) {
                remembered.set(serverUrl, baseUrl);
            }
        });
        loaded = true;
    } catch {
        logWarning('K-279: home load');

        // 読めなかったときは、次の呼び出しで読み直す
        loading = undefined;
    }
};

// 読めなくても拒否しない
export const loadRemembered = (): Promise<void> => {
    if (!loading) {
        loading = readRemembered();
    }
    return loading;
};

// 書き込みは順に1本ずつ。保存の値を読めていないうちは書かない（ほかのサーバーの行を消さないため）。
const persist = (): Promise<unknown> => {
    writing = writing.then(async () => {
        await loadRemembered();
        if (loaded) {
            await embedDeps.storeGlobal(URLS_KEY, Object.fromEntries(remembered));
        }
    }).catch(() => logWarning('K-279: home save'));
    return writing;
};

const setRemembered = (serverUrl: string, baseUrl: string | undefined) => {
    touched.add(serverUrl);
    if (baseUrl === undefined) {
        remembered.delete(serverUrl);
    } else {
        remembered.set(serverUrl, baseUrl);
    }
    persist();
};

export const forgetServer = async (serverUrl: string): Promise<void> => {
    await loadRemembered();
    touched.add(serverUrl);
    remembered.delete(serverUrl);
    await persist();
};

const apply = (serverUrl: string, entry: Entry, result: HomeFetchResult) => {
    // 200 で形の合う total が来たときだけ持つ
    entry.total = undefined;

    if (result.status === 'absent') {
        logWarning('K-279: home absent');
        entry.phase = 'absent';
        entry.counseling = false;
        setRemembered(serverUrl, undefined);
        return;
    }
    if (result.status === 'unknown') {
        logWarning('K-279: home unknown');
        return;
    }

    const answer = parseHomeResponse(result.body);
    if (answer.kind === 'failed') {
        logWarning('K-279: home failed');
        return;
    }
    entry.serverUserId = answer.userId;
    if (answer.kind === 'unavailable') {
        logWarning('K-279: home unavailable');
        entry.phase = 'unavailable';
        entry.workflow = true;
        entry.calendar = true;
        entry.counseling = false;
        setRemembered(serverUrl, undefined);
        return;
    }
    entry.phase = 'ok';
    entry.total = answer.total;
    entry.workflow = answer.workflow;
    entry.calendar = answer.calendar;

    // Redmine に聞けなかった答えで3つ目を消すと、表示中の予約ページが外れて入力を失う（K-288 I-3）
    entry.counseling = answer.counseling ?? entry.counseling;
    setRemembered(serverUrl, answer.baseUrl);
};

const start = (serverUrl: string) => {
    const entry = entryOf(serverUrl);
    entry.seq += 1;
    entry.requesting = true;
    entry.lastStartAt = embedDeps.now();
    const {seq, generation} = entry;
    fetchWeaverHome(serverUrl).then((result) => {
        // ログアウトの前に出した要求の答えは捨てる
        if (entry.generation !== generation) {
            return;
        }
        entry.requesting = false;
        if (seq > entry.appliedSeq) {
            apply(serverUrl, entry, result);
            entry.appliedSeq = seq;
        }
        entry.waiters.forEach((waiter) => {
            if (entry.appliedSeq >= waiter.seq) {
                waiter.resolve(entry.total);
            }
        });
        notify(serverUrl);
        if (entry.pendingDone) {
            entry.pendingDone = false;
            start(serverUrl);
        }
    });

    // 要求中になったことを画面（タブの進行の印）へ知らせる
    notify(serverUrl);
};

// この契機の答えを運ぶ要求の番号を返す（出さないときは、今の反映済みの番号）
export const refresh = (serverUrl: string, reason: RefreshReason): number => {
    const entry = entryOf(serverUrl);
    const throttled = (reason === 'foreground' || reason === 'tab_focus') &&
        entry.lastStartAt !== undefined && embedDeps.now() - entry.lastStartAt < THROTTLE_MS;
    if (throttled) {
        return entry.appliedSeq;
    }
    if (entry.requesting) {
        if (reason !== 'done') {
            return entry.appliedSeq;
        }

        // 走っている要求は done の前に出したものなので、終わったら次の1本を出す
        entry.pendingDone = true;
        return entry.seq + 1;
    }
    start(serverUrl);
    return entry.seq;
};

export const waitForAnswerAfter = (serverUrl: string, seq: number, ms: number): Promise<string | undefined> => {
    const entry = entryOf(serverUrl);
    if (entry.appliedSeq >= seq) {
        return Promise.resolve(entry.total);
    }
    return new Promise((resolve) => {
        const waiter: Waiter = {
            seq,
            resolve: (total) => {
                embedDeps.clearTimeout(timer);
                entry.waiters.delete(waiter);
                resolve(total);
            },
        };
        const timer = embedDeps.setTimeout(() => waiter.resolve(undefined), ms);
        entry.waiters.add(waiter);
    });
};

// 状態（口の答えか覚えた場所）ができるまで ms だけ待ち、使えるかを返す。要求は出さない。
export const waitUntilKnown = async (serverUrl: string, ms: number): Promise<boolean> => {
    await loadRemembered();
    if (hasState(serverUrl)) {
        return isUsable(serverUrl);
    }
    return new Promise((resolve) => {
        let unsubscribe: () => void = () => undefined;
        const timer = embedDeps.setTimeout(() => {
            unsubscribe();
            resolve(isUsable(serverUrl));
        }, ms);
        unsubscribe = subscribeHome(serverUrl, () => {
            if (hasState(serverUrl)) {
                embedDeps.clearTimeout(timer);
                unsubscribe();
                resolve(isUsable(serverUrl));
            }
        });
    });
};

export const markStaleEntry = (serverUrl: string) => {
    entryOf(serverUrl).staleEntry = true;
};

export const clearStaleEntry = (serverUrl: string) => {
    entryOf(serverUrl).staleEntry = false;
};

export const forgetServerMemory = (serverUrl: string) => {
    const entry = entryOf(serverUrl);
    entry.generation += 1;
    entry.phase = 'unknown';
    entry.serverUserId = undefined;
    entry.total = undefined;
    entry.workflow = true;
    entry.calendar = true;
    entry.counseling = false;
    entry.requesting = false;
    entry.pendingDone = false;
    entry.lastStartAt = undefined;
    entry.staleEntry = false;
    notify(serverUrl);
};
