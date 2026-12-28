// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

// K-279 R3: 埋め込みのログインの消去（詳細設計 §3.3・§6。危険領域）。
// 順: 印を書く → 全部の埋め込みを止めて捨てる → 消す → 数えて確かめる → 印を下ろす。確かめが通らなければ印が残り、埋め込みを作らない。
// クッキーは数だけを数える（名前・値は変数に残さない・記録しない）。

import {logInfo, logWarning} from '@utils/log';

import {embedDeps, embedSupported} from './deps';
import {forgetServer, forgetServerMemory, getRememberedBases, loadRemembered} from './home_store';
import {DROP_LIMIT_MS, PURGE_LIMIT_MS} from './rules';

export const PURGE_KEY = 'weaver_embed_purge';

export type PurgeReason = 'logout' | 'mismatch' | 'retry' | 'startup' | 'login';
export type PurgeResult = {ok: boolean; before: number; after: number};

type EmbedEntry = {drop: () => Promise<void>};

const embeds = new Set<EmbedEntry>();

// 印のメモリの値。undefined はまだ保存の値を読んでいない
let marked: boolean | undefined;

// 印に書いてあった先（前の消去が済まなかった時の確かめる先）
let storedOrigins: string[] = [];
let reading: Promise<void> | undefined;
let running: Promise<PurgeResult> | undefined;

export const registerEmbed = (entry: EmbedEntry): (() => void) => {
    embeds.add(entry);
    return () => {
        embeds.delete(entry);
    };
};

export const isPurgePending = () => marked === true || running !== undefined;

// 読むのは最初の1回だけ。読めない時は「印あり」と扱う（D-79）
const readMark = (): Promise<void> => {
    if (!reading) {
        reading = (async () => {
            try {
                const mark = await embedDeps.readGlobal(PURGE_KEY) as {origins?: unknown} | undefined | null;
                if (mark && Array.isArray(mark.origins)) {
                    storedOrigins = mark.origins.filter((origin): origin is string => typeof origin === 'string' && origin !== '');
                }
                marked = marked ?? Boolean(mark);
            } catch {
                marked = true;
            }
        })();
    }
    return reading;
};

const withOneSlash = (url: string) => `${url.replace(/\/+$/, '')}/`;

// URL 1つ分の確かめる先: 「URL/」と「origin/」
const targetsOf = (base: string): string[] => {
    const origin = base.match(/^https:\/\/[^/]+/)?.[0];
    return origin ? [withOneSlash(base), withOneSlash(origin)] : [withOneSlash(base)];
};

// 確かめる先: 覚えた全サーバーの「土台/」と「origin/」、印に書いてあった先の和（§6.3）
export const checkTargets = (): string[] => {
    const targets: string[] = [];
    getRememberedBases().forEach((base) => targets.push(...targetsOf(base)));
    storedOrigins.forEach((origin) => targets.push(withOneSlash(origin)));
    return [...new Set(targets)];
};

// 数えられない時は拒否する。iPhone は埋め込みの置き場の全部、Android は確かめる先の全部の和。
export const countEmbedCookies = async (targets: string[]): Promise<number> => {
    if (embedDeps.os() === 'ios') {
        return Object.keys(await embedDeps.cookies.getAll(true)).length;
    }
    if (!targets.length) {
        throw new Error('no targets to check');
    }
    const counts = await Promise.all(targets.map(async (target) => Object.keys(await embedDeps.cookies.get(target)).length));
    return counts.reduce((sum, count) => sum + count, 0);
};

const dropWithLimit = (entry: EmbedEntry) => new Promise<void>((resolve) => {
    const timer = embedDeps.setTimeout(() => {
        logWarning('K-279: drop timeout');
        resolve();
    }, DROP_LIMIT_MS);
    const done = () => {
        embedDeps.clearTimeout(timer);
        resolve();
    };
    entry.drop().then(done, done);
});

