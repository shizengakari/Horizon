//! 超軽量 Rust ネイティブ PDF テキスト抽出・全文検索・自動向き補正エンジン (`pdf_oxide`)
//! - Windows Direct2D (`Windows.Data.Pdf`) の GPU 画像レンダリングと組み合わせ、
//!   PDF.js / V8 Worker を一切起動せずに以下を実現する:
//!   1. 全ページ横断の高速 Ctrl+F 検索（大小文字・全角/半角英数・空白揺らぎ吸収、ハイライト座標付き）
//!   2. 可視ページ用の超軽量テキスト選択レイヤー座標（正規化 0..1 座標系）
//!   3. コンテンツ自体が 90°/270°/180° 回転している PDF の自動向き補正 (`auto_rotation`)

use pdf_oxide::layout::TextSpan;
use pdf_oxide::PdfDocument;
use serde::Serialize;
use std::path::Path;
use std::sync::{LazyLock, Mutex};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedRect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedTextSpan {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub font_size: f32,
    pub rotation: f32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfSearchMatch {
    /// 1-based page number
    pub page: u32,
    pub text: String,
    pub rects: Vec<NormalizedRect>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfSearchResponse {
    pub success: bool,
    pub query: String,
    pub total: usize,
    pub truncated: bool,
    pub matches: Vec<PdfSearchMatch>,
}

#[derive(Clone, Debug)]
pub struct PdfSmartMeta {
    pub auto_rotation: u16,
}

struct CachedPageData {
    spans: Vec<NormalizedTextSpan>,
    /// 正規化済み検索用文字列（小文字・全角英数→半角化）
    norm_text: String,
    /// `norm_text` の各文字に対応する `(span_idx, span_char_idx, span_char_count)`
    char_map: Vec<(usize, usize, usize)>,
}

struct ActivePdfTextSession {
    key: String,
    doc: PdfDocument,
    num_pages: usize,
    pages: Vec<Option<CachedPageData>>,
    auto_rotation: u16,
}

static ACTIVE_TEXT: LazyLock<Mutex<Option<ActivePdfTextSession>>> =
    LazyLock::new(|| Mutex::new(None));

/// 全角英数・記号・全角スペースを半角へ正規化し、ASCII大文字を小文字化する（日本語の検索ヒット率向上）
fn normalize_search_char(c: char) -> char {
    match c {
        '\u{3000}' => ' ',
        '\u{FF01}'..='\u{FF5E}' => {
            let ascii = (c as u32) - 0xFEE0;
            char::from_u32(ascii)
                .map(|ch| ch.to_ascii_lowercase())
                .unwrap_or(c)
        }
        'A'..='Z' => c.to_ascii_lowercase(),
        _ => c,
    }
}

fn normalize_query(q: &str) -> String {
    let mut out = String::with_capacity(q.len());
    let mut prev_space = false;
    for ch in q.trim().chars() {
        let nc = normalize_search_char(ch);
        if nc.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(nc);
            prev_space = false;
        }
    }
    out
}

/// PDF 座標系の矩形を `/Rotate` 適用後の表示フレーム（PDF左下原点）へ変換する
fn rotate_pdf_rect(
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    rot: i32,
    page_w: f32,
    page_h: f32,
) -> (f32, f32, f32, f32) {
    let map = |px: f32, py: f32| -> (f32, f32) {
        match rot {
            90 => (py, page_w - px),
            180 => (page_w - px, page_h - py),
            270 => (page_h - py, px),
            _ => (px, py),
        }
    };
    let (ax, ay) = map(x, y);
    let (bx, by) = map(x + w, y + h);
    (ax.min(bx), ay.min(by), (ax - bx).abs(), (ay - by).abs())
}

/// `TextSpan` のバウンディングボックスを、Windows.Data.Pdf の描画画像に対する
/// 正規化トップレフト座標 (`0.0..=1.0`) へ変換する
fn span_to_normalized(
    span: &TextSpan,
    media_box: (f32, f32, f32, f32),
    page_rot: i32,
) -> Option<NormalizedTextSpan> {
    let (llx, lly, urx, ury) = media_box;
    let raw_w = (urx - llx).abs();
    let raw_h = (ury - lly).abs();
    if raw_w < 1.0 || raw_h < 1.0 {
        return None;
    }

    let rot = page_rot.rem_euclid(360);
    let (disp_w, disp_h) = if rot == 90 || rot == 270 {
        (raw_h, raw_w)
    } else {
        (raw_w, raw_h)
    };

    // `page_bbox()` はテキスト行列の回転角 (`rotation_degrees`) と `/Rotate` 適用状態を
    // 正しく合成した表示上の軸平行バウンディングボックスを返す（縦棒化バグを防止）
    let pb = span.page_bbox();
    let rel_x = pb.x - llx;
    let rel_y = pb.y - lly;
    let (rx, ry, rw, rh) = if rot != 0 && span.page_rotation_applied != rot {
        rotate_pdf_rect(rel_x, rel_y, pb.width, pb.height, rot, raw_w, raw_h)
    } else {
        (rel_x, rel_y, pb.width, pb.height)
    };

    let nx = (rx / disp_w).clamp(0.0, 1.0);
    let ny = (1.0 - (ry + rh) / disp_h).clamp(0.0, 1.0);
    let nw = (rw / disp_w).clamp(0.004, 1.0 - nx);
    let nh = (rh / disp_h).clamp(0.008, 1.0 - ny);

    // 画面上での実効テキスト角度（0 / 90 / 180 / 270）
    let visual_rot = ((span.rotation_degrees.round() as i32) - rot).rem_euclid(360) as f32;

    Some(NormalizedTextSpan {
        text: span.text.clone(),
        x: nx,
        y: ny,
        w: nw,
        h: nh,
        font_size: span.font_size.max(4.0),
        rotation: visual_rot,
    })
}

/// 最初の数ページから横書きテキストの視覚的な回転角を集計し、
/// コンテンツ自体が 90°/180°/270° 回転している PDF に対する自動補正角（時計回り度）を推定する
fn detect_auto_rotation(doc: &PdfDocument, num_pages: usize) -> u16 {
    let sample_pages = num_pages.min(3);
    // buckets[0] = 0°補正, [1] = 90°CW補正, [2] = 180°補正, [3] = 270°CW補正
    let mut buckets = [0usize; 4];
    let mut total_chars = 0usize;

    for page_idx in 0..sample_pages {
        let page_rot = doc.get_page_rotation(page_idx).unwrap_or(0).rem_euclid(360);
        let spans = match doc.extract_spans(page_idx) {
            Ok(s) => s,
            Err(_) => continue,
        };
        for span in &spans {
            // 縦書き (wmode == 1) は回転対象外
            if span.wmode == 1 {
                continue;
            }
            let char_count = span.text.chars().filter(|c| !c.is_whitespace()).count();
            if char_count == 0 {
                continue;
            }
            // PDF 座標でのテキスト角度 (CCW) から /Rotate (CW) を差し引いた視覚的角度 (CCW)
            // 視覚的に +90° CCW（下から上へ読む）なら時計回りに 90° 回すと正立する
            // 視覚的に 270° CCW = -90°（上から下へ読む）なら時計回りに 270° 回すと正立する
            let raw_ccw = (span.rotation_degrees.round() as i32).rem_euclid(360);
            let visual_ccw = (raw_ccw - page_rot).rem_euclid(360);
            let snapped = ((visual_ccw + 45) / 90) % 4;
            buckets[snapped as usize] += char_count;
            total_chars += char_count;
        }
    }

    // テキストが少ない（スキャン画像等）場合は誤回転を避けるため 0°
    if total_chars < 8 {
        return 0;
    }

    let (best_idx, &best_count) = buckets
        .iter()
        .enumerate()
        .max_by_key(|&(_, &c)| c)
        .unwrap_or((0, &0));

    // 75% 以上の横書き文字が明確に同一角度で回転している場合のみ自動補正を適用
    if best_idx != 0 && best_count * 4 >= total_chars * 3 {
        (best_idx as u16) * 90
    } else {
        0
    }
}

fn build_cached_page(doc: &PdfDocument, page_idx: usize) -> CachedPageData {
    let media_box = doc
        .get_page_media_box(page_idx)
        .unwrap_or((0.0, 0.0, 595.0, 842.0));
    let page_rot = doc.get_page_rotation(page_idx).unwrap_or(0);
    let raw_spans = doc.extract_spans(page_idx).unwrap_or_default();

    let mut spans = Vec::with_capacity(raw_spans.len());
    for sp in &raw_spans {
        if sp.text.is_empty() {
            continue;
        }
        if let Some(norm) = span_to_normalized(sp, media_box, page_rot) {
            spans.push(norm);
        }
    }

    let mut norm_text = String::new();
    let mut char_map: Vec<(usize, usize, usize)> = Vec::new();

    for (span_idx, sp) in spans.iter().enumerate() {
        let chars: Vec<char> = sp.text.chars().collect();
        let total = chars.len().max(1);
        for (ci, &ch) in chars.iter().enumerate() {
            let nc = normalize_search_char(ch);
            if nc.is_whitespace() {
                if !norm_text.ends_with(' ') && !norm_text.is_empty() {
                    norm_text.push(' ');
                    char_map.push((span_idx, ci, total));
                }
            } else {
                norm_text.push(nc);
                char_map.push((span_idx, ci, total));
            }
        }
    }

    CachedPageData {
        spans,
        norm_text,
        char_map,
    }
}

fn ensure_session<'a>(
    guard: &'a mut Option<ActivePdfTextSession>,
    cache_key: &str,
    file_path: Option<&Path>,
) -> Result<&'a mut ActivePdfTextSession, String> {
    let needs_open = match guard.as_ref() {
        Some(s) => s.key != cache_key,
        None => true,
    };

    if needs_open {
        let p = file_path.ok_or_else(|| "PDFテキストセッションが開かれていません".to_string())?;
        if !p.exists() {
            return Err("PDFファイルが見つかりません".to_string());
        }
        let doc = PdfDocument::open(p).map_err(|e| format!("PDFテキスト解析開始失敗: {e}"))?;
        let num_pages = doc.page_count().unwrap_or(0);
        let auto_rotation = detect_auto_rotation(&doc, num_pages);
        let pages = (0..num_pages).map(|_| None).collect();
        *guard = Some(ActivePdfTextSession {
            key: cache_key.to_string(),
            doc,
            num_pages,
            pages,
            auto_rotation,
        });
    }

    guard
        .as_mut()
        .ok_or_else(|| "PDFテキストセッションの取得に失敗しました".to_string())
}

