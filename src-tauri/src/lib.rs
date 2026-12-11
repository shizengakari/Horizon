pub mod canvas;
pub mod config;
pub mod pdf_engine;
pub mod quarter;
pub mod server;
pub mod win_native;

use futures_util::StreamExt;
use serde_json::{Value, json};
use std::fs;
use std::io::Read;
use std::net::TcpListener as StdTcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tokio::io::AsyncWriteExt;

static DOWNLOADS_ACTIVE: AtomicBool = AtomicBool::new(false);
static VISIBILITY_GEN: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Default)]
struct PendingUpdateInfo {
    version: String,
    download_url: String,
    expected_size: u64,
    html_url: String,
    ready_exe_path: Option<PathBuf>,
}

static PENDING_UPDATE: LazyLock<Mutex<Option<PendingUpdateInfo>>> =
    LazyLock::new(|| Mutex::new(None));

static MAIN_APP_HANDLE: LazyLock<Mutex<Option<tauri::AppHandle>>> =
    LazyLock::new(|| Mutex::new(None));

pub fn get_main_app_handle() -> Option<tauri::AppHandle> {
    MAIN_APP_HANDLE.lock().ok().and_then(|g| g.clone())
}

fn dispatch_update_status(app: Option<&tauri::AppHandle>, payload: Value) {
    if let Some(app_handle) = app {
        if let Some(win) = app_handle.get_webview_window("main") {
            let mut normalized = payload;
            if let Some(obj) = normalized.as_object_mut() {
                if !obj.contains_key("type") {
                    if let Some(st) = obj.get("status").and_then(|v| v.as_str()) {
                        let t = if st == "downloading" { "progress" } else { st };
                        obj.insert("type".to_string(), json!(t));
                    }
                }
                if !obj.contains_key("status") {
                    if let Some(tp) = obj.get("type").and_then(|v| v.as_str()) {
                        let s = if tp == "progress" { "downloading" } else { tp };
                        obj.insert("status".to_string(), json!(s));
                    }
                }
            }
            if let Ok(serialized) = serde_json::to_string(&normalized) {
                let js = format!(
                    "if (window.__dispatchUpdateStatus) {{ window.__dispatchUpdateStatus({}); }}",
                    serialized
                );
                let _ = win.eval(&js);
            }
        }
    }
}

fn get_pending_update_dir() -> PathBuf {
    config::get_config_dir().join("pending-update")
}

fn is_valid_pe_executable(path: &std::path::Path) -> bool {
    let Ok(mut f) = fs::File::open(path) else {
        return false;
    };
    let Ok(meta) = f.metadata() else {
        return false;
    };
    if meta.len() < 1024 * 100 {
        return false;
    }
    let mut magic = [0u8; 2];
    if f.read_exact(&mut magic).is_err() {
        return false;
    }
    &magic == b"MZ"
}

#[cfg(target_os = "windows")]
fn unblock_windows_executable(path: &std::path::Path) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let path_str = path.to_string_lossy().replace('\'', "''");
    let _ = std::process::Command::new("powershell.exe")
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            &format!(
                "Unblock-File -LiteralPath '{}' -ErrorAction SilentlyContinue",
                path_str
            ),
        ])
        .status();
}

#[cfg(not(target_os = "windows"))]
fn unblock_windows_executable(_path: &std::path::Path) {}

#[tauri::command]
async fn select_folder() -> Option<String> {
    tokio::task::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("講義資料の保存先ルートフォルダを選択してください")
            .pick_folder()
            .map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
fn open_path(target_path: String) -> Result<Value, String> {
    let trimmed = target_path.trim();
    if trimmed.is_empty() {
        return Ok(json!({ "success": false, "error": "パスが空です" }));
    }
    let p = PathBuf::from(trimmed);
    let to_open = if p.exists() {
        p
    } else if let Some(parent) = p.parent().filter(|pr| pr.exists()) {
        parent.to_path_buf()
    } else {
        p
    };
    match open::that(to_open) {
        Ok(_) => Ok(json!({ "success": true })),
        Err(err) => Ok(json!({ "success": false, "error": err.to_string() })),
    }
}

#[tauri::command]
fn open_external(target_url: String) -> Result<Value, String> {
    let trimmed = target_url.trim();
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        let _ = open::that(trimmed);
        Ok(json!({ "success": true }))
    } else {
        Ok(json!({ "success": false, "error": "無効なURLです" }))
    }
}

