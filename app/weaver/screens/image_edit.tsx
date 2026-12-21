// Copyright (c) 2026-present H.I. MET Architect (Weaver). See LICENSE.txt for license information.
// Part of Weaver, which is based on Mattermost Mobile (Apache-2.0).

import React, {useCallback, useEffect, useRef, useState} from 'react';
import {AccessibilityInfo, Alert, PixelRatio, Platform, Pressable, StyleSheet, Text, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

import Loading from '@components/loading';
import {Screens} from '@constants';
import useAndroidHardwareBackHandler from '@hooks/android_back_handler';
import {navigateBack} from '@screens/navigation';
import {generateId} from '@utils/general';

import {
    IMAGE_EDIT_DEFAULT_COLOR,
    IMAGE_EDIT_DEFAULT_WIDTH,
    IMAGE_EDIT_DIAG,
    IMAGE_EDIT_EXPORT_TIMEOUT_MS,
    IMAGE_EDIT_GATE_DEBUG,
    IMAGE_EDIT_JPEG_QUALITY,
    IMAGE_EDIT_SIZE_TIMEOUT_MS,
    type DrawColor,
    type DrawTool,
    type DrawWidth,
    type ImageEditDiagOpening,
} from '../image_edit/constants';
import {ImageEditCanvas, ImageEditDrawProvider, useImageEditDraw} from '../image_edit/draw_adapter';
import {getFileSize, getImageSize, toFileUri} from '../image_edit/file_io';
import {buildEditedName, decideImageEdit, toSnapshotSize} from '../image_edit/rules';
import {deliverImageEditResult, endImageEditSession, getImageEditSession} from '../image_edit/session';
import {BottomBar, ColorBar, DiagPanel, DiagRawSurface, ToolBar, TopBar, useImageEditDiag, type DiagMode} from '../image_edit/toolbars';
import {useWeaverMessage} from '../messages';

// SCR-01 画像の編集画面（詳細設計 §5）。
// 状態は phase（React の状態と同じ値を ref にも持つ）。ボタンの処理は ref で判定する（同じ瞬間の2回押しで、状態の反映前に2回目が通らないように）。
// 結果は、編集を始めたチャンネル・スレッドの onUploadFiles（置き場 session.ts に閉じ込めてある）にだけ、高々1回渡す。

type Phase = 'loading' | 'unsupported' | 'editing' | 'exporting' | 'export_failed' | 'closed';

type Snapshot = {width: number; height: number};

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: '#000000',
    },
    canvasArea: {
        flex: 1,
    },
    overlay: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        alignItems: 'center',
        justifyContent: 'center',
        pointerEvents: 'none',
    },

    // GATE_DEBUG（関門ビルド専用。main の前に消す）
    gateRebuild: {
        position: 'absolute',
        top: 4,
        right: 4,
        minHeight: 44,
        paddingHorizontal: 12,
        justifyContent: 'center',
        backgroundColor: 'rgba(255,0,255,0.7)',
        borderRadius: 8,
    },
    gateRebuildText: {
        color: '#FFFFFF',
        fontWeight: '600',
    },
});