/// PDF を開いて自動回転角などのスマートメタデータを取得する（1〜2ms）
pub fn inspect_pdf_meta(cache_key: &str, file_path: &Path) -> PdfSmartMeta {
    let Ok(mut guard) = ACTIVE_TEXT.lock() else {
        return PdfSmartMeta { auto_rotation: 0 };
    };
    match ensure_session(&mut guard, cache_key, Some(file_path)) {
        Ok(session) => PdfSmartMeta {
            auto_rotation: session.auto_rotation,
        },
        Err(_) => PdfSmartMeta { auto_rotation: 0 },
    }
}

/// 指定ページ (1-based) の正規化テキストスパン一覧を取得する（軽量テキスト選択レイヤー用）
pub fn get_page_text_spans(
    cache_key: &str,
    file_path: Option<&Path>,
    page_1based: u32,
) -> Result<Vec<NormalizedTextSpan>, String> {
    if page_1based == 0 {
        return Err("ページ番号は1以上である必要があります".to_string());
    }
    let mut guard = ACTIVE_TEXT
        .lock()
        .map_err(|_| "PDFテキストロック取得失敗".to_string())?;
    let session = ensure_session(&mut guard, cache_key, file_path)?;
    let idx = (page_1based - 1) as usize;
    if idx >= session.num_pages {
        return Ok(Vec::new());
    }
    if session.pages[idx].is_none() {
        session.pages[idx] = Some(build_cached_page(&session.doc, idx));
    }
    Ok(session.pages[idx]
        .as_ref()
        .map(|p| p.spans.clone())
        .unwrap_or_default())
}