#[tauri::command]
fn set_downloads_active(active: bool) -> bool {
    DOWNLOADS_ACTIVE.store(active, Ordering::Relaxed);
    active
}

#[tauri::command]
fn relaunch(app: tauri::AppHandle) {
    app.restart();
}

#[tauri::command]
fn get_app_info() -> Value {
    json!({
      "version": server::APP_VERSION,
      "isPackaged": !cfg!(debug_assertions),
      "platform": std::env::consts::OS,
      "backend": "rust"
    })
}

#[tauri::command]
fn get_power_state() -> Value {
    json!({
      "onBattery": server::check_windows_battery_power()
    })
}

pub async fn share_file_impl(
    app: Option<tauri::AppHandle>,
    app_state: &server::AppState,
    file_id: Option<&str>,
    url: Option<&str>,
    name: Option<&str>,
    course_id: Option<&str>,
) -> Value {
    let staged = match server::stage_file_for_share(
        app_state,
        file_id,
        url,
        name,
        course_id,
    )
    .await
    {
        Ok(res) => res,
        Err(err) => {
            return json!({
                "success": false,
                "error": err
            });
        }
    };

    let (staged_path, clean_name) = staged;
    let Some(app_handle) = app.or_else(get_main_app_handle) else {
        return json!({
            "success": false,
            "error": "アプリケーションハンドルが初期化されていません"
        });
    };
    let Some(win) = app_handle.get_webview_window("main") else {
        return json!({
            "success": false,
            "error": "メインウィンドウが見つかりません"
        });
    };

    #[cfg(target_os = "windows")]
    {
        // バックグラウンド MTA スレッドで事前に WinRT StorageFile を解決し、UI スレッドのブロック・デッドロックを防止
        let path_for_prep = staged_path.clone();
        let prep_res =
            tokio::task::spawn_blocking(move || win_native::prepare_storage_item(&path_for_prep))
                .await;

        let storage_item = match prep_res {
            Ok(Ok((item, _))) => item,
            Ok(Err(err)) => {
                return json!({
                    "success": false,
                    "error": err
                });
            }
            Err(err) => {
                return json!({
                    "success": false,
                    "error": format!("共有ファイル準備スレッドエラー: {err}")
                });
            }
        };

        let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
        let win_clone = win.clone();
        let title_for_ui = clean_name.clone();

        if let Err(err) = win.run_on_main_thread(move || {
            let res = match win_clone.hwnd() {
                Ok(hwnd) => win_native::show_share_ui_for_item(
                    hwnd.0 as isize,
                    storage_item,
                    &title_for_ui,
                ),
                Err(e) => Err(format!("ウィンドウハンドルの取得に失敗しました: {e}")),
            };
            let _ = tx.send(res);
        }) {
            return json!({
                "success": false,
                "error": format!("共有UIの起動に失敗しました: {err}")
            });
        }

        match rx.await {
            Ok(Ok(())) => json!({
                "success": true,
                "fileName": clean_name,
                "path": staged_path.to_string_lossy()
            }),
            Ok(Err(err)) => json!({
                "success": false,
                "error": err
            }),
            Err(_) => json!({
                "success": false,
                "error": "共有UIの応答待機に失敗しました"
            }),
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = win;
        json!({
            "success": false,
            "error": "Windows 標準共有は Windows 環境でのみ利用できます",
            "fileName": clean_name,
            "path": staged_path.to_string_lossy()
        })
    }
}

#[tauri::command]
async fn share_file(
    app: tauri::AppHandle,
    file_id: Option<String>,
    url: Option<String>,
    name: Option<String>,
    course_id: Option<String>,
) -> Result<Value, String> {
    let app_state = app.state::<server::AppState>().inner().clone();
    Ok(share_file_impl(
        Some(app),
        &app_state,
        file_id.as_deref(),
        url.as_deref(),
        name.as_deref(),
        course_id.as_deref(),
    )
    .await)
}

pub fn trim_memory_impl(app: Option<tauri::AppHandle>) -> Value {
    #[cfg(target_os = "windows")]
    {
        if let Some(app_handle) = app.or_else(get_main_app_handle) {
            if let Some(win) = app_handle.get_webview_window("main") {
                let is_focused = win.is_focused().unwrap_or(true);
                let _ = win.with_webview(move |webview| {
                    let controller = webview.controller();
                    win_native::set_webview_memory_target(&controller, true);
                    if is_focused {
                        win_native::set_webview_memory_target(&controller, false);
                    }
                });
            }
        }
        win_native::trim_process_working_set();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
    }
    json!({ "success": true })
}

#[tauri::command]
fn trim_memory(app: tauri::AppHandle) -> Value {
    trim_memory_impl(Some(app))
}

/// 画面の完全非表示（最小化・他ウィンドウによる完全遮蔽）に応じて WebView2 を遅延自動サスペンド / 即時復帰する
pub fn set_visibility_state_impl(hidden: bool) -> Value {
    let gen_id = VISIBILITY_GEN.fetch_add(1, Ordering::SeqCst) + 1;

    #[cfg(target_os = "windows")]
    {
        if !hidden {
            if let Some(app_handle) = get_main_app_handle() {
                if let Some(win) = app_handle.get_webview_window("main") {
                    let _ = win.with_webview(|webview| {
                        let controller = webview.controller();
                        win_native::resume_webview(&controller);
                    });
                }
            }
        } else if !DOWNLOADS_ACTIVE.load(Ordering::Relaxed) {
            // 素早い Alt-Tab 往復でのサスペンド乱発を防ぐため 5 秒の猶予後に完全サスペンド
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(5)).await;
                if VISIBILITY_GEN.load(Ordering::SeqCst) != gen_id
                    || DOWNLOADS_ACTIVE.load(Ordering::Relaxed)
                {
                    return;
                }
                if let Some(app_handle) = get_main_app_handle() {
                    if let Some(win) = app_handle.get_webview_window("main") {
                        let _ = win.with_webview(|webview| {
                            let controller = webview.controller();
                            win_native::try_suspend_webview(&controller);
                        });
                    }
                }
                win_native::trim_process_working_set();
            });
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (hidden, gen_id);

    json!({ "success": true })
}

