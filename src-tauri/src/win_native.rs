//! Windows ネイティブ省電力・高速連携モジュール
//! - Windows 11 EcoQoS（効率モード + タイマー解像度スロットリング）
//! - イベント駆動 AC/バッテリー電源通知（PowerSettingRegisterNotification / ポーリング 0 回）
//! - Windows 標準 Direct2D ハードウェア PDF エンジン（Windows.Data.Pdf）
//! - Windows 標準共有 UI（DataTransferManager / 近距離共有・スマートフォン連携）
//! - WebView2 メモリ最適化（MemoryUsageTargetLevel::Low / TrySuspend / Resume）
//! - プロセスワーキングセット解放（EmptyWorkingSet）

#[derive(Clone, Debug)]
pub struct NativePdfInfo {
    pub num_pages: u32,
    pub base_width: f32,
    pub base_height: f32,
    pub page_sizes: Vec<(f32, f32)>,
}

#[cfg(target_os = "windows")]
mod imp {
    use super::NativePdfInfo;
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::path::Path;
    use std::sync::{LazyLock, Mutex};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, ICoreWebView2_3, ICoreWebView2_19,
        ICoreWebView2Controller,
    };
    use webview2_com::TrySuspendCompletedHandler;
    use windows::ApplicationModel::DataTransfer::{DataRequestedEventArgs, DataTransferManager};
    use windows::Data::Pdf::{PdfDocument, PdfPageRenderOptions};
    use windows::Foundation::TypedEventHandler;
    use windows::Graphics::Imaging::BitmapEncoder;
    use windows::Storage::Streams::{DataReader, InMemoryRandomAccessStream};
    use windows::Storage::{IStorageItem, StorageFile};
    use windows::Win32::Foundation::{HANDLE, HWND, WIN32_ERROR};
    use windows::Win32::System::Power::{
        DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS, POWERBROADCAST_SETTING,
        PowerSettingRegisterNotification,
    };
    use windows::Win32::System::ProcessStatus::EmptyWorkingSet;
    use windows::Win32::System::SystemServices::GUID_ACDC_POWER_SOURCE;
    use windows::Win32::System::Threading::{
        GetCurrentProcess, PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION, PROCESS_POWER_THROTTLING_STATE,
        ProcessPowerThrottling, SetProcessInformation,
    };
    use windows::Win32::UI::Shell::IDataTransferManagerInterop;
    use windows::Win32::UI::WindowsAndMessaging::{DEVICE_NOTIFY_CALLBACK, PBT_POWERSETTINGCHANGE};
    use windows_collections::IIterable;
    use windows_core::{AgileReference, HSTRING, Interface};

    // DataTransferManager を STA UI スレッド上で生存させ続け、非同期の DataRequested 発火前に解放されるのを防ぐ
    thread_local! {
        static ACTIVE_DTM: RefCell<Option<(isize, DataTransferManager, i64)>> = const { RefCell::new(None) };
    }

    struct ActiveNativePdf {
        key: String,
        doc: AgileReference<PdfDocument>,
        info: NativePdfInfo,
    }

    static ACTIVE_PDF: LazyLock<Mutex<Option<ActiveNativePdf>>> =
        LazyLock::new(|| Mutex::new(None));

    type PowerChangeCallback = Box<dyn Fn(bool) + Send + Sync + 'static>;
    static POWER_CALLBACK: LazyLock<Mutex<Option<PowerChangeCallback>>> =
        LazyLock::new(|| Mutex::new(None));
    static POWER_NOTIFY_HANDLE: LazyLock<Mutex<Option<usize>>> =
        LazyLock::new(|| Mutex::new(None));

    /// Windows 11 EcoQoS（効率モード）＋タイマー解像度スロットリングを有効化し、
    /// E-core 優先配置＆システムタイマー高頻度化を防止してバッテリー消費を最小化する
    pub fn enable_process_eco_qos() -> bool {
        unsafe {
            let proc = GetCurrentProcess();
            let mut state = PROCESS_POWER_THROTTLING_STATE {
                Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
                ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED
                    | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION,
                StateMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED
                    | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION,
            };
            if SetProcessInformation(
                proc,
                ProcessPowerThrottling,
                (&mut state as *mut PROCESS_POWER_THROTTLING_STATE).cast::<c_void>(),
                std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
            )
            .is_ok()
            {
                return true;
            }
            // 古い Windows 10 ビルドで IGNORE_TIMER_RESOLUTION 未対応の場合は EXECUTION_SPEED のみ適用
            let mut fallback = PROCESS_POWER_THROTTLING_STATE {
                Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
                ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
                StateMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
            };
            SetProcessInformation(
                proc,
                ProcessPowerThrottling,
                (&mut fallback as *mut PROCESS_POWER_THROTTLING_STATE).cast::<c_void>(),
                std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
            )
            .is_ok()
        }
    }

    unsafe extern "system" fn power_setting_callback(
        _context: *const c_void,
        event_type: u32,
        setting: *const c_void,
    ) -> u32 {
        if event_type == PBT_POWERSETTINGCHANGE && !setting.is_null() {
            let pbs = unsafe { &*(setting as *const POWERBROADCAST_SETTING) };
            if pbs.PowerSetting == GUID_ACDC_POWER_SOURCE && pbs.DataLength >= 4 {
                let data_ptr = pbs.Data.as_ptr() as *const u32;
                let source = unsafe { std::ptr::read_unaligned(data_ptr) };
                // PoAc = 0 (AC電源), PoDc = 1 (バッテリー), PoHot = 2 (UPS/短期電源)
                let on_battery = source != 0;
                if let Ok(guard) = POWER_CALLBACK.lock() {
                    if let Some(cb) = guard.as_ref() {
                        cb(on_battery);
                    }
                }
            }
        }
        0
    }

    /// 完全イベント駆動の AC/バッテリー切替監視を登録する（ポーリングスレッド・待機ウェイクアップ 0 回）
    pub fn register_power_source_listener<F>(on_change: F) -> bool
    where
        F: Fn(bool) + Send + Sync + 'static,
    {
        if let Ok(mut guard) = POWER_CALLBACK.lock() {
            *guard = Some(Box::new(on_change));
        }

        // 既に登録済みならコールバック差し替えのみで完了
        if let Ok(hguard) = POWER_NOTIFY_HANDLE.lock() {
            if hguard.is_some() {
                return true;
            }
        }

        let params = Box::new(DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS {
            Callback: Some(power_setting_callback),
            Context: std::ptr::null_mut(),
        });
        let params_ptr = Box::into_raw(params);
        let mut reg_handle: *mut c_void = std::ptr::null_mut();

        let err: WIN32_ERROR = unsafe {
            PowerSettingRegisterNotification(
                &GUID_ACDC_POWER_SOURCE,
                DEVICE_NOTIFY_CALLBACK,
                HANDLE(params_ptr.cast::<c_void>()),
                &mut reg_handle,
            )
        };

        if err.0 == 0 && !reg_handle.is_null() {
            if let Ok(mut hguard) = POWER_NOTIFY_HANDLE.lock() {
                *hguard = Some(reg_handle as usize);
            }
            true
        } else {
            unsafe {
                drop(Box::from_raw(params_ptr));
            }
            false
        }
    }

    /// WinRT StorageFile が確実に受け付ける標準 Windows パスへ正規化する（\\?\ プレフィックスを除去）
    pub fn normalize_winrt_path(path: &Path) -> String {
        let abs = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let raw = abs.to_string_lossy();
        raw.strip_prefix(r"\\?\")
            .unwrap_or(&raw)
            .replace('/', "\\")
    }

    /// Windows 標準 Direct2D PDF エンジン (Windows.Data.Pdf) でローカル PDF を開き、ページ数と各ページ寸法を取得する
    pub fn open_native_pdf(cache_key: &str, file_path: &Path) -> Result<NativePdfInfo, String> {
        if let Ok(guard) = ACTIVE_PDF.lock() {
            if let Some(active) = guard.as_ref() {
                if active.key == cache_key {
                    return Ok(active.info.clone());
                }
            }
        }

        if !file_path.exists() {
            return Err("PDFキャッシュファイルが見つかりません".to_string());
        }

        let clean_path = normalize_winrt_path(file_path);
        let storage_file = StorageFile::GetFileFromPathAsync(&HSTRING::from(&clean_path))
            .map_err(|e| format!("PDFファイル取得失敗: {e}"))?
            .join()
            .map_err(|e| format!("PDFファイル読み込み失敗: {e}"))?;

        let doc = PdfDocument::LoadFromFileAsync(&storage_file)
            .map_err(|e| format!("Windows.Data.Pdf 初期化失敗: {e}"))?
            .join()
            .map_err(|e| format!("PDF解析失敗: {e}"))?;

        let num_pages = doc
            .PageCount()
            .map_err(|e| format!("ページ数取得失敗: {e}"))?;
        if num_pages == 0 {
            return Err("空のPDFドキュメントです".to_string());
        }

        let mut page_sizes = Vec::with_capacity(num_pages as usize);
        let mut base_width = 595.0f32;
        let mut base_height = 842.0f32;
        for idx in 0..num_pages {
            if let Ok(page) = doc.GetPage(idx) {
                let sz = page.Size().unwrap_or(windows::Foundation::Size {
                    Width: base_width / 0.75,
                    Height: base_height / 0.75,
                });
                // Windows.Data.Pdf の Size() は 96 DPI (DIP) 単位のため、PDF.js (72 DPI pt) と同じ座標系へ正規化
                let w = if sz.Width > 1.0 { sz.Width * 0.75 } else { 595.0 };
                let h = if sz.Height > 1.0 { sz.Height * 0.75 } else { 842.0 };
                if idx == 0 {
                    base_width = w;
                    base_height = h;
                }
                page_sizes.push((w, h));
                let _ = page.Close();
            } else {
                page_sizes.push((base_width, base_height));
            }
        }

        let info = NativePdfInfo {
            num_pages,
            base_width,
            base_height,
            page_sizes,
        };
        let agile = AgileReference::new(&doc)
            .map_err(|e| format!("PDFアジャイル参照生成失敗: {e}"))?;

        if let Ok(mut guard) = ACTIVE_PDF.lock() {
            *guard = Some(ActiveNativePdf {
                key: cache_key.to_string(),
                doc: agile,
                info: info.clone(),
            });
        }

        Ok(info)
    }

    /// 指定ページを Windows Direct2D GPU アクセラレーションで PNG バイト列へ高速レンダリングする
    pub fn render_native_pdf_page(
        cache_key: &str,
        file_path: Option<&Path>,
        page_1based: u32,
        dest_width: u32,
        dest_height: u32,
    ) -> Result<Vec<u8>, String> {
        let agile_doc = {
            let guard = ACTIVE_PDF
                .lock()
                .map_err(|_| "PDFロック取得失敗".to_string())?;
            if let Some(active) = guard.as_ref().filter(|a| a.key == cache_key) {
                Some(active.doc.clone())
            } else {
                None
            }
        };

        let agile_doc = match agile_doc {
            Some(d) => d,
            None => {
                let p = file_path.ok_or_else(|| "PDFセッションが閉じられています".to_string())?;
                open_native_pdf(cache_key, p)?;
                let guard = ACTIVE_PDF
                    .lock()
                    .map_err(|_| "PDFロック取得失敗".to_string())?;
                guard
                    .as_ref()
                    .filter(|a| a.key == cache_key)
                    .map(|a| a.doc.clone())
                    .ok_or_else(|| "PDFドキュメントの再取得に失敗しました".to_string())?
            }
        };

        let doc = agile_doc
            .resolve()
            .map_err(|e| format!("PDF参照解決失敗: {e}"))?;
        let page_count = doc.PageCount().unwrap_or(0);
        if page_1based == 0 || page_1based > page_count {
            return Err("指定ページが範囲外です".to_string());
        }

        let page = doc
            .GetPage(page_1based - 1)
            .map_err(|e| format!("ページ取得失敗: {e}"))?;

        let safe_w = dest_width.clamp(64, 3200);
        let safe_h = dest_height.clamp(64, 3200);

        let options = PdfPageRenderOptions::new()
            .map_err(|e| format!("描画オプション作成失敗: {e}"))?;
        options
            .SetDestinationWidth(safe_w)
            .map_err(|e| format!("幅設定失敗: {e}"))?;
        options
            .SetDestinationHeight(safe_h)
            .map_err(|e| format!("高さ設定失敗: {e}"))?;
        let _ = options.SetIsIgnoringHighContrast(true);
        if let Ok(png_id) = BitmapEncoder::PngEncoderId() {
            let _ = options.SetBitmapEncoderId(png_id);
        }

        let stream = InMemoryRandomAccessStream::new()
            .map_err(|e| format!("メモリストリーム作成失敗: {e}"))?;
        let render_res = page
            .RenderWithOptionsToStreamAsync(&stream, &options)
            .map_err(|e| format!("PDF描画開始失敗: {e}"))?
            .join();
        let _ = page.Close();
        render_res.map_err(|e| format!("PDF描画失敗: {e}"))?;

        let size = stream.Size().map_err(|e| format!("サイズ取得失敗: {e}"))? as usize;
        if size == 0 || size > 32 * 1024 * 1024 {
            return Err("不正なレンダリング出力サイズです".to_string());
        }

        stream.Seek(0).map_err(|e| format!("シーク失敗: {e}"))?;
        let reader = DataReader::CreateDataReader(&stream)
            .map_err(|e| format!("リーダー生成失敗: {e}"))?;
        reader
            .LoadAsync(size as u32)
            .map_err(|e| format!("データロード失敗: {e}"))?
            .join()
            .map_err(|e| format!("データ読込待機失敗: {e}"))?;

        let mut buf = vec![0u8; size];
        reader
            .ReadBytes(&mut buf)
            .map_err(|e| format!("バイト読出失敗: {e}"))?;
        let _ = reader.Close();
        let _ = stream.Close();

        Ok(buf)
    }

    /// 保持中のネイティブ PDF ドキュメントを即時解放する
    pub fn close_native_pdf() {
        if let Ok(mut guard) = ACTIVE_PDF.lock() {
            *guard = None;
        }
    }

    /// バックグラウンドスレッド (MTA) 上でローカルファイルから WinRT AgileReference<IStorageItem> を事前取得する
    /// （UI スレッドでの非同期待機やデッドロックを完全に排除し、COM マーシャリング安全に受け渡す）
    pub fn prepare_storage_item(
        file_path: &Path,
    ) -> Result<(AgileReference<IStorageItem>, String), String> {
        if !file_path.exists() {
            return Err("共有対象のファイルが見つかりません".to_string());
        }
        let clean_path = normalize_winrt_path(file_path);
        let async_op = StorageFile::GetFileFromPathAsync(&HSTRING::from(&clean_path))
            .map_err(|e| format!("共有ファイルのオープン開始に失敗しました: {e}"))?;
        let storage_file = async_op
            .join()
            .map_err(|e| format!("共有ファイルの読み込みに失敗しました: {e}"))?;
        let item: IStorageItem = storage_file
            .cast()
            .map_err(|e| format!("共有アイテムの変換に失敗しました: {e}"))?;
        let agile = AgileReference::new(&item)
            .map_err(|e| format!("共有アイテムのアジャイル参照生成に失敗しました: {e}"))?;
        Ok((agile, clean_path))
    }

    /// Windows 標準の共有シート (IDataTransferManagerInterop::ShowShareUIForWindow) を表示してファイルを共有する
    /// ※ 必ずウィンドウを所有するメイン UI スレッド (STA) から呼び出すこと
    pub fn show_share_ui_for_item(
        hwnd_raw: isize,
        storage_item: AgileReference<IStorageItem>,
        title: &str,
    ) -> Result<(), String> {
        let share_title = if title.trim().is_empty() {
            "Horizon 共有ファイル".to_string()
        } else {
            title.trim().to_string()
        };

        let hwnd = HWND(hwnd_raw as *mut c_void);
        let interop: IDataTransferManagerInterop =
            windows_core::factory::<DataTransferManager, IDataTransferManagerInterop>()
                .map_err(|e| format!("Windows 共有機能の初期化に失敗しました: {e}"))?;

        let dtm: DataTransferManager = unsafe { interop.GetForWindow(hwnd) }
            .map_err(|e| format!("ウィンドウ共有マネージャの取得に失敗しました: {e}"))?;

        // 前回登録したハンドラを解除してイベントハンドラの蓄積を防止
        ACTIVE_DTM.with(|slot| {
            if let Some((prev_hwnd, prev_dtm, prev_token)) = slot.borrow_mut().take() {
                if prev_hwnd == hwnd_raw {
                    let _ = prev_dtm.RemoveDataRequested(prev_token);
                }
            }
        });

        let title_for_cb = share_title.clone();
        let item_for_cb = storage_item;
        let handler = TypedEventHandler::<DataTransferManager, DataRequestedEventArgs>::new(
            move |_sender, args| {
                if let Some(args) = args.as_ref() {
                    let request = args.Request()?;
                    let data = request.Data()?;
                    let props = data.Properties()?;
                    props.SetTitle(&HSTRING::from(&title_for_cb))?;
                    props.SetDescription(&HSTRING::from("Horizon からファイルを共有"))?;
                    let resolved = item_for_cb.resolve()?;
                    let items: IIterable<IStorageItem> = vec![Some(resolved)].into();
                    data.SetStorageItemsReadOnly(&items)?;
                }
                Ok(())
            },
        );

        let token = dtm
            .DataRequested(&handler)
            .map_err(|e| format!("共有ハンドラの登録に失敗しました: {e}"))?;

        // DataTransferManager とハンドラトークンを生存保持してから ShowShareUIForWindow を呼ぶ
        ACTIVE_DTM.with(|slot| {
            *slot.borrow_mut() = Some((hwnd_raw, dtm, token));
        });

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

    /// 最小化・完全非表示時に WebView2 レンダラーを一時停止して CPU 使用率 0%・省メモリ化を実現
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
    use super::NativePdfInfo;
    use std::path::Path;

    pub fn enable_process_eco_qos() -> bool {
        false
    }

    pub fn register_power_source_listener<F>(_on_change: F) -> bool
    where
        F: Fn(bool) + Send + Sync + 'static,
    {
        false
    }

    pub fn normalize_winrt_path(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    pub fn open_native_pdf(_cache_key: &str, _file_path: &Path) -> Result<NativePdfInfo, String> {
        Err("Windows 環境でのみネイティブ PDF エンジンを利用できます".to_string())
    }

    pub fn render_native_pdf_page(
        _cache_key: &str,
        _file_path: Option<&Path>,
        _page_1based: u32,
        _dest_width: u32,
        _dest_height: u32,
    ) -> Result<Vec<u8>, String> {
        Err("Windows 環境でのみネイティブ PDF エンジンを利用できます".to_string())
    }

    pub fn close_native_pdf() {}

    pub fn trim_process_working_set() {}
}

pub use imp::{
    close_native_pdf, enable_process_eco_qos, normalize_winrt_path, open_native_pdf,
    register_power_source_listener, render_native_pdf_page, trim_process_working_set,
};

#[cfg(target_os = "windows")]
pub use imp::{
    prepare_storage_item, resume_webview, set_webview_memory_target, show_share_ui_for_item,
    try_suspend_webview,
};

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    fn minimal_valid_pdf_bytes() -> Vec<u8> {
        // 最小構成の有効な1ページ PDF (612x792pt)
        let body = b"%PDF-1.4\n\
1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n\
2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n\
3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n\
xref\n0 4\n\
0000000000 65535 f \n\
0000000009 00000 n \n\
0000000058 00000 n \n\
0000000115 00000 n \n\
trailer\n<< /Size 4 /Root 1 0 R >>\n\
startxref\n188\n%%EOF\n";
        body.to_vec()
    }

    #[test]
    fn test_enable_eco_qos_succeeds_on_windows() {
        assert!(enable_process_eco_qos(), "EcoQoS should succeed on Windows 10/11");
    }

    #[test]
    fn test_prepare_storage_item_resolves_real_windows_file() {
        let tmp = std::env::temp_dir().join("horizon_winrt_share_test.txt");
        std::fs::write(&tmp, b"hello horizon share").expect("write temp file");
        let res = prepare_storage_item(&tmp);
        let _ = std::fs::remove_file(&tmp);
        assert!(res.is_ok(), "WinRT StorageFile resolution failed: {:?}", res.err());
        let (_item, clean_path) = res.unwrap();
        assert!(!clean_path.starts_with(r"\\?\"), "Path must strip verbatim prefix");
    }

    #[test]
    fn test_windows_data_pdf_opens_and_renders_png() {
        let tmp = std::env::temp_dir().join("horizon_winrt_native_pdf_test.pdf");
        std::fs::write(&tmp, minimal_valid_pdf_bytes()).expect("write minimal pdf");

        let info = open_native_pdf("test-pdf-1", &tmp).expect("open native pdf");
        assert_eq!(info.num_pages, 1);
        assert!((info.base_width - 612.0).abs() < 2.0);
        assert!((info.base_height - 792.0).abs() < 2.0);

        let png = render_native_pdf_page("test-pdf-1", Some(&tmp), 1, 306, 396)
            .expect("render native pdf page to PNG");
        close_native_pdf();
        let _ = std::fs::remove_file(&tmp);

        assert!(png.len() > 64, "Rendered PNG should not be empty");
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n", "Output must be a valid PNG");
    }

    #[test]
    fn test_windows_data_pdf_rotation_behavior() {
        // Portrait MediaBox [0 0 595 842] with /Rotate 90 -> visually landscape (842 x 595)
        let body = b"%PDF-1.4\n\
1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n\
2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n\
3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Rotate 90 >>\nendobj\n\
xref\n0 4\n\
0000000000 65535 f \n\
0000000009 00000 n \n\
0000000058 00000 n \n\
0000000115 00000 n \n\
trailer\n<< /Size 4 /Root 1 0 R >>\n\
startxref\n199\n%%EOF\n";
        let tmp = std::env::temp_dir().join("horizon_winrt_rot90_test.pdf");
        std::fs::write(&tmp, body).expect("write rot90 pdf");
        let info = open_native_pdf("test-rot-90", &tmp).expect("open rot90 pdf");
        println!(
            "ROT90 NativePdfInfo: base_w={}, base_h={}",
            info.base_width, info.base_height
        );
        let png = render_native_pdf_page(
            "test-rot-90",
            Some(&tmp),
            1,
            info.base_width.round() as u32,
            info.base_height.round() as u32,
        )
        .expect("render rot90");
        let png_w = u32::from_be_bytes([png[16], png[17], png[18], png[19]]);
        let png_h = u32::from_be_bytes([png[20], png[21], png[22], png[23]]);
        close_native_pdf();
        let _ = std::fs::remove_file(&tmp);
        assert!(info.base_width > info.base_height, "/Rotate 90 portrait MediaBox should report landscape width > height");
        assert!(png_w > png_h, "Rendered PNG should be landscape");
    }
}