/// 全ページ横断の高速テキスト検索（大小文字・全角/半角・余分な空白を吸収して正確なハイライト矩形を返す）
pub fn search_pdf_text(
    cache_key: &str,
    file_path: Option<&Path>,
    query: &str,
    max_results: usize,
) -> Result<PdfSearchResponse, String> {
    let norm_q = normalize_query(query);
    if norm_q.is_empty() {
        return Ok(PdfSearchResponse {
            success: true,
            query: query.to_string(),
            total: 0,
            truncated: false,
            matches: Vec::new(),
        });
    }

    let limit = max_results.clamp(1, 500);
    let mut guard = ACTIVE_TEXT
        .lock()
        .map_err(|_| "PDFテキストロック取得失敗".to_string())?;
    let session = ensure_session(&mut guard, cache_key, file_path)?;

    let mut matches = Vec::new();
    let mut truncated = false;
    let q_no_space: String = norm_q.chars().filter(|c| !c.is_whitespace()).collect();
    let q_char_len = norm_q.chars().count();

    for page_idx in 0..session.num_pages {
        if session.pages[page_idx].is_none() {
            session.pages[page_idx] = Some(build_cached_page(&session.doc, page_idx));
        }
        let Some(page_data) = session.pages[page_idx].as_ref() else {
            continue;
        };
        if page_data.norm_text.is_empty() {
            continue;
        }

        // byte offset -> char index テーブルを構築
        let mut byte_to_char: Vec<(usize, usize)> = page_data
            .norm_text
            .char_indices()
            .enumerate()
            .map(|(ci, (bi, _))| (bi, ci))
            .collect();
        byte_to_char.push((page_data.norm_text.len(), page_data.char_map.len()));

        let find_char_idx = |byte_pos: usize| -> usize {
            byte_to_char
                .binary_search_by_key(&byte_pos, |&(bi, _)| bi)
                .map(|i| byte_to_char[i].1)
                .unwrap_or(0)
        };

        // 1. 通常マッチ（正規化済み文字列）
        let mut found_ranges: Vec<(usize, usize)> = Vec::new();
        let mut search_start = 0usize;
        while let Some(rel) = page_data.norm_text[search_start..].find(&norm_q) {
            let abs_byte = search_start + rel;
            let start_ci = find_char_idx(abs_byte);
            let end_ci = (start_ci + q_char_len).min(page_data.char_map.len());
            if end_ci > start_ci {
                found_ranges.push((start_ci, end_ci));
            }
            // 次の文字から継続検索（重複ヒットを許容しつつ無限ループ防止）
            let next_step = page_data.norm_text[abs_byte..]
                .chars()
                .next()
                .map(|c| c.len_utf8())
                .unwrap_or(1);
            search_start = abs_byte + next_step;
            if search_start >= page_data.norm_text.len() {
                break;
            }
        }

        // 2. スライドPDF特有の文字間スペース揺らぎ（例: "デ ー タ 構 造" に対して "データ構造" で検索）を補完
        if found_ranges.is_empty() && q_no_space.chars().count() >= 2 {
            let mut compact = String::with_capacity(page_data.norm_text.len());
            let mut compact_to_orig_ci: Vec<usize> = Vec::with_capacity(page_data.char_map.len());
            for (ci, ch) in page_data.norm_text.chars().enumerate() {
                if !ch.is_whitespace() {
                    compact.push(ch);
                    compact_to_orig_ci.push(ci);
                }
            }
            let q_ns_chars = q_no_space.chars().count();
            let mut c_byte_to_ci: Vec<(usize, usize)> = compact
                .char_indices()
                .enumerate()
                .map(|(ci, (bi, _))| (bi, ci))
                .collect();
            c_byte_to_ci.push((compact.len(), compact_to_orig_ci.len()));

            let mut s = 0usize;
            while let Some(rel) = compact[s..].find(&q_no_space) {
                let abs_b = s + rel;
                let c_start = c_byte_to_ci
                    .binary_search_by_key(&abs_b, |&(bi, _)| bi)
                    .map(|i| c_byte_to_ci[i].1)
                    .unwrap_or(0);
                let c_end = (c_start + q_ns_chars).min(compact_to_orig_ci.len());
                if c_end > c_start {
                    let orig_start = compact_to_orig_ci[c_start];
                    let orig_end = (compact_to_orig_ci[c_end - 1] + 1).min(page_data.char_map.len());
                    found_ranges.push((orig_start, orig_end));
                }
                let step = compact[abs_b..]
                    .chars()
                    .next()
                    .map(|c| c.len_utf8())
                    .unwrap_or(1);
                s = abs_b + step;
                if s >= compact.len() {
                    break;
                }
            }
        }

        for (start_ci, end_ci) in found_ranges {
            let rects = build_match_rects(&page_data.spans, &page_data.char_map[start_ci..end_ci]);
            if rects.is_empty() {
                continue;
            }
            let matched_str: String = page_data
                .norm_text
                .chars()
                .skip(start_ci)
                .take(end_ci.saturating_sub(start_ci))
                .collect();
            matches.push(PdfSearchMatch {
                page: (page_idx + 1) as u32,
                text: matched_str,
                rects,
            });
            if matches.len() >= limit {
                truncated = true;
                break;
            }
        }
        if truncated {
            break;
        }
    }

    let total = matches.len();
    Ok(PdfSearchResponse {
        success: true,
        query: query.to_string(),
        total,
        truncated,
        matches,
    })
}