pub async fn check_for_updates_impl(app: Option<&tauri::AppHandle>) -> Value {
    dispatch_update_status(app, json!({ "status": "checking" }));

    let cfg = config::load_config();
    let repo = if cfg.github_repo.trim().is_empty() {
        "shizengakari/Horizon".to_string()
    } else {
        cfg.github_repo.trim().to_string()
    };
    let url = format!("https://api.github.com/repos/{}/releases/latest", repo);

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent("Horizon-Rust-Updater")
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let resp = match client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            let err_msg = format!("GitHub API HTTP {}", r.status());
            dispatch_update_status(app, json!({ "status": "error", "error": err_msg }));
            return json!({ "success": false, "status": "error", "error": err_msg });
        }
        Err(err) => {
            let err_msg = err.to_string();
            dispatch_update_status(app, json!({ "status": "error", "error": err_msg }));
            return json!({ "success": false, "status": "error", "error": err_msg });
        }
    };

    let Ok(release) = resp.json::<Value>().await else {
        let err_msg = "Failed to parse GitHub release JSON";
        dispatch_update_status(app, json!({ "status": "error", "error": err_msg }));
        return json!({ "success": false, "status": "error", "error": err_msg });
    };

    let latest_tag = release
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let latest_version = latest_tag.trim().trim_start_matches(['v', 'V']);
    let html_url = release
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or("https://github.com/shizengakari/Horizon/releases/latest")
        .to_string();

    if latest_version.is_empty() || server::compare_semver(latest_version, server::APP_VERSION) <= 0
    {
        dispatch_update_status(
            app,
            json!({
              "status": "not-available",
              "version": server::APP_VERSION
            }),
        );
        return json!({
          "success": true,
          "status": "not-available",
          "version": server::APP_VERSION
        });
    }

    let assets = release
        .get("assets")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let exe_asset = assets
        .iter()
        .find(|a| {
            a.get("name")
                .and_then(|v| v.as_str())
                .map(|n| {
                    n.eq_ignore_ascii_case("horizon.exe")
                        || n.eq_ignore_ascii_case("canvas-horizon.exe")
                })
                .unwrap_or(false)
        })
        .or_else(|| {
            assets.iter().find(|a| {
                a.get("name")
                    .and_then(|v| v.as_str())
                    .map(|n| {
                        let lower = n.to_lowercase();
                        lower.ends_with(".exe")
                            && !lower.contains("setup")
                            && !lower.contains("unins")
                    })
                    .unwrap_or(false)
            })
        });

    let download_url = exe_asset
        .and_then(|a| a.get("browser_download_url"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let expected_size = exe_asset
        .and_then(|a| a.get("size"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    if let Ok(mut guard) = PENDING_UPDATE.lock() {
        *guard = Some(PendingUpdateInfo {
            version: latest_version.to_string(),
            download_url: download_url.clone(),
            expected_size,
            html_url: html_url.clone(),
            ready_exe_path: None,
        });
    }

    let status_payload = json!({
      "status": "available",
      "version": latest_version,
      "releaseNotes": release.get("body").and_then(|v| v.as_str()).unwrap_or(""),
      "downloadUrl": html_url,
      "hasAsar": !download_url.is_empty(),
      "hasExeAsset": !download_url.is_empty(),
    });
    dispatch_update_status(app, status_payload);

    json!({
      "success": true,
      "status": "available",
      "version": latest_version,
      "hasAsar": !download_url.is_empty(),
      "hasExeAsset": !download_url.is_empty(),
      "downloadUrl": html_url,
    })
}

#[tauri::command]
async fn check_for_updates(app: tauri::AppHandle) -> Value {
    check_for_updates_impl(Some(&app)).await
}

pub async fn start_download_update_impl(app: Option<&tauri::AppHandle>) -> Value {
    let pending_opt = PENDING_UPDATE.lock().ok().and_then(|g| g.clone());
    let pending = match pending_opt {
        Some(p) if !p.download_url.is_empty() => p,
        _ => {
            let _ = check_for_updates_impl(app).await;
            match PENDING_UPDATE.lock().ok().and_then(|g| g.clone()) {
                Some(p) if !p.download_url.is_empty() => p,
                Some(p) => {
                    let _ = open::that(&p.html_url);
                    return json!({
                      "success": false,
                      "error": "自動更新用バイナリが見つからないため、リリースページを開きました。"
                    });
                }
                None => {
                    return json!({
                      "success": false,
                      "error": "利用可能なアップデートが見つかりません。"
                    });
                }
            }
        }
    };

    let update_dir = get_pending_update_dir();
    if let Err(err) = fs::create_dir_all(&update_dir) {
        let msg = format!("更新フォルダの作成に失敗しました: {err}");
        dispatch_update_status(app, json!({ "status": "error", "error": msg }));
        return json!({ "success": false, "error": msg });
    }

    let temp_path = update_dir.join("horizon.update.exe.tmp");
    let final_path = update_dir.join("horizon.update.exe");
    let _ = fs::remove_file(&temp_path);

    dispatch_update_status(
        app,
        json!({
          "status": "downloading",
          "version": pending.version,
          "percent": 0,
          "transferred": 0,
          "total": pending.expected_size
        }),
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(180))
        .user_agent("Horizon-Rust-Updater")
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let resp = match client.get(&pending.download_url).send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            let msg = format!("ダウンロード失敗 (HTTP {})", r.status());
            dispatch_update_status(app, json!({ "status": "error", "error": msg }));
            return json!({ "success": false, "error": msg });
        }
        Err(err) => {
            let msg = format!("ダウンロード通信エラー: {err}");
            dispatch_update_status(app, json!({ "status": "error", "error": msg }));
            return json!({ "success": false, "error": msg });
        }
    };

    let total_bytes = resp
        .content_length()
        .filter(|&len| len > 0)
        .unwrap_or(pending.expected_size);

    let mut file = match tokio::fs::File::create(&temp_path).await {
        Ok(f) => f,
        Err(err) => {
            let msg = format!("一時ファイル作成エラー: {err}");
            dispatch_update_status(app, json!({ "status": "error", "error": msg }));
            return json!({ "success": false, "error": msg });
        }
    };

    let mut stream = resp.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_emit_pct: u64 = 0;

    while let Some(chunk_res) = stream.next().await {
        let chunk = match chunk_res {
            Ok(c) => c,
            Err(err) => {
                let _ = tokio::fs::remove_file(&temp_path).await;
                let msg = format!("ストリーム受信エラー: {err}");
                dispatch_update_status(app, json!({ "status": "error", "error": msg }));
                return json!({ "success": false, "error": msg });
            }
        };
        if let Err(err) = file.write_all(&chunk).await {
            let _ = tokio::fs::remove_file(&temp_path).await;
            let msg = format!("ディスク書き込みエラー: {err}");
            dispatch_update_status(app, json!({ "status": "error", "error": msg }));
            return json!({ "success": false, "error": msg });
        }
        downloaded += chunk.len() as u64;
        if total_bytes > 0 {
            let pct = ((downloaded * 100) / total_bytes).min(100);
            if pct >= last_emit_pct + 2 || pct == 100 {
                last_emit_pct = pct;
                dispatch_update_status(
                    app,
                    json!({
                      "status": "downloading",
                      "version": pending.version,
                      "percent": pct,
                      "transferred": downloaded,
                      "total": total_bytes
                    }),
                );
            }
        }
    }

    let _ = file.flush().await;
    drop(file);

    if pending.expected_size > 0 && downloaded != pending.expected_size {
        let _ = fs::remove_file(&temp_path);
        let msg = format!(
            "ダウンロードサイズ不一致 (期待: {} bytes / 実際: {} bytes)",
            pending.expected_size, downloaded
        );
        dispatch_update_status(app, json!({ "status": "error", "error": msg }));
        return json!({ "success": false, "error": msg });
    }

    if !is_valid_pe_executable(&temp_path) {
        let _ = fs::remove_file(&temp_path);
        let msg = "ダウンロードされた実行ファイルが破損しています (PEヘッダ検証失敗)";
        dispatch_update_status(app, json!({ "status": "error", "error": msg }));
        return json!({ "success": false, "error": msg });
    }

    let _ = fs::remove_file(&final_path);
    if let Err(err) = fs::rename(&temp_path, &final_path) {
        let msg = format!("更新ファイルの配置に失敗しました: {err}");
        dispatch_update_status(app, json!({ "status": "error", "error": msg }));
        return json!({ "success": false, "error": msg });
    }

    unblock_windows_executable(&final_path);

    if let Ok(mut guard) = PENDING_UPDATE.lock() {
        if let Some(info) = guard.as_mut() {
            info.ready_exe_path = Some(final_path.clone());
        }
    }

    dispatch_update_status(
        app,
        json!({
          "status": "downloaded",
          "version": pending.version
        }),
    );

    json!({
      "success": true,
      "status": "downloaded",
      "version": pending.version
    })
}

#[tauri::command]
async fn start_download_update(app: tauri::AppHandle) -> Value {
    start_download_update_impl(Some(&app)).await
}

pub fn cleanup_old_executables() {
    std::thread::spawn(|| {
        if let Ok(current_exe) = std::env::current_exe() {
            let old_exe = current_exe.with_extension("exe.old");
            for _ in 0..15 {
                if !old_exe.exists() || fs::remove_file(&old_exe).is_ok() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(300));
            }
        }
        let update_dir = get_pending_update_dir();
        let _ = fs::remove_file(update_dir.join("horizon.update.exe.tmp"));
        let _ = fs::remove_file(update_dir.join("canvas-horizon.update.exe.tmp"));
    });
}

