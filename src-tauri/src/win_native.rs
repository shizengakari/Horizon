//! Windows ネイティブ連携モジュール
//! - Windows 標準共有 UI (DataTransferManager / 近距離共有・スマートフォン連携・アプリ間共有)
//! - WebView2 メモリ最適化 (MemoryUsageTargetLevel::Low / TrySuspend / Resume)
//! - プロセスワーキングセットの安全な解放 (EmptyWorkingSet)

#[cfg(target_os = "windows")]
mod imp {
    use std::path::Path;
    use std::sync::{LazyLock, Mutex};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, ICoreWebView2_3, ICoreWebView2_19,
        ICoreWebView2Controller,
    };
    use webview2_com::TrySuspendCompletedHandler;
    use windows::ApplicationModel::DataTransfer::{DataRequestedEventArgs, DataTransferManager};
    use windows::Foundation::TypedEventHandler;
    use windows::Storage::{IStorageItem, StorageFile};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::ProcessStatus::EmptyWorkingSet;
    use windows::Win32::System::Threading::GetCurrentProcess;
    use windows::Win32::UI::Shell::IDataTransferManagerInterop;
    use windows_collections::IIterable;
    use windows_core::{HSTRING, Interface};
    use windows_future::{AsyncOperationCompletedHandler, AsyncStatus};

    static LAST_SHARE_TOKEN: LazyLock<Mutex<Option<(isize, i64)>>> =
        LazyLock::new(|| Mutex::new(None));

    /// WinRT StorageFile が確実に受け付ける標準 Windows パスへ正規化する（\\?\ プレフィックスを除去）
    pub fn normalize_winrt_path(path: &Path) -> String {
        let abs = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let raw = abs.to_string_lossy();
        raw.strip_prefix(r"\\?\")
            .unwrap_or(&raw)
            .replace('/', "\\")
    }

    /// Windows 標準の共有シート (IDataTransferManagerInterop::ShowShareUIForWindow) を表示してファイルを共有する
    /// ※ 必ずウィンドウを所有するメイン UI スレッド (STA) から呼び出すこと
    pub fn show_share_ui_for_file(
        hwnd_raw: isize,
        file_path: &Path,
        title: &str,
    ) -> Result<(), String> {
        if !file_path.exists() {
            return Err("共有対象のファイルが見つかりません".to_string());
        }

        let clean_path = normalize_winrt_path(file_path);
        let share_title = if title.trim().is_empty() {
            file_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("Horizon 共有ファイル")
                .to_string()
        } else {
            title.trim().to_string()
        };

        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        let interop: IDataTransferManagerInterop =
            windows_core::factory::<DataTransferManager, IDataTransferManagerInterop>()
                .map_err(|e| format!("Windows 共有機能の初期化に失敗しました: {e}"))?;

        let dtm: DataTransferManager = unsafe { interop.GetForWindow(hwnd) }
            .map_err(|e| format!("ウィンドウ共有マネージャの取得に失敗しました: {e}"))?;

        // 前回登録したハンドラを解除してイベントハンドラの蓄積を防止
        if let Ok(mut guard) = LAST_SHARE_TOKEN.lock() {
            if let Some((prev_hwnd, prev_token)) = guard.take() {
                if prev_hwnd == hwnd_raw {
                    let _ = dtm.RemoveDataRequested(prev_token);
                }
            }
        }

        let path_for_cb = clean_path.clone();
        let title_for_cb = share_title.clone();
        let handler = TypedEventHandler::<DataTransferManager, DataRequestedEventArgs>::new(
            move |_sender, args| {
                if let Some(args) = args.as_ref() {
                    let request = args.Request()?;
                    let data = request.Data()?;
                    let props = data.Properties()?;
                    props.SetTitle(&HSTRING::from(&title_for_cb))?;
                    props.SetDescription(&HSTRING::from("Horizon からファイルを共有"))?;

                    let deferral = request.GetDeferral()?;
                    let async_op = StorageFile::GetFileFromPathAsync(&HSTRING::from(&path_for_cb))?;
                    let data_clone = data.clone();
                    let request_clone = request.clone();

                    async_op.SetCompleted(&AsyncOperationCompletedHandler::<StorageFile>::new(
                        move |op, status| {
                            let mut ok = false;
                            if status == AsyncStatus::Completed {
                                if let Some(op_ref) = op.as_ref() {
                                    if let Ok(file) = op_ref.GetResults() {
                                        if let Ok(item) = file.cast::<IStorageItem>() {
                                            let items: IIterable<IStorageItem> =
                                                vec![Some(item)].into();
                                            if data_clone.SetStorageItemsReadOnly(&items).is_ok() {
                                                ok = true;
                                            }
                                        }
                                    }
                                }
                            }
                            if !ok {
                                let _ = request_clone.FailWithDisplayText(&HSTRING::from(
                                    "共有するファイルの読み込みに失敗しました。",
                                ));
                            }
                            let _ = deferral.Complete();
                            Ok(())
                        },
                    ))?;
                }
                Ok(())
            },
        );

        let token = dtm
            .DataRequested(&handler)
            .map_err(|e| format!("共有ハンドラの登録に失敗しました: {e}"))?;

        if let Ok(mut guard) = LAST_SHARE_TOKEN.lock() {
            *guard = Some((hwnd_raw, token));
        }

        unsafe { interop.ShowShareUIForWindow(hwnd) }
            .map_err(|e| format!("Windows 共有UIの表示に失敗しました: {e}"))?;

        Ok(())
    }

    /// WebView2 のメモリ消費目標レベルを設定（Low にすると V8 ヒープ・画像・Skia キャッシュを積極的に解放）
    pub fn set_webview_memory_target(controller: &ICoreWebView2Controller, low: bool) {
        unsafe {
            if let Ok(core) = controller.CoreWebView2() {
                if let Ok(wv19) = core.cast::<ICoreWebView2_19>() {
                    let level = if low {
                        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
                    } else {
                        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
                    };
                    let _ = wv19.SetMemoryUsageTargetLevel(level);
                }
            }
        }
    }

    /// 最小化・非表示時に WebView2 レンダラーを一時停止して CPU 使用率 0%・省メモリ化を実現
    pub fn try_suspend_webview(controller: &ICoreWebView2Controller) {
        unsafe {
            if let Ok(core) = controller.CoreWebView2() {
                if let Ok(wv19) = core.cast::<ICoreWebView2_19>() {
                    let _ = wv19
                        .SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW);
                }
                if let Ok(wv3) = core.cast::<ICoreWebView2_3>() {
                    let handler = TrySuspendCompletedHandler::create(Box::new(|_hr, _ok| Ok(())));
                    let _ = wv3.TrySuspend(&handler);
                }
            }
        }
    }

    /// ウィンドウ復帰時に WebView2 レンダラーを再開し通常パフォーマンスへ戻す
    pub fn resume_webview(controller: &ICoreWebView2Controller) {
        unsafe {
            if let Ok(core) = controller.CoreWebView2() {
                if let Ok(wv3) = core.cast::<ICoreWebView2_3>() {
                    let _ = wv3.Resume();
                }
                if let Ok(wv19) = core.cast::<ICoreWebView2_19>() {
                    let _ = wv19
                        .SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL);
                }
            }
        }
    }

    /// Rust ホストプロセスの未使用ワーキングセットを OS へ返却する
    pub fn trim_process_working_set() {
        unsafe {
            let proc = GetCurrentProcess();
            let _ = EmptyWorkingSet(proc);
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use std::path::Path;

    pub fn normalize_winrt_path(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    pub fn show_share_ui_for_file(
        _hwnd_raw: isize,
        _file_path: &Path,
        _title: &str,
    ) -> Result<(), String> {
        Err("Windows 環境でのみ標準共有 UI を利用できます".to_string())
    }

    pub fn trim_process_working_set() {}
}

pub use imp::normalize_winrt_path;
pub use imp::show_share_ui_for_file;
pub use imp::trim_process_working_set;

#[cfg(target_os = "windows")]
pub use imp::{resume_webview, set_webview_memory_target, try_suspend_webview};