function ImageEditBody({diagOpening}: {diagOpening: ImageEditDiagOpening}) {
    const t = useWeaverMessage();
    const tRef = useRef(t);
    tRef.current = t;
    const insets = useSafeAreaInsets();
    const draw = useImageEditDraw();
    const diag = useImageEditDiag(diagOpening); // IMAGE_EDIT_DIAG（診断ビルド D2 専用）
    const drawRef = useRef(draw);
    drawRef.current = draw;

    // 開いた時点の置き場（無ければ、画面の復元などで来たので何もせず戻る）
    const [session] = useState(getImageEditSession);

    const [phase, setPhaseState] = useState<Phase>('loading');
    const phaseRef = useRef<Phase>('loading');
    const [snapshotSize, setSnapshotSize] = useState<Snapshot | null>(null);
    const [canvasKey, setCanvasKeyState] = useState(0);
    const canvasKeyRef = useRef(0);
    const [tool, setToolState] = useState<DrawTool | null>(null);
    const toolRef = useRef<DrawTool | null>(null);
    const [color, setColor] = useState<DrawColor>(IMAGE_EDIT_DEFAULT_COLOR);
    const [width, setWidth] = useState<DrawWidth>(IMAGE_EDIT_DEFAULT_WIDTH);
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const setPhase = (next: Phase) => {
        phaseRef.current = next;
        setPhaseState(next);
    };

    const clearTimer = () => {
        if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
    };

    // 閉じる。ref を closed にしてから渡し、渡してから戻る（続けて押された2回目・残った確認のボタンは closed で止まる）
    const finish = (files?: ExtractedFileInfo[]) => {
        if (phaseRef.current === 'closed') {
            return;
        }
        clearTimer();
        setPhase('closed');
        if (session && files) {
            deliverImageEditResult(session.id, files);
        }
        navigateBack();
    };

    const attachOriginal = () => {
        if (session) {
            finish([session.file]);
        }
    };

    // ---- 編集できない（読み込み失敗・寸法の上限・時間切れ） ----
    const enterUnsupported = () => {
        setPhase('unsupported');
        const cancel = () => {
            if (phaseRef.current === 'unsupported') {
                finish();
            }
        };
        const attach = () => {
            if (phaseRef.current === 'unsupported') {
                attachOriginal();
            }
        };
        Alert.alert(
            tRef.current('weaver.image_edit.load_failed'),
            undefined,
            [
                {text: tRef.current('weaver.image_edit.cancel'), style: 'cancel', onPress: cancel},
                {text: tRef.current('weaver.image_edit.load_failed.attach'), onPress: attach},
            ],
            {cancelable: true, onDismiss: cancel},
        );
    };

    useEffect(() => {
        let cancelled = false;
        if (!session) {
            phaseRef.current = 'closed';
            navigateBack();
            return undefined;
        }

        const onSize = (size: {width: number; height: number}) => {
            if (cancelled || phaseRef.current !== 'loading') {
                return;
            }
            const decision = decideImageEdit(size.width, size.height);
            if (decision.editable) {
                setSnapshotSize(toSnapshotSize(decision.outWidth, decision.outHeight, PixelRatio.get()));
                setPhase('editing');
            } else {
                enterUnsupported();
            }
        };
        const onFail = () => {
            if (cancelled || phaseRef.current !== 'loading') {
                return;
            }
            enterUnsupported();
        };
        getImageSize(toFileUri(session.file.localPath!), IMAGE_EDIT_SIZE_TIMEOUT_MS).then(onSize, onFail);

        // 後始末（1か所）: 画面が外れるすべての場合。以後のボタンの処理は何もしない
        return () => {
            cancelled = true;
            phaseRef.current = 'closed';
            clearTimer();
            endImageEditSession(session.id);
        };

        // 開いたときの1回だけ。ほかの値は ref 経由で最新を読む
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [session]);

    // ---- 書き出し ----
    const enterExportFailed = () => {
        if (phaseRef.current !== 'exporting') {
            return;
        }
        clearTimer();
        setPhase('export_failed');

        // 先に部品に残った撮影の要求を消してから、描画面だけを作り直す（逆だと、新しい描画面が要求を見て撮り始める）
        try {
            drawRef.current.cancelExport();
        } catch {
            // 要求が残っていても、作り直した描画面は書き込みを失わない。確認は出す
        }
        canvasKeyRef.current += 1;
        setCanvasKeyState(canvasKeyRef.current);

        const retry = () => {
            if (phaseRef.current === 'export_failed') {
                startExport();
            }
        };
        const attach = () => {
            if (phaseRef.current === 'export_failed') {
                attachOriginal();
            }
        };
        const back = () => {
            if (phaseRef.current === 'export_failed') {
                setPhase('editing');
            }
        };
        Alert.alert(
            tRef.current('weaver.image_edit.export_failed'),
            undefined,
            [
                {text: tRef.current('weaver.image_edit.export_failed.retry'), onPress: retry},
                {text: tRef.current('weaver.image_edit.export_failed.attach_original'), onPress: attach},
                {text: tRef.current('weaver.image_edit.export_failed.back'), style: 'cancel', onPress: back},
            ],
            {cancelable: true, onDismiss: back},
        );
    };

    function startExport() {
        setPhase('exporting');
        clearTimer();
        timerRef.current = setTimeout(() => {
            timerRef.current = null;
            enterExportFailed();
        }, IMAGE_EDIT_EXPORT_TIMEOUT_MS);
        AccessibilityInfo.announceForAccessibility(tRef.current('weaver.image_edit.exporting'));
        try {
            drawRef.current.requestExport();
        } catch {
            enterExportFailed();
        }
    }

    const onExported = (key: number, uri: string) => {
        // 失敗扱いにした後・作り直す前の描画面から遅れて届いた結果、同じ結果の2回目は捨てる
        if (phaseRef.current !== 'exporting' || key !== canvasKeyRef.current) {
            return;
        }
        clearTimer();

        const fileUri = uri ? toFileUri(uri) : '';
        const size = fileUri ? getFileSize(fileUri) : null;
        if (!size || !session) {
            enterExportFailed();
            return;
        }

        // 編集後のファイル（新しい clientId・元と別の uri）。実ファイルのサイズを渡す。元のファイルには触れない
        const edited = {
            clientId: generateId(),
            localPath: fileUri,
            name: buildEditedName(session.file.name),
            mime_type: 'image/jpeg',
            extension: 'jpg',
            size,
            progress: 0,
            loading: true,
        } as unknown as ExtractedFileInfo;
        if (IMAGE_EDIT_GATE_DEBUG) {
            showGateResult(edited, fileUri, size);
            return;
        }
        finish([edited]);
    };

    // GATE_DEBUG（関門ビルド専用。main の前に、この関数と呼び出し・定数・下の作り直しボタンを消す）
    // 書き出し結果（実寸・サイズ・書き込みの数・撮影面の指定）を窓で見せてから、添付するか編集に戻るかを選ぶ
    const gateShownRef = useRef(false);
    function showGateResult(edited: ExtractedFileInfo, fileUri: string, size: number) {
        if (gateShownRef.current || !session) {
            return;
        }
        gateShownRef.current = true;
        let marks = -1;
        try {
            marks = drawRef.current.getMarksCount();
        } catch {
            // 数えられなくても表示は続ける
        }
        const none = () => null;
        Promise.all([
            getImageSize(fileUri, IMAGE_EDIT_SIZE_TIMEOUT_MS).catch(none),
            getImageSize(toFileUri(session.file.localPath!), IMAGE_EDIT_SIZE_TIMEOUT_MS).catch(none),
        ]).then(([out, src]) => {
            if (phaseRef.current !== 'exporting') {
                return;
            }
            const dim = (d: {width: number; height: number} | null) => (d ? `${d.width}x${d.height}` : '不明');
            const lines = [
                `出力: ${dim(out)} (${(size / 1024).toFixed(0)} KB)`,
                `元: ${dim(src)}`,
                `書き込み数: ${marks}`,
                `撮影面: ${snapshotSize ? `${snapshotSize.width}x${snapshotSize.height} pt` : '不明'} x 倍率 ${PixelRatio.get()}`,
            ];
            Alert.alert(
                'GATE DEBUG',
                lines.join('\n'),
                [
                    {
                        text: '編集に戻る',
                        onPress: () => {
                            if (phaseRef.current === 'exporting') {
                                gateShownRef.current = false;
                                setPhase('editing');
                            }
                        },
                    },
                    {
                        text: '添付する',
                        onPress: () => {
                            if (phaseRef.current === 'exporting') {
                                finish([edited]);
                            }
                        },
                    },
                ],
                {cancelable: false},
            );
        });
    }

    // GATE_DEBUG: 描画面だけを作り直す（書き込みは Provider に残る。M-11）
    const handleGateRebuild = () => {
        if (phaseRef.current !== 'editing') {
            return;
        }
        canvasKeyRef.current += 1;
        setCanvasKeyState(canvasKeyRef.current);
    };

    // IMAGE_EDIT_DIAG（診断ビルド D2 専用）: モードを変える（数字は0に戻さない）。部品（1・2）と素（3〜5）の間の切替だけ、描画面を入れ替える
    // （1↔2・3〜5の間では作り直さない。3〜5の間は、描いた線を残して、1枚の写真に3色を写す）
    const handleDiagMode = (next: DiagMode) => {
        if (phaseRef.current !== 'editing') {
            return;
        }
        const crossing = (diag.mode >= 3) !== (next >= 3);
        diag.selectMode(next);
        if (crossing) {
            canvasKeyRef.current += 1;
            setCanvasKeyState(canvasKeyRef.current);
        }
    };

    // ---- 操作 ----
    const handleAttach = () => {
        if (phaseRef.current !== 'editing' || !session) {
            return;
        }
        if (drawRef.current.getMarksCount() === 0) {
            // 書き込みが無ければ、元のファイルをそのまま渡す（書き出さない）
            finish([session.file]);
            return;
        }
        startExport();
    };

    const handleCancel = () => {
        switch (phaseRef.current) {
            case 'loading':
            case 'unsupported':
                finish();
                break;
            case 'editing': {
                if (drawRef.current.getMarksCount() === 0) {
                    finish();
                    break;
                }
                const discard = () => {
                    if (phaseRef.current === 'editing') {
                        finish();
                    }
                };
                Alert.alert(
                    tRef.current('weaver.image_edit.discard.title'),
                    undefined,
                    [
                        {text: tRef.current('weaver.image_edit.discard.keep'), style: 'cancel'},
                        {text: tRef.current('weaver.image_edit.discard.confirm'), style: 'destructive', onPress: discard},
                    ],
                    {cancelable: true},
                );
                break;
            }
            default:
                // 書き出し中・失敗の確認中・閉じた後は何もしない
                break;
        }
    };

    // Android の戻る操作は「キャンセル」と同じ。コールバックは最新の処理を呼ぶ（登録し直さない）
    const cancelRef = useRef(handleCancel);
    cancelRef.current = handleCancel;
    const onBack = useCallback(() => cancelRef.current(), []);
    useAndroidHardwareBackHandler(Screens.IMAGE_EDIT, onBack);

    const handleTool = (selected: DrawTool) => {
        if (phaseRef.current !== 'editing') {
            return;
        }
        const next = toolRef.current === selected ? null : selected;
        toolRef.current = next;
        setToolState(next);
        drawRef.current.setTool(next);
    };

    const handleColor = (next: DrawColor) => {
        if (phaseRef.current !== 'editing' || !toolRef.current) {
            return;
        }
        setColor(next);
        drawRef.current.setColor(next);
    };

    const handleWidth = (next: DrawWidth) => {
        if (phaseRef.current !== 'editing' || !toolRef.current) {
            return;
        }
        setWidth(next);
        drawRef.current.setWidth(next);
    };

    const handleUndo = () => {
        if (phaseRef.current === 'editing' && drawRef.current.canUndo) {
            drawRef.current.undo();
        }
    };

    const handleDelete = () => {
        if (phaseRef.current === 'editing' && drawRef.current.hasSelection) {
            drawRef.current.deleteSelected();
        }
    };

    const editing = phase === 'editing';

    // closed も面を残す: 閉じるアニメーション（約250ms）の間に画像だけが消えて黒く見えるのを防ぐ。
    // 入力は editing のときだけ有効、書き出しの結果は exporting のときだけ受けるので、closed で二重の撮影・確定は起きない
    const showCanvas = snapshotSize !== null && (phase === 'editing' || phase === 'exporting' || phase === 'export_failed' || phase === 'closed');
    const busy = phase === 'loading' || phase === 'exporting';

    // IMAGE_EDIT_DIAG: 開き方 M・C は画面の上端まで使うので、iOS でも上の余白を入れる（S はシートなので 0）
    const diagFullScreen = IMAGE_EDIT_DIAG && diagOpening !== 'S';
    const topInset = Platform.OS === 'ios' && !diagFullScreen ? 0 : insets.top;

    return (
        <View
            style={[
                styles.container,
                {paddingTop: topInset, paddingBottom: insets.bottom},
            ]}
        >
            <TopBar
                canUndo={editing && draw.canUndo}
                hasSelection={editing && draw.hasSelection}
                cancelDisabled={phase === 'exporting'}
                onCancel={handleCancel}
                onUndo={handleUndo}
                onDelete={handleDelete}
            />
            <View style={styles.canvasArea}>
                {showCanvas && session && snapshotSize && (
                    <View
                        accessible={true}
                        accessibilityRole='image'
                        accessibilityLabel={t('weaver.image_edit.canvas')}
                        testID='image_edit.canvas'
                        style={styles.canvasArea}
                        {...(IMAGE_EDIT_DIAG && diag.store ? diag.store.touchProps : {})}
                    >
                        {IMAGE_EDIT_DIAG && diag.store && diag.mode >= 3 ? (
                            <DiagRawSurface
                                key={canvasKey}
                                uri={toFileUri(session.file.localPath!)}
                                mode={diag.mode as 3 | 4 | 5}
                                inputEnabled={editing && tool !== null}
                                store={diag.store}
                            />
                        ) : (
                            <ImageEditCanvas
                                canvasKey={canvasKey}
                                uri={toFileUri(session.file.localPath!)}
                                snapshotSize={snapshotSize}
                                quality={IMAGE_EDIT_JPEG_QUALITY}
                                inputEnabled={editing && tool !== null}
                                onExported={onExported}
                            />
                        )}
                    </View>
                )}
                {IMAGE_EDIT_GATE_DEBUG && editing && (
                    <Pressable
                        testID='image_edit.gate_rebuild'
                        accessibilityRole='button'
                        onPress={handleGateRebuild}
                        style={styles.gateRebuild}
                    >
                        <Text style={styles.gateRebuildText}>{'作り直し'}</Text>
                    </Pressable>
                )}
                {IMAGE_EDIT_DIAG && diag.store && editing && (
                    <DiagPanel
                        store={diag.store}
                        mode={diag.mode}
                        onSelect={handleDiagMode}
                    />
                )}
                {busy && (
                    <View
                        accessible={true}
                        accessibilityLabel={t(phase === 'loading' ? 'weaver.image_edit.loading' : 'weaver.image_edit.exporting')}
                        testID='image_edit.loading'
                        style={styles.overlay}
                    >
                        <Loading
                            color='#FFFFFF'
                            size='large'
                        />
                    </View>
                )}
            </View>
            <ToolBar
                tool={tool}
                disabled={!editing}
                onSelect={handleTool}
            />
            <ColorBar
                visible={tool !== null}
                color={color}
                onSelect={handleColor}
            />
            <BottomBar
                showWidths={tool !== null}
                width={width}
                onSelectWidth={handleWidth}
                attachDisabled={!editing}
                attachLoading={phase === 'exporting'}
                onAttach={handleAttach}
            />
        </View>
    );
}

// diagOpening: 診断ビルド D2 専用（開き方 S・M・C。診断専用ルートが渡す。既定は S＝現行のルート）
export default function ImageEditScreen({diagOpening = 'S'}: {diagOpening?: ImageEditDiagOpening}) {
    return (
        <ImageEditDrawProvider>
            <ImageEditBody diagOpening={diagOpening}/>
        </ImageEditDrawProvider>
    );
}