pub fn quit_and_install_impl() -> bool {
    let ready_exe = PENDING_UPDATE
        .lock()
        .ok()
        .and_then(|g| g.as_ref().and_then(|p| p.ready_exe_path.clone()))
        .unwrap_or_else(|| get_pending_update_dir().join("horizon.update.exe"));

    if ready_exe.exists() && is_valid_pe_executable(&ready_exe) {
        unblock_windows_executable(&ready_exe);

        if let Ok(current_exe) = std::env::current_exe() {
            let old_exe = current_exe.with_extension("exe.old");
            let _ = fs::remove_file(&old_exe);

            // 1. Windows NTFS 自己リネーム方式（ロック競合ゼロで実行中バイナリを退避し新バイナリを配置）
            if fs::rename(&current_exe, &old_exe).is_ok() {
                let placed = if fs::rename(&ready_exe, &current_exe).is_ok() {
                    true
                } else if fs::copy(&ready_exe, &current_exe).is_ok() {
                    let _ = fs::remove_file(&ready_exe);
                    true
                } else {
                    false
                };

                if placed && is_valid_pe_executable(&current_exe) {
                    unblock_windows_executable(&current_exe);
                    if std::process::Command::new(&current_exe).spawn().is_ok() {
                        std::process::exit(0);
                    }
                }
                // 万が一配置または起動に失敗した場合は元のバイナリを即座に復元
                if !current_exe.exists() && old_exe.exists() {
                    let _ = fs::rename(&old_exe, &current_exe);
                }
            }

            // 2. フォールバック：cmd.exe の括弧ブロック内 goto バグを排除した堅牢な更新バッチ
            let update_dir = get_pending_update_dir();
            let bat_path = update_dir.join("apply-update.bat");
            let src_str = ready_exe.to_string_lossy();
            let dst_str = current_exe.to_string_lossy();
            let old_str = old_exe.to_string_lossy();

            let bat_content = format!(
                "@echo off\r\n\
chcp 65001 >nul\r\n\
ping 127.0.0.1 -n 2 >nul\r\n\
powershell -NoProfile -NonInteractive -WindowStyle Hidden -Command \"Unblock-File -LiteralPath '{}' -ErrorAction SilentlyContinue\"\r\n\
set /a retries=0\r\n\
:retry\r\n\
del /F /Q \"{}\" >nul 2>&1\r\n\
move /Y \"{}\" \"{}\" >nul 2>&1\r\n\
move /Y \"{}\" \"{}\" >nul 2>&1\r\n\
if not errorlevel 1 goto launch\r\n\
copy /Y \"{}\" \"{}\" >nul 2>&1\r\n\
if not errorlevel 1 goto launch\r\n\
set /a retries+=1\r\n\
if %retries% lss 30 goto wait_retry\r\n\
goto restore\r\n\
:wait_retry\r\n\
ping 127.0.0.1 -n 2 >nul\r\n\
goto retry\r\n\
:restore\r\n\
if not exist \"{}\" move /Y \"{}\" \"{}\" >nul 2>&1\r\n\
goto end\r\n\
:launch\r\n\
del /F /Q \"{}\" >nul 2>&1\r\n\
del /F /Q \"{}\" >nul 2>&1\r\n\
powershell -NoProfile -NonInteractive -WindowStyle Hidden -Command \"Unblock-File -LiteralPath '{}' -ErrorAction SilentlyContinue\"\r\n\
start \"\" \"{}\"\r\n\
:end\r\n\
del \"%~f0\" >nul 2>&1\r\n",
                src_str.replace('\'', "''"),
                old_str,
                dst_str,
                old_str,
                src_str,
                dst_str,
                src_str,
                dst_str,
                dst_str,
                old_str,
                dst_str,
                src_str,
                old_str,
                dst_str.replace('\'', "''"),
                dst_str
            );

            if fs::write(&bat_path, bat_content).is_ok() {
                #[cfg(target_os = "windows")]
                {
                    use std::os::windows::process::CommandExt;
                    const CREATE_NO_WINDOW: u32 = 0x08000000;
                    let _ = std::process::Command::new("cmd.exe")
                        .creation_flags(CREATE_NO_WINDOW)
                        .args(["/C", &bat_path.to_string_lossy()])
                        .spawn();
                }
                std::process::exit(0);
            }
        }
    }
    false
}