/// マッチ範囲に属する各スパンから部分矩形を計算する
fn build_match_rects(
    spans: &[NormalizedTextSpan],
    slice: &[(usize, usize, usize)],
) -> Vec<NormalizedRect> {
    let mut rects: Vec<NormalizedRect> = Vec::new();
    let mut i = 0;
    while i < slice.len() {
        let span_idx = slice[i].0;
        let mut min_ci = slice[i].1;
        let mut max_ci = slice[i].1;
        let total = slice[i].2.max(1);
        i += 1;
        while i < slice.len() && slice[i].0 == span_idx {
            min_ci = min_ci.min(slice[i].1);
            max_ci = max_ci.max(slice[i].1);
            i += 1;
        }
        if let Some(sp) = spans.get(span_idx) {
            let start_frac = (min_ci as f32) / (total as f32);
            let end_frac = ((max_ci + 1) as f32 / (total as f32)).min(1.0);
            let frac_span = (end_frac - start_frac).max(0.04);
            // 縦書き・90度回転テキストは Y 軸方向、通常の横書きテキストは X 軸方向に部分切り出し
            let is_vertical_run = sp.h > sp.w * 1.5 && total > 1;
            if is_vertical_run {
                let ry = (sp.y + sp.h * start_frac).clamp(0.0, 1.0);
                let rh = (sp.h * frac_span).clamp(0.01, 1.0 - ry);
                rects.push(NormalizedRect {
                    x: sp.x,
                    y: ry,
                    w: sp.w.max(0.008),
                    h: rh,
                });
            } else {
                let rx = (sp.x + sp.w * start_frac).clamp(0.0, 1.0);
                let rw = (sp.w * frac_span).clamp(0.008, 1.0 - rx);
                rects.push(NormalizedRect {
                    x: rx,
                    y: sp.y,
                    w: rw,
                    h: sp.h.max(0.012),
                });
            }
        }
    }
    rects
}