// countOnly は、この回の数えにだけ足す先（印には書かない）
const doPurge = async (reason: PurgeReason, countOnly: string[]): Promise<PurgeResult> => {
    // ① 確かめる先を作り、印を書く（書けなくても消すのは止めない）
    await readMark();
    await loadRemembered();
    const targets = checkTargets();
    storedOrigins = targets;
    marked = true;
    try {
        await embedDeps.storeGlobal(PURGE_KEY, {v: 1, origins: targets});
    } catch {
        logWarning('K-279: purge mark failed');
    }

    // ② 全部の埋め込みを止めて捨てる
    await Promise.all([...embeds].map(dropWithLimit));

    // ③④ 消して、数えて確かめる。消す前の数は、確かめが「ある」を数えられることを毎回示すためのもの
    const countTargets = [...new Set([...targets, ...countOnly])];
    let before = -1;
    try {
        before = await countEmbedCookies(countTargets);
    } catch {
        // 数えられない（-1）。消すのは続ける
    }
    let after = -1;
    try {
        await embedDeps.cookies.clearAll(embedDeps.os() === 'ios' ? true : undefined);
        after = await countEmbedCookies(countTargets);
    } catch {
        // 失敗（-1）。印は残る
    }
    const ok = after === 0;

    // ⑤ 印を下ろす（下ろせなくても成功。次の確かめで下ろす）
    if (ok) {
        marked = false;
        storedOrigins = [];
        try {
            await embedDeps.storeGlobal(PURGE_KEY, null);
        } catch {
            // 保存の印が残るだけ
        }
    }
    logInfo(`K-279: purge reason=${reason} before=${before} after=${after} result=${ok ? 'ok' : 'ng'}`);
    return {ok, before, after};
};

// 同時に1つだけ。走っている間の呼び出しは同じ結果を待つ
export const purgeAll = (reason: PurgeReason, countOnly: string[] = []): Promise<PurgeResult> => {
    if (!running) {
        running = doPurge(reason, countOnly).finally(() => {
            running = undefined;
        });
    }
    return running;
};

// アプリの WebView のログイン（K-283）の前後の消去。走っている消去に相乗りせず、終わりを待って自分の分を走らせる。
// Android は確かめる先が0個だと数えられないので、このサーバーの URL を数えに足す（入れ直した直後は覚えた土台が無い）
export const purgeForLogin = async (serverUrl: string): Promise<PurgeResult> => {
    if (running) {
        await running.catch(() => undefined);
        return purgeForLogin(serverUrl); // 待つ間に始まった消去があれば、それも待つ
    }
    return purgeAll('login', targetsOf(serverUrl)); // 上の確かめとの間に await を置かない
};

// 埋め込みを作る前の確かめ。true は「印なし」か「消し直して通った」
export const ensureClean = async (): Promise<boolean> => {
    // 走っている消去があれば待たずにその結果を受ける（呼んだ時点で掴むため、ここより前に await を置かない）
    if (!running) {
        await readMark();
    }
    if (running) {
        return (await running).ok;
    }
    if (!marked) {
        return true;
    }
    await loadRemembered();
    return (await purgeAll('startup')).ok;
};

// ログアウトの1か所から呼ぶ（§6.5）。拒否せず、5秒で打ち切る（打ち切っても印は残る）
export const purgeEmbedsForLogout = async (serverUrl: string, removeServer: boolean): Promise<void> => {
    if (!embedSupported()) {
        return;
    }
    try {
        forgetServerMemory(serverUrl);
        await new Promise<void>((resolve) => {
            const timer = embedDeps.setTimeout(resolve, PURGE_LIMIT_MS);
            const work = async () => {
                await purgeAll('logout');
                if (removeServer) {
                    await forgetServer(serverUrl);
                }
            };
            const done = () => {
                embedDeps.clearTimeout(timer);
                resolve();
            };
            work().then(done, done);
        });
    } catch {
        // ログアウトは止めない（印が残れば、次の確かめで消し直す）
    }
};