#[tauri::command]
fn quit_and_install(app: tauri::AppHandle) {
    if !quit_and_install_impl() {
        app.restart();
    }
}

fn bind_available_listener() -> StdTcpListener {
    // 再起動直後に旧プロセスのポート 3000 が解放されるのを少し待ってからバインドし、オリジン変化を防止
    for attempt in 0..8 {
        if let Ok(listener) = StdTcpListener::bind(("127.0.0.1", 3000u16)) {
            let _ = listener.set_nonblocking(true);
            return listener;
        }
        if attempt < 7 {
            std::thread::sleep(Duration::from_millis(120));
        }
    }
    for port in [39281u16, 0u16] {
        if let Ok(listener) = StdTcpListener::bind(("127.0.0.1", port)) {
            let _ = listener.set_nonblocking(true);
            return listener;
        }
    }
    panic!("Failed to bind local HTTP server socket");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 起動直後に Windows 11 EcoQoS（効率モード + タイマー解像度スロットリング）を有効化
    win_native::enable_process_eco_qos();
    cleanup_old_executables();

    // ローカル単一ユーザー向けに軽量な Tokio ランタイム (Worker 2スレッド / Blocking 最大4スレッド) を構成してスレッド・メモリ消費を削減
    let _tokio_rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(4)
        .thread_name("horizon-worker")
        .enable_all()
        .build()
        .expect("Failed to build lightweight Tokio runtime");
    tauri::async_runtime::set(_tokio_rt.handle().clone());

    let std_listener = bind_available_listener();
    let port = std_listener.local_addr().map(|a| a.port()).unwrap_or(3000);
    let server_state = server::AppState::new();
    let maintenance_state = server_state.clone();
    let router_state = server_state.clone();

    tauri::Builder::default()
    .manage(server_state)
    .invoke_handler(tauri::generate_handler![
      select_folder,
      open_path,
      open_external,
      set_downloads_active,
      relaunch,
      get_app_info,
      get_power_state,
      share_file,
      trim_memory,
      check_for_updates,
      start_download_update,
      quit_and_install,
    ])
    .setup(move |app| {
      if let Ok(mut guard) = MAIN_APP_HANDLE.lock() {
        *guard = Some(app.handle().clone());
      }

      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }

      // Start embedded Rust Axum server on Tauri's Tokio runtime
      tauri::async_runtime::spawn(async move {
        let listener = tokio::net::TcpListener::from_std(std_listener)
          .expect("Failed to convert std TcpListener to tokio TcpListener");
        let router = server::build_router(router_state);
        let _ = axum::serve(listener, router).await;
      });

      // 30分ごとにメモリキャッシュの期限切れ整理と古いPDF・共有キャッシュの自動パージを実行
      tauri::async_runtime::spawn(async move {
        loop {
          tokio::time::sleep(Duration::from_secs(30 * 60)).await;
          maintenance_state.canvas.prune_memory_cache();
          let pdf_dir = maintenance_state.pdf_cache_dir.clone();
          let share_dir = maintenance_state.share_staging_dir.clone();
          let _ = tokio::task::spawn_blocking(move || {
            server::clean_pdf_cache_dir(&pdf_dir);
            server::clean_share_staging_dir(&share_dir);
            win_native::trim_process_working_set();
          })
          .await;
        }
      });

      let app_url: tauri::Url = format!("http://127.0.0.1:{}", port)
        .parse()
        .expect("Valid localhost URL");

      let mut win_builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(app_url))
        .title("Horizon")
        .inner_size(1380.0, 900.0)
        .min_inner_size(1024.0, 700.0)
        .center();
      #[cfg(target_os = "windows")]
      {
        win_builder = win_builder.additional_browser_args(
          "--disable-background-networking --disable-component-update --disable-domain-reliability --disable-sync --disable-default-apps --no-pings --disable-extensions --disable-speech-api --renderer-process-limit=1 --disk-cache-size=25165824 --media-cache-size=16777216 --enable-features=QuickIntensiveWakeUpThrottlingAfterLoading --disable-features=msEdgeLLM,msSmartScreenProtection,Translate,OptimizationHints,MediaRouter,InterestFeedContentSuggestions,AutofillServerCommunication,CertificateTransparencyComponentUpdater,BackForwardCache --js-flags=\"--optimize-for-size --max-old-space-size=256\"",
        );
      }
      let main_window = win_builder.build()?;

      // ウィンドウのフォーカス・最小化に応じた WebView2 省メモリ / サスペンド制御
      #[cfg(target_os = "windows")]
      {
        let win_for_events = main_window.clone();
        main_window.on_window_event(move |event| {
          match event {
            tauri::WindowEvent::Focused(false) => {
              let is_min = win_for_events.is_minimized().unwrap_or(false);
              let downloads_busy = DOWNLOADS_ACTIVE.load(Ordering::Relaxed);
              let _ = win_for_events.with_webview(move |webview| {
                let controller = webview.controller();
                if is_min && !downloads_busy {
                  win_native::try_suspend_webview(&controller);
                } else {
                  win_native::set_webview_memory_target(&controller, true);
                }
              });
              win_native::trim_process_working_set();
            }
            tauri::WindowEvent::Focused(true) => {
              VISIBILITY_GEN.fetch_add(1, Ordering::SeqCst);
              let _ = win_for_events.with_webview(|webview| {
                let controller = webview.controller();
                win_native::resume_webview(&controller);
              });
            }
            tauri::WindowEvent::Resized(_) => {
              if win_for_events.is_minimized().unwrap_or(false)
                && !DOWNLOADS_ACTIVE.load(Ordering::Relaxed)
              {
                let _ = win_for_events.with_webview(|webview| {
                  let controller = webview.controller();
                  win_native::try_suspend_webview(&controller);
                });
                win_native::trim_process_working_set();
              }
            }
            _ => {}
          }
        });
      }
      #[cfg(not(target_os = "windows"))]
      let _ = main_window;

      // 完全イベント駆動 AC/バッテリー電源監視（PowerSettingRegisterNotification / アイドル時 CPU ウェイクアップ 0 回）
      let power_app_handle = app.handle().clone();
      let registered_event_power = win_native::register_power_source_listener(move |on_battery| {
        if let Some(win) = power_app_handle.get_webview_window("main") {
          let js = format!(
            "if (window.__dispatchPowerStateChange) {{ window.__dispatchPowerStateChange({{ onBattery: {} }}); }}",
            if on_battery { "true" } else { "false" }
          );
          let _ = win.eval(&js);
        }
      });
      if !registered_event_power {
        log::debug!("Event-driven power listener unavailable on this platform");
      }

      // Automatic update check 5 seconds after launch in release builds
      if !cfg!(debug_assertions) {
        let update_handle = app.handle().clone();
        tauri::async_runtime::spawn(async move {
          tokio::time::sleep(Duration::from_secs(5)).await;
          let _ = check_for_updates(update_handle).await;
        });
      }

      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running Horizon Tauri application");
}