/// 保持中の PDF テキスト・検索インデックスを即時解放する
pub fn close_text_session() {
    if let Ok(mut guard) = ACTIVE_TEXT.lock() {
        *guard = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_pdf_with_text(content_stream: &str, rotate: i32) -> Vec<u8> {
        let mut pdf = Vec::new();
        pdf.extend_from_slice(b"%PDF-1.4\n");
        let mut offsets = vec![0usize];

        offsets.push(pdf.len());
        pdf.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

        offsets.push(pdf.len());
        pdf.extend_from_slice(b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");

        offsets.push(pdf.len());
        let page_obj = format!(
            "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Rotate {} /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
            rotate
        );
        pdf.extend_from_slice(page_obj.as_bytes());

        offsets.push(pdf.len());
        pdf.extend_from_slice(
            b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        );

        offsets.push(pdf.len());
        let stream_obj = format!(
            "5 0 obj\n<< /Length {} >>\nstream\n{}\nendstream\nendobj\n",
            content_stream.len(),
            content_stream
        );
        pdf.extend_from_slice(stream_obj.as_bytes());

        let xref_pos = pdf.len();
        pdf.extend_from_slice(format!("xref\n0 {}\n", offsets.len()).as_bytes());
        pdf.extend_from_slice(b"0000000000 65535 f \n");
        for off in offsets.iter().skip(1) {
            pdf.extend_from_slice(format!("{:010} 00000 n \n", off).as_bytes());
        }
        pdf.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
                offsets.len(),
                xref_pos
            )
            .as_bytes(),
        );
        pdf
    }

    #[test]
    fn test_search_and_normalized_coords() {
        let pdf_bytes = build_pdf_with_text(
            "BT /F1 24 Tf 100 700 Td (Hello Horizon PDF Search 2026) Tj ET",
            0,
        );
        let tmp = std::env::temp_dir().join("horizon_pdf_engine_search_test.pdf");
        std::fs::write(&tmp, pdf_bytes).expect("write test pdf");

        let meta = inspect_pdf_meta("test-search-1", &tmp);
        assert_eq!(meta.auto_rotation, 0, "Upright text should not auto-rotate");

        // 大文字小文字＋全角英数を吸収してヒットすること
        let res = search_pdf_text("test-search-1", Some(&tmp), "ｈｏｒｉｚｏｎ", 50)
            .expect("search pdf");
        assert!(res.success);
        assert_eq!(res.total, 1);
        assert_eq!(res.matches[0].page, 1);
        let r = &res.matches[0].rects[0];
        assert!(r.x >= 0.0 && r.x <= 1.0 && r.y >= 0.0 && r.y <= 0.3, "rect y should be near top: {:?}", r);

        let spans = get_page_text_spans("test-search-1", Some(&tmp), 1).expect("get spans");
        assert!(!spans.is_empty());

        close_text_session();
        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn test_detects_sideways_content_rotation() {
        // /Rotate 0 だがテキスト行列が 90° CCW 回転している横向きスライド PDF を再現
        let pdf_bytes = build_pdf_with_text(
            "BT /F1 24 Tf 0 1 -1 0 200 100 Tm (Sideways Lecture Slide Title) Tj ET",
            0,
        );
        let tmp = std::env::temp_dir().join("horizon_pdf_engine_rot_detect_test.pdf");
        std::fs::write(&tmp, pdf_bytes).expect("write sideways pdf");

        let meta = inspect_pdf_meta("test-sideways-1", &tmp);
        close_text_session();
        let _ = std::fs::remove_file(&tmp);

        assert_eq!(
            meta.auto_rotation, 90,
            "90deg CCW sideways text on /Rotate 0 page should auto-correct by 90deg CW"
        );
    }

    #[test]
    fn test_rotate90_landscape_slide_produces_horizontal_highlight() {
        // PowerPoint 配布資料に多い「縦 MediaBox [0 0 600 800] + /Rotate 90 + 90°CCW テキスト行列」
        // 画面上では横向きスライド (800x600) の横書きテキストとして正立表示される
        let pdf_bytes = build_pdf_with_text(
            "BT /F1 24 Tf 0 1 -1 0 200 100 Tm (Lecture Slide Search Target) Tj ET",
            90,
        );
        let tmp = std::env::temp_dir().join("horizon_pdf_engine_rot90_hl_test.pdf");
        std::fs::write(&tmp, pdf_bytes).expect("write rot90 slide pdf");

        let meta = inspect_pdf_meta("test-rot90-hl", &tmp);
        assert_eq!(meta.auto_rotation, 0, "Already upright via /Rotate 90");

        let res = search_pdf_text("test-rot90-hl", Some(&tmp), "Search", 20).expect("search rot90");
        close_text_session();
        let _ = std::fs::remove_file(&tmp);

        assert_eq!(res.total, 1);
        let r = &res.matches[0].rects[0];
        assert!(
            r.w > r.h,
            "Highlight on /Rotate 90 landscape slide MUST be horizontal (w > h), got {:?}",
            r
        );
    }
}
