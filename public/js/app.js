/**
 * Horizon - フロントエンド制御ロジック
 * 洗練されたUI/UXと高速性を備えたデスクトップクライアント
 */

// Rust (Tauri / Axum) バックエンド向けのネイティブ desktopAPI ブリッジ初期化
if (typeof window !== 'undefined' && !window.desktopAPI) {
  const updateListeners = [];
  const powerListeners = [];
  const invokeTauri = (cmd, args = {}) => {
    if (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function') {
      return window.__TAURI_INTERNALS__.invoke(cmd, args);
    }
    return Promise.reject(new Error('Tauri IPC unavailable'));
  };

  window.__dispatchUpdateStatus = (data) => {
    if (!data) return;
    const normalized = { ...data };
    if (!normalized.type && normalized.status) {
      normalized.type = normalized.status === 'downloading' ? 'progress' : normalized.status;
    }
    if (!normalized.status && normalized.type) {
      normalized.status = normalized.type === 'progress' ? 'downloading' : normalized.type;
    }
    updateListeners.forEach((fn) => {
      try { fn(normalized); } catch (_) {}
    });
  };
  window.__dispatchPowerStateChange = (data) => {
    powerListeners.forEach((fn) => {
      try { fn(data); } catch (_) {}
    });
  };

  window.desktopAPI = {
    isTauri: true,
    isElectron: true,
    selectFolder: async () => {
      try {
        return await invokeTauri('select_folder');
      } catch (_) {
        const r = await fetch('/api/desktop/select-folder', { method: 'POST' });
        const d = await r.json();
        return d?.path || null;
      }
    },
    openPath: async (targetPath) => {
      try {
        return await invokeTauri('open_path', { targetPath });
      } catch (_) {
        const r = await fetch('/api/desktop/open-path', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: targetPath })
        });
        return r.json();
      }
    },
    openExternal: async (targetUrl) => {
      try {
        return await invokeTauri('open_external', { targetUrl });
      } catch (_) {
        const r = await fetch('/api/desktop/open-external', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: targetUrl })
        });
        return r.json();
      }
    },
    setDownloadsActive: (active) => {
      invokeTauri('set_downloads_active', { active: Boolean(active) }).catch(() => {});
    },
    relaunch: () => {
      invokeTauri('relaunch').catch(() => window.location.reload());
    },
    getAppInfo: async () => {
      try {
        return await invokeTauri('get_app_info');
      } catch (_) {
        const r = await fetch('/api/desktop/app-info');
        return r.json();
      }
    },
    getPowerState: async () => {
      try {
        return await invokeTauri('get_power_state');
      } catch (_) {
        const r = await fetch('/api/desktop/power-state');
        return r.json();
      }
    },
    shareFile: async ({ fileId = null, url = null, name = null, courseId = null } = {}) => {
      const payload = {
        fileId: fileId != null ? String(fileId) : null,
        url: url != null ? String(url) : null,
        name: name != null ? String(name) : null,
        courseId: courseId != null ? String(courseId) : null
      };
      try {
        return await invokeTauri('share_file', payload);
      } catch (_) {
        const r = await fetch('/api/desktop/share-file', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (!r.ok) {
          throw new Error(`HTTP ${r.status}`);
        }
        return r.json();
      }
    },
    trimMemory: () => {
      invokeTauri('trim_memory').catch(() => {
        fetch('/api/desktop/trim-memory', { method: 'POST' }).catch(() => {});
      });
    },
    setVisibilityState: (hidden) => {
      fetch('/api/desktop/visibility', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hidden: Boolean(hidden) })
      }).catch(() => {});
    },
    checkForUpdates: async () => {
      try {
        return await invokeTauri('check_for_updates');
      } catch (_) {
        window.__dispatchUpdateStatus({ status: 'checking' });
        const r = await fetch('/api/desktop/check-update');
        const d = await r.json();
        if (d && d.status) window.__dispatchUpdateStatus(d);
        return d;
      }
    },
    startDownloadUpdate: async () => {
      try {
        return await invokeTauri('start_download_update');
      } catch (_) {
        window.__dispatchUpdateStatus({ status: 'downloading', percent: 15 });
        const r = await fetch('/api/desktop/download-update', { method: 'POST' });
        const d = await r.json();
        if (d && d.status) window.__dispatchUpdateStatus(d);
        else if (d && d.error) window.__dispatchUpdateStatus({ status: 'error', error: d.error });
        return d;
      }
    },
    quitAndInstall: () => {
      invokeTauri('quit_and_install').catch(() => {
        fetch('/api/desktop/quit-and-install', { method: 'POST' }).catch(() => {});
      });
    },
    onUpdateStatus: (cb) => {
      if (typeof cb === 'function') updateListeners.push(cb);
    },
    onPowerStateChange: (cb) => {
      if (typeof cb === 'function') powerListeners.push(cb);
    }
  };
}

const STORAGE_KEY_BATTERY_MODE = 'horizon_battery_mode';
const STORAGE_KEY_MANUAL_COMPLETED = 'horizon_manual_completed';
const STORAGE_KEY_PDF_VIEWER_PREFS = 'horizon_pdf_viewer_prefs';
try {
  if (!localStorage.getItem(STORAGE_KEY_BATTERY_MODE) && localStorage.getItem('canvas_horizon_battery_mode')) {
    localStorage.setItem(STORAGE_KEY_BATTERY_MODE, localStorage.getItem('canvas_horizon_battery_mode'));
  }
  if (!localStorage.getItem(STORAGE_KEY_MANUAL_COMPLETED) && localStorage.getItem('canvas_horizon_manual_completed')) {
    localStorage.setItem(STORAGE_KEY_MANUAL_COMPLETED, localStorage.getItem('canvas_horizon_manual_completed'));
  }
} catch (_) {}

// アプリケーション全体の状態管理 (State)
const state = {
  profile: null,
  config: null,
  courses: [],
  selectedCourseId: 'all',
  allAssignments: [],
  groupedMaterials: [],
  materialsCache: new Map(), // コースID -> 講義資料のインメモリキャッシュ
  announcements: [],
  activeView: 'dashboard',
  assignmentFilter: 'unsubmitted', // デフォルトは未提出課題を表示
  onlyCurrentQuarterTasks: false, // 今学期の課題のみに絞り込み
  sidebarQuarterFilter: 'all', // サイドバーの学期フィルター ('all' | '1Q' | '2Q' | '3Q' | '4Q')
  currentQuarter: '',
  dashboardSearchQuery: '',
  dashboardSort: 'due-asc',
  currentModalAssignment: null,
  filesQueue: [],
  isSubmitting: false,
  materialsCourseId: null,
  batteryMode: (() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_BATTERY_MODE);
      if (saved && ['auto', 'on', 'off'].includes(saved)) return saved;
    } catch (_) {}
    return 'auto';
  })(), // 'auto' | 'on' | 'off'
  isBatterySaving: false,
  isOnBattery: false,
  manualCompletedAssignments: (() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_MANUAL_COMPLETED);
      return new Set(saved ? JSON.parse(saved) : []);
    } catch (_) {
      return new Set();
    }
  })()
};

function isAssignmentManuallyCompleted(id) {
  return state.manualCompletedAssignments.has(String(id));
}

function toggleAssignmentManualComplete(id) {
  const sId = String(id);
  if (state.manualCompletedAssignments.has(sId)) {
    state.manualCompletedAssignments.delete(sId);
  } else {
    state.manualCompletedAssignments.add(sId);
  }
  const completedArray = [...state.manualCompletedAssignments];
  try {
    localStorage.setItem(STORAGE_KEY_MANUAL_COMPLETED, JSON.stringify(completedArray));
  } catch (_) {}
  // サーバー（AppDataディスクストレージ）へも永続化保存
  api.post('/api/assignments/manual-completed', { completedIds: completedArray }).catch(() => {});
}

// ユーティリティ関数群
const utils = {
  escapeHtml(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  },

  formatDate(isoString, includeYear = false) {
    if (!isoString) return '期限なし';
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return '期限なし';
    const days = ['日', '月', '火', '水', '木', '金', '土'];
    const y = d.getFullYear();
    const currentYear = new Date().getFullYear();
    const m = d.getMonth() + 1;
    const date = d.getDate();
    const day = days[d.getDay()];
    const h = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');

    const yearPrefix = (includeYear || y !== currentYear) ? `${y}年` : '';
    return `${yearPrefix}${m}月${date}日(${day}) ${h}:${min}`;
  },

  getLockSummaryText(item) {
    if (!item) return 'ロック中';
    const nowMs = Date.now();
    const unlockMs = item.unlockAt ? new Date(item.unlockAt).getTime() : null;
    const lockMs = item.lockAt ? new Date(item.lockAt).getTime() : null;

    if (unlockMs && unlockMs > nowMs) {
      return `${utils.formatDate(item.unlockAt)} までロック`;
    }
    if (lockMs && lockMs <= nowMs) {
      return `${utils.formatDate(item.lockAt)} にロック`;
    }
    if (unlockMs) {
      return `${utils.formatDate(item.unlockAt)} までロック`;
    }
    if (lockMs) {
      return `${utils.formatDate(item.lockAt)} にロック`;
    }
    return 'ロック中';
  },

  formatLockTooltip(item) {
    if (!item) return 'ロック中';
    const nowMs = Date.now();
    const unlockMs = item.unlockAt ? new Date(item.unlockAt).getTime() : null;
    const lockMs = item.lockAt ? new Date(item.lockAt).getTime() : null;
    const hasUnlock = Boolean(unlockMs && !isNaN(unlockMs));
    const hasLock = Boolean(lockMs && !isNaN(lockMs));
    const isFutureUnlock = hasUnlock && unlockMs > nowMs;
    const isPastLock = hasLock && lockMs <= nowMs;

    const lines = [];
    if (isFutureUnlock) {
      lines.push(`🔒 【ロック中】${utils.formatDate(item.unlockAt)} に公開・ロック解除予定です`);
    } else if (isPastLock) {
      lines.push(`🔒 【ロック中】${utils.formatDate(item.lockAt)} にロックされ、提出・閲覧期間が終了しました`);
    } else {
      lines.push('🔒 【ロック中】現在この項目はアクセス制限されています');
    }

    const schedules = [];
    if (hasUnlock) {
      schedules.push(`・公開開始 (いつまでロックか): ${utils.formatDate(item.unlockAt)}`);
    }
    if (item.dueAt) {
      schedules.push(`・提出期限: ${utils.formatDate(item.dueAt)}`);
    }
    if (hasLock) {
      schedules.push(`・ロック日時 (いつロックされたか): ${utils.formatDate(item.lockAt)}`);
    }

    if (schedules.length > 0) {
      lines.push('');
      lines.push(schedules.join('\n'));
    }

    const cleanExpl = utils.stripHtml(item.lockExplanation || '').trim();
    if (cleanExpl) {
      lines.push('');
      lines.push(`案内: ${cleanExpl}`);
    }

    lines.push('');
    lines.push('※クリックすると詳細案内を確認できます');
    return lines.join('\n');
  },

  getDueUrgency(isoString, isSubmitted, assignmentId = null) {
    const isManuallyDone = assignmentId ? isAssignmentManuallyCompleted(assignmentId) : false;
    if (isSubmitted || isManuallyDone) return { text: isSubmitted ? '提出済み' : '完了', level: 'submitted' };
    if (!isoString) return { text: '期限なし', level: 'none' };
    const now = new Date();
    const due = new Date(isoString);
    const diffMs = due - now;

    if (diffMs < 0) {
      const diffHours = Math.floor(Math.abs(diffMs) / (1000 * 60 * 60));
      if (diffHours < 24) return { text: '本日締切超過', level: 'urgent' };
      return { text: `${Math.floor(diffHours / 24)}日前に締切`, level: 'overdue' };
    }

    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    if (diffHours < 24) {
      if (diffHours <= 0) return { text: 'まもなく締切', level: 'urgent' };
      return { text: `残り ${diffHours}時間`, level: 'urgent' };
    }
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays <= 3) {
      return { text: `残り ${diffDays}日`, level: 'pending' };
    }
    return { text: `残り ${diffDays}日`, level: 'normal' };
  },

  getCourseColor(courseIdOrName) {
    let hash = 0;
    const str = String(courseIdOrName || '');
    for (let i = 0; i < str.length; i++) {
      hash = str.charCodeAt(i) + ((hash << 5) - hash);
    }
    const idx = Math.abs(hash) % 6;
    return {
      index: idx,
      tagClass: `course-tag-${idx}`,
      dotClass: `course-dot-${idx}`
    };
  },

  formatBytes(bytes) {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  },

  getFileExt(filename, contentType = '', isPdf = false) {
    if (isPdf || contentType === 'application/pdf') return 'PDF';
    if (!filename) return isPdf ? 'PDF' : 'FILE';
    const parts = filename.split('.');
    if (parts.length > 1) {
      const ext = parts.pop().trim().toUpperCase();
      if (ext && ext.length <= 8) return ext;
    }
    return isPdf ? 'PDF' : 'FILE';
  },

  renderQuarterBadge(quarter, isCurrent = false) {
    if (!quarter) return '<span class="badge-q badge-other-q">通年</span>';
    const qLower = quarter.toLowerCase();
    const cls = ['1q', '2q', '3q', '4q'].includes(qLower) ? `badge-${qLower}` : 'badge-other-q';
    const highlightCls = isCurrent ? ' current-highlight' : '';
    const icon = isCurrent ? '<span class="current-q-dot"></span>' : '';
    return `<span class="badge-q ${cls}${highlightCls}">${icon}${quarter}</span>`;
  },

  extractYouTubeVideoId(url) {
    if (!url) return null;
    const regExp = /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?|shorts)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/;
    const match = String(url).match(regExp);
    return match && match[1] ? match[1] : null;
  },

  decodeHtmlEntities(str) {
    if (!str) return '';
    return String(str)
      .replace(/&amp;/gi, '&')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&nbsp;/gi, ' ');
  },

  parseHtmlTagAttributes(attrStr) {
    const attrs = {};
    if (!attrStr) return attrs;
    const attrRegex = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let m;
    while ((m = attrRegex.exec(attrStr)) !== null) {
      const key = m[1].toLowerCase();
      const val = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ''));
      attrs[key] = utils.decodeHtmlEntities(val);
    }
    return attrs;
  },

  // 課題説明文・講義ページなどのHTML本文から保存対象のPDF・ファイル・動画を抽出
  extractSavableMediaFromHtml(html, options = {}) {
    const files = [];
    const videos = [];
    const mediaObjects = [];
    if (!html || typeof html !== 'string') {
      return { files, videos, mediaObjects };
    }

    const defaultCourseId = options.defaultCourseId || '';
    const fallbackPrefix = String(options.fallbackPrefix || '').trim();
    const seenFileKeys = new Set();
    const seenYtIds = new Set();
    const seenMediaObjIds = new Set();

    const downloadableUrlExtRegex = /\.(pdf|zip|docx?|pptx?|xlsx?|csv|txt|mp4|mov|mkv|webm|m4v|m4a|mp3|wav|png|jpe?g|gif|webp)(?:[?#]|$)/i;

    const pushFile = (entry) => {
      const key = entry.id ? `id:${entry.id}` : `url:${entry.url}`;
      if (!entry.id && !entry.url) return;
      if (seenFileKeys.has(key)) return;
      seenFileKeys.add(key);
      files.push(entry);
    };

    const pushVideo = (url, title) => {
      const ytId = utils.extractYouTubeVideoId(url);
      if (!ytId || seenYtIds.has(ytId)) return;
      seenYtIds.add(ytId);
      const cleanTitle = utils.normalizeFileName(title || fallbackPrefix || 'YouTube動画', 'YouTube動画');
      videos.push({ url, title: cleanTitle, ytId });
    };

    const pushMediaObject = (entryId, title, courseId) => {
      if (!entryId || seenMediaObjIds.has(entryId)) return;
      seenMediaObjIds.add(entryId);
      mediaObjects.push({
        entryId,
        title: utils.normalizeFileName(title || fallbackPrefix || `講義メディア (${entryId})`, `講義メディア (${entryId})`),
        courseId: courseId || defaultCourseId
      });
    };

    const buildCanvasFileUrl = (rawUrl, fileId, verifier, courseId, name) => {
      if (rawUrl && /^https?:\/\//i.test(rawUrl)) {
        return rawUrl;
      }
      const params = [`id=${encodeURIComponent(fileId)}`];
      if (verifier) params.push(`verifier=${encodeURIComponent(verifier)}`);
      if (courseId) params.push(`courseId=${encodeURIComponent(courseId)}`);
      if (name) params.push(`name=${encodeURIComponent(name)}`);
      return `/api/files/download?${params.join('&')}`;
    };

    const extractUrlBasename = (urlStr) => {
      try {
        const u = new URL(urlStr, 'http://localhost');
        const seg = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
        return seg;
      } catch (_) {
        return '';
      }
    };

    // 1. <iframe> の埋め込み動画（YouTube / Canvas media_attachments_iframe / media_objects_iframe）
    const iframeRegex = /<iframe\b([^>]*)>/gi;
    let match;
    while ((match = iframeRegex.exec(html)) !== null) {
      const attrs = utils.parseHtmlTagAttributes(match[1]);
      const src = (attrs.src || '').trim();
      if (!src) continue;
      const rawTitle = (attrs.title || '').replace(/のビデオプレーヤー.*$/i, '').trim();

      const ytId = utils.extractYouTubeVideoId(src);
      if (ytId) {
        pushVideo(`https://www.youtube.com/watch?v=${ytId}`, rawTitle || fallbackPrefix || 'YouTube動画');
        continue;
      }

      const attMatch = src.match(/media_attachments_iframe\/(\d+)/);
      if (attMatch) {
        const attachmentId = attMatch[1];
        const vMatch = src.match(/[?&]verifier=([a-zA-Z0-9\-_]+)/);
        const verifier = vMatch ? vMatch[1] : '';
        const cMatch = src.match(/\/courses\/(\d+)/);
        const cid = cMatch ? cMatch[1] : defaultCourseId;
        let name = utils.normalizeFileName(rawTitle || fallbackPrefix || `講義動画 (${attachmentId})`, `講義動画 (${attachmentId})`);
        if (!/\.(mp4|webm|mov|mkv|m4v)$/i.test(name)) name += '.mp4';
        pushFile({
          id: attachmentId,
          name,
          url: buildCanvasFileUrl('', attachmentId, verifier, cid, name),
          courseId: cid
        });
        continue;
      }

      const objMatch = src.match(/media_objects_iframe\/(m-[a-zA-Z0-9\-_]+)/);
      if (objMatch) {
        const cMatch = src.match(/\/courses\/(\d+)/);
        const cid = cMatch ? cMatch[1] : defaultCourseId;
        pushMediaObject(objMatch[1], rawTitle || fallbackPrefix || `講義メディア (${objMatch[1]})`, cid);
      }
    }

    // 2. <video> / <audio> / <source> タグの直接メディア
    const mediaTagRegex = /<(video|audio|source)\b([^>]*)>/gi;
    while ((match = mediaTagRegex.exec(html)) !== null) {
      const tagName = match[1].toLowerCase();
      const attrs = utils.parseHtmlTagAttributes(match[2]);
      const src = (attrs.src || '').trim();
      if (!src || src.startsWith('data:') || src.startsWith('blob:')) continue;
      const rawTitle = (attrs.title || '').trim();
      const defaultExt = tagName === 'audio' ? '.mp3' : '.mp4';

      const fMatch = src.match(/\/files\/(\d+)/);
      if (fMatch) {
        const fileId = fMatch[1];
        const vMatch = src.match(/[?&]verifier=([a-zA-Z0-9\-_]+)/);
        const verifier = vMatch ? vMatch[1] : '';
        const cMatch = src.match(/\/courses\/(\d+)/);
        const cid = cMatch ? cMatch[1] : defaultCourseId;
        let name = utils.normalizeFileName(rawTitle || fallbackPrefix || `media_${fileId}`, `media_${fileId}`);
        if (!utils.extractCleanExtension(name)) name += defaultExt;
        pushFile({
          id: fileId,
          name,
          url: buildCanvasFileUrl(src, fileId, verifier, cid, name),
          courseId: cid
        });
      } else if (/^https?:\/\//i.test(src)) {
        const baseName = extractUrlBasename(src);
        let name = utils.normalizeFileName(rawTitle || baseName || fallbackPrefix || 'media', 'media');
        if (!utils.extractCleanExtension(name)) name += utils.extractCleanExtension(baseName) || defaultExt;
        pushFile({
          id: null,
          name,
          url: src,
          courseId: defaultCourseId
        });
      }
    }

    // 3. <a> リンク（Canvas添付ファイル / 直接PDF・動画・資料URL / YouTubeリンク）
    const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    while ((match = anchorRegex.exec(html)) !== null) {
      const attrs = utils.parseHtmlTagAttributes(match[1]);
      const href = (attrs.href || '').trim();
      const endpoint = (attrs['data-api-endpoint'] || '').trim();
      const returnType = (attrs['data-api-returntype'] || '').trim();
      const className = attrs.class || '';
      const titleAttr = (attrs.title || '').trim();
      const text = utils.stripHtml(match[2] || '').trim();
      const endpointOrHref = endpoint || href;

      if (!endpointOrHref || endpointOrHref.startsWith('#') || endpointOrHref.startsWith('javascript:') || endpointOrHref.startsWith('mailto:')) {
        continue;
      }

      // YouTubeリンク
      if (utils.extractYouTubeVideoId(href)) {
        pushVideo(href, text || titleAttr || fallbackPrefix || 'YouTube動画');
        continue;
      }

      // Canvas 内部ファイルリンク
      const fMatch = endpointOrHref.match(/\/files\/(\d+)/) || href.match(/\/files\/(\d+)/);
      const isCanvasFile = Boolean(fMatch) || returnType === 'File' || /\binstructure_file_link\b/.test(className);

      if (isCanvasFile) {
        const fileId = fMatch ? fMatch[1] : null;
        const vMatch = href.match(/[?&]verifier=([a-zA-Z0-9\-_]+)/);
        const verifier = vMatch ? vMatch[1] : '';
        const cMatch = endpointOrHref.match(/\/courses\/(\d+)/) || href.match(/\/courses\/(\d+)/);
        const cid = cMatch ? cMatch[1] : defaultCourseId;

        const textExt = utils.extractCleanExtension(text);
        const titleExt = utils.extractCleanExtension(titleAttr);
        const hrefExt = utils.extractCleanExtension(href);

        let candidateName = textExt
          ? utils.extractCleanFileNameFromText(text, text)
          : (titleExt ? utils.extractCleanFileNameFromText(titleAttr, titleAttr) : (text || titleAttr || extractUrlBasename(href) || ''));
        candidateName = utils.normalizeFileName(candidateName, fileId ? `file_${fileId}` : 'download');
        if (!utils.extractCleanExtension(candidateName) && hrefExt) {
          candidateName += hrefExt;
        }

        if (fileId || /^https?:\/\//i.test(href)) {
          pushFile({
            id: fileId,
            name: candidateName,
            url: fileId ? buildCanvasFileUrl(href, fileId, verifier, cid, candidateName) : href,
            courseId: cid
          });
        }
        continue;
      }

      // 外部の直接ダウンロード可能なファイル/動画リンク
      if (/^https?:\/\//i.test(href) && downloadableUrlExtRegex.test(href)) {
        const baseName = extractUrlBasename(href);
        const hrefExt = utils.extractCleanExtension(href);
        const textExt = utils.extractCleanExtension(text);
        const titleExt = utils.extractCleanExtension(titleAttr);
        let candidateName = textExt
          ? utils.extractCleanFileNameFromText(text, text)
          : (titleExt ? utils.extractCleanFileNameFromText(titleAttr, titleAttr) : (text || titleAttr || baseName || 'download'));
        candidateName = utils.normalizeFileName(candidateName, baseName || 'download');
        if (!utils.extractCleanExtension(candidateName) && hrefExt) {
          candidateName += hrefExt;
        }
        pushFile({
          id: null,
          name: candidateName,
          url: href,
          courseId: defaultCourseId
        });
      }
    }

    // 4. タグ外のプレーンテキストURL（YouTube URL / 直接PDF・動画URL）
    const plainText = utils.decodeHtmlEntities(
      html
        .replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, ' ')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
    );
    const plainUrlRegex = /https?:\/\/[^\s<>"'()]+/gi;
    while ((match = plainUrlRegex.exec(plainText)) !== null) {
      const rawUrl = match[0].replace(/[.,;!?]+$/, '');
      if (utils.extractYouTubeVideoId(rawUrl)) {
        pushVideo(rawUrl, fallbackPrefix || 'YouTube動画');
      } else if (downloadableUrlExtRegex.test(rawUrl)) {
        const baseName = extractUrlBasename(rawUrl) || 'download';
        pushFile({
          id: null,
          name: utils.normalizeFileName(baseName, 'download'),
          url: rawUrl,
          courseId: defaultCourseId
        });
      }
    }

    return { files, videos, mediaObjects };
  },

  formatHtmlWithLinks(html) {
    if (!html) return '';
    // プレーンテキストで書かれたURLを検出して美しいリンクに変換
    const urlRegex = /(?![^<]*>)(https?:\/\/[^\s<>"']+)/g;
    let formatted = html.replace(urlRegex, (url) => {
      const ytId = utils.extractYouTubeVideoId(url);
      if (ytId) {
        return `<a href="${url}" class="formatted-url-link yt-inline-link" data-yt-id="${ytId}">YouTube動画を再生</a>`;
      }
      return `<a href="${url}" target="_blank" rel="noopener noreferrer" class="formatted-url-link">${url}</a>`;
    });
    return formatted;
  },

  openExternalUrl(url) {
    if (!url || url === '#' || url.startsWith('javascript:')) return;
    const ytId = utils.extractYouTubeVideoId(url);
    if (ytId) {
      openYouTubeModal(ytId, 'YouTube動画', url);
      return;
    }
    if (window.desktopAPI && typeof window.desktopAPI.openExternal === 'function') {
      window.desktopAPI.openExternal(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  },

  stripHtml(html) {
    if (!html) return '';
    // ライブdiv.innerHTMLへの代入を排除し、文字列処理のみで高速・安全にプレーンテキスト抽出（不要な画像プリフェッチを防止）
    return String(html)
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  },

  normalizeFileName(rawName, fallback = 'download') {
    let cleaned = String(rawName || '').replace(/[\r\n\t]+/g, ' ').trim();
    if (!cleaned) return fallback;
    // Canvas のスクリーンリーダー用補足文字列や末尾のサイズ表記を除去
    cleaned = cleaned
      .replace(/\s*\((?:新しいウィンドウで開きます|外部サイトへのリンク[^)]*|[0-9.]+\s*[KMGT]?B)\)\s*$/i, '')
      .replace(/\s+(?:新しいウィンドウで開きます|外部サイトへのリンク.*)$/i, '')
      .trim();
    if (!cleaned) return fallback;
    // 非PDF拡張子の後ろに誤って付与された .pdf を除去 (例: "report.docx.pdf", "slide.pptx.pdf", "sheet.xlsx.pdf", "archive.zip.pdf", "drawing.dwg.pdf", "doc.docs.pdf")
    for (let i = 0; i < 3; i++) {
      const m = cleaned.match(/^(.+(\.[a-z0-9]{1,8}))\.pdf$/i);
      if (m && /[a-z]/i.test(m[2]) && !/^\.v\d+$/i.test(m[2]) && m[2].toLowerCase() !== '.pdf') {
        cleaned = m[1];
      } else {
        break;
      }
    }
    return cleaned;
  },

  extractCleanExtension(nameOrUrl) {
    if (!nameOrUrl) return '';
    const str = String(nameOrUrl).trim();
    try {
      if (str.includes('?') && str.includes('name=')) {
        const u = new URL(str, 'http://localhost');
        const nameParam = u.searchParams.get('name');
        if (nameParam) {
          const norm = utils.normalizeFileName(nameParam, '');
          const m = norm.match(/\.([a-z0-9]{1,10})$/i);
          if (m && /[a-z]/i.test(m[1])) return `.${m[1].toLowerCase()}`;
        }
      }
    } catch (_) {}

    let target = str.split('#')[0].split('?')[0];
    // URL の場合はパス部分のみから拡張子を判定（ドメイン名の .jp や .com を誤検出しない）
    if (/^https?:\/\//i.test(target)) {
      try {
        target = new URL(target).pathname;
      } catch (_) {}
    }

    const norm = utils.normalizeFileName(target, '');
    const m = norm.match(/\.([a-z0-9]{1,10})$/i);
    if (m && /[a-z]/i.test(m[1])) return `.${m[1].toLowerCase()}`;

    // リンク文字列の途中にファイル名が含まれている場合のフォールバック（例: "課題シート.docx をダウンロード"）
    const inlineMatch = norm.match(/\.(pdf|docx?|docs|docm|dotx|dotm|pptx?|pptm|ppsx|potx|xlsx?|xlsm|xlsb|xltx|vsdx?|rtf|odt|ods|odp|odg|pages|numbers|key|epub|zip|7z|rar|tar|gz|tgz|bz2|xz|zst|iso|jar|whl|csv|tsv|txt|md|markdown|rst|json|jsonl|xml|yaml|yml|toml|ini|cfg|conf|log|py|ipynb|java|kt|kts|scala|swift|dart|c|cpp|cc|cxx|h|hpp|cs|go|rs|rb|php|pl|lua|jl|hs|js|jsx|mjs|cjs|ts|tsx|vue|svelte|html?|css|scss|less|sql|sh|bash|zsh|bat|cmd|ps1|r|rmd|m|mlx|mat|tex|bib|sty|cls|v|sv|vhd|vhdl|ino|asm|dwg|dxf|stl|obj|fbx|step|stp|iges|igs|blend|psd|ai|eps|sqlite3?|db|parquet|h5|hdf5|sav|rdata|rds|png|jpe?g|gif|webp|svg|bmp|ico|tif|tiff|heic|heif|avif|mp4|mov|webm|mkv|avi|wmv|flv|m4v|mp3|wav|m4a|aac|ogg|flac|wma|mid|midi|srt|vtt)(?=[\s\)）】\]」』]|$)/i);
    return inlineMatch ? `.${inlineMatch[1].toLowerCase()}` : '';
  },

  extractCleanFileNameFromText(text, fallback = '') {
    if (!text) return fallback;
    const norm = utils.normalizeFileName(text, '');
    const m = norm.match(/([^\s\/\\<>:"|?*]+\.(?:pdf|docx?|docs|docm|dotx|dotm|pptx?|pptm|ppsx|potx|xlsx?|xlsm|xlsb|xltx|vsdx?|rtf|odt|ods|odp|odg|pages|numbers|key|epub|zip|7z|rar|tar|gz|tgz|bz2|xz|zst|iso|jar|whl|csv|tsv|txt|md|markdown|rst|json|jsonl|xml|yaml|yml|toml|ini|cfg|conf|log|py|ipynb|java|kt|kts|scala|swift|dart|c|cpp|cc|cxx|h|hpp|cs|go|rs|rb|php|pl|lua|jl|hs|js|jsx|mjs|cjs|ts|tsx|vue|svelte|html?|css|scss|less|sql|sh|bash|zsh|bat|cmd|ps1|r|rmd|m|mlx|mat|tex|bib|sty|cls|v|sv|vhd|vhdl|ino|asm|dwg|dxf|stl|obj|fbx|step|stp|iges|igs|blend|psd|ai|eps|sqlite3?|db|parquet|h5|hdf5|sav|rdata|rds|png|jpe?g|gif|webp|svg|bmp|ico|tif|tiff|heic|heif|avif|mp4|mov|webm|mkv|avi|wmv|flv|m4v|mp3|wav|m4a|aac|ogg|flac|wma|mid|midi|srt|vtt))(?=[\s\)）】\]」』]|$)/i);
    return m ? utils.normalizeFileName(m[1], norm) : norm;
  },

  classifyFile(nameOrUrl, contentType = '') {
    const ext = utils.extractCleanExtension(nameOrUrl);
    const mime = String(contentType || '').split(';')[0].trim().toLowerCase();

    // 明示的な非PDF拡張子がある場合は application/pdf の誤付与よりも拡張子を優先
    if (ext === '.pdf' || (!ext && mime === 'application/pdf')) return 'pdf';

    if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico', '.avif'].includes(ext) || (!ext && mime.startsWith('image/'))) {
      return 'image';
    }

    if (['.csv', '.tsv'].includes(ext) || (!ext && (mime === 'text/csv' || mime === 'text/tab-separated-values'))) {
      return 'csv';
    }

    if ([
      '.txt', '.md', '.markdown', '.rst', '.json', '.jsonl', '.xml', '.yaml', '.yml', '.log', '.ini', '.cfg', '.conf', '.toml',
      '.py', '.java', '.kt', '.kts', '.scala', '.swift', '.dart', '.c', '.cpp', '.cc', '.cxx', '.h', '.hpp', '.cs', '.js', '.jsx', '.mjs', '.cjs',
      '.ts', '.tsx', '.vue', '.svelte', '.html', '.htm', '.css', '.scss', '.less', '.sql', '.sh', '.bash', '.zsh', '.bat', '.cmd', '.ps1', '.r', '.rmd',
      '.rb', '.go', '.rs', '.php', '.pl', '.lua', '.jl', '.hs', '.tex', '.bib', '.sty', '.cls', '.v', '.sv', '.vhd', '.vhdl', '.ino', '.asm', '.srt', '.vtt'
    ].includes(ext) || (!ext && (mime === 'text/plain' || mime === 'text/markdown' || mime === 'application/json'))) {
      return 'text';
    }

    if (['.mp4', '.webm', '.mov', '.mkv', '.m4v'].includes(ext) || (!ext && mime.startsWith('video/'))) {
      return 'video';
    }

    if (['.mp3', '.wav', '.m4a', '.ogg', '.flac', '.aac'].includes(ext) || (!ext && mime.startsWith('audio/'))) {
      return 'audio';
    }

    if (ext || (mime && mime !== 'application/octet-stream')) {
      return 'download';
    }

    return 'unknown';
  },

  isPreviewableCategory(category) {
    return ['pdf', 'image', 'csv', 'text', 'video', 'audio'].includes(category);
  }
};

// 軽量デバウンス関数（入力スパイク・不要なDOM再計算を根絶）
function debounce(fn, delay = 150) {
  let timer = null;
  return function(...args) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn.apply(this, args);
    }, delay);
  };
}

// API 通信クライアント (重複GETリクエストの統合・インメモリキャッシュ対応)
const api = {
  _inflight: new Map(),
  _cache: new Map(),

  async get(url, options = {}) {
    const { bypassCache = false } = options;
    const ttl = options.ttl !== undefined ? options.ttl : (url === '/api/config' ? 5000 : 0);
    const now = Date.now();

    // 1. キャッシュの有効性チェック（TTL指定時）
    if (!bypassCache && ttl > 0 && this._cache.has(url)) {
      const hit = this._cache.get(url);
      if (now - hit.timestamp < ttl) {
        return hit.data;
      }
      this._cache.delete(url);
    }

    // 2. 進行中リクエストのデデュープ（同一URLへの並行フェッチを1つに統合）
    if (this._inflight.has(url)) {
      return await this._inflight.get(url);
    }

    const promise = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
        const data = await res.json();
        if (ttl > 0) {
          this._cache.set(url, { data, timestamp: Date.now() });
          // キャッシュサイズ制限（最大30件）
          if (this._cache.size > 30) {
            const firstKey = this._cache.keys().next().value;
            if (firstKey) this._cache.delete(firstKey);
          }
        }
        return data;
      } finally {
        this._inflight.delete(url);
      }
    })();

    this._inflight.set(url, promise);
    return await promise;
  },

  clearCache() {
    this._cache.clear();
  },

  async post(url, data, isFormData = false) {
    this.clearCache(); // 更新系API実行時はキャッシュをクリア
    const options = {
      method: 'POST',
      body: isFormData ? data : JSON.stringify(data)
    };
    if (!isFormData) {
      options.headers = { 'Content-Type': 'application/json' };
    }
    const res = await fetch(url, options);
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || `HTTP ${res.status}`);
    }
    return await res.json();
  }
};

// トースト通知（右下通知の抑制管理）
function showToast(message, type = 'normal') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  // 右下の通知トーストはユーザー要望により非表示
}

// ダウンロード管理システム（ヘッダーアイコンと進捗バーで統合管理）
const downloadManager = {
  jobs: [],
  pollTimer: null,
  isPanelOpen: false,

  init() {
    this.btn = document.getElementById('btn-download-manager');
    this.badge = document.getElementById('download-count-badge');
    this.progressRing = document.getElementById('dl-progress-ring');
    this.progressArc = document.getElementById('dl-progress-arc');
    this._ringCircumference = 2 * Math.PI * 17.5;
    if (this.progressArc) {
      this.progressArc.style.strokeDasharray = `${this._ringCircumference.toFixed(2)}`;
      this.progressArc.style.strokeDashoffset = `${this._ringCircumference.toFixed(2)}`;
    }
    this.panel = document.getElementById('download-panel');
    this.closeBtn = document.getElementById('btn-close-download-panel');
    this.clearBtn = document.getElementById('btn-clear-downloads');
    this.listEl = document.getElementById('download-list');
    this.summaryEl = document.getElementById('download-panel-summary');
    this.summaryText = document.getElementById('download-summary-text');
    this.summaryPercent = document.getElementById('download-summary-percent');
    this.summaryBar = document.getElementById('download-summary-bar');

    if (this.btn) {
      this.btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.togglePanel();
      });
    }

    if (this.closeBtn) {
      this.closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closePanel();
      });
    }

    if (this.clearBtn) {
      this.clearBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await this.clearCompleted();
      });
    }

    // パネルの外側クリックで閉じる
    document.addEventListener('click', (e) => {
      if (this.isPanelOpen && this.panel && !this.panel.contains(e.target) && !this.btn?.contains(e.target)) {
        this.closePanel();
      }
    });

    // Escキーで閉じる
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isPanelOpen) {
        this.closePanel();
      }
    });

    // 初回ジョブ取得
    this.fetchJobs();
  },

  togglePanel() {
    if (this.isPanelOpen) {
      this.closePanel();
    } else {
      this.openPanel();
    }
  },

  openPanel() {
    if (!this.panel) return;
    this.panel.hidden = false;
    this.isPanelOpen = true;
    this.btn?.setAttribute('aria-expanded', 'true');
    this.render();
  },

  closePanel() {
    if (!this.panel) return;
    this.panel.hidden = true;
    this.isPanelOpen = false;
    this.btn?.setAttribute('aria-expanded', 'false');
  },

  async fetchJobs() {
    try {
      const res = await api.get('/api/downloads');
      if (res.success && Array.isArray(res.downloads)) {
        this.jobs = res.downloads;
        this.render();
        this.updateState();
      }
    } catch (err) {
      console.warn('Failed to fetch downloads:', err);
    }
  },

  addJob(job) {
    if (!job) return;
    const existingIdx = this.jobs.findIndex(j => j.id === job.id);
    if (existingIdx >= 0) {
      this.jobs[existingIdx] = job;
    } else {
      this.jobs.unshift(job);
    }
    this.render();
    this.updateState();
    this.startPolling();
  },

  updateState() {
    const activeJobs = this.jobs.filter(j => j.status === 'downloading');
    const hasActive = activeJobs.length > 0;
    const completedJobs = this.jobs.filter(j => j.status === 'completed');

    // Electronにダウンロード中フラグを送信（アプリ終了時の警告確認用）
    if (window.desktopAPI && typeof window.desktopAPI.setDownloadsActive === 'function') {
      window.desktopAPI.setDownloadsActive(hasActive);
    }

    // バッジ更新（見切れ防止・数字バッジ）
    if (this.badge) {
      if (hasActive) {
        this.badge.hidden = false;
        this.badge.textContent = activeJobs.length;
      } else {
        this.badge.hidden = true;
      }
    }

    // ボタンのスタイルと円形プログレスリング更新
    const justCompleted = !hasActive && this._wasActive && completedJobs.length > 0;
    if (this.btn) {
      this.btn.classList.toggle('is-active', hasActive);
      if (hasActive) {
        if (this._completedTimer) {
          clearTimeout(this._completedTimer);
          this._completedTimer = null;
        }
        this.btn.classList.remove('is-completed');
      } else if (justCompleted) {
        this.btn.classList.add('is-completed');
        if (this._completedTimer) clearTimeout(this._completedTimer);
        this._completedTimer = setTimeout(() => {
          if (this.btn) this.btn.classList.remove('is-completed');
          if (this.progressArc && !this.btn?.classList.contains('is-active')) {
            const c = this._ringCircumference || (2 * Math.PI * 17.5);
            this.progressArc.style.strokeDashoffset = `${c.toFixed(2)}`;
          }
          this._completedTimer = null;
        }, 2200);
      }
      this._wasActive = hasActive;
    }

    if (this.progressArc) {
      const c = this._ringCircumference || (2 * Math.PI * 17.5);
      if (hasActive) {
        const totalProgress = activeJobs.reduce((acc, j) => acc + (j.progress || 0), 0);
        const avgProgress = Math.min(100, Math.max(0, Math.round(totalProgress / activeJobs.length)));
        const visualPct = Math.max(8, avgProgress);
        const offset = c * (1 - visualPct / 100);
        this.progressArc.style.strokeDashoffset = `${offset.toFixed(2)}`;
        if (this.btn) this.btn.setAttribute('aria-label', `ダウンロード管理 (${avgProgress}%)`);
      } else if (justCompleted) {
        this.progressArc.style.strokeDashoffset = '0';
        if (this.btn) this.btn.setAttribute('aria-label', 'ダウンロード完了');
      } else if (!this.btn?.classList.contains('is-completed')) {
        this.progressArc.style.strokeDashoffset = `${c.toFixed(2)}`;
        if (this.btn) this.btn.setAttribute('aria-label', 'ダウンロード管理');
      }
    }

    // ポーリング制御
    if (hasActive) {
      this.startPolling();
    } else {
      this.stopPolling();
    }
  },

  startPolling() {
    if (this.pollTimer) return;
    // 省電力モードまたはバッテリー駆動時はポーリング間隔を拡大して通信・電力をセーブ
    const interval = (state.isBatterySaving || state.isOnBattery) ? 2500 : 1200;
    this.pollTimer = setInterval(() => {
      if (document.hidden) return; // バックグラウンド時は通信を休止
      this.fetchJobs();
    }, interval);
  },

  stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  },

  async cancelJob(id) {
    try {
      await api.post(`/api/downloads/${id}/cancel`, {});
      await this.fetchJobs();
    } catch (err) {
      console.error('Cancel error:', err);
    }
  },

  async clearCompleted() {
    try {
      await api.post('/api/downloads/clear', {});
      this.jobs = this.jobs.filter(j => j.status === 'downloading');
      this.render();
      this.updateState();
    } catch (err) {
      console.error('Clear downloads error:', err);
    }
  },

  async openJobFolder(job) {
    if (!job) return;
    const targetPath = job.saveDir || job.fileName;
    if (targetPath) {
      if (window.desktopAPI && typeof window.desktopAPI.openPath === 'function') {
        window.desktopAPI.openPath(targetPath);
      } else {
        api.post('/api/open-path', { targetPath });
      }
    } else {
      api.post('/api/open-downloads', {});
    }
  },

  async openJobFile(job) {
    if (!job) return;
    const targetPath = job.fullPath || job.saveDir || job.fileName;
    if (targetPath) {
      if (window.desktopAPI && typeof window.desktopAPI.openPath === 'function') {
        window.desktopAPI.openPath(targetPath);
      } else {
        api.post('/api/open-path', { targetPath });
      }
    }
  },

  render() {
    if (!this.listEl || !this.isPanelOpen) return;

    if (this.jobs.length === 0) {
      this._lastStructSig = '';
      this.listEl.innerHTML = '<p class="download-empty">進行中のダウンロードはありません</p>';
      if (this.summaryEl) this.summaryEl.style.display = 'none';
      return;
    }

    const activeJobs = this.jobs.filter(j => j.status === 'downloading');
    if (this.summaryEl) {
      if (activeJobs.length > 0) {
        this.summaryEl.style.display = 'block';
        const total = activeJobs.reduce((sum, j) => sum + (j.progress || 0), 0);
        const avg = Math.round(total / activeJobs.length);
        if (this.summaryText) this.summaryText.textContent = `${activeJobs.length}件ダウンロード中`;
        if (this.summaryPercent) this.summaryPercent.textContent = `${avg}%`;
        if (this.summaryBar) this.summaryBar.style.width = `${avg}%`;
      } else {
        this.summaryEl.style.display = 'none';
      }
    }

    const getStatusText = (job) => {
      const progress = Math.min(100, Math.max(0, job.progress || 0));
      if (job.status === 'completed') return '✓ 保存完了';
      if (job.status === 'failed') return `✕ 失敗: ${job.error || '保存エラー'}`;
      if (job.status === 'cancelled') return 'キャンセル';
      if (job.status === 'downloading') return `${progress}% • ${job.message || ''}`;
      return job.message || '';
    };

    // 構造（ジョブID・状態・完了パス有無）が変化していない場合はDOM要素を再生成せず進捗のみ差分更新（ボタンクリック消失を防止）
    const structSig = this.jobs.map(j => `${j.id}:${j.status}:${Boolean(j.fullPath)}`).join('|');
    if (this._lastStructSig === structSig) {
      let allPatched = true;
      for (const job of this.jobs) {
        const itemEl = this.listEl.querySelector(`.download-item[data-id="${CSS.escape(job.id)}"]`);
        if (!itemEl) {
          allPatched = false;
          break;
        }
        const progress = Math.min(100, Math.max(0, job.progress || 0));
        const statusEl = itemEl.querySelector('.download-item-status');
        if (statusEl) statusEl.textContent = getStatusText(job);
        const barSpan = itemEl.querySelector('.download-progress span');
        if (barSpan) barSpan.style.width = `${progress}%`;
      }
      if (allPatched) return;
    }
    this._lastStructSig = structSig;

    try {
      this.listEl.innerHTML = this.jobs.map(job => {
        const isYt = job.type === 'youtube';
        const isCompleted = job.status === 'completed';
        const isDownloading = job.status === 'downloading';
        const progress = Math.min(100, Math.max(0, job.progress || 0));

        const iconHtml = isYt 
          ? `<div class="download-item-icon youtube"><svg width="18" height="18" fill="currentColor" viewBox="0 0 24 24"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg></div>`
          : `<div class="download-item-icon"><svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/></svg></div>`;

        const statusText = getStatusText(job);
        const safeTitle = utils.escapeHtml(job.title || 'ダウンロード');
        const safeDir = job.saveDir ? utils.escapeHtml(job.saveDir) : '';

        return `
          <div class="download-item ${job.status}" data-id="${job.id}">
            <div class="download-item-top">
              ${iconHtml}
              <div class="download-item-info">
                <div class="download-item-title">${safeTitle}</div>
                <div class="download-item-status">${utils.escapeHtml(statusText)}</div>
                ${safeDir ? `<div style="font-size: 10px; color: var(--text-muted); opacity: 0.8; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">保存先: ${safeDir}</div>` : ''}
              </div>
            </div>
            <div class="download-progress">
              <span style="width: ${progress}%;"></span>
            </div>
            <div class="download-item-actions">
              ${isDownloading ? `
                <button type="button" class="dl-item-btn btn-cancel" onclick="window.downloadManager.cancelJob('${job.id}')">キャンセル</button>
              ` : ''}
              ${isCompleted ? `
                ${job.fullPath ? `
                  <button type="button" class="dl-item-btn btn-open" onclick="window.downloadManager.openJobFile(window.downloadManager.jobs.find(j => j.id === '${job.id}'))">
                    <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/></svg>
                    ファイルを開く
                  </button>
                ` : ''}
                <button type="button" class="dl-item-btn btn-open" onclick="window.downloadManager.openJobFolder(window.downloadManager.jobs.find(j => j.id === '${job.id}'))">
                  <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/></svg>
                  フォルダを開く
                </button>
              ` : ''}
            </div>
          </div>
        `;
      }).join('');
    } catch (renderErr) {
      console.error('Download list render error:', renderErr);
    }
  }
};

window.downloadManager = downloadManager;

// ブラウザ終了時の警告ガード（Webブラウザ専用。Electron環境ではメインプロセスで安全に処理）
if (!window.desktopAPI) {
  window.addEventListener('beforeunload', (e) => {
    const hasActive = downloadManager.jobs.some(j => j.status === 'downloading');
    if (hasActive) {
      e.preventDefault();
      e.returnValue = 'ダウンロード中のタスクがあります。';
    }
  });
}

// 通常ファイル一括保存（ダイアログなしでOS既定のダウンロードフォルダへ直接即座に保存）
async function downloadFilesToFolder(fileList, title, folderName) {
  if (!fileList || !Array.isArray(fileList) || fileList.length === 0) {
    showToast('ダウンロード可能なファイルがありません');
    return;
  }

  // 場所を聞かずに即座にダウンロード開始（~/Downloads/[科目名] に自動保存）
  const targetDir = null;

  // UIに即座に「開始中」フィードバックを表示
  const tempJobId = `batch-init-${Date.now()}`;
  const tempJob = {
    id: tempJobId,
    type: 'batch-files',
    title: title || '講義資料の一括保存',
    status: 'downloading',
    progress: 2,
    totalCount: fileList.length,
    completedCount: 0,
    saveDir: 'ダウンロード',
    message: `準備中 (${fileList.length}件)`
  };
  downloadManager.addJob(tempJob);

  try {
    const res = await api.post('/api/files/download-batch', {
      files: fileList,
      title: title || '講義資料',
      folderName: folderName || title,
      targetDir
    });

    // テンポラリジョブを削除
    downloadManager.jobs = downloadManager.jobs.filter(j => j.id !== tempJobId);

    if (res.success && res.job) {
      downloadManager.addJob(res.job);
    } else {
      downloadManager.render();
      downloadManager.updateState();
    }
  } catch (err) {
    console.error('Batch download start error:', err);
    const j = downloadManager.jobs.find(j => j.id === tempJobId);
    if (j) {
      j.status = 'failed';
      j.error = err.message || '通信エラー';
      j.message = '保存に失敗しました';
      downloadManager.render();
      downloadManager.updateState();
    }
  }
}

// レガシー互換エイリアス（ZIPダウンロード呼び出しもフォルダ通常保存へ橋渡し）
async function downloadFilesAsZip(fileList, zipName) {
  const cleanTitle = (zipName || '講義資料').replace(/\.zip$/i, '');
  await downloadFilesToFolder(fileList, cleanTitle, cleanTitle);
}

// 単体ファイルの直接保存
async function downloadSingleFile({ id, url, name, courseId }) {
  const fileName = utils.normalizeFileName(name, 'download');

  const tempJobId = `single-init-${Date.now()}`;
  const tempJob = {
    id: tempJobId,
    type: 'single-file',
    title: fileName,
    status: 'downloading',
    progress: 10,
    saveDir: 'ダウンロード',
    message: '保存中...'
  };
  downloadManager.addJob(tempJob);

  try {
    const res = await api.post('/api/files/download-single', {
      id,
      url,
      name: fileName,
      courseId: courseId || state.materialsCourseId
    });

    downloadManager.jobs = downloadManager.jobs.filter(j => j.id !== tempJobId);

    if (res.success && res.job) {
      downloadManager.addJob(res.job);
    } else {
      downloadManager.render();
      downloadManager.updateState();
    }
  } catch (err) {
    console.error('Single download start error:', err);
    const j = downloadManager.jobs.find(j => j.id === tempJobId);
    if (j) {
      j.status = 'failed';
      j.error = err.message || '通信エラー';
      j.message = '保存に失敗しました';
      downloadManager.render();
      downloadManager.updateState();
    }
  }
}

// 課題提出完了時の演出アニメーション (自然で優雅な花びらの舞い上がり＆セレブレーション)
function triggerConfetti() {
  if (window._petalAnimId) {
    cancelAnimationFrame(window._petalAnimId);
    window._petalAnimId = null;
  }
  const canvas = document.getElementById('confetti-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  // 高DPIディスプレイ対応
  const dpr = window.devicePixelRatio || 1;
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  ctx.scale(dpr, dpr);

  // 省電力モード時は粒子数を最適化しつつ美しさを保持
  const isSaving = document.body.classList.contains('battery-saver');
  const petalCount = isSaving ? 65 : 120;
  const sparklesCount = isSaving ? 14 : 28;

  // 上品で自然な桜色・パールホワイト・淡いゴールドのカラーパレット
  const petalPalettes = [
    { fill: 'rgba(255, 183, 197, 0.94)', stroke: 'rgba(255, 160, 180, 0.55)', backFill: 'rgba(244, 114, 182, 0.90)' }, // 桜色
    { fill: 'rgba(251, 207, 232, 0.92)', stroke: 'rgba(244, 114, 182, 0.45)', backFill: 'rgba(236, 72, 153, 0.88)' }, // 淡桜
    { fill: 'rgba(253, 164, 175, 0.94)', stroke: 'rgba(244, 63, 94, 0.4)',   backFill: 'rgba(251, 113, 133, 0.90)' }, // ピーチピンク
    { fill: 'rgba(255, 241, 242, 0.96)', stroke: 'rgba(255, 205, 210, 0.65)', backFill: 'rgba(255, 228, 230, 0.92)' }, // パールホワイト
    { fill: 'rgba(254, 240, 138, 0.90)', stroke: 'rgba(251, 191, 36, 0.55)', backFill: 'rgba(252, 211, 77, 0.88)' }, // シャンパンゴールド
    { fill: 'rgba(255, 255, 255, 0.97)', stroke: 'rgba(255, 210, 225, 0.5)', backFill: 'rgba(253, 242, 248, 0.94)' }  // ピュアホワイト
  ];

  const particles = [];

  // 花びら粒子の生成（画面下部〜中央下から上方へ自然にふわっと舞い上がる）
  for (let i = 0; i < petalCount; i++) {
    const originX = width * 0.5 + (Math.random() - 0.5) * (width * 0.55);
    const originY = height * 0.78 + (Math.random() - 0.5) * (height * 0.22);

    // 上方向への自然な初速（噴出ではなく、ふわっと風に乗って舞い上がる上昇気流）
    const upwardSpeed = -(Math.random() * 8.5 + 5.5);
    const horizontalSpread = (Math.random() - 0.5) * 7.5 + (originX < width * 0.5 ? -1.8 : 1.8);

    particles.push({
      type: Math.random() > 0.4 ? 'sakura' : 'oval',
      x: originX,
      y: originY,
      vx: horizontalSpread,
      vy: upwardSpeed,
      size: Math.random() * 8 + 8.5, // 自然な花びらのサイズ
      lengthFactor: Math.random() * 0.35 + 1.15, // 縦横比
      colors: petalPalettes[Math.floor(Math.random() * petalPalettes.length)],
      gravity: 0.10 + Math.random() * 0.05, // 非常に穏やかな重力（ふわりと舞う）
      airResistance: 0.98, // 滑らかな空気抵抗
      opacity: 0, // 最初はフェードイン
      targetOpacity: Math.random() * 0.25 + 0.75,
      fadeInRate: 0.08,
      fadeOutRate: 0.006 + Math.random() * 0.005,
      // 3Dひらひら回転
      rotation: Math.random() * 360,
      rotSpeed: (Math.random() - 0.5) * 2.2,
      flipAngle: Math.random() * Math.PI * 2,
      flipSpeed: (Math.random() * 0.038 + 0.018) * (Math.random() < 0.5 ? -1 : 1),
      // 風のゆらぎ（左右の優しい揺れ）
      wobble: Math.random() * Math.PI * 2,
      wobbleSpeed: Math.random() * 0.045 + 0.02,
      wobbleAmp: Math.random() * 1.6 + 0.7
    });
  }

  // 豪華さと祝祭感を上品に引き立てる微細なシャンパンゴールド＆ホワイトの光の粒子
  for (let i = 0; i < sparklesCount; i++) {
    particles.push({
      type: 'sparkle',
      x: width * 0.5 + (Math.random() - 0.5) * (width * 0.6),
      y: height * 0.72 + (Math.random() - 0.5) * (height * 0.28),
      vx: (Math.random() - 0.5) * 6,
      vy: -(Math.random() * 7.5 + 4),
      size: Math.random() * 2.8 + 1.8,
      color: Math.random() > 0.35 ? '#fbbf24' : '#ffffff',
      gravity: 0.07,
      airResistance: 0.965,
      opacity: 1,
      fadeOutRate: 0.014 + Math.random() * 0.009,
      sparklePhase: Math.random() * Math.PI * 2,
      sparkleSpeed: 0.16
    });
  }

  // 既存のアニメーションフレームがあればキャンセル
  if (window._petalAnimId) {
    cancelAnimationFrame(window._petalAnimId);
  }

  // 桜の花びらの描画（先端に繊細な切れ込み）
  function drawSakuraPetal(c, size, lenFactor) {
    const l = size * lenFactor;
    const w = size;
    c.beginPath();
    c.moveTo(0, l * 0.5);
    c.bezierCurveTo(-w * 0.68, l * 0.15, -w * 0.62, -l * 0.35, -w * 0.22, -l * 0.5);
    c.lineTo(0, -l * 0.36); // 先端のサクラノッチ
    c.lineTo(w * 0.22, -l * 0.5);
    c.bezierCurveTo(w * 0.62, -l * 0.35, w * 0.68, l * 0.15, 0, l * 0.5);
    c.closePath();
    c.fill();
    c.stroke();
  }

  // 柔らかなしずく型花弁の描画
  function drawOvalPetal(c, size, lenFactor) {
    const l = size * lenFactor;
    const w = size * 0.82;
    c.beginPath();
    c.moveTo(0, l * 0.5);
    c.bezierCurveTo(-w * 0.55, l * 0.2, -w * 0.55, -l * 0.45, 0, -l * 0.5);
    c.bezierCurveTo(w * 0.55, -l * 0.45, w * 0.55, l * 0.2, 0, l * 0.5);
    c.closePath();
    c.fill();
    c.stroke();
  }

  // きらめき光粒子の描画（微細なクロスライト）
  function drawSparkle(c, size) {
    c.beginPath();
    c.arc(0, 0, size, 0, Math.PI * 2);
    c.fill();
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(-size * 2.2, 0);
    c.lineTo(size * 2.2, 0);
    c.moveTo(0, -size * 2.2);
    c.lineTo(0, size * 2.2);
    c.stroke();
  }

  let running = true;
  function animate() {
    if (!running) return;
    ctx.clearRect(0, 0, width, height);
    let activeParticles = 0;

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];

      // 物理挙動の更新
      p.x += p.vx;
      p.y += p.vy;
      p.vx *= p.airResistance;
      p.vy += p.gravity;

      if (p.type === 'sparkle') {
        p.opacity -= p.fadeOutRate;
        p.sparklePhase += p.sparkleSpeed;
        if (p.opacity > 0) {
          activeParticles++;
          ctx.save();
          ctx.translate(p.x, p.y);
          const shimmer = (Math.sin(p.sparklePhase) + 1) * 0.35 + 0.35;
          ctx.globalAlpha = Math.max(0, p.opacity * shimmer);
          ctx.fillStyle = p.color;
          ctx.strokeStyle = p.color;
          drawSparkle(ctx, p.size);
          ctx.restore();
        }
      } else {
        // 花びら
        if (p.opacity < p.targetOpacity) {
          p.opacity = Math.min(p.targetOpacity, p.opacity + p.fadeInRate);
        } else {
          p.opacity -= p.fadeOutRate;
        }

        // 風による横揺れ（ゆらぎ）
        p.wobble += p.wobbleSpeed;
        p.x += Math.sin(p.wobble) * p.wobbleAmp;

        // 3Dひらひら回転
        p.rotation += p.rotSpeed;
        p.flipAngle += p.flipSpeed;

        if (p.opacity > 0 && p.y < height + 60) {
          activeParticles++;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate((p.rotation * Math.PI) / 180);

          // 3Dフリップ感（表裏の反転による自然な舞い）
          const cosFlip = Math.cos(p.flipAngle);
          ctx.scale(cosFlip, 1);

          ctx.globalAlpha = Math.max(0, p.opacity);
          // 表面と裏面でほのかにトーンを変えてリアルな陰影
          const isFront = cosFlip >= 0;
          ctx.fillStyle = isFront ? p.colors.fill : p.colors.backFill;
          ctx.strokeStyle = p.colors.stroke;
          ctx.lineWidth = 0.6;

          if (p.type === 'sakura') {
            drawSakuraPetal(ctx, p.size, p.lengthFactor);
          } else {
            drawOvalPetal(ctx, p.size, p.lengthFactor);
          }

          ctx.restore();
        }
      }
    }

    if (activeParticles > 0) {
      window._petalAnimId = requestAnimationFrame(animate);
    } else {
      running = false;
      ctx.clearRect(0, 0, width, height);
      // 高DPIキャンバスのバックバッファを解放してVRAM/メモリをOSへ即時返却
      canvas.width = 0;
      canvas.height = 0;
      window._petalAnimId = null;
    }
  }

  window._petalAnimId = requestAnimationFrame(animate);
}

// 画面遷移・ナビゲーション制御
function setupNavigation() {
  const navItems = document.querySelectorAll('.sidebar-nav .nav-item');
  navItems.forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      const target = item.dataset.target;
      switchView(target);
    });
  });

  // ヘッダーの設定ボタン
  const headerSettingsBtn = document.getElementById('btn-header-settings');
  if (headerSettingsBtn) {
    headerSettingsBtn.addEventListener('click', () => {
      const baseUrl = document.getElementById('cfg-base-url')?.value?.trim() || state.config?.baseUrl;
      const apiToken = document.getElementById('cfg-api-token')?.value?.trim() || state.config?.apiToken || state.config?.hasToken;
      const welcomeBanner = document.getElementById('setting-welcome-banner');
      if (welcomeBanner) {
        welcomeBanner.style.display = (baseUrl && apiToken) ? 'none' : 'flex';
      }
      switchView('settings');
    });
  }

  // 設定画面の戻るボタン
  const settingsBackBtn = document.getElementById('btn-settings-back');
  if (settingsBackBtn) {
    settingsBackBtn.addEventListener('click', () => {
      switchView('dashboard');
    });
  }
}

function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll('.sidebar-nav .nav-item').forEach(el => {
    el.classList.toggle('active', el.dataset.target === viewName);
  });
  document.querySelectorAll('.view-page').forEach(page => {
    page.classList.toggle('active', page.id === `view-${viewName}`);
  });

  // ヘッダー設定ボタンの active 状態
  const headerSettingsBtn = document.getElementById('btn-header-settings');
  if (headerSettingsBtn) {
    headerSettingsBtn.classList.toggle('active', viewName === 'settings');
  }

  if (viewName === 'settings') {
    if (typeof window.evaluateAppBatterySaving === 'function') {
      window.evaluateAppBatterySaving();
    }
    const urlInput = document.getElementById('cfg-base-url');
    const tokenInput = document.getElementById('cfg-api-token');
    if (urlInput && tokenInput && (!urlInput.value || !tokenInput.value)) {
      api.get('/api/config').then(res => {
        const cfg = res?.config || res;
        if (cfg) {
          state.config = cfg;
          if (!urlInput.value && cfg.baseUrl) urlInput.value = cfg.baseUrl;
          if (!tokenInput.value && (cfg.maskedToken || cfg.apiToken)) tokenInput.value = cfg.maskedToken || cfg.apiToken;
          const welcomeBanner = document.getElementById('setting-welcome-banner');
          if (welcomeBanner) {
            const configured = Boolean(cfg.isConfigured || (cfg.baseUrl && (cfg.apiToken || cfg.hasToken)));
            welcomeBanner.style.display = configured ? 'none' : 'flex';
          }
        }
      }).catch(() => {});
    }
  }

  // materials 以外のビュー（dashboard 等）ではサイドバー科目の選択状態を解除
  document.querySelectorAll('.sidebar-course-item').forEach(el => {
    const isItemActive = (viewName === 'materials') && el.dataset.courseId && (String(el.dataset.courseId) === String(state.materialsCourseId));
    el.classList.toggle('active', Boolean(isItemActive));
  });

  if (viewName === 'materials') {
    if (!state.materialsCourseId && state.courses.length > 0) {
      state.materialsCourseId = state.courses[0].id;
      const matSelect = document.getElementById('material-course-select');
      if (matSelect) matSelect.value = state.materialsCourseId;
    }
    updateMaterialsCourseHeader(state.materialsCourseId);
    if (state.materialsCourseId && (!state.groupedMaterials || state.groupedMaterials.length === 0)) {
      loadCourseMaterialsGrouped(state.materialsCourseId);
    }
  } else if (viewName === 'announcements' && (!state.announcements || state.announcements.length === 0)) {
    loadAnnouncements();
  }
}

// テーマ切り替え制御（ヘッダーアイコン、設定セグメント）
function setupTheme() {
  const headerToggleBtn = document.getElementById('btn-theme-toggle');
  const moonIcon = document.getElementById('theme-moon-icon');
  const sunIcon = document.getElementById('theme-sun-icon');

  const sidebarToggleBtn = document.getElementById('btn-sidebar-theme-toggle');
  const sidebarMoonIcon = document.getElementById('sidebar-moon-icon');
  const sidebarSunIcon = document.getElementById('sidebar-sun-icon');

  const settingsDarkBtn = document.getElementById('theme-btn-dark');
  const settingsLightBtn = document.getElementById('theme-btn-light');

  function applyTheme(theme, notify = false, persistServer = true) {
    const isDark = theme === 'dark';
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('horizon_theme', theme);

    if (persistServer) {
      api.post('/api/config', { theme }).catch(() => {});
    }

    // ヘッダーUI（アイコン切り替え ＆ ツールチップ更新）
    if (moonIcon && sunIcon) {
      moonIcon.style.display = isDark ? 'block' : 'none';
      sunIcon.style.display = isDark ? 'none' : 'block';
    }

    // サイドバーUI
    if (sidebarMoonIcon && sidebarSunIcon) {
      sidebarMoonIcon.style.display = isDark ? 'block' : 'none';
      sidebarSunIcon.style.display = isDark ? 'none' : 'block';
    }

    // 設定画面のセグメント切り替えボタン
    if (settingsDarkBtn && settingsLightBtn) {
      settingsDarkBtn.classList.toggle('active', isDark);
      settingsLightBtn.classList.toggle('active', !isDark);
    }

    if (notify) {
      showToast(isDark ? 'ダークモードに切り替えました' : 'ライトモードに切り替えました');
    }
  }

  window.applyAppTheme = applyTheme;

  const savedTheme = localStorage.getItem('horizon_theme') || localStorage.getItem('canvas_horizon_theme') || 'dark';
  applyTheme(savedTheme, false, false);

  if (headerToggleBtn) {
    headerToggleBtn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme');
      applyTheme(current === 'dark' ? 'light' : 'dark', true);
    });
  }

  if (sidebarToggleBtn) {
    sidebarToggleBtn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme');
      applyTheme(current === 'dark' ? 'light' : 'dark', true);
    });
  }

  if (settingsDarkBtn) {
    settingsDarkBtn.addEventListener('click', () => {
      applyTheme('dark', true);
    });
  }

  if (settingsLightBtn) {
    settingsLightBtn.addEventListener('click', () => {
      applyTheme('light', true);
    });
  }
}

// バッテリー・省電力マネージャー
let batteryManagerInitialized = false;
async function setupBatteryManager() {
  if (batteryManagerInitialized) return;
  batteryManagerInitialized = true;

  const powerBtn = document.getElementById('btn-power-mode');
  const powerIndicator = document.getElementById('power-status-indicator');
  const powerText = document.getElementById('power-status-text');
  const acIcon = document.getElementById('power-status-icon-ac');
  const batIcon = document.getElementById('power-status-icon-battery');

  function updateBatteryUi() {
    const isSaving = state.isBatterySaving;
    document.body.classList.toggle('battery-saver', isSaving);

    // ヘッダーの丸型電源アイコンボタン: 省電力モードの場合のみ表示
    if (powerBtn) {
      powerBtn.style.display = isSaving ? 'inline-flex' : 'none';
    }

    // 設定画面の電源状態インジケーター (シンプルなアイコン判定)
    if (powerIndicator && powerText) {
      powerIndicator.classList.toggle('on-battery', state.isOnBattery);
      powerIndicator.classList.toggle('ac-power', !state.isOnBattery);

      if (state.isOnBattery) {
        if (acIcon) acIcon.style.display = 'none';
        if (batIcon) batIcon.style.display = 'block';
        powerText.textContent = isSaving ? 'バッテリー駆動 (省電力中)' : 'バッテリー駆動';
      } else {
        if (acIcon) acIcon.style.display = 'block';
        if (batIcon) batIcon.style.display = 'none';
        powerText.textContent = '電源に接続中';
      }
    }

    // 設定画面のセグメントボタン
    document.querySelectorAll('.battery-segment-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.batteryMode === state.batteryMode);
    });
  }

  function evaluateBatterySaving() {
    if (state.batteryMode === 'on') {
      state.isBatterySaving = true;
    } else if (state.batteryMode === 'off') {
      state.isBatterySaving = false;
    } else {
      // 'auto' (デフォルト・推奨): バッテリー駆動時に省電力化
      state.isBatterySaving = Boolean(state.isOnBattery);
    }
    updateBatteryUi();
  }

  // 1. Electron Native powerMonitor の確認 (プラグの有無)
  if (window.desktopAPI && typeof window.desktopAPI.getPowerState === 'function') {
    try {
      const pState = await window.desktopAPI.getPowerState();
      state.isOnBattery = Boolean(pState?.onBattery);
    } catch (e) {}

    if (typeof window.desktopAPI.onPowerStateChange === 'function') {
      window.desktopAPI.onPowerStateChange((data) => {
        state.isOnBattery = Boolean(data?.onBattery);
        evaluateBatterySaving();
      });
    }
  } else if (navigator.getBattery) {
    // 2. ブラウザ標準 Battery Status API フォールバック
    try {
      const b = await navigator.getBattery();
      state.isOnBattery = !b.charging;
      b.addEventListener('chargingchange', () => {
        state.isOnBattery = !b.charging;
        evaluateBatterySaving();
      });
    } catch (e) {}
  }

  // ヘッダー丸型ボタンのクリックで設定画面（バッテリー設定項目）へ遷移
  if (powerBtn) {
    powerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      switchView('settings');
      const targetSec = document.getElementById('setting-item-battery');
      if (targetSec) {
        targetSec.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }

  // 設定画面のセグメントボタンイベント登録
  document.querySelectorAll('.battery-segment-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const mode = btn.dataset.batteryMode;
      if (!['auto', 'on', 'off'].includes(mode)) return;
      state.batteryMode = mode;
      try {
        localStorage.setItem(STORAGE_KEY_BATTERY_MODE, mode);
      } catch (_) {}
      evaluateBatterySaving();
      try {
        await api.post('/api/config', { batteryMode: mode });
      } catch (e) {
        console.warn('Failed to persist battery mode:', e);
      }
    });
  });

  // 設定ファイル(API)からの同期
  api.get('/api/config').then(res => {
    if (res?.success && res.config?.batteryMode && ['auto', 'on', 'off'].includes(res.config.batteryMode)) {
      state.batteryMode = res.config.batteryMode;
      try {
        localStorage.setItem(STORAGE_KEY_BATTERY_MODE, res.config.batteryMode);
      } catch (_) {}
      evaluateBatterySaving();
    }
  }).catch(() => {});

  // バックグラウンド・最小化・完全遮蔽時のリソース最適化（非表示時は進行中のアニメーション・ポーリング・動画再生を休止し WebView2 を遅延自動サスペンド）
  document.addEventListener('visibilitychange', () => {
    document.body.classList.toggle('app-hidden', document.hidden);
    if (window.desktopAPI && typeof window.desktopAPI.setVisibilityState === 'function') {
      window.desktopAPI.setVisibilityState(document.hidden);
    }
    if (document.hidden) {
      // 画面非表示時はすべての動画・音声の再生を一時停止してCPU・GPU・バッテリーを保護
      const activeVideos = document.querySelectorAll('video, audio');
      activeVideos.forEach(v => {
        try {
          if (!v.paused) {
            v.dataset.pausedByVisibility = 'true';
            v.pause();
          }
        } catch (_) {}
      });

      if (window._petalAnimId) {
        cancelAnimationFrame(window._petalAnimId);
        window._petalAnimId = null;
        const c = document.getElementById('confetti-canvas');
        if (c) {
          c.width = 0;
          c.height = 0;
        }
      }
      // バックグラウンド時はダウンロードポーリングを停止してCPU/通信を完全休止
      if (typeof downloadManager !== 'undefined' && downloadManager.pollTimer) {
        downloadManager.stopPolling();
      }
      // PDF表示中なら画面外ページのCanvas/画像/VRAMを即時解放してバックグラウンドメモリを最小化
      if (typeof pdfViewer !== 'undefined' && pdfViewer.isDocumentOpen()) {
        pdfViewer.evictDistantPages(pdfViewer.currentPage, 4, { protectVisible: false });
      }
    } else {
      // 画面復帰時、フラグを解除
      const suspendedVideos = document.querySelectorAll('video[data-paused-by-visibility="true"], audio[data-paused-by-visibility="true"]');
      suspendedVideos.forEach(v => {
        delete v.dataset.pausedByVisibility;
      });

      // PDF表示中なら画面内の未描画ページを即座に再描画して白抜けを防止
      if (typeof pdfViewer !== 'undefined' && pdfViewer.isDocumentOpen()) {
        pdfViewer.ensureVisiblePagesRendered();
      }

      // 進行中のダウンロードがあれば速やかにポーリングを再開
      if (typeof downloadManager !== 'undefined' && downloadManager.jobs && downloadManager.jobs.some(j => j.status === 'downloading')) {
        downloadManager.startPolling();
      }
    }
  });

  // ウィンドウ非フォーカス時は装飾用無限アニメーションを停止してGPUウェイクアップを抑制
  window.addEventListener('blur', () => {
    document.body.classList.add('app-unfocused');
  });
  window.addEventListener('focus', () => {
    document.body.classList.remove('app-unfocused');
    if (typeof pdfViewer !== 'undefined' && pdfViewer.isDocumentOpen()) {
      pdfViewer.ensureVisiblePagesRendered();
    }
  });

  window.evaluateAppBatterySaving = evaluateBatterySaving;
  evaluateBatterySaving();
}

// 学期・クォーターの表示インジケーター更新
function updateQuarterIndicators() {
  const currentQ = state.currentQuarter || '';
  const cfgSelect = document.getElementById('cfg-quarter');
  if (cfgSelect && cfgSelect.value !== currentQ) {
    cfgSelect.value = currentQ;
  }
}

let isSyncing = false;
let lastSyncTimestamp = 0;

// アプリ全体の統合データ同期オーケストレーター
async function syncAllData(forceRefresh = false) {
  if (isSyncing) return;
  isSyncing = true;

  try {
    await Promise.allSettled([
      loadCourses(forceRefresh),
      loadAllAssignments(forceRefresh),
      (state.activeView === 'materials' && state.materialsCourseId) ? loadCourseMaterialsGrouped(state.materialsCourseId, forceRefresh) : Promise.resolve(),
      (state.activeView === 'announcements') ? loadAnnouncements() : Promise.resolve()
    ]);
    lastSyncTimestamp = Date.now();
  } finally {
    isSyncing = false;
  }
}

// 右上の更新ボタンによる同期実行（同期中くるくる回転、完了後は速やかに自然復帰）
async function triggerRefresh(force = true) {
  const refreshBtn = document.getElementById('btn-refresh');
  if (refreshBtn && refreshBtn.classList.contains('spinning')) return;

  if (refreshBtn) {
    refreshBtn.classList.remove('success');
    refreshBtn.classList.add('spinning');
  }

  try {
    await syncAllData(force);

    if (refreshBtn) {
      refreshBtn.classList.remove('spinning');
      refreshBtn.classList.add('success');

      setTimeout(() => {
        refreshBtn.classList.remove('success');
      }, 600);
    }
  } catch (err) {
    if (refreshBtn) {
      refreshBtn.classList.remove('spinning');
      refreshBtn.classList.remove('success');
    }
    console.error('Refresh sync error:', err);
  }
}

// アプリケーション初期化・初期データ読み込み
async function initApp() {
  setupNavigation();
  setupTheme();
  setupBatteryManager();
  setupModalEvents();
  setupCommandPalette();
  setupSettingsEvents();
  setupDashboardFilterEvents();
  setupMaterialsViewEvents();
  downloadManager.init();

  // 0. 手動完了済みリストのディスク同期（再起動後も確実に復元）
  api.get('/api/assignments/manual-completed').then(res => {
    if (res.success && Array.isArray(res.completedIds)) {
      let changed = false;
      res.completedIds.forEach(id => {
        if (!state.manualCompletedAssignments.has(String(id))) {
          state.manualCompletedAssignments.add(String(id));
          changed = true;
        }
      });
      if (changed) {
        try {
          localStorage.setItem(STORAGE_KEY_MANUAL_COMPLETED, JSON.stringify([...state.manualCompletedAssignments]));
        } catch (_) {}
        renderAssignmentsList();
      }
    }
  }).catch(() => {});

  // 1. プロファイル・設定の取得 & 起動画面の決定
  api.get('/api/me').then(meRes => {
    const isConfigured = Boolean(
      meRes.config?.isConfigured ||
      (meRes.config?.baseUrl && (meRes.config?.hasToken || meRes.config?.apiToken))
    );

    if (meRes.success && meRes.profile) {
      state.profile = meRes.profile;
      state.config = meRes.config;
      if (meRes.config && meRes.config.currentQuarter !== undefined) {
        state.currentQuarter = meRes.config.currentQuarter;
      }
      if (meRes?.config?.batteryMode && ['auto', 'on', 'off'].includes(meRes.config.batteryMode)) {
        state.batteryMode = meRes.config.batteryMode;
        try { localStorage.setItem(STORAGE_KEY_BATTERY_MODE, meRes.config.batteryMode); } catch (_) {}
        if (window.evaluateAppBatterySaving) window.evaluateAppBatterySaving();
      }
      if (meRes.config && meRes.config.theme) {
        applyTheme(meRes.config.theme, false, false);
      }
      renderProfile(meRes.profile);
      updateQuarterIndicators();

      // 設定が入力されている場合は起動時に必ずホーム（課題画面）を表示
      if (isConfigured) {
        switchView('dashboard');
        const welcomeBanner = document.getElementById('setting-welcome-banner');
        if (welcomeBanner) welcomeBanner.style.display = 'none';
      } else {
        // 設定未完了の場合のみ設定画面に誘導
        switchView('settings');
        const welcomeBanner = document.getElementById('setting-welcome-banner');
        if (welcomeBanner) welcomeBanner.style.display = 'flex';
      }
    } else {
      // プロファイル取得に失敗・オフライン・トークン期限切れ等の場合
      if (meRes?.config?.batteryMode && ['auto', 'on', 'off'].includes(meRes.config.batteryMode)) {
        state.batteryMode = meRes.config.batteryMode;
        try { localStorage.setItem(STORAGE_KEY_BATTERY_MODE, meRes.config.batteryMode); } catch (_) {}
        if (window.evaluateAppBatterySaving) window.evaluateAppBatterySaving();
      }
      if (meRes?.error && isTokenAuthError(meRes.error)) {
        handleTokenExpiredUI(meRes.error);
      }
      if (isConfigured) {
        switchView('dashboard');
        const welcomeBanner = document.getElementById('setting-welcome-banner');
        if (welcomeBanner) welcomeBanner.style.display = 'none';
      } else {
        switchView('settings');
        const welcomeBanner = document.getElementById('setting-welcome-banner');
        if (welcomeBanner) welcomeBanner.style.display = 'flex';
      }
    }
  }).catch(async (err) => {
    console.warn('Profile load deferred/cached:', err.message);
    try {
      const cfgRes = await api.get('/api/config');
      const cfg = cfgRes?.config || cfgRes;
      if (cfg?.batteryMode && ['auto', 'on', 'off'].includes(cfg.batteryMode)) {
        state.batteryMode = cfg.batteryMode;
        try { localStorage.setItem(STORAGE_KEY_BATTERY_MODE, cfg.batteryMode); } catch (_) {}
        if (window.evaluateAppBatterySaving) window.evaluateAppBatterySaving();
      }
      if (cfg?.isConfigured || (cfg?.baseUrl && (cfg?.apiToken || cfg?.hasToken))) {
        switchView('dashboard');
        const welcomeBanner = document.getElementById('setting-welcome-banner');
        if (welcomeBanner) welcomeBanner.style.display = 'none';
        return;
      }
    } catch (_) {}
    switchView('settings');
    const welcomeBanner = document.getElementById('setting-welcome-banner');
    if (welcomeBanner) welcomeBanner.style.display = 'flex';
  });

  // 自動アップデートリスナーの登録（Electron ネイティブ・electron-updater）
  if (window.desktopAPI && typeof window.desktopAPI.onUpdateStatus === 'function') {
    const banner = document.getElementById('header-update-banner');
    const bannerText = document.getElementById('header-update-text');
    const restartBtn = document.getElementById('btn-header-update-restart');

    window.desktopAPI.onUpdateStatus((status) => {
      if (!status) return;
      const eventType = status.type || (status.status === 'downloading' ? 'progress' : status.status);

      if (eventType === 'available') {
        const targetVer = status.version ? (status.version.startsWith('v') ? status.version : `v${status.version}`) : 'v1.1.3';
        const curVer = document.getElementById('app-current-version')?.textContent || 'v1.1.2';
        currentUpdateData = {
          currentVersion: curVer,
          latestVersion: targetVer,
          releaseNotes: status.releaseNotes || '',
          publishedAt: status.releaseDate || '',
          hasUpdate: true
        };

        if (banner && bannerText && restartBtn) {
          bannerText.textContent = `新バージョン (${targetVer}) 利用可能`;
          restartBtn.textContent = '詳細 / 更新';
          restartBtn.disabled = false;
          banner.style.display = 'flex';
          banner.style.cursor = 'pointer';

          const openModalHandler = (e) => {
            if (e) e.stopPropagation();
            showUpdateModal(currentUpdateData);
            // 詳細なリリース情報（GitHubからのノート等）があればバックグラウンドで最新化
            checkAppUpdates(false);
          };

          banner.onclick = openModalHandler;
          restartBtn.onclick = openModalHandler;
        }
      } else if (eventType === 'progress') {
        isUpdateDownloading = true;
        if (banner && bannerText && restartBtn) {
          bannerText.textContent = `更新ダウンロード中... ${status.percent}%`;
          restartBtn.textContent = `${status.percent}%`;
          restartBtn.disabled = true;
          banner.style.display = 'flex';
        }

        // モーダル内の進捗を滑らかに更新
        const progressWrap = document.getElementById('update-modal-progress-wrap');
        const progressFill = document.getElementById('update-progress-bar-fill');
        const progressPercent = document.getElementById('update-progress-percent');
        const progressDetail = document.getElementById('update-progress-detail');
        const progressStatus = document.getElementById('update-progress-status');
        const actionBtn = document.getElementById('btn-update-action');

        if (progressWrap) progressWrap.style.display = 'flex';
        if (progressFill) progressFill.style.width = `${status.percent}%`;
        if (progressPercent) progressPercent.textContent = `${status.percent}%`;
        if (progressStatus) progressStatus.textContent = '新バージョンをダウンロード中...';
        if (actionBtn) {
          actionBtn.disabled = true;
          actionBtn.textContent = 'ダウンロード中...';
        }
        if (progressDetail && status.transferred && status.total) {
          const curMb = (status.transferred / 1048576).toFixed(1);
          const totalMb = (status.total / 1048576).toFixed(1);
          const speedMb = status.bytesPerSecond ? `(${(status.bytesPerSecond / 1048576).toFixed(1)} MB/s)` : '';
          progressDetail.textContent = `${curMb} MB / ${totalMb} MB ${speedMb}`.trim();
        }
      } else if (eventType === 'downloaded') {
        isUpdateDownloading = false;
        isUpdateDownloaded = true;
        if (banner && bannerText && restartBtn) {
          bannerText.textContent = `新バージョン (${status.version || '最新'}) の準備完了`;
          restartBtn.textContent = '今すぐ再起動';
          restartBtn.disabled = false;
          banner.style.display = 'flex';
          restartBtn.onclick = (e) => {
            e.stopPropagation();
            restartBtn.disabled = true;
            restartBtn.textContent = '再起動中...';
            window.desktopAPI.quitAndInstall();
          };
        }

        const progressWrap = document.getElementById('update-modal-progress-wrap');
        const progressStatus = document.getElementById('update-progress-status');
        const progressFill = document.getElementById('update-progress-bar-fill');
        const progressPercent = document.getElementById('update-progress-percent');
        const actionBtn = document.getElementById('btn-update-action');

        if (progressWrap) progressWrap.style.display = 'flex';
        if (progressStatus) progressStatus.textContent = 'ダウンロード完了。今すぐ更新できます。';
        if (progressFill) progressFill.style.width = '100%';
        if (progressPercent) progressPercent.textContent = '100%';
        if (actionBtn) {
          actionBtn.disabled = false;
          actionBtn.textContent = '今すぐ再起動して更新';
          actionBtn.onclick = () => {
            actionBtn.disabled = true;
            actionBtn.textContent = '再起動中...';
            window.desktopAPI.quitAndInstall();
          };
        }
        showToast('アップデートの準備が完了しました。再起動して適用できます。', 'success');
      } else if (eventType === 'error') {
        isUpdateDownloading = false;
        if (banner && bannerText && restartBtn) {
          bannerText.textContent = '更新ダウンロードで問題が発生しました';
          restartBtn.textContent = '詳細確認';
          restartBtn.disabled = false;
          restartBtn.onclick = () => {
            if (currentUpdateData) showUpdateModal(currentUpdateData);
            else checkAppUpdates(true);
          };
        }
        const progressStatus = document.getElementById('update-progress-status');
        if (progressStatus) {
          progressStatus.textContent = '自動更新で問題が発生しました。「手動ダウンロード」をお試しください。';
        }
        const actionBtn = document.getElementById('btn-update-action');
        if (actionBtn && currentUpdateData) {
          actionBtn.disabled = false;
          actionBtn.textContent = 'ブラウザでダウンロード';
          actionBtn.onclick = () => {
            utils.openExternalUrl(currentUpdateData.downloadUrl || 'https://github.com/shizengakari/Horizon/releases');
          };
        }
      }
    });
  }

  // アプリ起動時の自動更新確認（開いた瞬間にバックグラウンドで実行）
  checkAppUpdates(false);

  // 2. 右上のRefreshボタンのクリックイベント登録
  const refreshBtn = document.getElementById('btn-refresh');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => triggerRefresh(true));
  }

  // 3. アプリ起動時の初期描画（キャッシュ優先で即座に表示、バックグラウンドでの定期通信は行わない）
  setTimeout(async () => {
    await syncAllData(false);

    // 初回起動で課題データが全く存在しない場合のみ、初期ロードとして取得
    const isInitialEmpty = (!state.allAssignments || state.allAssignments.length === 0);
    if (isInitialEmpty && (state.config?.baseUrl || state.profile)) {
      triggerRefresh(false);
    }
  }, 50);
}

function isTokenAuthError(errOrMsg) {
  const msg = String(errOrMsg?.message || errOrMsg || '');
  return msg.includes('401') || msg.includes('トークンが無効') || msg.includes('期限切れ');
}

function handleTokenExpiredUI(errMsg) {
  const cleanMsg = 'APIトークンの有効期限が切れているか、無効になっています。設定画面から新しいトークンを入力して保存してください。';

  // 1. 設定画面のアカウント状態カードを警告表示に更新
  const accountCard = document.getElementById('settings-account-card');
  const settingsNameEl = document.getElementById('settings-user-name');
  if (accountCard && settingsNameEl) {
    accountCard.style.display = 'flex';
    const dot = accountCard.querySelector('.status-indicator-dot');
    if (dot) {
      dot.classList.remove('online');
      dot.style.background = 'var(--status-urgent, #f43f5e)';
      dot.style.boxShadow = '0 0 8px rgba(244, 63, 94, 0.5)';
    }
    settingsNameEl.innerHTML = `<strong style="color: var(--status-urgent, #f43f5e);">APIトークンが無効または期限切れです</strong> — 新しいトークンを入力して [保存] をクリックしてください`;
  }

  // 2. ダッシュボード（課題一覧）に期限切れカードまたは上部警告バナーを表示
  const list = document.getElementById('main-assignment-list');
  if (list && !document.getElementById('token-expired-alert-card')) {
    const alertCard = document.createElement('div');
    alertCard.id = 'token-expired-alert-card';
    alertCard.className = 'empty-state-card';
    alertCard.style.marginBottom = '16px';
    alertCard.style.borderColor = 'rgba(244, 63, 94, 0.35)';
    alertCard.innerHTML = `
      <div class="empty-state-icon" style="color: var(--status-urgent, #f43f5e);">
        <svg width="26" height="26" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>
      </div>
      <div class="empty-state-title">APIトークンが無効または期限切れです</div>
      <div class="empty-state-sub">${utils.escapeHtml(cleanMsg)}</div>
      <button type="button" class="btn-primary" style="margin-top: 14px; padding: 8px 20px; font-weight: 600;" id="btn-open-settings-for-token">設定画面でトークンを更新</button>
    `;
    if (!state.allAssignments || state.allAssignments.length === 0) {
      list.innerHTML = '';
      list.appendChild(alertCard);
    } else {
      list.prepend(alertCard);
    }
    document.getElementById('btn-open-settings-for-token')?.addEventListener('click', () => {
      switchView('settings');
      const tokenInput = document.getElementById('cfg-api-token');
      if (tokenInput) {
        tokenInput.value = '';
        tokenInput.focus();
      }
    });
  }
}

function renderProfile(profile) {
  const defaultName = 'ユーザー';
  let rawName = profile?.short_name || profile?.name || defaultName;

  // 学籍番号やクラス識別コードなどの接頭辞（例: 'B08... 氏名'）を自動除去
  let cleanName = rawName.replace(/^[A-Z0-9\-_]+[\s　]+/, '').trim();
  if (!cleanName || cleanName.length < 2) cleanName = defaultName;

  const existingAlert = document.getElementById('token-expired-alert-card');
  if (existingAlert) existingAlert.remove();

  // 設定画面の連携状態表示カードを表示
  const accountCard = document.getElementById('settings-account-card');
  if (accountCard) {
    accountCard.style.display = 'flex';
    const dot = accountCard.querySelector('.status-indicator-dot');
    if (dot) {
      dot.classList.add('online');
      dot.style.background = '';
      dot.style.boxShadow = '';
    }
  }

  // 設定画面のアカウント名（連携済み 〇〇 としてログイン中）
  const settingsNameEl = document.getElementById('settings-user-name');
  if (settingsNameEl) {
    settingsNameEl.innerHTML = `連携済み <strong>${utils.escapeHtml(cleanName)}</strong> としてログイン中`;
  }
}

// コース一覧の読み込み
async function loadCourses(forceRefresh = false) {
  try {
    const res = await api.get(`/api/courses?refresh=${forceRefresh}`);
    if (!res.success) {
      throw new Error(res.error || '科目の取得に失敗しました');
    }
    if (res.courses) {
      state.courses = res.courses;
      renderSidebarCourses(res.courses);
      populateMaterialCourseSelect(res.courses);
    }
  } catch (err) {
    console.error('Failed to load courses:', err);
    if (isTokenAuthError(err)) {
      handleTokenExpiredUI(err.message);
    }
  }
}

// サイドバーのコース一覧描画
function renderSidebarCourses(courses) {
  const list = document.getElementById('sidebar-courses-list');
  const countPill = document.getElementById('sidebar-courses-count');
  if (countPill && courses) {
    countPill.textContent = courses.length;
  }
  const statCoursesVal = document.getElementById('stat-courses-val');
  if (statCoursesVal && courses) {
    statCoursesVal.textContent = courses.length;
  }

  list.innerHTML = '';

  if (!courses || courses.length === 0) {
    list.innerHTML = '<div style="color: var(--text-muted); padding: 12px; font-size: 12px;">科目がありません</div>';
    return;
  }

  const fragment = document.createDocumentFragment();
  const pendingCountMap = new Map();
  const nowMs = Date.now();
  if (Array.isArray(state.allAssignments)) {
    for (const a of state.allAssignments) {
      if (isAssignmentActivePending(a, nowMs) && a.courseId != null) {
        const cid = String(a.courseId);
        pendingCountMap.set(cid, (pendingCountMap.get(cid) || 0) + 1);
      }
    }
  }

  courses.forEach(c => {
    const item = document.createElement('div');
    // materials ビューを表示中かつ科目IDが一致する場合のみ active（起動時のダッシュボードでは未選択）
    const isActive = (state.activeView === 'materials') && (String(state.materialsCourseId) === String(c.id));
    item.className = `sidebar-course-item${isActive ? ' active' : ''}`;
    item.dataset.courseId = c.id;

    const color = utils.getCourseColor(c.name || c.id);
    const pendingCount = pendingCountMap.get(String(c.id)) || 0;

    item.innerHTML = `
      <div class="sidebar-course-left">
        <span class="course-color-dot ${color.dotClass}"></span>
        <span class="sidebar-course-name">${c.cleanName || c.name}</span>
      </div>
      ${pendingCount > 0 ? `<span class="course-task-badge">${pendingCount}</span>` : ''}
    `;

    let hoverPrefetchTimer = null;
    item.addEventListener('mouseenter', () => {
      const isSaving = document.body.classList.contains('battery-saver');
      if (isSaving) return;
      if (getCachedMaterials(c.id)) return;
      hoverPrefetchTimer = setTimeout(() => {
        prefetchCourseMaterials(c.id);
      }, 250);
    });
    item.addEventListener('mouseleave', () => {
      if (hoverPrefetchTimer) {
        clearTimeout(hoverPrefetchTimer);
        hoverPrefetchTimer = null;
      }
    });

    item.addEventListener('click', () => {
      if (hoverPrefetchTimer) {
        clearTimeout(hoverPrefetchTimer);
        hoverPrefetchTimer = null;
      }
      document.querySelectorAll('.sidebar-course-item').forEach(el => el.classList.remove('active'));
      item.classList.add('active');

      state.materialsCourseId = c.id;
      const select = document.getElementById('material-course-select');
      if (select) select.value = c.id;
      updateMaterialsCourseHeader(c.id);
      switchView('materials');
      loadCourseMaterialsGrouped(c.id, false);
    });

    fragment.appendChild(item);
  });
  list.appendChild(fragment);
}

function setupSidebarQuarterFilters() {
  // サイドバーピルは廃止（設定画面で管理）
}

function updateMaterialsCourseHeader(courseId = state.materialsCourseId) {
  const titleEl = document.getElementById('material-course-name-title');
  if (!titleEl) return;
  const course = (state.courses || []).find(c => String(c.id) === String(courseId));
  const name = course ? (course.cleanName || course.name) : '講義資料';
  titleEl.textContent = name;
}

function getSelectedCourseName(courseId = state.materialsCourseId) {
  const course = (state.courses || []).find(c => String(c.id) === String(courseId));
  if (course) return course.cleanName || course.name;
  const matSelect = document.getElementById('material-course-select');
  return matSelect?.selectedOptions[0]?.text || '';
}

function populateMaterialCourseSelect(courses) {
  const matSelect = document.getElementById('material-course-select');
  if (matSelect) {
    matSelect.innerHTML = '';
    courses.forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.cleanName || c.name;
      matSelect.appendChild(opt);
    });

    if (state.materialsCourseId) {
      matSelect.value = state.materialsCourseId;
    }
  }

  updateMaterialsCourseHeader();
}

// 全課題タイムラインの読み込み
async function loadAllAssignments(forceRefresh = false) {
  try {
    const res = await api.get(`/api/dashboard/timeline?refresh=${forceRefresh}`);
    if (!res.success) {
      throw new Error(res.error || '課題データの取得に失敗しました');
    }
    if (res.assignments) {
      const existingAlert = document.getElementById('token-expired-alert-card');
      if (existingAlert) existingAlert.remove();

      // dueTime（ミリ秒数値）を1度だけ事前キャッシュ（O(N log N)のnew Date生成を完全撲滅）
      const newItems = res.assignments;
      for (let i = 0; i < newItems.length; i++) {
        const item = newItems[i];
        if (item.dueAt && item.dueTime === undefined) {
          const t = new Date(item.dueAt).getTime();
          item.dueTime = isNaN(t) ? 0 : t;
        } else if (!item.dueAt) {
          item.dueTime = 0;
        }
      }

      // 軽量な変更検知（配列の長さ・ID・提出状態・採点状態を高速ループ比較して文字列アロケーションゼロに）
      const oldItems = state.allAssignments || [];
      let isChanged = oldItems.length !== newItems.length;
      if (!isChanged) {
        for (let i = 0; i < newItems.length; i++) {
          const o = oldItems[i];
          const n = newItems[i];
          if (o.id !== n.id || o.isSubmitted !== n.isSubmitted || o.isGraded !== n.isGraded) {
            isChanged = true;
            break;
          }
        }
      }

      state.allAssignments = newItems;
      updateAssignmentMetrics(newItems);
      renderSidebarCourses(state.courses); // サイドバーの未提出課題バッジを同期

      // データに変更があった場合、または初回のみDOMを再描画（無駄なCPU/GPU再計算・リフローを根絶）
      if (isChanged || !document.querySelector('.assignment-card')) {
        renderAssignmentsList();
      }
    }
  } catch (err) {
    console.error('Failed to load assignments:', err);
    if (isTokenAuthError(err)) {
      handleTokenExpiredUI(err.message);
      return;
    }
    // 初回ロードで課題がまだ1件も表示されていない場合はスピナーを解除して再試行UIを表示
    if (!state.allAssignments || state.allAssignments.length === 0) {
      const list = document.getElementById('main-assignment-list');
      if (list) {
        list.innerHTML = `
          <div class="empty-state-card">
            <div class="empty-state-icon" style="color: var(--status-urgent, #f43f5e);">
              <svg width="26" height="26" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>
            </div>
            <div class="empty-state-title">課題データの同期に失敗しました</div>
            <div class="empty-state-sub">${utils.escapeHtml(err.message || 'ネットワーク通信を確認してください')}</div>
            <button class="btn-primary" style="margin-top: 14px; padding: 7px 20px; font-weight: 600;" id="btn-retry-assignments">再試行</button>
          </div>
        `;
        document.getElementById('btn-retry-assignments')?.addEventListener('click', () => loadAllAssignments(true));
      }
    }
  }
}

// 未提出かつ表示対象の有効課題かを判定（提出済・採点済・手動完了・24時間以上超過の過去課題を除外）
function isAssignmentActivePending(a, nowMs = Date.now()) {
  if (!a) return false;
  if (a.isSubmitted || a.isGraded || isAssignmentManuallyCompleted(a.id)) return false;
  if (a.dueAt) {
    const dueMs = (a.dueTime !== undefined && a.dueTime > 0) ? a.dueTime : new Date(a.dueAt).getTime();
    if (!isNaN(dueMs)) {
      const diffHours = (dueMs - nowMs) / (1000 * 60 * 60);
      if (diffHours < -24) return false;
    }
  }
  return true;
}

function updateAssignmentMetrics(assignments = null) {
  let list = assignments || state.allAssignments || [];
  // 学期フィルターが有効な場合は連動
  if (state.onlyCurrentQuarterTasks && state.currentQuarter !== 'all') {
    list = list.filter(a => a.isCurrentQuarter);
  }

  const nowMs = Date.now();
  const pending = list.filter(a => isAssignmentActivePending(a, nowMs));
  const submitted = list.filter(a => a.isSubmitted || a.isGraded || isAssignmentManuallyCompleted(a.id));

  const urgent = pending.filter(a => {
    if (!a.dueAt) return false;
    const dueMs = (a.dueTime !== undefined && a.dueTime > 0) ? a.dueTime : new Date(a.dueAt).getTime();
    const diffHours = (dueMs - nowMs) / (1000 * 60 * 60);
    // 締切直前24時間以内および締切直後24時間以内（24時間以上超過したものは除外）
    return diffHours >= -24 && diffHours <= 24;
  });

  const urgentEl = document.getElementById('stat-urgent-val');
  const pendingEl = document.getElementById('stat-pending-val');
  const completedEl = document.getElementById('stat-completed-val');
  if (urgentEl) urgentEl.textContent = urgent.length;
  if (pendingEl) pendingEl.textContent = pending.length;
  if (completedEl) completedEl.textContent = submitted.length;

  const urgentBadge = document.getElementById('sidebar-urgent-count');
  if (urgentBadge) {
    if (urgent.length > 0) {
      urgentBadge.textContent = urgent.length;
      urgentBadge.style.display = 'inline-block';
    } else {
      urgentBadge.style.display = 'none';
    }
  }
}

// KPIカードのアクティブ状態の同期
function updateKpiActiveState() {
  document.querySelectorAll('.kpi-card').forEach(el => el.classList.remove('active'));
  if (state.assignmentFilter === 'urgent') {
    document.getElementById('kpi-card-urgent')?.classList.add('active');
  } else if (state.assignmentFilter === 'unsubmitted') {
    document.getElementById('kpi-card-pending')?.classList.add('active');
  } else if (state.assignmentFilter === 'submitted' || state.assignmentFilter === 'graded') {
    document.getElementById('kpi-card-completed')?.classList.add('active');
  }
}

function renderAssignmentsList() {
  // KPIカードの件数を最新のフィルター状態と同期
  updateAssignmentMetrics();

  const list = document.getElementById('main-assignment-list');
  list.innerHTML = '';

  let filtered = [...state.allAssignments];
  const nowMs = Date.now();

  // 1. ステータスフィルター
  if (state.assignmentFilter === 'unsubmitted') {
    filtered = filtered.filter(a => isAssignmentActivePending(a, nowMs));
  } else if (state.assignmentFilter === 'submitted') {
    filtered = filtered.filter(a => (a.isSubmitted || isAssignmentManuallyCompleted(a.id)) && !a.isGraded);
  } else if (state.assignmentFilter === 'graded') {
    filtered = filtered.filter(a => a.isGraded);
  } else if (state.assignmentFilter === 'urgent') {
    // 24時間以内（締切前24時間〜締切直後24時間）
    filtered = filtered.filter(a => {
      if (!isAssignmentActivePending(a, nowMs) || !a.dueAt) return false;
      const dueMs = (a.dueTime !== undefined && a.dueTime > 0) ? a.dueTime : new Date(a.dueAt).getTime();
      const diffHours = (dueMs - nowMs) / (1000 * 60 * 60);
      return diffHours >= -24 && diffHours <= 24;
    });
  }

  // 2. 学期フィルター
  if (state.onlyCurrentQuarterTasks && state.currentQuarter !== 'all') {
    filtered = filtered.filter(a => a.isCurrentQuarter);
  }

  // 3. 検索キーワードフィルター
  if (state.dashboardSearchQuery) {
    const q = state.dashboardSearchQuery.toLowerCase();
    filtered = filtered.filter(a => 
      (a.name && a.name.toLowerCase().includes(q)) ||
      (a.courseName && a.courseName.toLowerCase().includes(q)) ||
      (a.cleanCourseName && a.cleanCourseName.toLowerCase().includes(q))
    );
  }

  // 結果件数バッジの更新
  const countBadge = document.getElementById('dashboard-results-count');
  if (countBadge) {
    countBadge.textContent = `${filtered.length}件`;
  }

  // KPIカードのアクティブ状態を反映
  updateKpiActiveState();

  if (filtered.length === 0) {
    const qNote = state.onlyCurrentQuarterTasks ? ` (${state.currentQuarter}限定)` : '';
    const searchNote = state.dashboardSearchQuery ? `「${state.dashboardSearchQuery}」に一致する` : '';
    list.innerHTML = `
      <div class="empty-state-card">
        <div class="empty-state-icon">
          <svg width="26" height="26" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
        </div>
        <div class="empty-state-title">${searchNote}表示対象の課題はありません${qNote}</div>
        <div class="empty-state-sub">すべてのタスクが完了しているか、指定した条件に該当する課題がありません。</div>
      </div>
    `;
    return;
  }

  // 4. ソート順（事前計算された dueTime 数値比較で new Date アロケーションを完全排除）
  const sortMode = state.dashboardSort || 'due-asc';
  if (sortMode === 'due-asc') {
    filtered.sort((a, b) => {
      const ta = a.dueTime !== undefined ? a.dueTime : (a.dueAt ? (a.dueTime = new Date(a.dueAt).getTime()) : Infinity);
      const tb = b.dueTime !== undefined ? b.dueTime : (b.dueAt ? (b.dueTime = new Date(b.dueAt).getTime()) : Infinity);
      if (!ta && !tb) return 0;
      if (!ta) return 1;
      if (!tb) return -1;
      return ta - tb;
    });
  } else if (sortMode === 'due-desc') {
    filtered.sort((a, b) => {
      const ta = a.dueTime !== undefined ? a.dueTime : (a.dueAt ? (a.dueTime = new Date(a.dueAt).getTime()) : 0);
      const tb = b.dueTime !== undefined ? b.dueTime : (b.dueAt ? (b.dueTime = new Date(b.dueAt).getTime()) : 0);
      if (!ta && !tb) return 0;
      if (!ta) return 1;
      if (!tb) return -1;
      return tb - ta;
    });
  } else if (sortMode === 'course') {
    filtered.sort((a, b) => (a.courseName || '').localeCompare(b.courseName || '', 'ja'));
  } else if (sortMode === 'points') {
    filtered.sort((a, b) => (b.pointsPossible || 0) - (a.pointsPossible || 0));
  }

  // 5. スマートタイムライングルーピング描画
  if (sortMode === 'due-asc' && !state.dashboardSearchQuery && state.assignmentFilter !== 'urgent') {
    renderGroupedTimelineList(list, filtered);
  } else {
    // フラット描画 (DocumentFragment で一括描画してリフローを1回に抑制)
    const fragment = document.createDocumentFragment();
    filtered.forEach(a => {
      fragment.appendChild(createAssignmentCardElement(a));
    });
    list.appendChild(fragment);
  }
}

// タイムラインセクション別グルーピング描画 (重複表記を廃止した極めてシンプルで洗練された見出し)
function renderGroupedTimelineList(container, assignments) {
  const nowMs = Date.now();

  const groups = {
    urgent: {
      title: '24時間以内',
      badge: '', // 「まもなく」などの重複を廃止し単一表記に統一
      cls: 'urgent',
      items: []
    },
    thisWeek: {
      title: '1週間以内', // 「今週中の課題」と「7日以内」の重複を「1週間以内」に一本化
      badge: '',
      cls: 'this-week',
      items: []
    },
    later: {
      title: '1週間以降',
      badge: '',
      cls: 'later',
      items: []
    },
    submitted: {
      title: '完了・提出済み',
      badge: '',
      cls: 'submitted',
      items: []
    },
    noDue: {
      title: '期限指定なし',
      badge: '',
      cls: 'other',
      items: []
    }
  };

  assignments.forEach(a => {
    const isDone = a.isSubmitted || a.isGraded || isAssignmentManuallyCompleted(a.id);
    if (isDone) {
      groups.submitted.items.push(a);
      return;
    }
    if (!a.dueAt) {
      groups.noDue.items.push(a);
      return;
    }
    const dueMs = (a.dueTime !== undefined && a.dueTime > 0) ? a.dueTime : (a.dueTime = Date.parse(a.dueAt) || 0);
    const diffHours = (dueMs - nowMs) / (1000 * 60 * 60);

    // 締め切りが24時間以上過ぎた未提出かつ未完了のものは自動非表示にする
    if (diffHours < -24) {
      return;
    }

    if (diffHours <= 24) {
      groups.urgent.items.push(a);
    } else if (diffHours <= 7 * 24) {
      groups.thisWeek.items.push(a);
    } else {
      groups.later.items.push(a);
    }
  });

  const fragment = document.createDocumentFragment();
  Object.values(groups).forEach(grp => {
    if (grp.items.length === 0) return;

    const header = document.createElement('div');
    header.className = 'timeline-section-header';
    header.innerHTML = `
      <div class="timeline-section-title ${grp.cls}">
        <span class="timeline-section-text">${grp.title}</span>
        ${grp.badge ? `<span class="timeline-section-badge ${grp.cls}">${grp.badge}</span>` : ''}
      </div>
      <span class="timeline-count-pill">${grp.items.length}件</span>
    `;
    fragment.appendChild(header);

    grp.items.forEach(a => {
      fragment.appendChild(createAssignmentCardElement(a));
    });
  });
  container.appendChild(fragment);
}

function createAssignmentCardElement(a) {
  const card = document.createElement('div');
  const isManualDone = isAssignmentManuallyCompleted(a.id);
  const isDone = a.isSubmitted || a.isGraded || isManualDone;
  const isLocked = Boolean(a.isLocked);
  const urgency = utils.getDueUrgency(a.dueAt, a.isSubmitted, a.id);
  const color = utils.getCourseColor(a.courseName || a.courseId);

  let statusCls = urgency.level;
  if (a.isGraded) statusCls = 'graded';
  else if (a.isSubmitted || isManualDone) statusCls = 'submitted';
  else if (isLocked) statusCls = 'locked';

  card.className = `assignment-card ${statusCls}`;
  const lockTooltip = isLocked ? utils.formatLockTooltip(a) : '';
  
  const dueFormatted = utils.formatDate(a.dueAt);
  const pointsBadge = a.pointsPossible ? `<span class="assignment-points">${a.pointsPossible} 点</span>` : '';

  // 状態バッジ (右側のボタンと重複する表示は省き、必要な情報のみシンプルに表示)
  let badgeHtml = '';
  if (a.isGraded && a.submission?.score != null) {
    badgeHtml = `<span class="badge badge-submitted">${a.submission.score}点</span>`;
  } else if (!isDone && !isLocked && urgency.level === 'urgent') {
    badgeHtml = `<span class="badge badge-urgent">${urgency.text}</span>`;
  } else if (!isDone && !isLocked && urgency.level === 'pending') {
    badgeHtml = `<span class="badge badge-pending">${urgency.text}</span>`;
  }

  // 手動完了マーク切替ボタン
  const completeToggleBtnHtml = isDone
    ? `<button type="button" class="btn-manual-complete-toggle action-chip-btn action-completed">
        <svg class="btn-icon" width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"/></svg>
        <span>${isManualDone ? '手動完了' : '完了'}</span>
       </button>`
    : `<button type="button" class="btn-manual-complete-toggle action-chip-btn action-check">
        <svg class="btn-icon" width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/></svg>
        <span>完了</span>
       </button>`;

  // アクションボタン (保存ボタン action-chip-btn と統一規格のピルデザイン・適正サイズ)
  let actionBtnHtml = '';
  if (a.isSubmitted) {
    actionBtnHtml = `<button class="btn-view-submission action-chip-btn action-submitted">
        <svg class="btn-icon" width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"/></svg>
        <span>提出済</span>
       </button>`;
  } else if (isLocked) {
    actionBtnHtml = `<button class="btn-submit-action action-chip-btn action-locked" title="${utils.escapeHtml(lockTooltip)}">
        <svg class="btn-icon" width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/></svg>
        <span>ロック</span>
       </button>`;
  } else {
    actionBtnHtml = `<button class="btn-submit-action action-chip-btn action-submit">
        <svg class="btn-icon" width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
        <span>提出</span>
       </button>`;
  }

  const cleanCourse = a.cleanCourseName || a.courseName || '科目';

  card.innerHTML = `
    <div class="assignment-left">
      <div class="assignment-title-row">
        <span class="assignment-name">${a.name}</span>
        ${badgeHtml}
      </div>
      <div class="assignment-meta-row">
        <span class="assignment-course ${color.tagClass}">
          ${cleanCourse}
        </span>
        <span class="assignment-due-time">
          <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
          ${dueFormatted}
        </span>
        ${pointsBadge}
      </div>
    </div>
    <div class="assignment-right">
      ${completeToggleBtnHtml}
      ${actionBtnHtml}
    </div>
  `;

  // 手動完了ボタンのクリック処理（カードクリックへの伝播を防止）
  const completeBtn = card.querySelector('.btn-manual-complete-toggle');
  if (completeBtn) {
    completeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleAssignmentManualComplete(a.id);
      renderAssignmentsList();
      renderSidebarCourses(state.courses);
    });
  }

  card.addEventListener('click', () => {
    openAssignmentModal(a);
  });

  return card;
}

// 課題フィルター・検索・KPIカードのイベント登録
function setupDashboardFilterEvents() {
  // ピルボタン（未提出、すべて、提出済み、採点済み）
  document.querySelectorAll('#assignment-status-pills .pill-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#assignment-status-pills .pill-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.assignmentFilter = btn.dataset.filter;
      renderAssignmentsList();
    });
  });

  // 今期のみトグルボタン
  const qBtn = document.getElementById('btn-toggle-current-q');
  if (qBtn) {
    qBtn.addEventListener('click', () => {
      state.onlyCurrentQuarterTasks = !state.onlyCurrentQuarterTasks;
      qBtn.classList.toggle('active', state.onlyCurrentQuarterTasks);
      renderAssignmentsList();
    });
  }

  // インライン検索（デバウンスで入力時のCPU負荷・DOM再計算を劇的に軽減）
  const searchInput = document.getElementById('dashboard-search-input');
  const clearBtn = document.getElementById('btn-clear-dashboard-search');
  if (searchInput) {
    const debouncedRenderAssignments = debounce(() => renderAssignmentsList(), 140);
    searchInput.addEventListener('input', (e) => {
      state.dashboardSearchQuery = e.target.value.trim();
      if (clearBtn) clearBtn.style.display = state.dashboardSearchQuery ? 'block' : 'none';
      debouncedRenderAssignments();
    });
  }
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      state.dashboardSearchQuery = '';
      clearBtn.style.display = 'none';
      renderAssignmentsList();
    });
  }

  // ソートセレクト
  const sortSelect = document.getElementById('dashboard-sort-select');
  if (sortSelect) {
    sortSelect.addEventListener('change', (e) => {
      state.dashboardSort = e.target.value;
      renderAssignmentsList();
    });
  }

  // KPIカードクリック時のフィルター連動
  const kpiUrgent = document.getElementById('kpi-card-urgent');
  if (kpiUrgent) {
    kpiUrgent.addEventListener('click', () => {
      document.querySelectorAll('#assignment-status-pills .pill-btn').forEach(b => b.classList.remove('active'));
      state.assignmentFilter = 'urgent';
      renderAssignmentsList();
    });
  }

  const kpiPending = document.getElementById('kpi-card-pending');
  if (kpiPending) {
    kpiPending.addEventListener('click', () => {
      document.querySelectorAll('#assignment-status-pills .pill-btn').forEach(b => b.classList.remove('active'));
      document.querySelector('#assignment-status-pills .pill-btn[data-filter="unsubmitted"]')?.classList.add('active');
      state.assignmentFilter = 'unsubmitted';
      renderAssignmentsList();
    });
  }

  const kpiCompleted = document.getElementById('kpi-card-completed');
  if (kpiCompleted) {
    kpiCompleted.addEventListener('click', () => {
      document.querySelectorAll('#assignment-status-pills .pill-btn').forEach(b => b.classList.remove('active'));
      document.querySelector('#assignment-status-pills .pill-btn[data-filter="submitted"]')?.classList.add('active');
      state.assignmentFilter = 'submitted';
      renderAssignmentsList();
    });
  }

  const kpiCourses = document.getElementById('kpi-card-courses');
  if (kpiCourses) {
    kpiCourses.addEventListener('click', () => {
      switchView('materials');
    });
  }
}

// 課題詳細・提出モーダル
function switchSubmissionTab(tabKey) {
  document.querySelectorAll('.sub-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabKey);
  });
  const up = document.getElementById('tab-content-upload');
  const txt = document.getElementById('tab-content-text');
  const url = document.getElementById('tab-content-url');
  if (up) up.style.display = tabKey === 'upload' ? 'block' : 'none';
  if (txt) txt.style.display = tabKey === 'text' ? 'block' : 'none';
  if (url) url.style.display = tabKey === 'url' ? 'block' : 'none';
}

// 課題ステータスバッジの更新
function updateAssignmentModalStatusBadge(assignment) {
  const statusEl = document.getElementById('modal-status-badge');
  if (!statusEl) return;
  if (assignment.isGraded) {
    statusEl.innerHTML = `<span class="badge badge-submitted">採点済み (${assignment.submission.grade || assignment.submission.score}点)</span>`;
  } else if (assignment.isSubmitted) {
    const subDate = assignment.submission?.submittedAt ? utils.formatDate(assignment.submission.submittedAt) : '提出済み';
    statusEl.innerHTML = `<span class="badge badge-submitted">提出済み (${subDate})</span>`;
  } else if (assignment.isLocked) {
    statusEl.innerHTML = `<span class="badge badge-locked">ロック</span>`;
  } else {
    statusEl.innerHTML = `<span class="badge badge-pending">未提出</span>`;
  }
}

// エクスプローラー風の提出済みファイル一覧描画（横長詳細表示・高密度スリム行・全選択・クイック検索対応）
function renderAssignmentSubmissionHistory(submission, assignment) {
  const historySec = document.getElementById('modal-history-section');
  const historyGrid = document.getElementById('modal-history-files-list');
  const selectAllCb = document.getElementById('select-all-retain-checkbox');
  const searchBox = document.getElementById('modal-history-search-box');
  const searchInput = document.getElementById('history-files-search-input');
  const subtitleEl = document.getElementById('modal-history-subtitle');
  if (!historySec || !historyGrid) return;

  const attachments = submission?.attachments || [];
  if (attachments.length === 0) {
    historySec.style.display = 'none';
    return;
  }

  historySec.style.display = 'block';
  const countBadge = document.getElementById('modal-history-count');
  if (countBadge) countBadge.textContent = `${attachments.length}件`;

  // 5件以上の場合に検索ボックスを表示
  if (searchBox) {
    searchBox.style.display = attachments.length >= 5 ? 'flex' : 'none';
    if (searchInput) {
      searchInput.value = '';
    }
  }

  // 全選択チェックボックスの更新関数
  function updateSelectionState() {
    const allCheckboxes = historyGrid.querySelectorAll('.retain-file-checkbox');
    const checkedCount = historyGrid.querySelectorAll('.retain-file-checkbox:checked').length;
    
    if (selectAllCb) {
      if (checkedCount === 0) {
        selectAllCb.checked = false;
        selectAllCb.indeterminate = false;
      } else if (checkedCount === allCheckboxes.length) {
        selectAllCb.checked = true;
        selectAllCb.indeterminate = false;
      } else {
        selectAllCb.checked = false;
        selectAllCb.indeterminate = true;
      }
    }

    if (subtitleEl) {
      if (checkedCount === allCheckboxes.length) {
        subtitleEl.textContent = `全${attachments.length}件のファイルを再提出時もすべて保持します`;
      } else if (checkedCount === 0) {
        subtitleEl.textContent = '保持するファイルはありません（新しいファイルのみ提出されます）';
      } else {
        subtitleEl.textContent = `${attachments.length}件中 ${checkedCount}件のファイルを保持します`;
      }
    }
  }

  if (selectAllCb) {
    selectAllCb.checked = true;
    selectAllCb.indeterminate = false;
    selectAllCb.onchange = () => {
      const isChecked = selectAllCb.checked;
      historyGrid.querySelectorAll('.retain-file-checkbox').forEach(cb => {
        cb.checked = isChecked;
        const row = cb.closest('.explorer-file-row');
        if (row) {
          row.classList.toggle('is-selected', isChecked);
        }
      });
      updateSelectionState();
      renderFileQueue();
    };
  }

  historyGrid.innerHTML = '';
  attachments.forEach(att => {
    const fileName = att.displayName || att.filename || 'file';
    const rawExt = utils.getFileExt(fileName);
    const hasDot = fileName.lastIndexOf('.') > 0;
    const ext = hasDot ? rawExt.toUpperCase() : '';
    const extDisplay = hasDot ? `.${rawExt.toLowerCase()}` : 'FILE';

    const isPdf = ext === 'PDF';
    const isDoc = ['DOC', 'DOCX', 'DOCS', 'DOCM', 'DOTX', 'DOTM', 'TXT', 'MD', 'RTF', 'ODT', 'PAGES', 'TEX'].includes(ext);
    const isSheet = ['XLS', 'XLSX', 'XLSM', 'XLSB', 'CSV', 'TSV', 'ODS', 'NUMBERS'].includes(ext);
    const isSlide = ['PPT', 'PPTX', 'PPTM', 'PPSX', 'KEY', 'ODP'].includes(ext);
    const isZip = ['ZIP', 'TAR', 'GZ', '7Z', 'RAR', 'BZ2', 'XZ', 'TGZ'].includes(ext);
    const isImage = ['PNG', 'JPG', 'JPEG', 'GIF', 'WEBP', 'SVG', 'BMP', 'ICO', 'TIFF', 'PSD', 'AI', 'EPS'].includes(ext);
    const isVideo = ['MP4', 'MOV', 'AVI', 'MKV', 'WEBM', 'FLV', 'WMV', 'M4V'].includes(ext);
    const isAudio = ['MP3', 'WAV', 'FLAC', 'AAC', 'OGG', 'M4A', 'WMA'].includes(ext);
    const isCode = [
      'JAVA', 'CLASS', 'JAR', 'PY', 'PYW', 'IPYNB', 'JS', 'JSX', 'MJS', 'CJS',
      'TS', 'TSX', 'HTML', 'HTM', 'CSS', 'SCSS', 'SASS', 'LESS',
      'C', 'CPP', 'CC', 'CXX', 'H', 'HPP', 'CS', 'GO', 'RS', 'RB', 'PHP',
      'SH', 'BASH', 'ZSH', 'BAT', 'CMD', 'PS1', 'SQL', 'JSON', 'XML',
      'YAML', 'YML', 'TOML', 'INI', 'CONF', 'R', 'KT', 'KTS', 'SWIFT',
      'DART', 'SCALA', 'LUA', 'ASM', 'V', 'SV', 'VHD', 'VHDL'
    ].includes(ext);

    let extClass = 'ext-other';
    let iconSvg = '';

    if (isPdf) {
      extClass = 'ext-pdf';
      iconSvg = `<svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"/></svg>`;
    } else if (isDoc) {
      extClass = 'ext-doc';
      iconSvg = `<svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>`;
    } else if (isSheet) {
      extClass = 'ext-sheet';
      iconSvg = `<svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 10h18M3 14h18m-9-4v8m-7 4h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>`;
    } else if (isSlide) {
      extClass = 'ext-slide';
      iconSvg = `<svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 12l3-3 3 3 4-4M8 21l4-4 4 4M3 4h18M4 4h16v12a1 1 0 01-1 1H5a1 1 0 01-1-1V4z"/></svg>`;
    } else if (isZip) {
      extClass = 'ext-zip';
      iconSvg = `<svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8m-9 4h4"/></svg>`;
    } else if (isImage) {
      extClass = 'ext-image';
      iconSvg = `<svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>`;
    } else if (isVideo) {
      extClass = 'ext-video';
      iconSvg = `<svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>`;
    } else if (isAudio) {
      extClass = 'ext-audio';
      iconSvg = `<svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3"/></svg>`;
    } else if (isCode) {
      extClass = 'ext-code';
      iconSvg = `<svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4"/></svg>`;
    } else {
      extClass = 'ext-other';
      iconSvg = `<svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>`;
    }

    const sizeText = att.size ? utils.formatBytes(att.size) : '';
    const dateText = att.createdAt ? utils.formatDate(att.createdAt) : (submission?.submittedAt ? utils.formatDate(submission.submittedAt) : '');
    const directDlUrl = `/api/files/download?id=${att.id || ''}&url=${encodeURIComponent(att.url || '')}&name=${encodeURIComponent(fileName)}`;

    const row = document.createElement('div');
    row.className = 'explorer-file-row is-selected';
    row.dataset.fileName = fileName.toLowerCase();
    row.innerHTML = `
      <div class="explorer-col-select">
        <input type="checkbox" class="retain-file-checkbox" data-file-id="${att.id}" checked>
      </div>
      <div class="explorer-col-icon ${extClass}">
        ${iconSvg}
      </div>
      <div class="explorer-file-name">
        ${utils.escapeHtml(fileName)}
      </div>
      <div class="explorer-col-ext">
        <span class="explorer-ext-badge ${extClass}">${extDisplay || '-'}</span>
      </div>
      <div class="explorer-col-meta">
        ${sizeText ? `<span class="explorer-meta-size">${sizeText}</span>` : ''}
        ${(sizeText && dateText) ? `<span class="explorer-meta-divider">•</span>` : ''}
        ${dateText ? `<span class="explorer-meta-date">${dateText}</span>` : ''}
      </div>
      <div class="explorer-col-actions">
        ${(isPdf || isImage) ? `
          <button type="button" class="explorer-mini-btn preview-file-btn">
            <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
          </button>
        ` : ''}
        <button type="button" class="explorer-mini-btn action-save btn-explorer-save">
          <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
        </button>
      </div>
    `;

    // プレビューボタン
    const prevBtn = row.querySelector('.preview-file-btn');
    if (prevBtn) {
      prevBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openPdfPreviewModal(directDlUrl, fileName, att.id, assignment?.courseId);
      });
    }

    // 個別保存ボタン
    const saveBtn = row.querySelector('.btn-explorer-save');
    if (saveBtn) {
      saveBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        downloadSingleFile({
          id: att.id,
          url: directDlUrl,
          name: fileName,
          courseId: assignment?.courseId || state.materialsCourseId
        });
      });
    }

    const cb = row.querySelector('.retain-file-checkbox');
    cb.addEventListener('change', () => {
      row.classList.toggle('is-selected', cb.checked);
      updateSelectionState();
      renderFileQueue();
    });

    historyGrid.appendChild(row);
  });

  updateSelectionState();

  // リアルタイム検索フィルターのバインド
  if (searchInput) {
    searchInput.oninput = () => {
      const q = searchInput.value.trim().toLowerCase();
      const rows = historyGrid.querySelectorAll('.explorer-file-row');
      let visibleCount = 0;
      rows.forEach(r => {
        const fn = r.dataset.fileName || '';
        const match = !q || fn.includes(q);
        r.style.display = match ? 'flex' : 'none';
        if (match) visibleCount++;
      });

      let emptyMsg = historyGrid.querySelector('.explorer-empty-filter');
      if (visibleCount === 0 && q) {
        if (!emptyMsg) {
          emptyMsg = document.createElement('div');
          emptyMsg.className = 'explorer-empty-filter';
          emptyMsg.textContent = `「${searchInput.value}」に一致する提出ファイルは見つかりませんでした`;
          historyGrid.appendChild(emptyMsg);
        }
      } else if (emptyMsg) {
        emptyMsg.remove();
      }
    };
  }

  const zipBtn = document.getElementById('btn-download-submission-zip');
  if (zipBtn) {
    zipBtn.textContent = attachments.length > 1 ? `全${attachments.length}件を一括保存` : '全件保存';
    zipBtn.onclick = () => {
      downloadFilesToFolder(attachments.map(att => ({
        url: att.url,
        id: att.id,
        name: att.displayName || att.filename
      })), `${assignment.name} 提出ファイル`, `${assignment.name}_提出ファイル`);
    };
  }
}

// ==========================================================================
// メディア・リソース・メモリ完全解放マネージャー (バックグラウンド再生防止 & バッテリー保護)
// ==========================================================================
function cleanupMediaAndResources(container, fullPurge = false) {
  if (!container) return;

  // 1. video / audio 要素の再生停止とバッファ・イベントリスナー解放
  const mediaElements = container.querySelectorAll('video, audio');
  mediaElements.forEach(media => {
    try {
      media.pause();
      media.onloadeddata = null;
      media.onerror = null;
      media.ontimeupdate = null;
      if (fullPurge) {
        media.removeAttribute('src');
        const sources = media.querySelectorAll('source');
        sources.forEach(s => s.remove());
        media.load(); // ブラウザ/WebViewのGPUデコーダとメモリバッファを強制解放
      }
    } catch (_) {}
  });

  // 2. iframe 要素の停止とアンロード・参照破棄
  const iframes = container.querySelectorAll('iframe');
  iframes.forEach(iframe => {
    try {
      iframe.onload = null;
      iframe.onerror = null;
      iframe.contentWindow?.stop?.();
    } catch (_) {}
    if (fullPurge) {
      try {
        iframe.src = 'about:blank';
      } catch (_) {}
    }
  });

  // 3. img 要素のイベント解除と未完了リクエスト解放
  if (fullPurge) {
    const images = container.querySelectorAll('img');
    images.forEach(img => {
      img.onload = null;
      img.onerror = null;
    });
  }
}

// ==========================================================================
// 統合モーダル画面遷移スタック (モーダル背後隠れ防止 & 「← 戻る」ナビゲーション)
// ==========================================================================
let currentPageModalCourseId = null;

const modalNav = {
  stack: [],
  isRestoring: false,
  modalIds: ['assignment-modal', 'pdf-modal', 'page-modal', 'youtube-modal'],

  getOpenModalId() {
    for (const id of this.modalIds) {
      const el = document.getElementById(id);
      if (el && el.classList.contains('open')) return id;
    }
    return null;
  },

  captureCurrentState(modalId) {
    if (modalId === 'assignment-modal' && state.currentModalAssignment) {
      const assign = state.currentModalAssignment;
      const savedQueue = [...(state.filesQueue || [])];
      const textVal = document.getElementById('modal-text-entry-body')?.value || '';
      const urlVal = document.getElementById('modal-url-entry-url')?.value || '';
      const commentVal = document.getElementById('modal-submission-comment')?.value || '';
      const wasWide = isEditorWide;
      return {
        modalId,
        key: `assignment:${assign.id || assign.name}`,
        title: assign.name || '課題',
        restore: () => {
          openAssignmentModal(assign);
          state.filesQueue = savedQueue;
          renderFileQueue();
          const textEl = document.getElementById('modal-text-entry-body');
          if (textEl && textVal) textEl.value = textVal;
          const urlEl = document.getElementById('modal-url-entry-url');
          if (urlEl && urlVal) urlEl.value = urlVal;
          const commentEl = document.getElementById('modal-submission-comment');
          if (commentEl && commentVal) commentEl.value = commentVal;
          toggleEditorWide(wasWide);
        }
      };
    }

    if (modalId === 'page-modal') {
      const title = document.getElementById('page-modal-title')?.textContent || '講義ノート';
      const category = document.getElementById('page-modal-category-label')?.textContent || '講義ノート・連絡';
      const bodyEl = document.getElementById('page-modal-body');
      const bodyHtml = bodyEl ? bodyEl.innerHTML : '';
      const extBtn = document.getElementById('page-modal-external-btn');
      const extHref = extBtn ? extBtn.getAttribute('href') : '#';
      const extVisible = extBtn ? extBtn.style.display : 'none';
      const scrollContainer = document.querySelector('#page-modal .modal-body');
      const scrollTop = scrollContainer ? scrollContainer.scrollTop : 0;
      const savedCourseId = currentPageModalCourseId;
      const savedPageKey = bodyEl?.dataset?.pageKey || `page:${savedCourseId}:${title}`;
      return {
        modalId,
        key: savedPageKey,
        title,
        restore: () => {
          const modal = document.getElementById('page-modal');
          const titleEl = document.getElementById('page-modal-title');
          const catEl = document.getElementById('page-modal-category-label');
          const bEl = document.getElementById('page-modal-body');
          const eBtn = document.getElementById('page-modal-external-btn');
          currentPageModalCourseId = savedCourseId;
          if (titleEl) titleEl.textContent = title;
          if (catEl) catEl.textContent = category;
          if (eBtn) {
            eBtn.href = extHref || '#';
            eBtn.style.display = extVisible;
          }
          if (bEl) {
            // 同一ページから別モーダル（PDF等）を開いて戻った場合はDOM再構築をスキップして高速復帰（イベントリスナー・スクロールを維持）
            if (bEl.dataset.pageKey !== savedPageKey || !bEl.innerHTML.trim()) {
              bEl.innerHTML = bodyHtml;
              bEl.dataset.pageKey = savedPageKey;
            }
            setupContentLinks(bEl, savedCourseId);
          }
          if (modal) modal.classList.add('open');
          if (scrollContainer) {
            requestAnimationFrame(() => { scrollContainer.scrollTop = scrollTop; });
          }
        }
      };
    }

    if (modalId === 'pdf-modal' && currentPdfFile) {
      const savedPdf = { ...currentPdfFile };
      return {
        modalId,
        key: `pdf:${savedPdf.id || savedPdf.url || savedPdf.name}`,
        title: savedPdf.name || 'ファイルプレビュー',
        restore: () => {
          openPdfPreviewModal(savedPdf.url, savedPdf.name, savedPdf.id, savedPdf.courseId);
        }
      };
    }

    if (modalId === 'youtube-modal' && currentYtVideoInfo) {
      const savedYt = { ...currentYtVideoInfo };
      return {
        modalId,
        key: `yt:${savedYt.videoId}`,
        title: savedYt.title || '動画再生',
        restore: () => {
          openYouTubeModal(savedYt.videoId, savedYt.title, savedYt.url);
        }
      };
    }

    return null;
  },

  hideModalSilently(modalId) {
    if (modalId === 'assignment-modal') {
      const modal = document.getElementById('assignment-modal');
      const descBox = document.getElementById('modal-description');
      if (descBox) cleanupMediaAndResources(descBox, false);
      modal?.classList.remove('open');
      if (isEditorWide) toggleEditorWide(false);
    } else if (modalId === 'page-modal') {
      const modal = document.getElementById('page-modal');
      const bodyEl = document.getElementById('page-modal-body');
      if (bodyEl) cleanupMediaAndResources(bodyEl, false);
      modal?.classList.remove('open');
    } else if (modalId === 'pdf-modal') {
      closePdfModal(true);
    } else if (modalId === 'youtube-modal') {
      closeYouTubeModal(true);
    }
  },

  beforeOpen(targetModalId, targetKey = '') {
    if (this.isRestoring) return;
    const openId = this.getOpenModalId();
    if (!openId) return;

    const snap = this.captureCurrentState(openId);
    if (snap && (!targetKey || snap.key !== targetKey)) {
      // Avoid duplicate consecutive entries
      const last = this.stack[this.stack.length - 1];
      if (!last || last.key !== snap.key) {
        this.stack.push(snap);
      }
    }
    if (openId !== targetModalId) {
      this.hideModalSilently(openId);
    }
  },

  syncBackButtons() {
    const hasHistory = this.stack.length > 0;
    const prev = hasHistory ? this.stack[this.stack.length - 1] : null;
    document.querySelectorAll('.modal-back-btn').forEach(btn => {
      if (hasHistory && prev) {
        btn.style.display = 'inline-flex';
        const labelEl = btn.querySelector('.modal-back-label');
        if (labelEl) {
          labelEl.textContent = prev.title ? `${prev.title}` : '戻る';
        }
      } else {
        btn.style.display = 'none';
      }
    });
  },

  goBack() {
    if (this.stack.length === 0) return false;
    const openId = this.getOpenModalId();
    if (openId) {
      this.hideModalSilently(openId);
    }
    const prev = this.stack.pop();
    if (!prev || typeof prev.restore !== 'function') {
      this.syncBackButtons();
      return false;
    }
    this.isRestoring = true;
    try {
      prev.restore();
    } finally {
      this.isRestoring = false;
    }
    this.syncBackButtons();
    return true;
  },

  clearStack() {
    this.stack = [];
    this.syncBackButtons();
  }
};

function renderLockedContentNotice(lockExplanation, htmlUrl = null, meta = {}) {
  const cleanedText = utils.stripHtml(lockExplanation || '');
  const nowMs = Date.now();
  const unlockMs = meta.unlockAt ? new Date(meta.unlockAt).getTime() : null;
  const lockMs = meta.lockAt ? new Date(meta.lockAt).getTime() : null;
  const isFutureUnlock = unlockMs && unlockMs > nowMs;
  const isPastLock = lockMs && lockMs <= nowMs;

  let headerTitle = '現在ロックされています';
  let defaultDesc = 'このコンテンツは現在ロックされているか、公開期間外です。';

  if (isFutureUnlock) {
    headerTitle = '公開前のコンテンツです（ロック中）';
    defaultDesc = `この項目は ${utils.formatDate(meta.unlockAt)} に公開・ロック解除される予定です。公開日時までお待ちください。`;
  } else if (isPastLock) {
    headerTitle = '公開期間・受付が終了しました（ロック中）';
    defaultDesc = `この項目は ${utils.formatDate(meta.lockAt)} にロックされ、閲覧・提出期間が終了しています。`;
  }

  const safeMsg = utils.escapeHtml(cleanedText || defaultDesc);

  const scheduleItems = [];
  if (meta.unlockAt) {
    scheduleItems.push(`
      <div class="locked-schedule-item">
        <span class="locked-schedule-label">公開開始:</span>
        <span class="locked-schedule-value">${utils.escapeHtml(utils.formatDate(meta.unlockAt))}</span>
      </div>
    `);
  }
  if (meta.dueAt) {
    scheduleItems.push(`
      <div class="locked-schedule-item">
        <span class="locked-schedule-label">提出期限:</span>
        <span class="locked-schedule-value">${utils.escapeHtml(utils.formatDate(meta.dueAt))}</span>
      </div>
    `);
  }
  if (meta.lockAt) {
    scheduleItems.push(`
      <div class="locked-schedule-item">
        <span class="locked-schedule-label">ロック日時:</span>
        <span class="locked-schedule-value">${utils.escapeHtml(utils.formatDate(meta.lockAt))}</span>
      </div>
    `);
  }

  const scheduleHtml = scheduleItems.length > 0
    ? `<div class="locked-schedule-grid">${scheduleItems.join('')}</div>`
    : '';

  const linkHtml = htmlUrl ? `
    <div style="margin-top: 2px;">
      <a href="${utils.escapeHtml(htmlUrl)}" class="btn-secondary btn-sm locked-external-link" style="display: inline-flex; align-items: center; gap: 6px; text-decoration: none;">
        <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/></svg>
        <span>Canvasで確認する</span>
      </a>
    </div>
  ` : '';
  return `
    <div class="locked-content-notice">
      <div class="locked-content-notice-header">
        <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/></svg>
        <span>${headerTitle}</span>
      </div>
      <div class="locked-content-notice-body">${safeMsg}</div>
      ${scheduleHtml}
      ${linkHtml}
    </div>
  `;
}

function renderAssignmentSubmissionPanel(assignment) {
  const types = assignment.submissionTypes || [];
  const canUpload = types.includes('online_upload');
  const canText = types.includes('online_text_entry');
  const canUrl = types.includes('online_url');
  const isQuiz = types.includes('online_quiz');
  const isLocked = Boolean(assignment.isLocked);

  const tabsContainer = document.getElementById('modal-submission-tabs');
  const quizNotice = document.getElementById('modal-quiz-notice');
  const extNotice = document.getElementById('modal-external-notice');
  const lockedNotice = document.getElementById('modal-locked-notice');
  const tabUploadBtn = document.getElementById('sub-tab-upload');
  const tabTextBtn = document.getElementById('sub-tab-text');
  const tabUrlBtn = document.getElementById('sub-tab-url');

  const onlineTypesCount = (canUpload ? 1 : 0) + (canText ? 1 : 0) + (canUrl ? 1 : 0);

  if (isLocked) {
    if (tabsContainer) tabsContainer.style.display = 'none';
    if (quizNotice) quizNotice.style.display = 'none';
    if (extNotice) extNotice.style.display = 'none';
    document.getElementById('tab-content-upload').style.display = 'none';
    document.getElementById('tab-content-text').style.display = 'none';
    document.getElementById('tab-content-url').style.display = 'none';

    if (lockedNotice) {
      const nowMs = Date.now();
      let titleText = '現在この課題はロックされています';
      let defaultDesc = 'Canvas上でロックされているため、現在は新規提出や再提出ができません。';
      if (assignment.unlockAt && new Date(assignment.unlockAt).getTime() > nowMs) {
        titleText = '公開前の課題です';
        defaultDesc = `この課題は ${utils.formatDate(assignment.unlockAt)} に公開・提出受付が開始されます。`;
      } else if (assignment.lockAt && new Date(assignment.lockAt).getTime() <= nowMs) {
        titleText = '提出受付期間が終了しました';
        defaultDesc = `この課題は ${utils.formatDate(assignment.lockAt)} にロックされ、提出受付が終了しています。`;
      }
      const explanation = utils.stripHtml(assignment.lockExplanation || '') || defaultDesc;

      const scheduleRows = [];
      if (assignment.unlockAt) {
        scheduleRows.push(`<div class="locked-schedule-item"><span class="locked-schedule-label">公開開始:</span><span class="locked-schedule-value">${utils.escapeHtml(utils.formatDate(assignment.unlockAt))}</span></div>`);
      }
      if (assignment.dueAt) {
        scheduleRows.push(`<div class="locked-schedule-item"><span class="locked-schedule-label">提出期限:</span><span class="locked-schedule-value">${utils.escapeHtml(utils.formatDate(assignment.dueAt))}</span></div>`);
      }
      if (assignment.lockAt) {
        scheduleRows.push(`<div class="locked-schedule-item"><span class="locked-schedule-label">ロック日時:</span><span class="locked-schedule-value">${utils.escapeHtml(utils.formatDate(assignment.lockAt))}</span></div>`);
      }

      lockedNotice.innerHTML = `
        <div class="locked-submission-top">
          <div class="locked-submission-icon">
            <svg width="22" height="22" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/></svg>
          </div>
          <div style="flex: 1; min-width: 0;">
            <h4 class="locked-submission-title">${utils.escapeHtml(titleText)}</h4>
            <p class="locked-submission-desc">${utils.escapeHtml(explanation)}</p>
          </div>
        </div>
        ${scheduleRows.length > 0 ? `<div class="locked-schedule-grid">${scheduleRows.join('')}</div>` : ''}
        ${assignment.htmlUrl ? `
          <div>
            <a href="${utils.escapeHtml(assignment.htmlUrl)}" class="btn-secondary btn-sm" id="btn-open-canvas-locked" style="display: inline-flex; align-items: center; gap: 6px; text-decoration: none;">
              <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/></svg>
              <span>Canvasで課題ページを開く</span>
            </a>
          </div>
        ` : ''}
      `;
      lockedNotice.style.display = 'flex';
      const lockedBtn = lockedNotice.querySelector('#btn-open-canvas-locked');
      if (lockedBtn) {
        lockedBtn.addEventListener('click', (e) => {
          e.preventDefault();
          utils.openExternalUrl(assignment.htmlUrl);
        });
      }
    }
    return;
  }

  if (lockedNotice) {
    lockedNotice.style.display = 'none';
    lockedNotice.innerHTML = '';
  }

  if (onlineTypesCount > 0) {
    quizNotice.style.display = 'none';
    extNotice.style.display = 'none';
    tabsContainer.style.display = 'flex';

    tabUploadBtn.style.display = canUpload ? 'inline-flex' : 'none';
    tabTextBtn.style.display = canText ? 'inline-flex' : 'none';
    tabUrlBtn.style.display = canUrl ? 'inline-flex' : 'none';

    const defaultTab = canUpload ? 'upload' : (canText ? 'text' : 'url');
    switchSubmissionTab(defaultTab);
  } else if (isQuiz) {
    tabsContainer.style.display = 'none';
    extNotice.style.display = 'none';
    quizNotice.style.display = 'block';
    const quizLink = document.getElementById('btn-open-canvas-quiz');
    const quizUrl = assignment.htmlUrl || '#';
    quizLink.href = quizUrl;
    quizLink.setAttribute('data-url', assignment.htmlUrl || '');
    document.getElementById('tab-content-upload').style.display = 'none';
    document.getElementById('tab-content-text').style.display = 'none';
    document.getElementById('tab-content-url').style.display = 'none';
  } else {
    tabsContainer.style.display = 'none';
    quizNotice.style.display = 'none';
    extNotice.style.display = 'block';
    const extLink = document.getElementById('btn-open-canvas-external');
    const extUrl = assignment.htmlUrl || '#';
    extLink.href = extUrl;
    extLink.setAttribute('data-url', assignment.htmlUrl || '');
    document.getElementById('tab-content-upload').style.display = 'none';
    document.getElementById('tab-content-text').style.display = 'none';
    document.getElementById('tab-content-url').style.display = 'none';
  }
}

function renderAssignmentDescriptionArea(assignment) {
  const descBox = document.getElementById('modal-description-box');
  if (!descBox) return;
  const hasDesc = Boolean(assignment.description && assignment.description.trim());
  const isLocked = Boolean(assignment.isLocked || assignment.lockExplanation);

  if (hasDesc) {
    descBox.innerHTML = utils.formatHtmlWithLinks(assignment.description);
    setupContentLinks(descBox, assignment.courseId);
  } else if (isLocked) {
    descBox.innerHTML = '<span style="color: var(--text-muted);">公開期間外またはロック中のため、課題説明は表示されていません。</span>';
  } else {
    descBox.innerHTML = '<span style="color: var(--text-muted);">説明なし</span>';
  }
}

function openAssignmentModal(assignment) {
  const targetKey = `assignment:${assignment.id || assignment.name}`;
  modalNav.beforeOpen('assignment-modal', targetKey);

  state.currentModalAssignment = assignment;
  state.filesQueue = [];

  document.getElementById('modal-course-name').textContent = assignment.courseName || '';
  document.getElementById('modal-assignment-title').textContent = assignment.name || '課題';
  document.getElementById('modal-due-date').textContent = utils.formatDate(assignment.dueAt);
  document.getElementById('modal-points').textContent = assignment.pointsPossible ? `${assignment.pointsPossible} 点` : 'なし';

  updateAssignmentModalStatusBadge(assignment);

  const types = assignment.submissionTypes || [];
  const readableTypes = [];
  if (types.includes('online_upload')) readableTypes.push('ファイル提出');
  if (types.includes('online_text_entry')) readableTypes.push('テキスト記述');
  if (types.includes('online_url')) readableTypes.push('Web URL');
  if (types.includes('online_quiz')) readableTypes.push('アンケート/小テスト');
  if (types.includes('on_paper')) readableTypes.push('対面提出');
  if (types.includes('none')) readableTypes.push('提出不要');

  document.getElementById('modal-allowed-types').textContent = readableTypes.length > 0 ? readableTypes.join(' / ') : (types.join(', ') || 'なし');

  renderAssignmentDescriptionArea(assignment);
  renderAssignmentSubmissionPanel(assignment);

  // 過去の提出済みファイル一覧の初回レンダリング（エクスプローラー風詳細行）
  renderAssignmentSubmissionHistory(assignment.submission, assignment);

  // 【最重要】提出されたファイル・ステータス・課題説明は常に最新の状態のものをCanvasからバックグラウンド即座取得
  const targetCourseId = assignment.courseId || state.materialsCourseId;
  const targetAssignmentId = assignment.id || assignment.assignmentId;
  if (targetCourseId && targetAssignmentId) {
    api.get(`/api/courses/${targetCourseId}/assignments/${targetAssignmentId}/submission`)
      .then(res => {
        if (res && res.success && res.submission && String(state.currentModalAssignment?.id) === String(assignment.id)) {
          state.currentModalAssignment.submission = res.submission;
          state.currentModalAssignment.isSubmitted = Boolean(res.submission.isSubmitted);
          state.currentModalAssignment.isGraded = Boolean(res.submission.isGraded);

          let lockOrDescChanged = false;
          if (typeof res.submission.assignmentIsLocked === 'boolean' && state.currentModalAssignment.isLocked !== res.submission.assignmentIsLocked) {
            state.currentModalAssignment.isLocked = res.submission.assignmentIsLocked;
            lockOrDescChanged = true;
          }
          if (res.submission.assignmentUnlockAt && !state.currentModalAssignment.unlockAt) {
            state.currentModalAssignment.unlockAt = res.submission.assignmentUnlockAt;
            lockOrDescChanged = true;
          }
          if (res.submission.assignmentLockAt && !state.currentModalAssignment.lockAt) {
            state.currentModalAssignment.lockAt = res.submission.assignmentLockAt;
            lockOrDescChanged = true;
          }
          if ((!state.currentModalAssignment.description || !state.currentModalAssignment.description.trim()) && res.submission.assignmentDescription) {
            state.currentModalAssignment.description = res.submission.assignmentDescription;
            lockOrDescChanged = true;
          }
          if (!state.currentModalAssignment.lockExplanation && res.submission.assignmentLockExplanation) {
            state.currentModalAssignment.lockExplanation = res.submission.assignmentLockExplanation;
            lockOrDescChanged = true;
          }
          if (!state.currentModalAssignment.htmlUrl && res.submission.assignmentHtmlUrl) {
            state.currentModalAssignment.htmlUrl = res.submission.assignmentHtmlUrl;
            lockOrDescChanged = true;
          }

          if (lockOrDescChanged) {
            renderAssignmentDescriptionArea(state.currentModalAssignment);
            renderAssignmentSubmissionPanel(state.currentModalAssignment);
          }

          updateAssignmentModalStatusBadge(state.currentModalAssignment);
          renderAssignmentSubmissionHistory(res.submission, state.currentModalAssignment);

          // ダッシュボード・講義資料・サイドバーバッジの提出状態を最新情報で即時同期
          if (res.submission.isSubmitted || res.submission.isGraded) {
            syncAssignmentSubmissionState(targetCourseId, targetAssignmentId, res.submission);
          }

          // テキスト記述の復元
          if (res.submission.body) {
            const rawText = utils.stripHtml(res.submission.body);
            const textEditor = document.getElementById('modal-text-entry-body');
            if (textEditor && !textEditor.value) {
              textEditor.value = rawText;
              const charCountBadge = document.getElementById('modal-text-char-count');
              if (charCountBadge) charCountBadge.textContent = `${rawText.length.toLocaleString()} 文字`;
            }
          }
        }
      })
      .catch(err => {
        console.warn('Could not fetch fresh submission:', err.message);
      });
  }

  // 入力欄のリセットおよび過去のテキスト提出内容の復元
  document.getElementById('modal-submission-comment').value = '';
  document.getElementById('modal-text-comment').value = '';
  document.getElementById('modal-url-entry-url').value = '';
  document.getElementById('modal-url-comment').value = '';
  document.getElementById('modal-upload-progress').classList.remove('active');

  const charCountBadge = document.getElementById('modal-text-char-count');
  if (assignment.submission && assignment.submission.body) {
    const rawText = utils.stripHtml(assignment.submission.body);
    document.getElementById('modal-text-entry-body').value = rawText;
    if (charCountBadge) charCountBadge.textContent = `${rawText.length.toLocaleString()} 文字`;
  } else {
    document.getElementById('modal-text-entry-body').value = '';
    if (charCountBadge) charCountBadge.textContent = '0 文字';
  }

  renderFileQueue();
  document.getElementById('assignment-modal').classList.add('open');
  modalNav.syncBackButtons();
}

let isEditorWide = false;

// 執筆ワイドモードの切り替え
function toggleEditorWide(forceState) {
  const grid = document.querySelector('.assignment-modal-grid');
  const iconExpand = document.getElementById('editor-wide-icon-expand');
  const iconCollapse = document.getElementById('editor-wide-icon-collapse');
  const quickWideText = document.getElementById('btn-quick-wide-text');
  if (!grid) return;

  isEditorWide = (typeof forceState === 'boolean') ? forceState : !isEditorWide;

  if (isEditorWide) {
    grid.classList.add('editor-wide');
    if (iconExpand) iconExpand.style.display = 'none';
    if (iconCollapse) iconCollapse.style.display = 'block';
    if (quickWideText) quickWideText.textContent = '標準幅に戻す';
  } else {
    grid.classList.remove('editor-wide');
    if (iconExpand) iconExpand.style.display = 'block';
    if (iconCollapse) iconCollapse.style.display = 'none';
    if (quickWideText) quickWideText.textContent = '執筆ワイド表示';
  }
}

function closeAssignmentModal(preserveNav = false) {
  const modal = document.getElementById('assignment-modal');
  const descBox = document.getElementById('modal-description-box') || document.getElementById('modal-description');
  if (modal) modal.classList.remove('open');
  if (isEditorWide) {
    toggleEditorWide(false);
  }

  // 課題説明内の埋め込み動画・音声・リソースの停止とメモリ解放
  if (descBox) {
    if (preserveNav) {
      cleanupMediaAndResources(descBox, false);
    } else {
      cleanupMediaAndResources(descBox, true);
      descBox.innerHTML = '';
    }
  }

  state.currentModalAssignment = null;
  state.filesQueue = [];
  if (!preserveNav) {
    modalNav.clearStack();
  }
}

function setupModalEvents() {
  document.getElementById('modal-close-btn').addEventListener('click', () => closeAssignmentModal());

  // すべてのモーダル共通の「← 戻る」ボタンイベント
  document.querySelectorAll('.modal-back-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      modalNav.goBack();
    });
  });

  const editorWideBtn = document.getElementById('btn-toggle-editor-wide');
  if (editorWideBtn) {
    editorWideBtn.addEventListener('click', () => toggleEditorWide());
  }

  const quickWideBtn = document.getElementById('btn-quick-wide-toggle');
  if (quickWideBtn) {
    quickWideBtn.addEventListener('click', () => toggleEditorWide());
  }

  // リアルタイム文字数カウント & Ctrl+Enter 提出ショートカット
  const textEditor = document.getElementById('modal-text-entry-body');
  const charCountBadge = document.getElementById('modal-text-char-count');
  if (textEditor && charCountBadge) {
    textEditor.addEventListener('input', () => {
      const len = textEditor.value.length;
      charCountBadge.textContent = `${len.toLocaleString()} 文字`;
    });

    textEditor.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        executeTextSubmission();
      }
    });
  }

  // クイズおよび外部URL課題の安全なブラウザ起動
  const quizLink = document.getElementById('btn-open-canvas-quiz');
  if (quizLink) {
    quizLink.addEventListener('click', (e) => {
      e.preventDefault();
      const url = quizLink.getAttribute('data-url') || quizLink.href;
      if (url && url !== '#') {
        utils.openExternalUrl(url);
      }
    });
  }

  const extLink = document.getElementById('btn-open-canvas-external');
  if (extLink) {
    extLink.addEventListener('click', (e) => {
      e.preventDefault();
      const url = extLink.getAttribute('data-url') || extLink.href;
      if (url && url !== '#') {
        utils.openExternalUrl(url);
      }
    });
  }

  document.getElementById('assignment-modal').addEventListener('click', (e) => {
    if (e.target.id === 'assignment-modal') closeAssignmentModal();
  });

  // アップデートモーダルのイベント登録
  const updateCloseBtn = document.getElementById('update-modal-close-btn');
  if (updateCloseBtn) updateCloseBtn.addEventListener('click', closeUpdateModal);

  const updateDismissBtn = document.getElementById('btn-update-dismiss');
  if (updateDismissBtn) updateDismissBtn.addEventListener('click', closeUpdateModal);

  const updateOverlay = document.getElementById('update-modal');
  if (updateOverlay) {
    updateOverlay.addEventListener('click', (e) => {
      if (e.target.id === 'update-modal') closeUpdateModal();
    });
  }

  // 提出形式タブの切り替え
  document.querySelectorAll('.sub-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      switchSubmissionTab(btn.dataset.tab);
    });
  });

  // ファイルアップロードのイベント登録
  const dropzone = document.getElementById('bulk-dropzone');
  const fileInput = document.getElementById('bulk-file-input');

  dropzone.addEventListener('click', () => fileInput.click());

  fileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files.length > 0) {
      addFilesToQueue(Array.from(e.target.files));
      fileInput.value = '';
    }
  });

  ['dragenter', 'dragover'].forEach(eventName => {
    dropzone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.classList.add('dragover');
    });
  });

  ['dragleave', 'drop'].forEach(eventName => {
    dropzone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.classList.remove('dragover');
    });
  });

  dropzone.addEventListener('drop', (e) => {
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      addFilesToQueue(Array.from(e.dataTransfer.files));
    }
  });

  // 提出実行ボタンのイベント登録
  document.getElementById('btn-execute-submit').addEventListener('click', executeBulkSubmission);
  document.getElementById('btn-execute-text-submit').addEventListener('click', executeTextSubmission);
  document.getElementById('btn-execute-url-submit').addEventListener('click', executeUrlSubmission);
}

function addFilesToQueue(newFiles) {
  newFiles.forEach(nf => {
    if (!state.filesQueue.some(f => f.name === nf.name && f.size === nf.size)) {
      state.filesQueue.push(nf);
    }
  });
  renderFileQueue();
}

function removeFileFromQueue(index) {
  state.filesQueue.splice(index, 1);
  renderFileQueue();
}

function renderFileQueue() {
  const container = document.getElementById('modal-files-queue');
  const submitBtn = document.getElementById('btn-execute-submit');

  const retainedCheckboxes = Array.from(document.querySelectorAll('.retain-file-checkbox:checked'));
  const retainCount = retainedCheckboxes.length;
  const newFilesCount = state.filesQueue.length;

  if (newFilesCount === 0) {
    container.style.display = 'none';
    container.innerHTML = '';

    if (retainCount > 0) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = `
        <svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
        保持ファイル (${retainCount}件) で提出
      `;
    } else {
      submitBtn.disabled = true;
      submitBtn.innerHTML = `
        <svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
        ファイルを選択してください
      `;
    }
    return;
  }

  container.style.display = 'flex';
  container.innerHTML = '';
  submitBtn.disabled = false;

  const submitLabel = retainCount > 0
    ? `${newFilesCount}個のファイルを追加 (${retainCount}件保持)`
    : `${newFilesCount}個のファイルを提出`;

  submitBtn.innerHTML = `
    <svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
    ${submitLabel}
  `;

  state.filesQueue.forEach((file, idx) => {
    const item = document.createElement('div');
    item.className = 'file-queue-item';
    item.innerHTML = `
      <div class="file-queue-left">
        <span class="file-icon-badge">${utils.getFileExt(file.name)}</span>
        <span class="file-queue-name">${file.name}</span>
        <span class="file-queue-size">(${utils.formatBytes(file.size)})</span>
      </div>
      <button class="remove-file-btn">
        <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
      </button>
    `;
    item.querySelector('.remove-file-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      removeFileFromQueue(idx);
    });
    container.appendChild(item);
  });
}

// 1. ファイルアップロード提出（過去ファイルの保持・マージ提出対応）
async function executeBulkSubmission() {
  const retainedCheckboxes = Array.from(document.querySelectorAll('.retain-file-checkbox:checked'));
  const retainFileIds = retainedCheckboxes.map(cb => cb.dataset.fileId);

  if (!state.currentModalAssignment || (state.filesQueue.length === 0 && retainFileIds.length === 0) || state.isSubmitting) {
    return;
  }

  const assignment = state.currentModalAssignment;
  const courseId = assignment.courseId;
  const assignmentId = assignment.id;
  const comment = document.getElementById('modal-submission-comment').value;

  state.isSubmitting = true;
  const submitBtn = document.getElementById('btn-execute-submit');
  const progressContainer = document.getElementById('modal-upload-progress');
  const progressBar = document.getElementById('modal-progress-bar');
  const progressText = document.getElementById('modal-progress-status');
  const progressPercent = document.getElementById('modal-progress-percentage');

  submitBtn.disabled = true;
  progressContainer.classList.add('active');
  progressBar.style.width = '15%';
  progressText.textContent = `Canvasへ送信中...`;
  progressPercent.textContent = '15%';

  let progressTimer = null;
  try {
    const formData = new FormData();
    state.filesQueue.forEach(file => {
      formData.append('files', file);
    });
    formData.append('comment', comment);
    formData.append('retainFileIds', JSON.stringify(retainFileIds));

    let cur = 20;
    progressTimer = setInterval(() => {
      if (cur < 85) {
        cur += 15;
        progressBar.style.width = `${cur}%`;
        progressPercent.textContent = `${cur}%`;
      }
    }, 350);

    const res = await api.post(`/api/courses/${courseId}/assignments/${assignmentId}/submit-files`, formData, true);
    if (progressTimer) {
      clearInterval(progressTimer);
      progressTimer = null;
    }

    if (res.success) {
      progressBar.style.width = '100%';
      progressPercent.textContent = '100%';
      progressText.textContent = '提出完了';

      const totalCount = res.result ? res.result.totalCount : (state.filesQueue.length + retainFileIds.length);
      showToast(`課題を提出しました（合計 ${totalCount} 件）`, 'success');
      triggerConfetti();

      syncAssignmentSubmissionState(courseId, assignmentId, {
        ...(res.result?.submission || {}),
        isSubmitted: true
      });
      // 全コース強制再フェッチによるモーダル閉じ待ちを排除し、バックグラウンドで対象コースのみ非同期同期
      loadAllAssignments(false);
      if (state.materialsCourseId && String(state.materialsCourseId) === String(courseId)) {
        loadCourseMaterialsGrouped(state.materialsCourseId, true);
      }
      setTimeout(() => {
        closeAssignmentModal();
      }, 600);
    } else {
      throw new Error(res.error || '提出に失敗しました');
    }
  } catch (err) {
    console.error('Submission failed:', err);
    showToast(`提出エラー: ${err.message}`, 'error');
    progressContainer.classList.remove('active');
    submitBtn.disabled = false;
  } finally {
    if (progressTimer) clearInterval(progressTimer);
    state.isSubmitting = false;
  }
}

// 2. テキスト記述入力提出
async function executeTextSubmission() {
  if (!state.currentModalAssignment || state.isSubmitting) return;

  const textBody = document.getElementById('modal-text-entry-body').value.trim();
  const commentText = document.getElementById('modal-text-comment').value.trim();

  if (!textBody) {
    showToast('提出する本文テキストを入力してください', 'error');
    return;
  }

  const assignment = state.currentModalAssignment;
  const courseId = assignment.courseId;
  const assignmentId = assignment.id;
  const submitBtn = document.getElementById('btn-execute-text-submit');

  state.isSubmitting = true;
  submitBtn.disabled = true;
  const origHtml = submitBtn.innerHTML;
  submitBtn.innerHTML = '<span>送信中...</span>';

  try {
    const res = await api.post(`/api/courses/${courseId}/assignments/${assignmentId}/submit-text`, {
      submissionType: 'online_text_entry',
      body: textBody,
      commentText
    });

    if (res.success) {
      showToast('テキスト課題の提出が完了しました', 'success');
      triggerConfetti();
      syncAssignmentSubmissionState(courseId, assignmentId, {
        ...(res.submission || {}),
        body: textBody,
        isSubmitted: true
      });
      loadAllAssignments(false);
      if (state.materialsCourseId && String(state.materialsCourseId) === String(courseId)) {
        loadCourseMaterialsGrouped(state.materialsCourseId, true);
      }
      setTimeout(() => {
        closeAssignmentModal();
      }, 600);
    } else {
      throw new Error(res.error || '提出に失敗しました');
    }
  } catch (err) {
    console.error('Text submission failed:', err);
    showToast(`提出エラー: ${err.message}`, 'error');
  } finally {
    state.isSubmitting = false;
    submitBtn.disabled = false;
    submitBtn.innerHTML = origHtml;
  }
}

// 3. Web URL提出
async function executeUrlSubmission() {
  if (!state.currentModalAssignment || state.isSubmitting) return;

  const inputUrl = document.getElementById('modal-url-entry-url').value.trim();
  const commentText = document.getElementById('modal-url-comment').value.trim();

  if (!inputUrl) {
    showToast('提出先URLを入力してください', 'error');
    return;
  }

  if (!inputUrl.startsWith('http://') && !inputUrl.startsWith('https://')) {
    showToast('URLは http:// または https:// で入力してください', 'error');
    return;
  }

  const assignment = state.currentModalAssignment;
  const courseId = assignment.courseId;
  const assignmentId = assignment.id;
  const submitBtn = document.getElementById('btn-execute-url-submit');

  state.isSubmitting = true;
  submitBtn.disabled = true;
  const origHtml = submitBtn.innerHTML;
  submitBtn.innerHTML = '<span>送信中...</span>';

  try {
    const res = await api.post(`/api/courses/${courseId}/assignments/${assignmentId}/submit-text`, {
      submissionType: 'online_url',
      url: inputUrl,
      commentText
    });

    if (res.success) {
      showToast('URL課題の提出が完了しました', 'success');
      triggerConfetti();
      syncAssignmentSubmissionState(courseId, assignmentId, {
        ...(res.submission || {}),
        url: inputUrl,
        isSubmitted: true
      });
      loadAllAssignments(false);
      if (state.materialsCourseId && String(state.materialsCourseId) === String(courseId)) {
        loadCourseMaterialsGrouped(state.materialsCourseId, true);
      }
      setTimeout(() => {
        closeAssignmentModal();
      }, 600);
    } else {
      throw new Error(res.error || '提出に失敗しました');
    }
  } catch (err) {
    console.error('URL submission failed:', err);
    showToast(`提出エラー: ${err.message}`, 'error');
  } finally {
    state.isSubmitting = false;
    submitBtn.disabled = false;
    submitBtn.innerHTML = origHtml;
  }
}

// 授業回（モジュール）ごとの資料表示
const matCourseSelectEl = document.getElementById('material-course-select');
if (matCourseSelectEl) {
  matCourseSelectEl.addEventListener('change', (e) => {
    state.materialsCourseId = e.target.value;
    updateMaterialsCourseHeader(e.target.value);
    loadCourseMaterialsGrouped(e.target.value);
  });
}

// 講義資料画面の初期化イベント（リアルタイム検索 & すべて折りたたむ）
let areAllModulesCollapsed = false;
function setupMaterialsViewEvents() {
  const toggleAllBtn = document.getElementById('btn-toggle-all-modules');
  const toggleAllLabel = document.getElementById('btn-toggle-all-label');

  if (toggleAllBtn) {
    toggleAllBtn.addEventListener('click', () => {
      areAllModulesCollapsed = !areAllModulesCollapsed;
      const container = document.getElementById('grouped-modules-container');
      if (container) container.classList.add('bulk-toggling');
      document.querySelectorAll('.module-group').forEach(grp => {
        grp.classList.toggle('collapsed', areAllModulesCollapsed);
      });
      if (toggleAllLabel) {
        toggleAllLabel.textContent = areAllModulesCollapsed ? 'すべて展開する' : 'すべて折りたたむ';
      }
      if (container) {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => container.classList.remove('bulk-toggling'));
        });
      }
    });
  }

  const searchInput = document.getElementById('materials-search-input');
  const clearBtn = document.getElementById('btn-clear-materials-search');

  if (searchInput) {
    const debouncedFilter = debounce((q) => {
      filterMaterialsInDom(q);
    }, 120);

    searchInput.addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase().trim();
      if (clearBtn) clearBtn.style.display = q ? 'block' : 'none';
      debouncedFilter(q);
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      clearBtn.style.display = 'none';
      filterMaterialsInDom('');
    });
  }
}

function filterMaterialsInDom(query) {
  const container = document.getElementById('grouped-modules-container');
  const groups = container?._groups || document.querySelectorAll('.module-group');
  groups.forEach(group => {
    const titleText = group._titleLower !== undefined
      ? group._titleLower
      : (group.querySelector('.module-group-title span')?.textContent.toLowerCase() || '');
    const titleMatches = !query || titleText.includes(query);
    const cards = group._cards || group.querySelectorAll('.module-file-card');
    let hasMatch = false;

    cards.forEach(card => {
      let matches = titleMatches;
      if (!matches) {
        const searchStr = card._searchStr !== undefined
          ? card._searchStr
          : `${card.querySelector('.module-file-title')?.textContent || ''} ${card.querySelector('.module-file-meta')?.textContent || ''} ${card.dataset.searchExtra || ''}`.toLowerCase();
        matches = searchStr.includes(query);
      }
      card.style.display = matches ? 'flex' : 'none';
      if (matches) hasMatch = true;
    });

    group.style.display = (!query || hasMatch || titleMatches) ? 'block' : 'none';
    if (query && hasMatch) {
      group.classList.remove('collapsed');
    }
  });
}

// クライアント側講義資料キャッシュ管理 (バッテリー節約 & 即時ゼロディレイ表示)
const CLIENT_MATERIALS_CACHE_TTL = 60 * 60 * 1000; // 60分間有効
const CLIENT_MATERIALS_FRESH_TTL = 15 * 60 * 1000; // 15分間は完全最新（追加検証不要でバッテリー保護）
const MAX_MATERIALS_IN_MEMORY = 12; // メモリ肥大化を防ぐ上限件数
const MAX_MATERIALS_IN_STORAGE = 12; // localStorage肥大化を防ぐ最大保存科目数

function getCachedMaterialsEntry(courseId) {
  if (!courseId) return null;
  const cacheKey = String(courseId);

  // 1. インメモリキャッシュ（LRU順序を更新）
  if (state.materialsCache.has(cacheKey)) {
    const entry = state.materialsCache.get(cacheKey);
    const data = (entry && entry.data) ? entry.data : entry;
    const time = (entry && entry.timestamp) ? entry.timestamp : 0;
    if (data && (Date.now() - time < CLIENT_MATERIALS_CACHE_TTL)) {
      state.materialsCache.delete(cacheKey);
      state.materialsCache.set(cacheKey, entry);
      return { data, timestamp: time };
    }
    state.materialsCache.delete(cacheKey);
  }

  // 2. ローカルストレージ (アプリ再起動後も即座に0msで描画可能・二重書き込み廃止)
  try {
    const raw = localStorage.getItem(`horizon_materials_${cacheKey}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.data && (Date.now() - (parsed.timestamp || 0) < CLIENT_MATERIALS_CACHE_TTL)) {
        if (state.materialsCache.size >= MAX_MATERIALS_IN_MEMORY) {
          const oldestKey = state.materialsCache.keys().next().value;
          if (oldestKey) state.materialsCache.delete(oldestKey);
        }
        state.materialsCache.set(cacheKey, parsed);
        return { data: parsed.data, timestamp: parsed.timestamp || 0 };
      }
      localStorage.removeItem(`horizon_materials_${cacheKey}`);
    }
  } catch (_) {}

  return null;
}

function getCachedMaterials(courseId) {
  const entry = getCachedMaterialsEntry(courseId);
  return entry ? entry.data : null;
}

function pruneMaterialsLocalStorage(maxEntries = MAX_MATERIALS_IN_STORAGE) {
  try {
    const entries = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith('horizon_materials_') || k.startsWith('canvas_horizon_materials_'))) {
        let ts = 0;
        try {
          const raw = localStorage.getItem(k);
          const m = raw && raw.match(/"timestamp":(\d+)/);
          if (m) ts = Number(m[1]) || 0;
        } catch (_) {}
        entries.push({ key: k, ts });
      }
    }
    if (entries.length <= maxEntries) return;
    entries.sort((a, b) => a.ts - b.ts);
    const excess = entries.length - maxEntries;
    for (let i = 0; i < excess; i++) {
      localStorage.removeItem(entries[i].key);
    }
  } catch (_) {}
}

function setCachedMaterials(courseId, modules) {
  if (!courseId || !Array.isArray(modules)) return;
  const cacheKey = String(courseId);
  const entry = { data: modules, timestamp: Date.now() };

  // Map の LRU 制御: すでに存在していれば削除して末尾に再挿入
  if (state.materialsCache.has(cacheKey)) {
    state.materialsCache.delete(cacheKey);
  } else if (state.materialsCache.size >= MAX_MATERIALS_IN_MEMORY) {
    // 最も古いエントリを破棄してメモリリーク・肥大化を完全防止
    const oldestKey = state.materialsCache.keys().next().value;
    if (oldestKey) state.materialsCache.delete(oldestKey);
  }
  state.materialsCache.set(cacheKey, entry);

  const serialized = JSON.stringify(entry);
  try {
    localStorage.setItem(`horizon_materials_${cacheKey}`, serialized);
    pruneMaterialsLocalStorage(MAX_MATERIALS_IN_STORAGE);
  } catch (err) {
    // QuotaExceededError 発生時は古い科目キャッシュを自動パージ
    try {
      pruneMaterialsLocalStorage(Math.max(2, Math.floor(MAX_MATERIALS_IN_STORAGE / 2)));
      localStorage.setItem(`horizon_materials_${cacheKey}`, serialized);
    } catch (_) {
      try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k && (k.startsWith('horizon_materials_') || k.startsWith('canvas_horizon_materials_'))) {
            localStorage.removeItem(k);
          }
        }
        localStorage.setItem(`horizon_materials_${cacheKey}`, serialized);
      } catch (__) {}
    }
  }
}

// 特定コースの講義資料クライアントキャッシュ（メモリ＋localStorage）を即時破棄
function invalidateCourseMaterialsCache(courseId) {
  if (!courseId) return;
  const cacheKey = String(courseId);
  state.materialsCache.delete(cacheKey);
  try {
    localStorage.removeItem(`horizon_materials_${cacheKey}`);
  } catch (_) {}
}

// 課題提出・ステータス変更を全画面（ダッシュボード・講義資料・サイドバー）へ即時反映
function syncAssignmentSubmissionState(courseId, assignmentId, submissionObj = {}) {
  if (!assignmentId) return;
  const cidStr = courseId ? String(courseId) : '';
  const aidStr = String(assignmentId);
  const isSub = Boolean(submissionObj.isSubmitted);
  const isGrd = Boolean(submissionObj.isGraded);

  let dashboardChanged = false;
  if (Array.isArray(state.allAssignments)) {
    state.allAssignments.forEach(a => {
      if (String(a.id) === aidStr && (!cidStr || !a.courseId || String(a.courseId) === cidStr)) {
        if (a.isSubmitted !== isSub || a.isGraded !== isGrd) {
          dashboardChanged = true;
        }
        a.isSubmitted = isSub;
        if (isGrd) a.isGraded = true;
        a.submission = {
          ...(a.submission || {}),
          ...submissionObj
        };
      }
    });
  }

  const updateModulesItems = (modules) => {
    let changed = false;
    if (!Array.isArray(modules)) return false;
    modules.forEach(mod => {
      (mod.items || []).forEach(it => {
        if (it.type === 'Assignment' && (String(it.assignmentId) === aidStr || String(it.contentId) === aidStr || String(it.id) === aidStr)) {
          if (it.isSubmitted !== isSub || it.isGraded !== isGrd) {
            changed = true;
          }
          it.isSubmitted = isSub;
          if (isGrd) it.isGraded = true;
          it.submission = {
            ...(it.submission || {}),
            ...submissionObj
          };
        }
      });
    });
    return changed;
  };

  const currentMatChanged = updateModulesItems(state.groupedMaterials);
  if (cidStr) {
    const cachedMods = getCachedMaterials(cidStr);
    if (cachedMods) {
      updateModulesItems(cachedMods);
      setCachedMaterials(cidStr, cachedMods);
    }
  }

  if (dashboardChanged) {
    renderAssignmentsList();
    renderSidebarCourses(state.courses);
  } else {
    updateAssignmentMetrics();
    renderSidebarCourses(state.courses);
  }

  if (currentMatChanged && state.activeView === 'materials' && Array.isArray(state.groupedMaterials)) {
    renderGroupedMaterials(state.groupedMaterials);
  }
}

// 重複フェッチおよび同時通信を防ぐ Promise プール（バッテリー節約）
const inFlightMaterialsRequests = new Map();

async function fetchMaterialsApi(courseId, forceRefresh = false) {
  const reqKey = `${courseId}_${forceRefresh}`;
  if (inFlightMaterialsRequests.has(reqKey)) {
    return inFlightMaterialsRequests.get(reqKey);
  }

  const p = (async () => {
    try {
      return await api.get(`/api/courses/${courseId}/materials-grouped?refresh=${forceRefresh}`);
    } finally {
      inFlightMaterialsRequests.delete(reqKey);
    }
  })();

  inFlightMaterialsRequests.set(reqKey, p);
  return p;
}

// 科目ホバー時の事前先読み（スマートバックグラウンドフェッチ・バッテリーセーバー時はスキップ）
async function prefetchCourseMaterials(courseId) {
  if (!courseId) return;
  const isSaving = document.body.classList.contains('battery-saver');
  if (isSaving) return; // 省電力モード時は先読みを控える

  const targetId = String(courseId);
  if (getCachedMaterials(targetId)) return; // 既にキャッシュがあれば何もしない

  try {
    const res = await fetchMaterialsApi(targetId, false);
    if (res && res.success && res.modules) {
      setCachedMaterials(targetId, res.modules);
    }
  } catch (_) {}
}

async function loadCourseMaterialsGrouped(courseId, forceRefresh = false) {
  if (!courseId) return;
  const container = document.getElementById('grouped-modules-container');
  const targetId = String(courseId);
  state.materialsCourseId = targetId;
  updateMaterialsCourseHeader(targetId);

  const cachedEntry = getCachedMaterialsEntry(targetId);
  const isBatterySaving = document.body.classList.contains('battery-saver');
  const now = Date.now();

  // 1. キャッシュが存在する場合: 0msで即座にパッと描画！（長時間のスピナー待機ゼロ）
  if (cachedEntry && cachedEntry.data) {
    state.groupedMaterials = cachedEntry.data;
    renderGroupedMaterials(cachedEntry.data);

    // キャッシュが新鮮 (15分以内) または省電力モード時はバックグラウンド通信を行わない（バッテリー最優先保護）
    const isFresh = (now - cachedEntry.timestamp < CLIENT_MATERIALS_FRESH_TTL);
    if (!forceRefresh && (isFresh || isBatterySaving)) {
      return;
    }

    // 古いキャッシュの検証または強制更新時は、画面を消さずにバックグラウンドで最新データを取得（SWR）
    try {
      const res = await fetchMaterialsApi(targetId, forceRefresh);
      if (String(state.materialsCourseId) !== targetId) return;

      if (res && res.success && res.modules) {
        // 軽量な高速変更検知（長大な2重JSON.stringifyの前に件数・ID・提出状態を比較）
        let isSame = Array.isArray(cachedEntry.data) && cachedEntry.data.length === res.modules.length;
        if (isSame) {
          for (let i = 0; i < res.modules.length; i++) {
            const oldMod = cachedEntry.data[i];
            const newMod = res.modules[i];
            const oldItems = oldMod?.items || [];
            const newItems = newMod?.items || [];
            if (!oldMod || oldMod.id !== newMod.id || oldMod.name !== newMod.name || oldMod.isLocked !== newMod.isLocked || oldMod.unlockAt !== newMod.unlockAt || oldItems.length !== newItems.length) {
              isSame = false;
              break;
            }
            for (let j = 0; j < newItems.length; j++) {
              const oi = oldItems[j];
              const ni = newItems[j];
              if (oi.id !== ni.id || oi.title !== ni.title || oi.isSubmitted !== ni.isSubmitted || oi.isGraded !== ni.isGraded || oi.isLocked !== ni.isLocked || oi.unlockAt !== ni.unlockAt || oi.lockAt !== ni.lockAt || oi.lockExplanation !== ni.lockExplanation) {
                isSame = false;
                break;
              }
            }
            if (!isSame) break;
          }
        }
        setCachedMaterials(targetId, res.modules);
        if (!isSame) {
          state.groupedMaterials = res.modules;
          renderGroupedMaterials(res.modules);
        }
      }
    } catch (_) {
      // SWR検証に失敗しても既存のキャッシュ画面をそのまま保つ
    }
    return;
  }

  // 2. キャッシュが全くない初アクセス時のみスピナーを表示
  container.innerHTML = `
    <div class="materials-center-loading">
      <div class="spinner-ring"></div>
      <span class="materials-center-text">講義資料を同期中...</span>
    </div>
  `;

  try {
    const res = await fetchMaterialsApi(targetId, forceRefresh);
    // 通信中にユーザーが別科目に切り替えていた場合は古い結果を適用しない
    if (String(state.materialsCourseId) !== targetId) return;

    if (res && res.success && res.modules) {
      state.groupedMaterials = res.modules;
      setCachedMaterials(targetId, res.modules);
      renderGroupedMaterials(res.modules);
    }
  } catch (err) {
    if (String(state.materialsCourseId) !== targetId) return;
    const fallback = getCachedMaterials(targetId);
    if (fallback) {
      state.groupedMaterials = fallback;
      renderGroupedMaterials(fallback);
      showToast('最新資料の取得に失敗したため、キャッシュを表示しています', 'info');
    } else {
      container.innerHTML = `<div style="color: var(--status-urgent); padding: 24px; font-weight: 600;">資料取得エラー: ${utils.escapeHtml(err.message)}</div>`;
    }
  }
}

// モジュール内の保存対象（通常ファイル・外部PDF/動画・課題説明文内の埋め込みPDF/動画・ページ参照）を集約
function collectModuleSavableItems(m, courseId = state.materialsCourseId) {
  const fileItems = [];
  const videoItems = [];
  const mediaObjectItems = [];
  const pageItems = [];

  const seenFileKeys = new Set();
  const seenYtIds = new Set();
  const seenMediaObjIds = new Set();

  const addFile = (entry) => {
    if (!entry || (!entry.id && !entry.url)) return;
    const key = entry.id ? `id:${entry.id}` : `url:${entry.url}`;
    if (seenFileKeys.has(key)) return;
    seenFileKeys.add(key);
    fileItems.push(entry);
  };

  const addVideo = (entry) => {
    if (!entry || !entry.url) return;
    const ytId = entry.ytId || utils.extractYouTubeVideoId(entry.url);
    if (!ytId || seenYtIds.has(ytId)) return;
    seenYtIds.add(ytId);
    videoItems.push({ url: entry.url, title: entry.title || 'YouTube動画', ytId });
  };

  const addMediaObject = (entry) => {
    if (!entry || !entry.entryId || seenMediaObjIds.has(entry.entryId)) return;
    seenMediaObjIds.add(entry.entryId);
    mediaObjectItems.push(entry);
  };

  const mergeHtmlMedia = (html, defaultCourseId, fallbackPrefix) => {
    if (!html) return;
    const extracted = utils.extractSavableMediaFromHtml(html, { defaultCourseId, fallbackPrefix });
    extracted.files.forEach(addFile);
    extracted.videos.forEach(addVideo);
    extracted.mediaObjects.forEach(addMediaObject);
  };

  const currentCourseIdStr = String(courseId || '');

  (m.items || []).forEach(it => {
    const isItemLocked = Boolean(it.isLocked || it.lockedForUser || m.isLocked);
    if (isItemLocked) return;

    const itemCourseId = it.courseId || courseId;
    const extUrl = it.externalUrl || it.url || it.htmlUrl;
    const ytId = utils.extractYouTubeVideoId(extUrl);

    if (it.type === 'File') {
      addFile({
        id: it.id,
        name: utils.normalizeFileName(it.displayName || it.filename || it.title, 'download'),
        url: it.url,
        courseId: itemCourseId
      });
    } else if (ytId) {
      addVideo({
        url: extUrl,
        title: it.displayName || it.title,
        ytId
      });
    } else if (it.type === 'ExternalUrl' && /\.(pdf|zip|docx?|pptx?|xlsx?|csv|txt|mp4|mov|mkv|webm|m4v|m4a|mp3|png|jpe?g)(?:[?#]|$)/i.test(extUrl || '')) {
      addFile({
        id: it.id || null,
        name: utils.normalizeFileName(it.displayName || it.title, 'download'),
        url: extUrl,
        courseId: itemCourseId
      });
    } else if (it.type === 'Assignment') {
      let desc = it.description || '';
      if (!desc && Array.isArray(state.allAssignments)) {
        const titleTrim = String(it.title || '').trim();
        const matched = state.allAssignments.find(a => {
          const sameCourse = !currentCourseIdStr || !a.courseId || String(a.courseId) === currentCourseIdStr;
          if (!sameCourse) return false;
          return (
            (it.contentId && String(a.id) === String(it.contentId)) ||
            (it.assignmentId && String(a.id) === String(it.assignmentId)) ||
            (it.id && String(a.id) === String(it.id)) ||
            (a.name && a.name.trim() === titleTrim)
          );
        });
        if (matched && matched.description) desc = matched.description;
      }
      mergeHtmlMedia(desc, itemCourseId, it.title);
    } else if (it.type === 'Page') {
      if (it.body) {
        mergeHtmlMedia(it.body, itemCourseId, it.title);
      } else if (it.pageUrl && itemCourseId) {
        pageItems.push({ courseId: itemCourseId, pageUrl: it.pageUrl, title: it.title });
      }
    } else if (it.type === 'Discussion' || it.type === 'DiscussionTopic') {
      if (it.description || it.body) {
        mergeHtmlMedia(it.description || it.body, itemCourseId, it.title);
      }
    }
  });

  return { fileItems, videoItems, mediaObjectItems, pageItems };
}

// 収集した資料（埋め込みメディアオブジェクト・ページ内資料を含む）を解決して一括保存
async function resolveAndDownloadSavableItems(savable, title, folderName, { resolvePages = false } = {}) {
  const fileItems = [...(savable.fileItems || [])];
  const videoItems = [...(savable.videoItems || [])];
  const mediaObjects = [...(savable.mediaObjectItems || [])];

  const seenFileKeys = new Set(fileItems.map(f => (f.id ? `id:${f.id}` : `url:${f.url}`)));
  const seenYtIds = new Set(videoItems.map(v => v.ytId || utils.extractYouTubeVideoId(v.url)).filter(Boolean));
  const seenMediaObjIds = new Set(mediaObjects.map(mo => mo.entryId));

  const addFile = (entry) => {
    if (!entry || (!entry.id && !entry.url)) return;
    const key = entry.id ? `id:${entry.id}` : `url:${entry.url}`;
    if (seenFileKeys.has(key)) return;
    seenFileKeys.add(key);
    fileItems.push(entry);
  };

  const addVideo = (entry) => {
    if (!entry || !entry.url) return;
    const ytId = entry.ytId || utils.extractYouTubeVideoId(entry.url);
    if (!ytId || seenYtIds.has(ytId)) return;
    seenYtIds.add(ytId);
    videoItems.push({ url: entry.url, title: entry.title || 'YouTube動画', ytId });
  };

  if (resolvePages && Array.isArray(savable.pageItems) && savable.pageItems.length > 0) {
    await Promise.all(savable.pageItems.map(async (p) => {
      try {
        const res = await api.get(`/api/courses/${p.courseId}/pages/${encodeURIComponent(p.pageUrl)}`);
        if (res && res.success && res.page && res.page.body && !res.page.lockedForUser) {
          const extracted = utils.extractSavableMediaFromHtml(res.page.body, {
            defaultCourseId: p.courseId,
            fallbackPrefix: res.page.title || p.title
          });
          extracted.files.forEach(addFile);
          extracted.videos.forEach(addVideo);
          extracted.mediaObjects.forEach(mo => {
            if (!seenMediaObjIds.has(mo.entryId)) {
              seenMediaObjIds.add(mo.entryId);
              mediaObjects.push(mo);
            }
          });
        }
      } catch (_) {}
    }));
  }

  if (mediaObjects.length > 0) {
    await Promise.all(mediaObjects.map(async (mo) => {
      try {
        const res = await api.get(`/api/media/resolve?entryId=${encodeURIComponent(mo.entryId)}&courseId=${encodeURIComponent(mo.courseId || '')}`);
        if (res && res.success && (res.streamUrl || res.url)) {
          let name = utils.normalizeFileName(mo.title || res.title || `講義メディア (${mo.entryId})`, `講義メディア (${mo.entryId})`);
          if (!utils.extractCleanExtension(name)) name += '.mp4';
          addFile({
            id: null,
            name,
            url: res.streamUrl || res.url,
            courseId: mo.courseId
          });
        }
      } catch (_) {}
    }));
  }

  const promises = [];
  if (fileItems.length > 0) {
    promises.push(downloadFilesToFolder(fileItems, title, folderName));
  }
  videoItems.forEach(v => {
    promises.push(downloadYouTubeVideo(v.url, v.title));
  });
  await Promise.all(promises);
}

function renderGroupedMaterials(modules) {
  const container = document.getElementById('grouped-modules-container');
  container.innerHTML = '';
  container._groups = [];

  // コンテナ単位のイベントデリゲーション（カードごとの大量のイベントリスナー登録を排除してメモリと初期描画時間を削減）
  if (!container._delegatedClickBound) {
    container._delegatedClickBound = true;
    container.addEventListener('click', (e) => {
      const card = e.target.closest('.module-file-card');
      if (card && typeof card._onCardClick === 'function') {
        card._onCardClick(e);
      }
    });
  }

  if (modules.length === 0) {
    container.innerHTML = `
      <div class="empty-state-card">
        <div class="empty-state-icon">
          <svg width="26" height="26" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
        </div>
        <div class="empty-state-title">公開された講義資料はありません</div>
        <div class="empty-state-sub">この科目のモジュールにはまだPDFや資料が追加されていないか、非公開に設定されています。</div>
      </div>
    `;
    return;
  }

  // 検索入力欄があれば値を引き継いでフィルタ
  const searchInput = document.getElementById('materials-search-input');
  const currentQuery = searchInput ? searchInput.value.toLowerCase().trim() : '';

  const fragment = document.createDocumentFragment();
  modules.forEach(m => {
    const group = document.createElement('div');
    group.className = 'module-group';
    group._titleLower = String(m.name || '').toLowerCase();
    group._cards = [];
    container._groups.push(group);

    const savable = collectModuleSavableItems(m, state.materialsCourseId);
    const totalSavable = savable.fileItems.length + savable.videoItems.length + savable.mediaObjectItems.length;

    group.innerHTML = `
      <div class="module-group-header">
        <div class="module-group-title">
          <svg class="module-chevron" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M19 9l-7 7-7-7"/></svg>
          <span>${m.name}</span>
          <span class="module-items-badge">${m.items.length}件</span>
        </div>
        ${totalSavable > 0 ? `
          <button class="action-chip-btn action-download btn-zip-module">
            <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
            この回の資料を保存 (${totalSavable}件)
          </button>
        ` : ''}
      </div>
      <div class="module-files-grid"></div>
    `;

    // モジュールヘッダーのクリックによるアコーディオン開閉
    const header = group.querySelector('.module-group-header');
    header.addEventListener('click', (e) => {
      // 資料保存ボタンをクリックした場合は開閉させない
      if (e.target.closest('.btn-zip-module')) return;
      group.classList.toggle('collapsed');
    });

    if (totalSavable > 0) {
      const zipBtn = group.querySelector('.btn-zip-module');
      zipBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const origContent = zipBtn.innerHTML;
        zipBtn.disabled = true;
        zipBtn.innerHTML = `
          <svg class="spin" width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
          準備中...
        `;
        try {
          await resolveAndDownloadSavableItems(savable, `${m.name} 資料`, m.name, { resolvePages: true });
        } finally {
          zipBtn.disabled = false;
          zipBtn.innerHTML = origContent;
        }
      });
    }

    const grid = group.querySelector('.module-files-grid');

    m.items.forEach(it => {
      const isFile = it.type === 'File';
      const isPage = it.type === 'Page';
      const isAssignment = it.type === 'Assignment';
      const isDiscussion = it.type === 'Discussion' || it.type === 'DiscussionTopic';
      const isExternal = it.type === 'ExternalUrl' || it.type === 'ExternalTool';
      const isQuiz = it.type === 'Quiz';

      const title = utils.normalizeFileName(it.displayName || it.filename || it.title, '資料');
      const rawExt = utils.extractCleanExtension(it.filename) || utils.extractCleanExtension(it.displayName) || utils.extractCleanExtension(title) || utils.extractCleanExtension(it.url);
      const isKnownNonPdf = ['.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.zip', '.mp4', '.mov', '.png', '.jpg', '.jpeg', '.csv', '.txt'].includes(rawExt);

      const fileCategory = isFile ? utils.classifyFile(it.filename || it.displayName || title || it.url, it.contentType) : 'unknown';
      // PDF判定: classifyFileでpdf、またはMIMEがpdf、またはファイル名に.pdf、またはFile種別で明示的な非PDF拡張子がない（日本の大学講義資料の特性をカバー）
      const isPdf = isFile && (
        fileCategory === 'pdf' ||
        it.contentType === 'application/pdf' ||
        rawExt === '.pdf' ||
        (!isKnownNonPdf && (!it.contentType || it.contentType === 'application/octet-stream'))
      );
      const isPreviewableFile = isFile && (isPdf || utils.isPreviewableCategory(fileCategory));

      // 提出状況および対応する課題情報の解決
      let isAssignmentSubmitted = false;
      let matchingAssign = null;
      if (isAssignment) {
        const currentCourseIdStr = String(it.courseId || state.materialsCourseId || '');
        matchingAssign = (state.allAssignments || []).find(a => {
          const sameCourse = !currentCourseIdStr || !a.courseId || String(a.courseId) === currentCourseIdStr;
          if (!sameCourse) return false;
          return (
            (it.contentId && String(a.id) === String(it.contentId)) ||
            (it.assignmentId && String(a.id) === String(it.assignmentId)) ||
            (it.id && String(a.id) === String(it.id)) ||
            (a.name && a.name.trim() === title.trim())
          );
        }) || null;

        const assignTargetId = matchingAssign?.id || it.assignmentId || it.contentId || it.id;
        const subObj = matchingAssign?.submission || it.submission || null;
        const subState = String(subObj?.workflowState || subObj?.workflow_state || '').toLowerCase();

        isAssignmentSubmitted = Boolean(
          it.isSubmitted ||
          it.isGraded ||
          matchingAssign?.isSubmitted ||
          matchingAssign?.isGraded ||
          isAssignmentManuallyCompleted(assignTargetId) ||
          subState === 'submitted' ||
          subState === 'graded' ||
          subState === 'pending_review' ||
          subState === 'complete' ||
          Boolean(subObj?.submittedAt || subObj?.submitted_at) ||
          (typeof subObj?.attempt === 'number' && subObj.attempt > 0) ||
          (Array.isArray(subObj?.attachments) && subObj.attachments.length > 0)
        );
      }

      const effectiveUnlockAt = it.unlockAt || matchingAssign?.unlockAt || (m.unlockAt && new Date(m.unlockAt).getTime() > Date.now() ? m.unlockAt : null);
      const effectiveLockAt = it.lockAt || matchingAssign?.lockAt || null;
      const isLockedItem = Boolean(
        it.isLocked ||
        it.lockedForUser ||
        matchingAssign?.isLocked ||
        m.isLocked ||
        (effectiveUnlockAt && new Date(effectiveUnlockAt).getTime() > Date.now()) ||
        (effectiveLockAt && new Date(effectiveLockAt).getTime() <= Date.now()) ||
        (m.unlockAt && new Date(m.unlockAt).getTime() > Date.now())
      );

      const effectiveLockExplanation = it.lockExplanation || matchingAssign?.lockExplanation || (m.isLocked ? `所属モジュール「${m.name}」がロックされています` : null);
      const lockTooltip = isLockedItem ? utils.formatLockTooltip({
        unlockAt: effectiveUnlockAt,
        lockAt: effectiveLockAt,
        dueAt: it.dueAt || matchingAssign?.dueAt || null,
        lockExplanation: effectiveLockExplanation
      }) : '';

      const card = document.createElement('div');
      card.className = `module-file-card${isLockedItem ? ' is-locked-item' : ''}`;
      if (isLockedItem && lockTooltip) {
        card.title = lockTooltip;
      }

      const extUrl = it.externalUrl || it.url || it.htmlUrl;
      const ytId = utils.extractYouTubeVideoId(extUrl);

      // アイコンの選定
      let iconHtml = '';
      let iconClass = 'other';

      if (isPdf) {
        iconClass = 'pdf';
        iconHtml = '<svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"/></svg>';
      } else if (isQuiz) {
        iconClass = 'quiz';
        iconHtml = '<svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>';
      } else if (isPage || isDiscussion) {
        iconClass = 'page';
        iconHtml = '<svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"/></svg>';
      } else if (isAssignment) {
        iconClass = isAssignmentSubmitted ? 'assignment-submitted' : 'assignment';
        iconHtml = '<svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>';
      } else if (ytId) {
        iconClass = 'video';
        iconHtml = '<svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>';
      } else if (isExternal) {
        iconClass = 'other';
        iconHtml = '<svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/></svg>';
      } else {
        iconClass = 'other';
        iconHtml = '<svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>';
      }

      // サブテキストの表示（締切・配点・種別）
      let metaHtml = '';
      if (isAssignment) {
        const assignData = matchingAssign || it;
        const dueAt = assignData.dueAt;
        const pointsPossible = assignData.pointsPossible;
        const pointsText = (typeof pointsPossible === 'number') ? `${pointsPossible}点` : '';
        const dueText = dueAt ? utils.formatDate(dueAt) : null;
        const isLockedAssign = Boolean(isLockedItem || matchingAssign?.isLocked);

        if (isAssignmentSubmitted || isLockedAssign) {
          const parts = [];
          if (dueText) parts.push(`締切: ${dueText}`);
          if (pointsText) parts.push(pointsText);
          metaHtml = parts.length > 0 ? `<span>${parts.join(' ・ ')}</span>` : `<span>課題</span>`;
        } else if (dueText) {
          const urgency = utils.getDueUrgency(dueAt, false);
          const chipClass = urgency.level === 'urgent' ? 'due-urgent' : 'due-normal';
          metaHtml = `<span class="meta-chip ${chipClass}">締切: ${dueText}</span>${pointsText ? `<span>${pointsText}</span>` : ''}`;
        } else if (pointsText) {
          metaHtml = `<span>配点: ${pointsText}</span>`;
        } else {
          metaHtml = `<span>課題</span>`;
        }
      } else if (isQuiz) {
        metaHtml = `<span>小テスト</span>`;
      } else if (isDiscussion) {
        metaHtml = `<span>ディスカッション</span>`;
      } else if (isPage) {
        metaHtml = `<span>ノート</span>`;
      } else if (ytId) {
        metaHtml = `<span>動画</span>`;
      } else if (isFile) {
        const ext = isPdf ? 'PDF' : utils.getFileExt(it.filename || it.displayName || title, it.contentType, isPdf);
        metaHtml = `<span>${ext}${it.size ? ` ・ ${utils.formatBytes(it.size)}` : ''}</span>`;
      } else {
        metaHtml = `<span>リンク</span>`;
      }

      // アクションボタンの生成（シンプル＆クリーン）
      let actionHtml = '';
      if (isFile) {
        if (isLockedItem) {
          actionHtml = `
            <span class="action-chip-btn action-locked" title="${utils.escapeHtml(lockTooltip)}">
              <svg class="btn-icon" width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/></svg>
              <span>ロック</span>
            </span>
          `;
        } else {
          actionHtml = `
            <button type="button" class="action-chip-btn action-download btn-file-direct-save">
              <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
              <span>保存</span>
            </button>
          `;
        }
      } else if (isQuiz) {
        if (isLockedItem) {
          actionHtml = `
            <span class="action-chip-btn action-locked" title="${utils.escapeHtml(lockTooltip)}">
              <svg class="btn-icon" width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/></svg>
              <span>ロック</span>
            </span>
          `;
        } else {
          actionHtml = `
            <span class="action-chip-btn action-quiz btn-open-quiz-direct">
              <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/></svg>
              <span>回答</span>
            </span>
          `;
        }
      } else if (isPage || isDiscussion) {
        if (isLockedItem) {
          actionHtml = `
            <span class="action-chip-btn action-locked" title="${utils.escapeHtml(lockTooltip)}">
              <svg class="btn-icon" width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/></svg>
              <span>ロック</span>
            </span>
          `;
        } else {
          actionHtml = `
            <span class="action-chip-btn action-view">
              <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
              <span>閲覧</span>
            </span>
          `;
        }
      } else if (isAssignment) {
        if (isAssignmentSubmitted) {
          actionHtml = `
            <span class="action-chip-btn action-submitted">
              <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M5 13l4 4L19 7"/></svg>
              <span>提出済</span>
            </span>
          `;
        } else if (isLockedItem || matchingAssign?.isLocked) {
          actionHtml = `
            <span class="action-chip-btn action-locked" title="${utils.escapeHtml(lockTooltip)}">
              <svg class="btn-icon" width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/></svg>
              <span>ロック</span>
            </span>
          `;
        } else {
          actionHtml = `
            <span class="action-chip-btn action-submit">
              <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
              <span>提出</span>
            </span>
          `;
        }
      } else if (ytId) {
        actionHtml = `
          <button type="button" class="action-chip-btn action-download btn-yt-dl-trigger">
            <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
            <span>保存</span>
          </button>
        `;
      } else if (isExternal) {
        actionHtml = `
          <span class="action-chip-btn action-external">
            <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/></svg>
            <span>開く</span>
          </span>
        `;
      }

      if (ytId) {
        card.dataset.searchExtra = 'youtube video 動画';
      }

      card.innerHTML = `
        <div class="module-file-left">
          <div class="module-file-icon ${iconClass}">
            ${iconHtml}
          </div>
          <div class="module-file-info">
            <div class="module-file-title-wrap">
              <span class="module-file-title">${title}</span>
            </div>
            <div class="module-file-meta">
              ${metaHtml}
            </div>
          </div>
        </div>
        <div class="module-file-actions">
          ${actionHtml}
        </div>
      `;

      // 検索用文字列を事前計算してインメモリ保持（キー入力時のDOM再走査を排除）
      const plainMeta = metaHtml.replace(/<[^>]+>/g, ' ');
      card._searchStr = `${title} ${plainMeta} ${card.dataset.searchExtra || ''}`.toLowerCase();
      group._cards.push(card);

      // カード全体のクリックハンドラ（コンテナの単一リスナーからイベント委譲で呼び出し）
      card._onCardClick = (e) => {
        // 単体ファイルの「保存」ボタンをクリックした時は直接ダウンロードフォルダ保存
        const fileDirectSaveBtn = e.target.closest('.btn-file-direct-save');
        if (fileDirectSaveBtn) {
          e.stopPropagation();
          e.preventDefault();
          if (isLockedItem) {
            openLockedItemDetailModal(it, { moduleUnlockAt: m.unlockAt, moduleName: m.name });
            return;
          }
          downloadSingleFile({
            id: it.id,
            url: it.url,
            name: title,
            courseId: it.courseId || state.materialsCourseId
          });
          return;
        }

        // YouTubeの保存ボタンクリック時はダウンロード処理のみ実行
        const ytDlTrigger = e.target.closest('.btn-yt-dl-trigger');
        if (ytDlTrigger) {
          e.stopPropagation();
          e.preventDefault();
          downloadYouTubeVideo(it.externalUrl || it.url || it.htmlUrl, title);
          return;
        }

        // 直接回答ボタンクリック時も伝播停止してブラウザを開く
        const quizDirectBtn = e.target.closest('.btn-open-quiz-direct');
        if (quizDirectBtn) {
          e.stopPropagation();
          e.preventDefault();
          if (isLockedItem) {
            openLockedItemDetailModal(it, { moduleUnlockAt: m.unlockAt, moduleName: m.name });
            return;
          }
          const quizUrl = it.htmlUrl || it.url;
          if (quizUrl) utils.openExternalUrl(quizUrl);
          return;
        }

        // ロック中のアイテムをクリックした時：詳細案内モーダルを開く
        if (isLockedItem) {
          if (isAssignment) {
            const assignData = matchingAssign ? {
              ...matchingAssign,
              isLocked: true,
              unlockAt: matchingAssign.unlockAt || it.unlockAt || m.unlockAt || null,
              lockAt: matchingAssign.lockAt || it.lockAt || null,
              description: matchingAssign.description || it.description || '',
              lockExplanation: matchingAssign.lockExplanation || it.lockExplanation || (m.isLocked ? `モジュール「${m.name}」がロックされています` : null),
              htmlUrl: matchingAssign.htmlUrl || it.htmlUrl || it.url || ''
            } : {
              id: it.assignmentId || it.contentId || it.id,
              courseId: it.courseId || state.materialsCourseId,
              name: title,
              courseName: getSelectedCourseName(),
              submissionTypes: it.submissionTypes || ['online_upload'],
              isSubmitted: isAssignmentSubmitted,
              isLocked: true,
              unlockAt: it.unlockAt || m.unlockAt || null,
              lockAt: it.lockAt || null,
              dueAt: it.dueAt,
              pointsPossible: it.pointsPossible,
              description: it.description || '',
              lockExplanation: it.lockExplanation || (m.isLocked ? `モジュール「${m.name}」がロックされています` : null),
              htmlUrl: it.htmlUrl || it.url || '',
              submission: it.submission
            };
            openAssignmentModal(assignData);
            return;
          }

          // ファイル、小テスト、講義ノート、ディスカッション、外部リンク等すべてのロック中項目
          openLockedItemDetailModal(it, { moduleUnlockAt: m.unlockAt, moduleName: m.name });
          return;
        }

        if (ytId) {
          openYouTubeModal(ytId, title, it.externalUrl || it.url || it.htmlUrl);
          return;
        }

        if (isPreviewableFile && (it.id || it.url)) {
          const previewUrl = it.id
            ? `/api/files/download?id=${it.id}&courseId=${it.courseId || state.materialsCourseId || ''}&inline=true&name=${encodeURIComponent(title)}`
            : `/api/files/download?url=${encodeURIComponent(it.url)}&courseId=${it.courseId || state.materialsCourseId || ''}&inline=true&name=${encodeURIComponent(title)}`;
          openPdfPreviewModal(previewUrl, title, it.id, it.courseId || state.materialsCourseId);
        } else if (isFile) {
          downloadSingleFile({
            id: it.id,
            url: it.url,
            name: title,
            courseId: it.courseId || state.materialsCourseId
          });
        } else if (isQuiz) {
          const quizUrl = it.htmlUrl || it.url;
          if (e.target.classList.contains('btn-open-quiz-direct')) {
            if (quizUrl) {
              utils.openExternalUrl(quizUrl);
              return;
            }
          }
          const existing = state.allAssignments.find(a => 
            (it.contentId && String(a.id) === String(it.contentId)) ||
            (it.id && String(a.id) === String(it.id)) ||
            (a.name === title)
          );
          if (existing) {
            openAssignmentModal(existing);
          } else {
            openAssignmentModal({
              id: it.contentId || it.id,
              courseId: state.materialsCourseId,
              name: title,
              courseName: getSelectedCourseName(),
              submissionTypes: ['online_quiz'],
              htmlUrl: quizUrl,
              lockExplanation: it.lockExplanation || null
            });
          }
        } else if (isPage && it.pageUrl) {
          openPageModal(state.materialsCourseId, it.pageUrl, title, it);
        } else if (isDiscussion) {
          openDiscussionModal(state.materialsCourseId, it.topicId || it.contentId || it.id, title, it);
        } else if (isAssignment) {
          const assignData = matchingAssign ? {
            ...matchingAssign,
            isLocked: Boolean(matchingAssign.isLocked || it.isLocked || it.lockedForUser),
            unlockAt: matchingAssign.unlockAt || it.unlockAt || null,
            lockAt: matchingAssign.lockAt || it.lockAt || null,
            description: matchingAssign.description || it.description || '',
            lockExplanation: matchingAssign.lockExplanation || it.lockExplanation || null,
            htmlUrl: matchingAssign.htmlUrl || it.htmlUrl || it.url || ''
          } : {
            id: it.assignmentId || it.contentId || it.id,
            courseId: it.courseId || state.materialsCourseId,
            name: title,
            courseName: getSelectedCourseName(),
            submissionTypes: it.submissionTypes || ['online_upload'],
            isSubmitted: isAssignmentSubmitted,
            isLocked: Boolean(it.isLocked || it.lockedForUser),
            unlockAt: it.unlockAt || null,
            lockAt: it.lockAt || null,
            dueAt: it.dueAt,
            pointsPossible: it.pointsPossible,
            description: it.description || '',
            lockExplanation: it.lockExplanation || null,
            htmlUrl: it.htmlUrl || it.url || '',
            submission: it.submission
          };
          openAssignmentModal(assignData);
        } else if (isExternal && (it.externalUrl || it.url || it.htmlUrl)) {
          utils.openExternalUrl(it.externalUrl || it.url || it.htmlUrl);
        }
      };

      grid.appendChild(card);
    });

    fragment.appendChild(group);
  });

  container.appendChild(fragment);

  if (currentQuery) {
    filterMaterialsInDom(currentQuery);
  }
}

// ロック中コンテンツ専用詳細モーダル（ファイル・小テスト・ノート・外部リンク等）
function openLockedItemDetailModal(item, context = {}) {
  const modal = document.getElementById('page-modal');
  if (!modal) return;

  const title = item.displayName || item.title || item.filename || item.name || 'コンテンツ';
  const targetKey = `locked-detail:${item.id || title}`;
  modalNav.beforeOpen('page-modal', targetKey);

  currentPageModalCourseId = item.courseId || state.materialsCourseId;
  const titleEl = document.getElementById('page-modal-title');
  const catEl = document.getElementById('page-modal-category-label');
  const bodyEl = document.getElementById('page-modal-body');
  const extBtn = document.getElementById('page-modal-external-btn');

  let typeLabel = '講義資料';
  if (item.type === 'File') typeLabel = 'ファイル';
  else if (item.type === 'Quiz') typeLabel = '小テスト';
  else if (item.type === 'Page') typeLabel = '講義ノート';
  else if (item.type === 'Discussion' || item.type === 'DiscussionTopic') typeLabel = 'ディスカッション';
  else if (item.type === 'ExternalUrl' || item.type === 'ExternalTool') typeLabel = '外部リソース';

  if (catEl) {
    catEl.textContent = `🔒 ロック中 (${typeLabel})`;
  }
  if (titleEl) {
    titleEl.textContent = title;
  }

  const htmlUrl = item.htmlUrl || item.externalUrl || (item.url && !item.url.startsWith('/api/') ? item.url : null);
  if (extBtn) {
    if (htmlUrl) {
      extBtn.href = htmlUrl;
      extBtn.style.display = 'inline-flex';
    } else {
      extBtn.style.display = 'none';
    }
  }

  const unlockAt = item.unlockAt || context.moduleUnlockAt || null;
  const lockAt = item.lockAt || null;
  const dueAt = item.dueAt || null;
  const lockExplanation = item.lockExplanation || (context.moduleName ? `所属モジュール「${context.moduleName}」が現在ロックされています。` : null);

  if (bodyEl) {
    bodyEl.dataset.pageKey = targetKey;
    bodyEl.innerHTML = renderLockedContentNotice(lockExplanation, htmlUrl, { unlockAt, lockAt, dueAt });
    setupContentLinks(bodyEl, item.courseId || state.materialsCourseId);
  }

  modal.classList.add('open');
  modalNav.syncBackButtons();
}

// ページコンテンツ表示モーダル
async function openPageModal(courseId, pageUrl, fallbackTitle, itemMeta = null) {
  let cleanSlug = String(pageUrl || '');
  try {
    cleanSlug = decodeURIComponent(cleanSlug);
  } catch (_) {}

  const targetKey = `page:${courseId}:${cleanSlug || fallbackTitle}`;
  modalNav.beforeOpen('page-modal', targetKey);

  currentPageModalCourseId = courseId;
  const modal = document.getElementById('page-modal');
  const titleEl = document.getElementById('page-modal-title');
  const catEl = document.getElementById('page-modal-category-label');
  const bodyEl = document.getElementById('page-modal-body');
  const extBtn = document.getElementById('page-modal-external-btn');

  if (catEl) catEl.textContent = '講義ノート・連絡';
  titleEl.textContent = fallbackTitle || '講義ノート';
  if (extBtn) {
    if (itemMeta?.htmlUrl) {
      extBtn.href = itemMeta.htmlUrl;
      extBtn.style.display = 'inline-flex';
    } else {
      extBtn.style.display = 'none';
    }
  }
  if (bodyEl) bodyEl.dataset.pageKey = targetKey;
  bodyEl.innerHTML = '<div style="color: var(--text-muted); padding: 20px;">本文を読み込み中...</div>';
  modal.classList.add('open');
  modalNav.syncBackButtons();

  try {
    const res = await api.get(`/api/courses/${courseId}/pages/${encodeURIComponent(cleanSlug)}`);
    if (res.success && res.page) {
      titleEl.textContent = res.page.title || fallbackTitle || '講義ノート';
      const htmlUrl = res.page.htmlUrl || itemMeta?.htmlUrl || null;
      if (extBtn) {
        if (htmlUrl) {
          extBtn.href = htmlUrl;
          extBtn.style.display = 'inline-flex';
        } else {
          extBtn.style.display = 'none';
        }
      }

      if (res.page.body && res.page.body.trim()) {
        bodyEl.innerHTML = utils.formatHtmlWithLinks(res.page.body);
        setupContentLinks(bodyEl, courseId);
      } else if (res.page.lockedForUser || res.page.lockExplanation || itemMeta?.lockExplanation || itemMeta?.isLocked) {
        bodyEl.innerHTML = renderLockedContentNotice(
          res.page.lockExplanation || itemMeta?.lockExplanation || 'このページは現在ロックされているか公開期間外です。',
          htmlUrl,
          {
            unlockAt: res.page.unlockAt || itemMeta?.unlockAt || null,
            lockAt: res.page.lockAt || itemMeta?.lockAt || null
          }
        );
        setupContentLinks(bodyEl, courseId);
      } else {
        bodyEl.innerHTML = '<p style="color: var(--text-muted);">本文がありません。</p>';
      }
    } else {
      throw new Error(res.error || 'ページ内容の取得に失敗しました');
    }
  } catch (err) {
    if (itemMeta?.lockExplanation || itemMeta?.isLocked) {
      bodyEl.innerHTML = renderLockedContentNotice(itemMeta.lockExplanation, itemMeta.htmlUrl, {
        unlockAt: itemMeta.unlockAt || null,
        lockAt: itemMeta.lockAt || null
      });
      setupContentLinks(bodyEl, courseId);
    } else {
      bodyEl.innerHTML = `<div style="color: var(--status-urgent); padding: 16px;">ページ取得エラー: ${utils.escapeHtml(err.message)}</div>`;
    }
  }
}

// ディスカッション表示モーダル
async function openDiscussionModal(courseId, topicId, fallbackTitle, itemMeta = null) {
  const targetKey = `discussion:${courseId}:${topicId}`;
  modalNav.beforeOpen('page-modal', targetKey);

  currentPageModalCourseId = courseId;
  const modal = document.getElementById('page-modal');
  const titleEl = document.getElementById('page-modal-title');
  const catEl = document.getElementById('page-modal-category-label');
  const bodyEl = document.getElementById('page-modal-body');
  const extBtn = document.getElementById('page-modal-external-btn');

  if (catEl) catEl.textContent = 'ディスカッション';
  titleEl.textContent = fallbackTitle || 'ディスカッション';
  if (extBtn) extBtn.style.display = 'none';
  if (bodyEl) bodyEl.dataset.pageKey = targetKey;
  bodyEl.innerHTML = '<div style="color: var(--text-muted); padding: 20px;">内容を読み込み中...</div>';
  modal.classList.add('open');
  modalNav.syncBackButtons();

  try {
    const res = await api.get(`/api/courses/${courseId}/discussions/${encodeURIComponent(topicId)}`);
    if (res.success && res.discussion) {
      titleEl.textContent = res.discussion.title || fallbackTitle || 'ディスカッション';
      const htmlUrl = res.discussion.htmlUrl || res.discussion.url || itemMeta?.htmlUrl || null;
      if (extBtn && htmlUrl) {
        extBtn.href = htmlUrl;
        extBtn.style.display = 'inline-flex';
      }
      if (res.discussion.body && res.discussion.body.trim()) {
        bodyEl.innerHTML = utils.formatHtmlWithLinks(res.discussion.body);
        setupContentLinks(bodyEl, courseId);
      } else if (res.discussion.lockedForUser || res.discussion.lockExplanation || itemMeta?.lockExplanation || itemMeta?.isLocked) {
        bodyEl.innerHTML = renderLockedContentNotice(
          res.discussion.lockExplanation || itemMeta?.lockExplanation || 'このディスカッションは現在ロックされているか公開期間外です。',
          htmlUrl,
          {
            unlockAt: res.discussion.unlockAt || itemMeta?.unlockAt || null,
            lockAt: res.discussion.lockAt || itemMeta?.lockAt || null
          }
        );
        setupContentLinks(bodyEl, courseId);
      } else {
        bodyEl.innerHTML = '<p style="color: var(--text-muted);">本文がありません。</p>';
      }
    } else {
      throw new Error(res.error || 'ディスカッションの取得に失敗しました');
    }
  } catch (err) {
    if (itemMeta?.lockExplanation || itemMeta?.isLocked) {
      bodyEl.innerHTML = renderLockedContentNotice(itemMeta.lockExplanation, itemMeta.htmlUrl, {
        unlockAt: itemMeta.unlockAt || null,
        lockAt: itemMeta.lockAt || null
      });
      setupContentLinks(bodyEl, courseId);
    } else {
      bodyEl.innerHTML = `<div style="color: var(--status-urgent); padding: 16px;">取得エラー: ${utils.escapeHtml(err.message)}</div>`;
    }
  }
}

function closePageModal(preserveNav = false) {
  const modal = document.getElementById('page-modal');
  const bodyEl = document.getElementById('page-modal-body');
  if (modal) modal.classList.remove('open');

  // 講義ノート内の動画・音声・iframe等の完全停止とメモリ解放
  if (bodyEl) {
    if (preserveNav) {
      // 画面スタックに残す場合は一時停止（音声停止・CPU浪費防止）
      cleanupMediaAndResources(bodyEl, false);
    } else {
      // 完全に閉じる場合は動画バッファ・GPUリソース・DOMツリーを完全解放
      cleanupMediaAndResources(bodyEl, true);
      bodyEl.innerHTML = '';
      delete bodyEl.dataset.pageKey;
      currentPageModalCourseId = null;
    }
  }

  if (!preserveNav) {
    modalNav.clearStack();
  }
}

document.getElementById('page-modal-close-btn').addEventListener('click', () => closePageModal());

const pageExtBtn = document.getElementById('page-modal-external-btn');
if (pageExtBtn) {
  pageExtBtn.addEventListener('click', (e) => {
    e.preventDefault();
    const href = pageExtBtn.getAttribute('href');
    if (href && href !== '#') utils.openExternalUrl(href);
  });
}

document.getElementById('page-modal').addEventListener('click', (e) => {
  if (e.target.id === 'page-modal') closePageModal();
});

// ファイル・動画の一括保存（科目全体）
document.getElementById('btn-download-all-zip').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const allFiles = [];
  const allVideos = [];
  const allMediaObjects = [];
  const allPages = [];
  const seenFileKeys = new Set();
  const seenYtIds = new Set();
  const seenMediaObjIds = new Set();

  state.groupedMaterials.forEach(m => {
    const savable = collectModuleSavableItems(m, state.materialsCourseId);
    savable.fileItems.forEach(f => {
      const key = f.id ? `id:${f.id}` : `url:${f.url}`;
      if (!seenFileKeys.has(key)) {
        seenFileKeys.add(key);
        allFiles.push(f);
      }
    });
    savable.videoItems.forEach(v => {
      const ytId = v.ytId || utils.extractYouTubeVideoId(v.url);
      if (ytId && !seenYtIds.has(ytId)) {
        seenYtIds.add(ytId);
        allVideos.push(v);
      }
    });
    savable.mediaObjectItems.forEach(mo => {
      if (!seenMediaObjIds.has(mo.entryId)) {
        seenMediaObjIds.add(mo.entryId);
        allMediaObjects.push(mo);
      }
    });
    allPages.push(...savable.pageItems);
  });

  if (allFiles.length === 0 && allVideos.length === 0 && allMediaObjects.length === 0 && allPages.length === 0) return;

  const courseName = getSelectedCourseName() || '講義資料';

  const origHtml = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `
    <svg class="spin" width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
    準備中...
  `;
  try {
    await resolveAndDownloadSavableItems(
      { fileItems: allFiles, videoItems: allVideos, mediaObjectItems: allMediaObjects, pageItems: allPages },
      `${courseName} 全講義資料`,
      courseName,
      { resolvePages: true }
    );
  } finally {
    btn.disabled = false;
    btn.innerHTML = origHtml;
  }
});

// アプリ内 PDF・マルチ形式ファイルプレビューモーダル（PDF.jsカスタムビューア・デフォルト2ページ表示・設定記憶・動的メモリ解放対応）
let currentPdfFile = null;
let pdfSpinnerTimer = null;

const PDFJS_CDN_VERSION = '6.5.438';
const DEFAULT_PDF_VIEWER_PREFS = Object.freeze({
  pageMode: 'two-page', // 'two-page' (デフォルト2ページ表示) | 'single' (1ページ表示)
  coverPage: false,     // 2ページ表示時に1ページ目を表紙として単独表示するか
  zoomMode: 'fit-page', // 'fit-page' | 'fit-width' | 'custom'
  scale: 1.0            // zoomMode === 'custom' のときの倍率
});

function normalizePdfViewerPrefs(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const pageMode = (src.pageMode === 'single' || src.pageMode === 'two-page')
    ? src.pageMode
    : DEFAULT_PDF_VIEWER_PREFS.pageMode;
  const coverPage = typeof src.coverPage === 'boolean'
    ? src.coverPage
    : DEFAULT_PDF_VIEWER_PREFS.coverPage;
  const zoomMode = (src.zoomMode === 'fit-page' || src.zoomMode === 'fit-width' || src.zoomMode === 'custom')
    ? src.zoomMode
    : DEFAULT_PDF_VIEWER_PREFS.zoomMode;
  const parsedScale = Number(src.scale);
  const scale = Number.isFinite(parsedScale)
    ? Math.min(4.0, Math.max(0.4, Math.round(parsedScale * 100) / 100))
    : DEFAULT_PDF_VIEWER_PREFS.scale;
  return { pageMode, coverPage, zoomMode, scale };
}

function loadPdfViewerPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PDF_VIEWER_PREFS);
    if (!raw) return { ...DEFAULT_PDF_VIEWER_PREFS };
    return normalizePdfViewerPrefs(JSON.parse(raw));
  } catch (_) {
    return { ...DEFAULT_PDF_VIEWER_PREFS };
  }
}

function savePdfViewerPrefs(partial) {
  const current = loadPdfViewerPrefs();
  const next = normalizePdfViewerPrefs({ ...current, ...(partial || {}) });
  try {
    localStorage.setItem(STORAGE_KEY_PDF_VIEWER_PREFS, JSON.stringify(next));
  } catch (_) {}
  return next;
}

function buildPdfPageSpreads(numPages, pageMode = 'two-page', coverPage = false) {
  const total = Math.max(0, Math.floor(Number(numPages) || 0));
  if (total === 0) return [];
  if (pageMode === 'single' || total === 1) {
    const rows = [];
    for (let p = 1; p <= total; p++) rows.push([p]);
    return rows;
  }
  const rows = [];
  let start = 1;
  if (coverPage) {
    rows.push([1]);
    start = 2;
  }
  for (let p = start; p <= total; p += 2) {
    if (p + 1 <= total) rows.push([p, p + 1]);
    else rows.push([p]);
  }
  return rows;
}

function computePdfRenderScale({ viewportWidth, viewportHeight, pageWidth, pageHeight, pageMode, numPages, zoomMode, customScale }) {
  const safeW = Math.max(200, Number(viewportWidth) || 900);
  const safeH = Math.max(200, Number(viewportHeight) || 680);
  const pw = Math.max(1, Number(pageWidth) || 595);
  const ph = Math.max(1, Number(pageHeight) || 842);

  if (zoomMode === 'custom') {
    const s = Number(customScale);
    return Number.isFinite(s) ? Math.min(4.0, Math.max(0.4, s)) : 1.0;
  }

  const cols = (pageMode === 'two-page' && (Number(numPages) || 1) > 1) ? 2 : 1;
  const padX = 4;
  const padY = 8;
  const gap = cols === 2 ? 6 : 0;
  const fitWidth = (safeW - padX - gap) / (pw * cols);
  if (zoomMode === 'fit-width') {
    return Math.min(4.0, Math.max(0.25, fitWidth));
  }
  const fitHeight = (safeH - padY) / ph;
  return Math.min(4.0, Math.max(0.25, Math.min(fitWidth, fitHeight)));
}

const MAX_PDF_CANVAS_PIXELS = 4_500_000;

const pdfViewer = {
  libPromise: null,
  pdfDoc: null,
  pdfWorker: null,
  loadingTask: null,
  engine: 'native', // 'native' (Windows Direct2D GPU省電力) | 'pdfjs' (文字選択・フォールバック)
  nativeSupported: true,
  nativeKey: null,
  nativePageSizes: [],
  nativePageSpans: new Map(),
  currentUrl: null,
  currentFileMeta: null,
  loadToken: 0,
  numPages: 0,
  currentPage: 1,
  rotation: 0,
  basePageWidth: 595,
  basePageHeight: 842,
  effectiveScale: 1.0,
  prefs: loadPdfViewerPrefs(),
  renderedPages: new Set(),
  inFlightPages: new Set(),
  pendingRenderQueue: new Set(),
  intersectingPages: new Set(),
  pageProxies: new Map(),
  renderTasks: new Map(),
  textLayerTasks: new Map(),
  pageSlotMap: new Map(),
  observer: null,
  resizeObserver: null,
  resizeTimer: null,
  zoomTimer: null,
  scrollRaf: null,
  optionsOpen: false,
  searchOpen: false,
  searchQuery: '',
  searchMatches: [],
  searchMatchesByPage: new Map(),
  activeSearchIndex: -1,
  searchToken: 0,
  searchDebounceTimer: null,
  controlsBound: false,

  isDocumentOpen() {
    return Boolean(this.pdfDoc || (this.engine === 'native' && this.nativeKey && this.numPages > 0));
  },

  async ensureLib() {
    if (!this.libPromise) {
      this.libPromise = import('/vendor/pdfjs/pdf.min.mjs').then((lib) => {
        if (lib?.GlobalWorkerOptions) {
          lib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
        }
        return lib;
      }).catch((err) => {
        this.libPromise = null;
        throw err;
      });
    }
    return this.libPromise;
  },

  setOptionsPopoverOpen(open) {
    const next = Boolean(open);
    this.optionsOpen = next;
    const popover = document.getElementById('pdf-options-popover');
    const trigger = document.getElementById('pdf-view-options-btn');
    if (popover) popover.hidden = !next;
    if (trigger) {
      trigger.setAttribute('aria-expanded', next ? 'true' : 'false');
      trigger.classList.toggle('active', next);
    }
  },

  bindControls() {
    if (this.controlsBound) return;
    this.controlsBound = true;

    const prevBtn = document.getElementById('pdf-prev-page-btn');
    const nextBtn = document.getElementById('pdf-next-page-btn');
    const pageInput = document.getElementById('pdf-page-input');
    const singleBtn = document.getElementById('pdf-mode-single-btn');
    const twoBtn = document.getElementById('pdf-mode-two-btn');
    const zoomOutBtn = document.getElementById('pdf-zoom-out-btn');
    const zoomLabelBtn = document.getElementById('pdf-zoom-label');
    const zoomInBtn = document.getElementById('pdf-zoom-in-btn');
    const fitPageBtn = document.getElementById('pdf-fit-page-btn');
    const fitWidthBtn = document.getElementById('pdf-fit-width-btn');
    const searchBtn = document.getElementById('pdf-search-btn');
    const searchInput = document.getElementById('pdf-search-input');
    const searchPrevBtn = document.getElementById('pdf-search-prev-btn');
    const searchNextBtn = document.getElementById('pdf-search-next-btn');
    const searchCloseBtn = document.getElementById('pdf-search-close-btn');
    const rotateBtn = document.getElementById('pdf-rotate-btn');
    const optionsBtn = document.getElementById('pdf-view-options-btn');
    const optionsPopover = document.getElementById('pdf-options-popover');
    const engineNativeBtn = document.getElementById('pdf-engine-native-btn');
    const engineTextBtn = document.getElementById('pdf-engine-text-btn');
    const host = document.getElementById('pdf-viewer-host');

    if (prevBtn) prevBtn.addEventListener('click', () => this.stepSpread(-1));
    if (nextBtn) nextBtn.addEventListener('click', () => this.stepSpread(1));
    if (engineNativeBtn) engineNativeBtn.addEventListener('click', () => this.switchEngine('native'));
    if (engineTextBtn) engineTextBtn.addEventListener('click', () => this.switchEngine('pdfjs'));

    if (optionsBtn) {
      optionsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setOptionsPopoverOpen(!this.optionsOpen);
      });
    }

    if (optionsPopover) {
      optionsPopover.addEventListener('click', (e) => {
        e.stopPropagation();
      });
    }

    document.addEventListener('click', (e) => {
      if (!this.optionsOpen) return;
      const target = e.target;
      if (target && typeof target.closest === 'function' && target.closest('.pdf-options-wrap')) {
        return;
      }
      this.setOptionsPopoverOpen(false);
    });

    if (pageInput) {
      const commitPage = () => {
        const val = parseInt(pageInput.value, 10);
        if (Number.isFinite(val) && this.numPages > 0) {
          const target = Math.min(this.numPages, Math.max(1, val));
          this.scrollToPage(target, true);
        } else {
          pageInput.value = String(this.currentPage || 1);
        }
      };
      pageInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitPage();
          pageInput.blur();
        }
      });
      pageInput.addEventListener('blur', commitPage);
    }

    if (singleBtn) {
      singleBtn.addEventListener('click', () => this.updatePrefs({ pageMode: 'single' }));
    }
    if (twoBtn) {
      twoBtn.addEventListener('click', () => this.updatePrefs({ pageMode: 'two-page' }));
    }

    if (zoomOutBtn) zoomOutBtn.addEventListener('click', () => this.stepZoom(-0.15));
    if (zoomLabelBtn) zoomLabelBtn.addEventListener('click', () => this.updatePrefs({ zoomMode: 'custom', scale: 1.0 }));
    if (zoomInBtn) zoomInBtn.addEventListener('click', () => this.stepZoom(0.15));
    if (fitPageBtn) fitPageBtn.addEventListener('click', () => this.updatePrefs({ zoomMode: 'fit-page' }));
    if (fitWidthBtn) fitWidthBtn.addEventListener('click', () => this.updatePrefs({ zoomMode: 'fit-width' }));

    if (rotateBtn) {
      rotateBtn.addEventListener('click', () => {
        if (!this.isDocumentOpen()) return;
        this.rotation = (this.rotation + 90) % 360;
        this.rebuildLayout(this.currentPage);
      });
    }

    if (searchBtn) {
      searchBtn.addEventListener('click', () => {
        if (!this.isDocumentOpen()) return;
        if (this.searchOpen) this.closeSearch();
        else this.openSearch();
      });
    }

    if (searchInput) {
      searchInput.addEventListener('input', () => {
        const val = searchInput.value || '';
        if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer);
        this.searchDebounceTimer = setTimeout(() => {
          this.searchDebounceTimer = null;
          this.performSearch(val);
        }, 120);
      });
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (this.searchDebounceTimer) {
            clearTimeout(this.searchDebounceTimer);
            this.searchDebounceTimer = null;
          }
          const val = searchInput.value || '';
          if (val !== this.searchQuery) {
            this.performSearch(val);
          } else {
            this.stepSearchMatch(e.shiftKey ? -1 : 1);
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.closeSearch();
        }
      });
    }

    if (searchPrevBtn) searchPrevBtn.addEventListener('click', () => this.stepSearchMatch(-1));
    if (searchNextBtn) searchNextBtn.addEventListener('click', () => this.stepSearchMatch(1));
    if (searchCloseBtn) searchCloseBtn.addEventListener('click', () => this.closeSearch());

    if (host) {
      host.addEventListener('scroll', () => {
        if (this.scrollRaf) return;
        this.scrollRaf = requestAnimationFrame(() => {
          this.scrollRaf = null;
          this.syncCurrentPageFromScroll();
        });
      }, { passive: true });

      host.addEventListener('wheel', (e) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          this.stepZoom(e.deltaY < 0 ? 0.12 : -0.12, true);
        }
      }, { passive: false });

      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => {
          if (!this.isDocumentOpen()) return;
          if (this.prefs.zoomMode === 'custom') return;
          if (this.resizeTimer) clearTimeout(this.resizeTimer);
          this.resizeTimer = setTimeout(() => {
            this.resizeTimer = null;
            if (this.isDocumentOpen() && this.prefs.zoomMode !== 'custom') {
              this.rebuildLayout(this.currentPage);
            }
          }, 120);
        });
        this.resizeObserver.observe(host);
      }
    }

    document.addEventListener('keydown', (e) => {
      const modal = document.getElementById('pdf-modal');
      if (!modal || !modal.classList.contains('open') || !this.isDocumentOpen()) return;

      if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        e.stopPropagation();
        this.openSearch();
        return;
      }

      if (e.key === 'Escape' && this.searchOpen) {
        e.preventDefault();
        e.stopPropagation();
        this.closeSearch();
        return;
      }

      const activeTag = (document.activeElement?.tagName || '').toLowerCase();
      if (activeTag === 'input' || activeTag === 'textarea') return;

      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        this.stepSpread(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        this.stepSpread(-1);
      } else if ((e.ctrlKey || e.metaKey) && (e.key === '+' || e.key === '=')) {
        e.preventDefault();
        this.stepZoom(0.15);
      } else if ((e.ctrlKey || e.metaKey) && e.key === '-') {
        e.preventDefault();
        this.stepZoom(-0.15);
      } else if ((e.ctrlKey || e.metaKey) && e.key === '0') {
        e.preventDefault();
        this.updatePrefs({ zoomMode: 'fit-page' });
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'r' || e.key === 'R')) {
        e.preventDefault();
        this.rotation = (this.rotation + 90) % 360;
        this.rebuildLayout(this.currentPage);
      }
    });
  },

  syncToolbarUI() {
    const singleBtn = document.getElementById('pdf-mode-single-btn');
    const twoBtn = document.getElementById('pdf-mode-two-btn');
    const fitPageBtn = document.getElementById('pdf-fit-page-btn');
    const fitWidthBtn = document.getElementById('pdf-fit-width-btn');
    const zoomLabel = document.getElementById('pdf-zoom-label');
    const pageInput = document.getElementById('pdf-page-input');
    const pageTotal = document.getElementById('pdf-page-total');
    const prevBtn = document.getElementById('pdf-prev-page-btn');
    const nextBtn = document.getElementById('pdf-next-page-btn');
    const engineNativeBtn = document.getElementById('pdf-engine-native-btn');
    const engineTextBtn = document.getElementById('pdf-engine-text-btn');
    const engineSection = document.getElementById('pdf-engine-section');

    if (singleBtn) singleBtn.classList.toggle('active', this.prefs.pageMode === 'single');
    if (twoBtn) twoBtn.classList.toggle('active', this.prefs.pageMode === 'two-page');
    if (fitPageBtn) fitPageBtn.classList.toggle('active', this.prefs.zoomMode === 'fit-page');
    if (fitWidthBtn) fitWidthBtn.classList.toggle('active', this.prefs.zoomMode === 'fit-width');
    if (engineNativeBtn) engineNativeBtn.classList.toggle('active', this.engine === 'native');
    if (engineTextBtn) engineTextBtn.classList.toggle('active', this.engine === 'pdfjs');
    if (engineSection) engineSection.style.display = this.nativeSupported ? '' : 'none';
    if (zoomLabel) zoomLabel.textContent = `${Math.round((this.effectiveScale || 1) * 100)}%`;
    if (pageTotal) pageTotal.textContent = this.numPages > 0 ? String(this.numPages) : '-';
    if (pageInput && document.activeElement !== pageInput) {
      pageInput.value = String(this.currentPage || 1);
    }
    if (prevBtn) prevBtn.disabled = this.currentPage <= 1;
    if (nextBtn) nextBtn.disabled = this.numPages <= 0 || this.currentPage >= this.numPages;
  },

  async switchEngine(targetEngine) {
    if (targetEngine !== 'native' && targetEngine !== 'pdfjs') return;
    if (this.engine === targetEngine && this.isDocumentOpen()) {
      this.setOptionsPopoverOpen(false);
      return;
    }
    if (!this.currentUrl) return;
    const keepPage = this.currentPage || 1;
    const keepRotation = this.rotation || 0;
    const url = this.currentUrl;
    const meta = this.currentFileMeta;
    this.setOptionsPopoverOpen(false);
    await this.open(url, null, meta, {
      preferredEngine: targetEngine,
      startPage: keepPage,
      startRotation: keepRotation
    });
  },

  updatePrefs(partial, { debounced = false } = {}) {
    this.prefs = savePdfViewerPrefs(partial);
    if (this.prefs.zoomMode === 'custom') {
      this.effectiveScale = this.prefs.scale;
    }
    this.syncToolbarUI();
    if (!this.isDocumentOpen()) return;
    if (debounced) {
      if (this.zoomTimer) clearTimeout(this.zoomTimer);
      this.zoomTimer = setTimeout(() => {
        this.zoomTimer = null;
        if (this.isDocumentOpen()) this.rebuildLayout(this.currentPage);
      }, 90);
    } else {
      if (this.zoomTimer) {
        clearTimeout(this.zoomTimer);
        this.zoomTimer = null;
      }
      this.rebuildLayout(this.currentPage);
    }
  },

  stepZoom(delta, debounced = false) {
    const base = this.effectiveScale || this.prefs.scale || 1.0;
    const nextScale = Math.min(4.0, Math.max(0.4, Math.round((base + delta) * 100) / 100));
    this.updatePrefs({ zoomMode: 'custom', scale: nextScale }, { debounced });
  },

  stepSpread(direction) {
    if (!this.isDocumentOpen() || this.numPages <= 0) return;
    const spreads = buildPdfPageSpreads(this.numPages, this.prefs.pageMode, this.prefs.coverPage);
    let idx = spreads.findIndex(row => row.includes(this.currentPage));
    if (idx < 0) idx = 0;
    const nextIdx = Math.min(spreads.length - 1, Math.max(0, idx + direction));
    const targetPage = spreads[nextIdx][0];
    this.scrollToPage(targetPage, true);
  },

  scrollToPage(pageNum, smooth = false) {
    const slot = this.pageSlotMap.get(pageNum);
    const host = document.getElementById('pdf-viewer-host');
    if (!slot || !host) return;
    const row = slot.closest('.pdf-spread-row') || slot;
    const targetTop = Math.max(0, row.offsetTop - 4);
    host.scrollTo({ top: targetTop, behavior: smooth ? 'smooth' : 'auto' });
    this.currentPage = pageNum;
    this.syncToolbarUI();
    this.ensureVisiblePagesRendered();
  },

  normalizeSearchText(str) {
    return String(str || '')
      .replace(/\u3000/g, ' ')
      .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  },

  openSearch() {
    if (!this.isDocumentOpen()) return;
    this.searchOpen = true;
    this.setOptionsPopoverOpen(false);
    const bar = document.getElementById('pdf-search-bar');
    const input = document.getElementById('pdf-search-input');
    const btn = document.getElementById('pdf-search-btn');
    if (bar) bar.hidden = false;
    if (btn) btn.classList.add('active');
    if (input) {
      // PDF上でテキスト選択中なら検索欄に自動入力して即検索（Chrome/Edge互換の使い勝手）
      let selected = '';
      try {
        selected = (window.getSelection ? window.getSelection().toString() : '').trim().replace(/\s+/g, ' ');
      } catch (_) {}
      if (selected && selected.length <= 80 && selected !== input.value) {
        input.value = selected;
        this.performSearch(selected);
      }
      input.focus();
      input.select();
    }
    this.updateSearchUI();
  },

  clearSearchState() {
    this.searchToken++;
    if (this.searchDebounceTimer) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    this.searchQuery = '';
    this.searchMatches = [];
    this.searchMatchesByPage.clear();
    this.activeSearchIndex = -1;
    this.pageSlotMap.forEach((slot) => {
      slot.querySelectorAll('.pdf-search-layer').forEach((el) => el.remove());
    });
    this.updateSearchUI();
  },

  closeSearch() {
    this.searchOpen = false;
    const bar = document.getElementById('pdf-search-bar');
    const input = document.getElementById('pdf-search-input');
    const btn = document.getElementById('pdf-search-btn');
    if (bar) bar.hidden = true;
    if (btn) btn.classList.remove('active');
    if (input) input.value = '';
    this.clearSearchState();
    const host = document.getElementById('pdf-viewer-host');
    if (host && typeof host.focus === 'function') host.focus();
  },

  updateSearchUI() {
    const countEl = document.getElementById('pdf-search-count');
    const prevBtn = document.getElementById('pdf-search-prev-btn');
    const nextBtn = document.getElementById('pdf-search-next-btn');
    const total = this.searchMatches.length;
    const hasQuery = Boolean((this.searchQuery || '').trim());

    if (countEl) {
      if (!hasQuery) {
        countEl.textContent = '';
        countEl.classList.remove('no-match');
      } else if (total === 0) {
        countEl.textContent = '0件';
        countEl.classList.add('no-match');
      } else {
        const cur = Math.max(0, this.activeSearchIndex) + 1;
        countEl.textContent = `${cur} / ${total}`;
        countEl.classList.remove('no-match');
      }
    }
    if (prevBtn) prevBtn.disabled = total <= 0;
    if (nextBtn) nextBtn.disabled = total <= 0;
  },

  async performSearch(rawQuery) {
    const query = String(rawQuery || '').trim();
    const sToken = ++this.searchToken;
    this.searchQuery = query;
    this.searchMatches = [];
    this.searchMatchesByPage.clear();
    this.activeSearchIndex = -1;

    if (!query || !this.isDocumentOpen()) {
      this.pageSlotMap.forEach((slot) => {
        slot.querySelectorAll('.pdf-search-layer').forEach((el) => el.remove());
      });
      this.updateSearchUI();
      return;
    }

    let matches = [];
    if (this.engine === 'native' && this.nativeKey && typeof fetch === 'function') {
      try {
        const res = await fetch(`/api/pdf/native/search?key=${encodeURIComponent(this.nativeKey)}&q=${encodeURIComponent(query)}&max=300`);
        if (sToken !== this.searchToken) return;
        if (res.ok) {
          const data = await res.json();
          if (sToken !== this.searchToken) return;
          if (data && data.success && Array.isArray(data.matches)) {
            matches = data.matches;
          }
        }
      } catch (_) {}
    } else if (this.pdfDoc) {
      const normQ = this.normalizeSearchText(query);
      if (normQ) {
        for (let p = 1; p <= this.numPages; p++) {
          if (sToken !== this.searchToken) return;
          try {
            const page = await this.pdfDoc.getPage(p);
            const tc = await page.getTextContent();
            const fullText = this.normalizeSearchText((tc?.items || []).map((it) => it.str || '').join(' '));
            let pos = 0;
            while (pos < fullText.length) {
              const found = fullText.indexOf(normQ, pos);
              if (found < 0) break;
              matches.push({ page: p, text: query, rects: [] });
              if (matches.length >= 300) break;
              pos = found + Math.max(1, normQ.length);
            }
          } catch (_) {}
          if (matches.length >= 300) break;
        }
      }
    }

    if (sToken !== this.searchToken) return;

    this.searchMatches = matches;
    matches.forEach((m, idx) => {
      if (!this.searchMatchesByPage.has(m.page)) {
        this.searchMatchesByPage.set(m.page, []);
      }
      this.searchMatchesByPage.get(m.page).push({ matchIndex: idx, rects: m.rects || [] });
    });

    if (matches.length > 0) {
      let startIdx = matches.findIndex((m) => m.page >= (this.currentPage || 1));
      if (startIdx < 0) startIdx = 0;
      this.jumpToSearchMatch(startIdx);
    } else {
      this.applySearchHighlightsToAllRendered();
      this.updateSearchUI();
    }
  },

  stepSearchMatch(delta) {
    const total = this.searchMatches.length;
    if (total <= 0) return;
    const cur = this.activeSearchIndex < 0 ? 0 : this.activeSearchIndex;
    const next = (cur + delta + total) % total;
    this.jumpToSearchMatch(next);
  },

  jumpToSearchMatch(index) {
    const total = this.searchMatches.length;
    if (total <= 0) return;
    const clamped = ((index % total) + total) % total;
    this.activeSearchIndex = clamped;
    const target = this.searchMatches[clamped];
    this.updateSearchUI();
    if (target && target.page >= 1 && target.page <= this.numPages) {
      this.scrollToPage(target.page, true);
    }
    this.applySearchHighlightsToAllRendered();
    if (target && target.page) {
      const slot = this.pageSlotMap.get(target.page);
      const activeHit = slot && typeof slot.querySelector === 'function'
        ? slot.querySelector('.pdf-search-hit.active')
        : null;
      if (activeHit && typeof activeHit.scrollIntoView === 'function') {
        activeHit.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
      }
    }
  },

  applySearchHighlightsToPage(pageNum) {
    const slot = this.pageSlotMap.get(pageNum);
    if (!slot) return;
    const container = slot.querySelector('.pdf-page-stage') || slot;
    container.querySelectorAll('.pdf-search-layer').forEach((el) => el.remove());

    const pageMatches = this.searchMatchesByPage.get(pageNum);
    if (!pageMatches || pageMatches.length === 0) return;

    const layer = document.createElement('div');
    layer.className = 'pdf-search-layer';
    let hitCount = 0;
    pageMatches.forEach(({ matchIndex, rects }) => {
      const isActive = matchIndex === this.activeSearchIndex;
      (rects || []).forEach((r) => {
        const hit = document.createElement('div');
        hit.className = isActive ? 'pdf-search-hit active' : 'pdf-search-hit';
        hit.style.left = `${(r.x * 100).toFixed(3)}%`;
        hit.style.top = `${(r.y * 100).toFixed(3)}%`;
        hit.style.width = `${(r.w * 100).toFixed(3)}%`;
        hit.style.height = `${(r.h * 100).toFixed(3)}%`;
        layer.appendChild(hit);
        hitCount++;
      });
    });
    if (hitCount > 0) {
      container.appendChild(layer);
    }
  },

  applySearchHighlightsToAllRendered() {
    this.renderedPages.forEach((p) => this.applySearchHighlightsToPage(p));
  },

  async attachNativeTextLayer(pageNum, stage, stageW, stageH, token) {
    if (this.engine !== 'native' || !this.nativeKey || typeof fetch !== 'function') return;
    try {
      let spans = this.nativePageSpans.get(pageNum);
      if (!spans) {
        const res = await fetch(`/api/pdf/native/text?key=${encodeURIComponent(this.nativeKey)}&page=${pageNum}`);
        if (token !== this.loadToken || !stage.isConnected) return;
        if (!res.ok) return;
        const data = await res.json();
        if (token !== this.loadToken || !stage.isConnected) return;
        if (!data || !data.success || !Array.isArray(data.spans)) return;
        spans = data.spans;
        this.nativePageSpans.set(pageNum, spans);
      }
      if (!spans.length || token !== this.loadToken || !stage.isConnected) return;

      stage.querySelectorAll('.pdf-native-text-layer').forEach((el) => el.remove());
      const layer = document.createElement('div');
      layer.className = 'pdf-native-text-layer';
      const frag = document.createDocumentFragment();
      spans.forEach((sp) => {
        if (!sp || !sp.text) return;
        const el = document.createElement('span');
        el.textContent = sp.text;
        el.style.left = `${(sp.x * 100).toFixed(3)}%`;
        el.style.top = `${(sp.y * 100).toFixed(3)}%`;
        el.style.width = `${(sp.w * 100).toFixed(3)}%`;
        el.style.height = `${(sp.h * 100).toFixed(3)}%`;
        el.style.fontSize = `${Math.max(6, Math.round(sp.h * stageH * 0.88))}px`;
        frag.appendChild(el);
      });
      layer.appendChild(frag);
      stage.appendChild(layer);
    } catch (_) {}
  },

  getViewportVisiblePages(marginPx = 240) {
    const visible = new Set();
    const host = document.getElementById('pdf-viewer-host');
    const pagesContainer = document.getElementById('pdf-pages-container');
    if (!host || !pagesContainer || this.numPages <= 0) return visible;
    const hostTop = host.scrollTop || 0;
    const hostHeight = host.clientHeight || window.innerHeight || 800;
    const viewMin = hostTop - marginPx;
    const viewMax = hostTop + hostHeight + marginPx;
    const rows = pagesContainer.querySelectorAll('.pdf-spread-row');
    rows.forEach((row) => {
      const top = row.offsetTop || 0;
      const bottom = top + (row.offsetHeight || 0);
      if (bottom >= viewMin && top <= viewMax) {
        row.querySelectorAll('.pdf-page-slot').forEach((slot) => {
          const p = parseInt(slot.dataset?.pageNumber, 10);
          if (Number.isFinite(p)) visible.add(p);
        });
      }
    });
    return visible;
  },

  hasLivePageVisual(slot) {
    if (!slot || typeof slot.querySelector !== 'function') return false;
    const existingCanvas = slot.querySelector('canvas.pdf-page-canvas');
    if (existingCanvas && existingCanvas.width > 0 && existingCanvas.height > 0) return true;
    const existingImg = slot.querySelector('img.pdf-page-img');
    if (existingImg && existingImg.src && (existingImg.complete ? existingImg.naturalWidth > 0 : true)) {
      return true;
    }
    return false;
  },

  requestRenderPage(pageNum, token = this.loadToken) {
    if (!this.isDocumentOpen() || token !== this.loadToken) return;
    if (this.inFlightPages.has(pageNum) || this.renderTasks.has(pageNum)) return;
    const slot = this.pageSlotMap.get(pageNum);
    if (!slot) return;
    if (this.renderedPages.has(pageNum) && this.hasLivePageVisual(slot)) return;
    this.pendingRenderQueue.add(pageNum);
    this.pumpRenderQueue(token);
  },

  pumpRenderQueue(token = this.loadToken) {
    if (!this.isDocumentOpen() || token !== this.loadToken) {
      this.pendingRenderQueue.clear();
      return;
    }
    if (this.pendingRenderQueue.size === 0) return;

    const maxConcurrent = (this.engine === 'native' && this.nativeKey) ? 4 : 2;
    if (this.inFlightPages.size >= maxConcurrent) return;

    // 高速スクロールで通り過ぎただけの画面外ページは描画前に間引いて CPU・バッテリー・帯域を節約
    const keepMargin = (this.engine === 'native' && this.nativeKey)
      ? ((typeof state !== 'undefined' && state.isBatterySaving) ? 650 : 1050)
      : ((typeof state !== 'undefined' && state.isBatterySaving) ? 280 : 450);
    const relevant = this.getViewportVisiblePages(keepMargin);
    this.intersectingPages.forEach((p) => relevant.add(p));

    const anchor = this.currentPage || 1;
    const prioritized = [];
    this.pendingRenderQueue.forEach((p) => {
      if (relevant.size > 0 && !relevant.has(p) && Math.abs(p - anchor) > 3) {
        this.pendingRenderQueue.delete(p);
        return;
      }
      if (this.inFlightPages.has(p) || this.renderTasks.has(p)) {
        this.pendingRenderQueue.delete(p);
        return;
      }
      prioritized.push(p);
    });

    // 現在表示中のページに近いものから最優先で描画（着地先が即座に表示される）
    prioritized.sort((a, b) => Math.abs(a - anchor) - Math.abs(b - anchor));

    while (this.inFlightPages.size < maxConcurrent && prioritized.length > 0) {
      const nextPage = prioritized.shift();
      this.pendingRenderQueue.delete(nextPage);
      this.renderPage(nextPage, token);
    }
  },

  ensureVisiblePagesRendered() {
    if (!this.isDocumentOpen() || this.numPages <= 0) return;
    const token = this.loadToken;
    const isNativeActive = this.engine === 'native' && this.nativeKey;
    const marginPx = isNativeActive
      ? ((typeof state !== 'undefined' && state.isBatterySaving) ? 550 : 900)
      : ((typeof state !== 'undefined' && state.isBatterySaving) ? 220 : 340);
    const candidates = this.getViewportVisiblePages(marginPx);
    this.intersectingPages.forEach((p) => candidates.add(p));
    // スクロール位置から取得できない環境でも現在見開きを確実に描画対象に含める
    if (candidates.size === 0 && this.currentPage >= 1 && this.currentPage <= this.numPages) {
      candidates.add(this.currentPage);
      if (this.prefs.pageMode === 'two-page' && this.currentPage + 1 <= this.numPages) {
        candidates.add(this.currentPage + 1);
      }
    }
    candidates.forEach((p) => {
      if (this.inFlightPages.has(p) || this.renderTasks.has(p)) return;
      const slot = this.pageSlotMap.get(p);
      if (!slot) return;
      if (!this.hasLivePageVisual(slot)) {
        this.renderedPages.delete(p);
        if (isNativeActive) {
          this.pendingRenderQueue.add(p);
        } else {
          this.renderPage(p, token);
        }
      }
    });
    if (isNativeActive) {
      this.pumpRenderQueue(token);
    }
  },

  syncCurrentPageFromScroll() {
    const host = document.getElementById('pdf-viewer-host');
    const pagesContainer = document.getElementById('pdf-pages-container');
    if (!host || !pagesContainer || this.numPages <= 0) return;
    const rows = pagesContainer.querySelectorAll('.pdf-spread-row');
    if (!rows.length) return;
    const viewMid = host.scrollTop + host.clientHeight * 0.35;
    let bestPage = this.currentPage;
    let bestDist = Infinity;
    rows.forEach((row) => {
      const top = row.offsetTop;
      const bottom = top + row.offsetHeight;
      const dist = (viewMid >= top && viewMid <= bottom)
        ? 0
        : Math.min(Math.abs(viewMid - top), Math.abs(viewMid - bottom));
      if (dist < bestDist) {
        bestDist = dist;
        const p = parseInt(row.dataset.firstPage, 10);
        if (Number.isFinite(p)) bestPage = p;
      }
    });
    if (bestPage !== this.currentPage) {
      this.currentPage = bestPage;
      this.syncToolbarUI();
    }
    // IntersectionObserver の取りこぼしや退避後の白抜けをスクロール時に即時補完
    this.ensureVisiblePagesRendered();
  },

  getMaxRenderedPages() {
    const saving = (typeof state !== 'undefined' && state.isBatterySaving);
    if (this.engine === 'native' && this.nativeKey) {
      return saving ? 12 : 18;
    }
    return saving ? 6 : 8;
  },

  getEffectiveDpr() {
    const raw = (typeof window !== 'undefined' && window.devicePixelRatio) ? window.devicePixelRatio : 1;
    const cap = (typeof state !== 'undefined' && state.isBatterySaving) ? 1.5 : 1.75;
    return Math.min(raw, cap);
  },

  unloadPage(pageNum) {
    const task = this.renderTasks.get(pageNum);
    if (task) {
      try { task.cancel(); } catch (_) {}
      this.renderTasks.delete(pageNum);
    }
    const tl = this.textLayerTasks.get(pageNum);
    if (tl) {
      try { tl.cancel(); } catch (_) {}
      this.textLayerTasks.delete(pageNum);
    }
    const proxy = this.pageProxies.get(pageNum);
    if (proxy) {
      try { proxy.cleanup(); } catch (_) {}
      this.pageProxies.delete(pageNum);
    }
    const slot = this.pageSlotMap.get(pageNum);
    if (slot) {
      slot.querySelectorAll('canvas').forEach((cv) => {
        // Canvas の GPU/VRAM バックバッファを明示的に解放
        cv.width = 0;
        cv.height = 0;
        cv.remove();
      });
      slot.querySelectorAll('img.pdf-page-img').forEach((img) => {
        img.src = '';
        img.remove();
      });
      slot.querySelectorAll('.pdf-page-stage, .pdf-search-layer, .pdf-native-text-layer, .textLayer').forEach((el) => el.remove());
      if (slot.classList) slot.classList.remove('is-rendered');
    }
    this.pendingRenderQueue.delete(pageNum);
    this.inFlightPages.delete(pageNum);
    this.renderedPages.delete(pageNum);
  },

  evictDistantPages(anchorPage = this.currentPage, maxKeep = this.getMaxRenderedPages(), { protectVisible = true } = {}) {
    const limit = Math.max(2, Number(maxKeep) || 8);
    if (this.renderedPages.size <= limit) return;
    const anchor = Math.max(1, Number(anchorPage) || 1);
    const protectedPages = new Set();
    if (protectVisible) {
      this.intersectingPages.forEach((p) => protectedPages.add(p));
      this.getViewportVisiblePages(120).forEach((p) => protectedPages.add(p));
      protectedPages.add(anchor);
      if (this.prefs.pageMode === 'two-page' && anchor + 1 <= this.numPages) {
        protectedPages.add(anchor + 1);
      }
    }
    // 画面内に見えているページは絶対に退避対象にせず、画面外の遠いページだけを解放する
    const evictable = Array.from(this.renderedPages)
      .filter((p) => !protectedPages.has(p))
      .sort((a, b) => Math.abs(b - anchor) - Math.abs(a - anchor));
    const excess = this.renderedPages.size - limit;
    if (excess <= 0 || evictable.length === 0) return;
    evictable.slice(0, excess).forEach((p) => this.unloadPage(p));
  },

  cancelRenderTasks() {
    this.renderTasks.forEach((task) => {
      try { task.cancel(); } catch (_) {}
    });
    this.renderTasks.clear();
    this.textLayerTasks.forEach((tl) => {
      try { tl.cancel(); } catch (_) {}
    });
    this.textLayerTasks.clear();
    this.pageProxies.forEach((proxy) => {
      try { proxy.cleanup(); } catch (_) {}
    });
    this.pageProxies.clear();
    this.pageSlotMap.forEach((slot) => {
      slot.querySelectorAll('canvas').forEach((cv) => {
        cv.width = 0;
        cv.height = 0;
        cv.remove();
      });
      slot.querySelectorAll('img.pdf-page-img').forEach((img) => {
        img.src = '';
        img.remove();
      });
      slot.querySelectorAll('.pdf-page-stage, .pdf-search-layer, .pdf-native-text-layer, .textLayer').forEach((el) => el.remove());
      if (slot.classList) slot.classList.remove('is-rendered');
    });
    this.pendingRenderQueue.clear();
    this.inFlightPages.clear();
    this.intersectingPages.clear();
    this.renderedPages.clear();
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
  },

  async destroy() {
    this.loadToken++;
    this.setOptionsPopoverOpen(false);
    this.closeSearch();
    this.nativePageSpans.clear();
    if (this.resizeTimer) {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = null;
    }
    if (this.zoomTimer) {
      clearTimeout(this.zoomTimer);
      this.zoomTimer = null;
    }
    this.cancelRenderTasks();
    this.pageSlotMap.clear();
    this.numPages = 0;
    this.currentPage = 1;
    this.rotation = 0;

    if (this.loadingTask) {
      try { await this.loadingTask.destroy(); } catch (_) {}
      this.loadingTask = null;
    }
    if (this.pdfDoc) {
      try { await this.pdfDoc.destroy(); } catch (_) {}
      this.pdfDoc = null;
    }
    // PDF.js 専用ワーカーを明示終了し、閉じた後に常駐する数十MBのデコードヒープを完全解放
    if (this.pdfWorker) {
      try { this.pdfWorker.destroy(); } catch (_) {}
      this.pdfWorker = null;
    }
    if (this.nativeKey) {
      this.nativeKey = null;
      this.nativePageSizes = [];
      if (typeof fetch === 'function') {
        fetch('/api/pdf/native/close', { method: 'POST' }).catch(() => {});
      }
    }

    const pagesContainer = document.getElementById('pdf-pages-container');
    if (pagesContainer) pagesContainer.innerHTML = '';
  },

  async open(url, onReady, fileMeta = null, { preferredEngine = 'native', startPage = 1, startRotation = null } = {}) {
    this.bindControls();
    this.prefs = loadPdfViewerPrefs();
    await this.destroy();
    const token = ++this.loadToken;
    this.currentUrl = url;
    this.currentFileMeta = fileMeta;

    const toolbar = document.getElementById('pdf-viewer-toolbar');
    const host = document.getElementById('pdf-viewer-host');
    const pagesContainer = document.getElementById('pdf-pages-container');
    if (toolbar) toolbar.style.display = 'inline-flex';
    if (host) {
      host.style.display = 'block';
      host.scrollTop = 0;
    }
    if (pagesContainer) pagesContainer.innerHTML = '';
    this.syncToolbarUI();

    // 1. Windows 標準 Direct2D ネイティブ PDF エンジン（PDF.js / Worker 不要で超省電力・低メモリ）
    if (preferredEngine === 'native' && this.nativeSupported && typeof fetch === 'function') {
      try {
        const qs = new URLSearchParams();
        if (fileMeta?.id) qs.set('id', String(fileMeta.id));
        if (fileMeta?.courseId) qs.set('courseId', String(fileMeta.courseId));
        if (fileMeta?.name) qs.set('name', String(fileMeta.name));
        if (url) qs.set('url', String(url));
        const infoRes = await fetch(`/api/pdf/native/info?${qs.toString()}`);
        if (token !== this.loadToken) return;
        if (infoRes.ok) {
          const info = await infoRes.json();
          if (token !== this.loadToken) return;
          if (info && info.supported === false) {
            this.nativeSupported = false;
          } else if (info && info.success && info.numPages > 0 && info.cacheKey) {
            this.engine = 'native';
            this.nativeKey = info.cacheKey;
            this.numPages = info.numPages;
            this.basePageWidth = info.baseWidth || 595;
            this.basePageHeight = info.baseHeight || 842;
            this.nativePageSizes = Array.isArray(info.pageSizes) ? info.pageSizes : [];
            this.currentPage = Math.min(this.numPages, Math.max(1, startPage || 1));
            const detectedRot = [0, 90, 180, 270].includes(Number(info.autoRotation)) ? Number(info.autoRotation) : 0;
            this.rotation = (startRotation !== null && startRotation !== undefined) ? startRotation : detectedRot;
            await this.rebuildLayout(this.currentPage, token);
            if (token === this.loadToken && typeof onReady === 'function') {
              onReady();
            }
            return;
          }
        }
      } catch (_) {
        // ネイティブエンジン利用不可環境は静かに PDF.js へフォールバック
      }
    }

    // 2. 文字選択モードまたは非Windows環境フォールバック: PDF.js
    try {
      this.engine = 'pdfjs';
      const pdfjsLib = await this.ensureLib();
      if (token !== this.loadToken) return;

      const worker = typeof pdfjsLib.PDFWorker === 'function'
        ? new pdfjsLib.PDFWorker({ name: 'horizon-pdf-worker' })
        : null;
      this.pdfWorker = worker;

      const loadingTask = pdfjsLib.getDocument({
        url,
        worker: worker || undefined,
        cMapUrl: `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_CDN_VERSION}/cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_CDN_VERSION}/standard_fonts/`,
        rangeChunkSize: 65536,
        disableAutoFetch: true,
        disableStream: false,
        isEvalSupported: false
      });
      this.loadingTask = loadingTask;

      const pdfDoc = await loadingTask.promise;
      if (token !== this.loadToken) {
        try { await pdfDoc.destroy(); } catch (_) {}
        return;
      }

      this.pdfDoc = pdfDoc;
      this.numPages = pdfDoc.numPages || 0;
      this.currentPage = Math.min(this.numPages || 1, Math.max(1, startPage || 1));
      this.rotation = startRotation || 0;

      if (this.numPages > 0) {
        const firstPage = await pdfDoc.getPage(1);
        if (token !== this.loadToken) return;
        const baseVp = firstPage.getViewport({ scale: 1 });
        this.basePageWidth = baseVp.width || 595;
        this.basePageHeight = baseVp.height || 842;
      }

      await this.rebuildLayout(this.currentPage, token);
      if (token === this.loadToken && typeof onReady === 'function') {
        onReady();
      }
    } catch (err) {
      if (token !== this.loadToken) return;
      console.error('PDF.js load error:', err);
      if (typeof onReady === 'function') onReady();
      if (pagesContainer) {
        pagesContainer.innerHTML = `
          <div class="pdf-viewer-error">
            <p>PDFのプレビュー読み込みに失敗しました。</p>
            <p class="pdf-viewer-error-detail">${utils.escapeHtml(err?.message || 'Unknown error')}</p>
            <p style="font-size: 12px; opacity: 0.8;">右上の「保存」ボタンからダウンロードしてご確認ください。</p>
          </div>
        `;
      }
    }
  },

  async rebuildLayout(preservePage = 1, token = this.loadToken) {
    if (!this.isDocumentOpen() || token !== this.loadToken) return;
    const host = document.getElementById('pdf-viewer-host');
    const pagesContainer = document.getElementById('pdf-pages-container');
    if (!host || !pagesContainer) return;

    this.cancelRenderTasks();
    this.pageSlotMap.clear();
    pagesContainer.innerHTML = '';

    const isSwapped = this.rotation === 90 || this.rotation === 270;
    const refW = isSwapped ? this.basePageHeight : this.basePageWidth;
    const refH = isSwapped ? this.basePageWidth : this.basePageHeight;

    const hostRect = host.getBoundingClientRect();
    const scale = computePdfRenderScale({
      viewportWidth: host.clientWidth || hostRect.width || window.innerWidth,
      viewportHeight: host.clientHeight || hostRect.height || (window.innerHeight - 52),
      pageWidth: refW,
      pageHeight: refH,
      pageMode: this.prefs.pageMode,
      numPages: this.numPages,
      zoomMode: this.prefs.zoomMode,
      customScale: this.prefs.scale
    });
    this.effectiveScale = scale;
    this.syncToolbarUI();

    const estW = Math.round(refW * scale);
    const estH = Math.round(refH * scale);
    const spreads = buildPdfPageSpreads(this.numPages, this.prefs.pageMode, this.prefs.coverPage);

    const frag = document.createDocumentFragment();
    spreads.forEach((pagesInRow) => {
      const rowEl = document.createElement('div');
      rowEl.className = 'pdf-spread-row';
      rowEl.dataset.firstPage = String(pagesInRow[0]);
      if (pagesInRow.length === 2) rowEl.classList.add('is-spread');

      pagesInRow.forEach((pageNum) => {
        const slot = document.createElement('div');
        slot.className = 'pdf-page-slot';
        slot.dataset.pageNumber = String(pageNum);
        slot.style.width = `${estW}px`;
        slot.style.height = `${estH}px`;
        slot.style.setProperty('--scale-factor', String(scale));
        slot.style.setProperty('--total-scale-factor', String(scale));

        const badge = document.createElement('span');
        badge.className = 'pdf-page-number-badge';
        badge.textContent = String(pageNum);
        slot.appendChild(badge);

        rowEl.appendChild(slot);
        this.pageSlotMap.set(pageNum, slot);
      });

      frag.appendChild(rowEl);
    });
    pagesContainer.appendChild(frag);

    const targetPage = Math.min(this.numPages, Math.max(1, preservePage || 1));
    this.scrollToPage(targetPage, false);

    if (typeof IntersectionObserver !== 'undefined') {
      const isNativeActive = this.engine === 'native' && this.nativeKey;
      const marginPx = isNativeActive
        ? ((typeof state !== 'undefined' && state.isBatterySaving) ? 600 : 950)
        : ((typeof state !== 'undefined' && state.isBatterySaving) ? 240 : 380);
      this.observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          const p = parseInt(entry.target.dataset.pageNumber, 10);
          if (!Number.isFinite(p)) return;
          if (entry.isIntersecting) {
            this.intersectingPages.add(p);
            this.requestRenderPage(p, token);
          } else {
            this.intersectingPages.delete(p);
          }
        });
      }, {
        root: host,
        rootMargin: `${marginPx}px 0px`
      });

      this.pageSlotMap.forEach((slot) => this.observer.observe(slot));
    }

    // 初回表示ページ（見開き時は2ページ分）のみ即座に描画して起動メモリ・CPUスパイクを抑制
    const immediatePages = (this.prefs.pageMode === 'two-page' && this.numPages > 1)
      ? [targetPage, targetPage + 1].filter(p => p >= 1 && p <= this.numPages)
      : [targetPage];
    await Promise.all(immediatePages.map(p => this.renderPage(p, token)));
  },

  async renderPage(pageNum, token = this.loadToken) {
    if (!this.isDocumentOpen() || token !== this.loadToken) return;
    if (this.inFlightPages.has(pageNum) || this.renderTasks.has(pageNum)) return;

    const slot = this.pageSlotMap.get(pageNum);
    if (!slot) return;

    if (this.renderedPages.has(pageNum) && this.hasLivePageVisual(slot)) {
      return;
    }

    const scale = this.effectiveScale || 1.0;
    const rotation = this.rotation || 0;
    this.inFlightPages.add(pageNum);

    // Windows ネイティブ Direct2D レンダリングパス（JS/Worker/Canvas2D ゼロで超省電力）
    if (this.engine === 'native' && this.nativeKey) {
      try {
        const sz = this.nativePageSizes[pageNum - 1];
        const rawW = (sz && sz[0] > 1) ? sz[0] : (this.basePageWidth || 595);
        const rawH = (sz && sz[1] > 1) ? sz[1] : (this.basePageHeight || 842);
        const isSwapped = rotation === 90 || rotation === 270;
        const unrotCssW = Math.max(1, Math.floor(rawW * scale));
        const unrotCssH = Math.max(1, Math.floor(rawH * scale));
        const slotCssW = isSwapped ? unrotCssH : unrotCssW;
        const slotCssH = isSwapped ? unrotCssW : unrotCssH;

        let dpr = this.getEffectiveDpr();
        const rawPixels = unrotCssW * unrotCssH * dpr * dpr;
        if (rawPixels > MAX_PDF_CANVAS_PIXELS) {
          dpr = Math.max(0.75, dpr * Math.sqrt(MAX_PDF_CANVAS_PIXELS / rawPixels));
        }
        const pxW = Math.max(64, Math.min(3200, Math.round(unrotCssW * dpr)));
        const pxH = Math.max(64, Math.min(3200, Math.round(unrotCssH * dpr)));

        slot.style.width = `${slotCssW}px`;
        slot.style.height = `${slotCssH}px`;

        const stage = document.createElement('div');
        stage.className = 'pdf-page-stage';
        stage.style.width = `${unrotCssW}px`;
        stage.style.height = `${unrotCssH}px`;
        if (rotation !== 0) {
          stage.style.position = 'absolute';
          stage.style.left = '50%';
          stage.style.top = '50%';
          stage.style.transform = `translate(-50%, -50%) rotate(${rotation}deg)`;
        }

        const img = document.createElement('img');
        img.className = 'pdf-page-img';
        img.decoding = 'async';
        img.draggable = false;
        img.alt = `ページ ${pageNum}`;
        img.style.width = `${unrotCssW}px`;
        img.style.height = `${unrotCssH}px`;

        const pageUrl = `/api/pdf/native/page?key=${encodeURIComponent(this.nativeKey)}&page=${pageNum}&w=${pxW}&h=${pxH}`;
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = () => reject(new Error('Native PDF page load failed'));
          img.src = pageUrl;
        });
        if (typeof img.decode === 'function') {
          await img.decode().catch(() => {});
        }

        if (token !== this.loadToken || !slot.isConnected) {
          img.src = '';
          this.renderedPages.delete(pageNum);
          return;
        }

        slot.querySelectorAll('canvas').forEach((cv) => {
          cv.width = 0;
          cv.height = 0;
          cv.remove();
        });
        slot.querySelectorAll('img.pdf-page-img').forEach((old) => {
          old.src = '';
          old.remove();
        });
        slot.querySelectorAll('.pdf-page-stage, .pdf-search-layer, .pdf-native-text-layer, .textLayer').forEach((el) => el.remove());
        stage.appendChild(img);
        slot.appendChild(stage);
        if (slot.classList) slot.classList.add('is-rendered');
        this.renderedPages.add(pageNum);
        this.applySearchHighlightsToPage(pageNum);
        this.attachNativeTextLayer(pageNum, stage, unrotCssW, unrotCssH, token);
        this.evictDistantPages(this.currentPage);
      } catch (_) {
        this.renderedPages.delete(pageNum);
      } finally {
        this.inFlightPages.delete(pageNum);
        this.pumpRenderQueue(token);
      }
      return;
    }

    if (!this.pdfDoc) {
      this.inFlightPages.delete(pageNum);
      return;
    }

    try {
      const pdfjsLib = await this.ensureLib();
      const page = await this.pdfDoc.getPage(pageNum);
      if (token !== this.loadToken || !slot.isConnected) return;
      this.pageProxies.set(pageNum, page);

      const effectiveRotation = ((page.rotate || 0) + (rotation || 0)) % 360;
      const viewport = page.getViewport({ scale, rotation: effectiveRotation });
      let dpr = this.getEffectiveDpr();
      const rawPixels = viewport.width * viewport.height * dpr * dpr;
      if (rawPixels > MAX_PDF_CANVAS_PIXELS) {
        // 高倍率ズーム時のVRAM急増を防ぐため1ページあたりの画素数を上限内に自動調整
        dpr = Math.max(0.75, dpr * Math.sqrt(MAX_PDF_CANVAS_PIXELS / rawPixels));
      }
      const cssW = Math.floor(viewport.width);
      const cssH = Math.floor(viewport.height);

      slot.style.width = `${cssW}px`;
      slot.style.height = `${cssH}px`;
      slot.style.setProperty('--scale-factor', String(scale));
      slot.style.setProperty('--total-scale-factor', String(scale));

      const canvas = document.createElement('canvas');
      canvas.className = 'pdf-page-canvas';
      canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
      canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;

      const ctx = canvas.getContext('2d', { alpha: false });
      const renderTask = page.render({
        canvasContext: ctx,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null
      });
      this.renderTasks.set(pageNum, renderTask);

      await renderTask.promise;
      this.renderTasks.delete(pageNum);

      if (token !== this.loadToken || !slot.isConnected) {
        canvas.width = 0;
        canvas.height = 0;
        this.renderedPages.delete(pageNum);
        try { page.cleanup(); } catch (_) {}
        return;
      }

      slot.querySelectorAll('canvas').forEach((cv) => {
        cv.width = 0;
        cv.height = 0;
        cv.remove();
      });
      slot.querySelectorAll('.textLayer').forEach(el => el.remove());
      slot.appendChild(canvas);
      if (slot.classList) slot.classList.add('is-rendered');
      // 実際に描画済み Canvas が配置されたタイミングで初めて描画完了として記録
      this.renderedPages.add(pageNum);
      this.applySearchHighlightsToPage(pageNum);

      // 画面外に遠く離れたページのCanvas/VRAMだけを安全に解放（画面内ページは保護）
      this.evictDistantPages(this.currentPage);

      // テキスト選択レイヤーを重ねてコピー可能にする
      if (pdfjsLib?.TextLayer) {
        const textLayerDiv = document.createElement('div');
        textLayerDiv.className = 'textLayer';
        slot.appendChild(textLayerDiv);
        try {
          const textContent = await page.getTextContent();
          if (token !== this.loadToken || !slot.isConnected) return;
          const textLayer = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: textLayerDiv,
            viewport
          });
          this.textLayerTasks.set(pageNum, textLayer);
          await textLayer.render();
          this.textLayerTasks.delete(pageNum);
        } catch (_) {
          this.textLayerTasks.delete(pageNum);
        }
      }

      // 描画・テキスト抽出完了後はページ内部のデコード済み画像・オペレータキャッシュを即時解放
      try { page.cleanup(); } catch (_) {}
    } catch (err) {
      this.renderTasks.delete(pageNum);
      this.renderedPages.delete(pageNum);
    } finally {
      this.inFlightPages.delete(pageNum);
      this.pumpRenderQueue(token);
    }
  }
};

function parseCsvRows(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let cur = '';
  let inQuotes = false;
  const maxChars = Math.min(text.length, 250000);
  for (let i = 0; i < maxChars; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(cur);
        cur = '';
      } else if (ch === '\n' || (ch === '\r' && next === '\n')) {
        if (ch === '\r') i++;
        row.push(cur);
        rows.push(row);
        row = [];
        cur = '';
        if (rows.length >= 250) break;
      } else if (ch !== '\r') {
        cur += ch;
      }
    }
  }
  if (cur.length > 0 || row.length > 0) {
    row.push(cur);
    rows.push(row);
  }
  return rows;
}

async function openPdfPreviewModal(fileUrl, fileName, fileId = null, courseId = null) {
  let rawName = utils.normalizeFileName(fileName || '', '');
  let category = utils.classifyFile(rawName || fileUrl);

  // fileId が未指定でも URL から抽出を試みる
  let resolvedFileId = fileId;
  if (!resolvedFileId && fileUrl) {
    const idMatch = String(fileUrl).match(/(?:[?&]id=|\/files\/)(\d+)/);
    if (idMatch) resolvedFileId = idMatch[1];
  }

  // 拡張子不明のファイルはプレビューを開く前に Canvas API から正確なファイル名・MIMEを取得して判定
  if (category === 'unknown' && resolvedFileId) {
    try {
      const metaRes = await api.get(`/api/files/meta?id=${encodeURIComponent(resolvedFileId)}&courseId=${encodeURIComponent(courseId || state.materialsCourseId || '')}`);
      const metaFile = metaRes?.file || (metaRes?.success ? metaRes : null);
      if (metaFile) {
        const realName = utils.normalizeFileName(metaFile.displayName || metaFile.filename || rawName, rawName);
        if (realName) rawName = realName;
        category = utils.classifyFile(rawName || fileUrl, metaFile.contentType);
      }
    } catch (_) {}
  }

  const cleanName = rawName || (category === 'pdf' ? 'document.pdf' : 'download');

  // 非プレビュー形式（.docx, .docs, .pptx, .xlsx, .zip など）や拡張子不明ファイルは、PDFビューアで開かず即座に適切な拡張子でダウンロード！
  if (category === 'download' || !utils.isPreviewableCategory(category)) {
    downloadSingleFile({
      id: resolvedFileId,
      url: fileUrl,
      name: cleanName,
      courseId: courseId || state.materialsCourseId
    });
    return;
  }

  const targetKey = `pdf:${resolvedFileId || fileUrl || cleanName}`;
  modalNav.beforeOpen('pdf-modal', targetKey);

  const modal = document.getElementById('pdf-modal');
  const toolbar = document.getElementById('pdf-viewer-toolbar');
  const viewerHost = document.getElementById('pdf-viewer-host');
  const customPreview = document.getElementById('file-custom-preview');
  const title = document.getElementById('pdf-modal-title');
  const spinner = document.getElementById('pdf-loading-spinner');

  currentPdfFile = {
    id: resolvedFileId,
    url: fileUrl,
    name: cleanName,
    category,
    courseId: courseId || state.materialsCourseId
  };

  if (title) title.textContent = currentPdfFile.name;

  if (spinner) {
    spinner.style.display = 'flex';
    spinner.style.opacity = '1';
  }

  if (pdfSpinnerTimer) {
    clearTimeout(pdfSpinnerTimer);
    pdfSpinnerTimer = null;
  }

  const hideSpinner = () => {
    if (pdfSpinnerTimer) {
      clearTimeout(pdfSpinnerTimer);
      pdfSpinnerTimer = null;
    }
    if (spinner) {
      spinner.style.opacity = '0';
      setTimeout(() => { spinner.style.display = 'none'; }, 180);
    }
  };

  let resolvedUrl = fileUrl;
  if (cleanName && !resolvedUrl.includes('name=')) {
    resolvedUrl += (resolvedUrl.includes('?') ? '&' : '?') + `name=${encodeURIComponent(cleanName)}`;
  }

  // PDF以外のプレビュー可能形式（画像・CSV・テキスト/コード・動画・音声）
  if (category !== 'pdf' && customPreview && category !== 'unknown') {
    pdfViewer.destroy();
    if (toolbar) toolbar.style.display = 'none';
    if (viewerHost) viewerHost.style.display = 'none';
    customPreview.style.display = 'block';
    customPreview.innerHTML = '';

    if (category === 'image') {
      const wrap = document.createElement('div');
      wrap.className = 'file-preview-image-wrap';
      const img = document.createElement('img');
      img.alt = cleanName;
      img.onload = hideSpinner;
      img.onerror = () => {
        hideSpinner();
        wrap.innerHTML = `<div style="color: var(--text-muted); padding: 24px;">画像をプレビューできませんでした。右上の「保存」からダウンロードしてください。</div>`;
      };
      img.addEventListener('click', () => img.classList.toggle('zoomed'));
      img.src = resolvedUrl;
      wrap.appendChild(img);
      customPreview.appendChild(wrap);
    } else if (category === 'video' || category === 'audio') {
      const wrap = document.createElement('div');
      wrap.className = 'file-preview-image-wrap';
      const media = document.createElement(category === 'video' ? 'video' : 'audio');
      media.controls = true;
      media.autoplay = true;
      media.preload = 'metadata';
      media.style.maxWidth = '100%';
      media.style.maxHeight = 'calc(88vh - 96px)';
      media.onloadeddata = hideSpinner;
      media.onerror = hideSpinner;
      media.src = resolvedUrl;
      wrap.appendChild(media);
      customPreview.appendChild(wrap);
      setTimeout(hideSpinner, 1200);
    } else if (category === 'csv' || category === 'text') {
      fetch(resolvedUrl)
        .then(r => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.text();
        })
        .then(text => {
          hideSpinner();
          if (category === 'csv') {
            const delim = cleanName.toLowerCase().endsWith('.tsv') ? '\t' : ',';
            const rows = parseCsvRows(text, delim);
            if (rows.length === 0) {
              customPreview.innerHTML = '<div style="padding: 24px; color: var(--text-muted);">データが空です</div>';
              return;
            }
            const tableWrap = document.createElement('div');
            tableWrap.className = 'csv-preview-wrapper';
            const headerCells = rows[0].map(c => `<th>${utils.escapeHtml(c)}</th>`).join('');
            const bodyRows = rows.slice(1).map(r => `<tr>${r.map(c => `<td>${utils.escapeHtml(c)}</td>`).join('')}</tr>`).join('');
            tableWrap.innerHTML = `<table class="csv-preview-table"><thead><tr>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;
            customPreview.appendChild(tableWrap);
          } else {
            const pre = document.createElement('pre');
            pre.className = 'file-preview-code';
            pre.textContent = text.length > 300000 ? `${text.slice(0, 300000)}\n\n... (以降省略・全内容は保存してご確認ください)` : text;
            customPreview.appendChild(pre);
          }
        })
        .catch(err => {
          hideSpinner();
          customPreview.innerHTML = `<div style="padding: 24px; color: var(--status-urgent);">プレビュー取得エラー: ${utils.escapeHtml(err.message)}</div>`;
        });
    }

    modal.classList.add('open');
    modalNav.syncBackButtons();
    return;
  }

  // PDFプレビュー表示（PDF.jsカスタムビューア: デフォルト2ページ表示・個人カスタム設定記憶・アクセス許可バナー非表示）
  if (customPreview) {
    customPreview.style.display = 'none';
    customPreview.innerHTML = '';
  }

  modal.classList.add('open');
  modalNav.syncBackButtons();

  // タイムアウトによる安全なスピナー解除
  pdfSpinnerTimer = setTimeout(hideSpinner, 8000);
  pdfViewer.open(resolvedUrl, hideSpinner, currentPdfFile);
}

function closePdfModal(preserveNav = false) {
  const modal = document.getElementById('pdf-modal');
  const toolbar = document.getElementById('pdf-viewer-toolbar');
  const viewerHost = document.getElementById('pdf-viewer-host');
  const customPreview = document.getElementById('file-custom-preview');
  const spinner = document.getElementById('pdf-loading-spinner');
  if (pdfSpinnerTimer) {
    clearTimeout(pdfSpinnerTimer);
    pdfSpinnerTimer = null;
  }
  if (spinner) {
    spinner.style.display = 'none';
  }
  if (customPreview) {
    // プレビュー内の音声・動画・リソースの確実な停止とメモリ解放
    cleanupMediaAndResources(customPreview, true);
    customPreview.style.display = 'none';
    customPreview.innerHTML = '';
  }
  // 完全メモリ解放: PDF.js ドキュメント・描画タスク・キャンバス・ワーカーを破棄し、ネイティブ側メモリもトリム
  pdfViewer.destroy().finally(() => {
    if (window.desktopAPI && typeof window.desktopAPI.trimMemory === 'function') {
      window.desktopAPI.trimMemory();
    }
  });
  if (toolbar) toolbar.style.display = 'none';
  if (viewerHost) viewerHost.style.display = 'none';

  modal.classList.remove('open');
  currentPdfFile = null;
  if (!preserveNav) {
    modalNav.clearStack();
  }
}

const pdfCloseBtn = document.getElementById('pdf-modal-close-btn');
if (pdfCloseBtn) {
  pdfCloseBtn.addEventListener('click', () => closePdfModal());
}

// プレビュー中のファイルを Windows 標準共有 UI（近距離共有・他デバイス送信）で共有
async function shareCurrentPreviewFile(fileInfo = currentPdfFile) {
  if (!fileInfo) return { success: false, error: '共有するファイルがありません' };

  // 1. Tauri ネイティブ Windows 共有 UI (IDataTransferManagerInterop)
  if (window.desktopAPI && typeof window.desktopAPI.shareFile === 'function') {
    try {
      const res = await window.desktopAPI.shareFile({
        fileId: fileInfo.id,
        url: fileInfo.url,
        name: fileInfo.name,
        courseId: fileInfo.courseId
      });
      if (res && res.success) {
        return res;
      }
      if (res && res.error) {
        throw new Error(res.error);
      }
    } catch (err) {
      // Tauri IPC 非対応環境（ブラウザ直接アクセスなど）の場合のみ Web Share API へフォールバック
      const msg = String(err?.message || err || '');
      if (!msg.includes('Tauri IPC unavailable')) {
        throw err;
      }
    }
  }

  // 2. フォールバック: Web Share API (navigator.share)
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    let fetchUrl = fileInfo.url || '';
    if (fileInfo.name && fetchUrl && !fetchUrl.includes('name=')) {
      fetchUrl += (fetchUrl.includes('?') ? '&' : '?') + `name=${encodeURIComponent(fileInfo.name)}`;
    }
    const resp = await fetch(fetchUrl);
    if (!resp.ok) throw new Error(`ファイル取得に失敗しました (HTTP ${resp.status})`);
    const blob = await resp.blob();
    const shareName = fileInfo.name || 'document.pdf';
    const fileObj = new File([blob], shareName, { type: blob.type || 'application/octet-stream' });
    if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [fileObj] })) {
      throw new Error('この環境ではファイル共有に対応していません');
    }
    await navigator.share({
      title: shareName,
      files: [fileObj]
    });
    return { success: true, fileName: shareName };
  }

  throw new Error('この環境では標準共有機能を利用できません');
}

const pdfShareBtn = document.getElementById('pdf-modal-share-btn');
if (pdfShareBtn) {
  pdfShareBtn.addEventListener('click', async (e) => {
    e.preventDefault();
    if (!currentPdfFile) return;

    const origHtml = pdfShareBtn.innerHTML;
    pdfShareBtn.disabled = true;
    pdfShareBtn.innerHTML = `
      <svg class="spin" width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
      <span>準備中...</span>
    `;

    try {
      await shareCurrentPreviewFile(currentPdfFile);
      pdfShareBtn.disabled = false;
      pdfShareBtn.innerHTML = origHtml;
    } catch (err) {
      if (err && err.name === 'AbortError') {
        pdfShareBtn.disabled = false;
        pdfShareBtn.innerHTML = origHtml;
        return;
      }
      console.error('Share failed:', err);
      pdfShareBtn.innerHTML = `<span>共有失敗</span>`;
      setTimeout(() => {
        pdfShareBtn.disabled = false;
        pdfShareBtn.innerHTML = origHtml;
      }, 1800);
    }
  });
}

// PDFモーダル内の保存ボタン
const pdfDlBtn = document.getElementById('pdf-modal-download-btn');
if (pdfDlBtn) {
  pdfDlBtn.addEventListener('click', async (e) => {
    e.preventDefault();
    if (!currentPdfFile) return;

    const origHtml = pdfDlBtn.innerHTML;
    pdfDlBtn.disabled = true;
    pdfDlBtn.innerHTML = `
      <svg class="spin" width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
      <span>保存中...</span>
    `;

    try {
      await downloadSingleFile({
        id: currentPdfFile.id,
        url: currentPdfFile.url,
        name: currentPdfFile.name,
        courseId: currentPdfFile.courseId
      });
    } finally {
      pdfDlBtn.disabled = false;
      pdfDlBtn.innerHTML = origHtml;
    }
  });
}

// アプリ内 YouTube プレイヤー ＆ ダウンローダー
let currentYtVideoInfo = null;

function openYouTubeModal(videoId, title, originalUrl) {
  const modal = document.getElementById('youtube-modal');
  const container = document.getElementById('youtube-iframe-container');
  const titleEl = document.getElementById('youtube-modal-title');
  const extBtn = document.getElementById('youtube-modal-external-btn');

  if (!modal || !container) return;

  modalNav.beforeOpen('youtube-modal', `yt:${videoId}`);

  currentYtVideoInfo = {
    videoId,
    title: title || 'YouTube講義動画',
    url: originalUrl || `https://www.youtube.com/watch?v=${videoId}`
  };

  if (titleEl) titleEl.textContent = title || '動画再生';
  if (extBtn) extBtn.href = currentYtVideoInfo.url;
  
  // 物理的に iframe を動的生成してメディアセッションを起動
  container.innerHTML = `<iframe id="youtube-iframe" src="https://www.youtube.com/embed/${videoId}?autoplay=1&enablejsapi=1" style="position: absolute; inset: 0; width: 100%; height: 100%; border: 0;" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>`;
  modal.classList.add('open');
  modalNav.syncBackButtons();
}

function closeYouTubeModal(preserveNav = false) {
  const modal = document.getElementById('youtube-modal');
  const container = document.getElementById('youtube-iframe-container');
  if (modal) modal.classList.remove('open');
  // iframe / 動画の確実な停止およびメモリ解放
  if (container) {
    cleanupMediaAndResources(container, true);
    container.innerHTML = '';
  }
  currentYtVideoInfo = null;
  if (!preserveNav) {
    modalNav.clearStack();
  }
}

const ytCloseBtn = document.getElementById('youtube-modal-close-btn');
if (ytCloseBtn) {
  ytCloseBtn.addEventListener('click', () => closeYouTubeModal());
}

// YouTubeモーダル背景クリックで閉じる
const ytModalEl = document.getElementById('youtube-modal');
if (ytModalEl) {
  ytModalEl.addEventListener('click', (e) => {
    if (e.target.id === 'youtube-modal') closeYouTubeModal();
  });
}

// yt-dlp による YouTube 動画のダウンロード
async function downloadYouTubeVideo(url, title) {
  try {
    const res = await api.post('/api/youtube/download', { url, title });
    if (res.success && res.job) {
      downloadManager.addJob(res.job);
    } else if (!res.success) {
      console.error('YouTube download start failed:', res.error);
    }
  } catch (err) {
    console.error('YouTube download request error:', err);
  }
}

const ytDlBtn = document.getElementById('youtube-modal-dl-btn');
if (ytDlBtn) {
  ytDlBtn.addEventListener('click', () => {
    if (currentYtVideoInfo && currentYtVideoInfo.url) {
      downloadYouTubeVideo(currentYtVideoInfo.url, currentYtVideoInfo.title);
    }
  });
}

// 課題説明文や講義ノート内の YouTube リンククリックのインターセプト
document.addEventListener('click', (e) => {
  const ytLink = e.target.closest('.yt-inline-link');
  if (ytLink) {
    e.preventDefault();
    const ytId = ytLink.dataset.ytId;
    if (ytId) {
      openYouTubeModal(ytId, ytLink.textContent || 'YouTube動画', ytLink.href);
    }
  }
});

// マウスの「戻る」ボタン（ボタン3）でモーダル履歴を戻る
window.addEventListener('mouseup', (e) => {
  if (e.button === 3 && modalNav.stack.length > 0 && modalNav.getOpenModalId()) {
    e.preventDefault();
    modalNav.goBack();
  }
});

window.addEventListener('keydown', (e) => {
  // Alt+W: 執筆ワイドモード切替
  if (e.altKey && (e.key === 'w' || e.key === 'W')) {
    const assignModal = document.getElementById('assignment-modal');
    if (assignModal && assignModal.classList.contains('open')) {
      e.preventDefault();
      toggleEditorWide();
      return;
    }
  }

  // Alt+← (Alt+ArrowLeft): 前のモーダル画面へ戻る
  if (e.altKey && e.key === 'ArrowLeft' && modalNav.stack.length > 0 && modalNav.getOpenModalId()) {
    e.preventDefault();
    modalNav.goBack();
    return;
  }

  if (e.key === 'Escape') {
    const ytModal = document.getElementById('youtube-modal');
    if (ytModal && ytModal.classList.contains('open')) {
      if (!modalNav.goBack()) {
        closeYouTubeModal();
      }
      return;
    }

    const assignModal = document.getElementById('assignment-modal');
    if (assignModal && assignModal.classList.contains('open')) {
      if (!modalNav.goBack()) {
        closeAssignmentModal();
      }
      return;
    }

    const modal = document.getElementById('pdf-modal');
    if (modal && modal.classList.contains('open')) {
      if (pdfViewer.searchOpen) {
        pdfViewer.closeSearch();
        return;
      }
      if (pdfViewer.optionsOpen) {
        pdfViewer.setOptionsPopoverOpen(false);
        return;
      }
      if (!modalNav.goBack()) {
        closePdfModal();
      }
      return;
    }

    const pageModal = document.getElementById('page-modal');
    if (pageModal && pageModal.classList.contains('open')) {
      if (!modalNav.goBack()) {
        closePageModal();
      }
      return;
    }

    const updateModal = document.getElementById('update-modal');
    if (updateModal && (updateModal.classList.contains('open') || updateModal.style.display !== 'none')) {
      closeUpdateModal();
      return;
    }
  }
});

// アナウンス（お知らせ）一覧
async function loadAnnouncements() {
  const list = document.getElementById('announcements-timeline-list');
  list.innerHTML = '<div style="color: var(--text-muted); padding: 24px;">お知らせを取得中...</div>';

  try {
    const res = await api.get('/api/announcements');
    if (res.success && res.announcements) {
      state.announcements = res.announcements;
      renderAnnouncements(res.announcements);
    }
  } catch (err) {
    list.innerHTML = `<div style="color: var(--status-urgent); padding: 24px;">お知らせ取得エラー: ${err.message}</div>`;
  }
}

// リッチテキストコンテンツ内の動画埋め込み・画像・ファイルリンク・内部リンクの包括的解決
const boundContentLinks = new WeakSet();
const boundContentImages = new WeakSet();
const boundContentButtons = new WeakSet();

function setupContentLinks(container, defaultCourseId = null) {
  if (!container) return;

  const targetCourseId = defaultCourseId || state.materialsCourseId || '';

  // 1. Canvas のメディア埋め込み iframe (media_attachments_iframe, media_objects_iframe) の検出と高機能プレイヤー化
  const iframes = Array.from(container.querySelectorAll('iframe'));
  iframes.forEach(iframe => {
    const src = iframe.getAttribute('src') || '';
    const titleAttr = iframe.getAttribute('title') || '';
    let cleanTitle = titleAttr.replace(/のビデオプレーヤー.*$/i, '').trim();

    // 1-1. media_attachments_iframe (Canvas 添付ファイル動画)
    const attMatch = src.match(/media_attachments_iframe\/(\d+)/);
    if (attMatch) {
      const attachmentId = attMatch[1];
      const vMatch = src.match(/[?&]verifier=([a-zA-Z0-9\-_]+)/);
      const verifier = vMatch ? vMatch[1] : '';
      if (!cleanTitle) cleanTitle = `講義動画 (${attachmentId})`;
      if (!/\.(mp4|webm|mov|mkv)$/i.test(cleanTitle)) cleanTitle += '.mp4';

      const streamUrl = `/api/files/download?id=${attachmentId}&verifier=${encodeURIComponent(verifier)}&courseId=${targetCourseId}&inline=true&name=${encodeURIComponent(cleanTitle)}`;

      const videoCard = document.createElement('div');
      videoCard.className = 'embedded-video-card';
      videoCard.innerHTML = `
        <div class="embedded-video-header">
          <div class="embedded-video-title">
            <svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
            <span>${utils.escapeHtml(cleanTitle)}</span>
          </div>
          <div class="embedded-video-actions">
            <button type="button" class="action-chip-btn action-download btn-save-embedded-video">
              <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
              <span>保存</span>
            </button>
          </div>
        </div>
        <div class="embedded-video-player-wrapper">
          <video class="embedded-video-player" controls preload="metadata" playsinline src="${streamUrl}">
            お使いの環境では動画タグの直接再生がサポートされていません。
          </video>
        </div>
      `;

      iframe.parentNode.replaceChild(videoCard, iframe);
      return;
    }

    // 1-2. media_objects_iframe (Kaltura / Canvas Media Object)
    const objMatch = src.match(/media_objects_iframe\/(m-[a-zA-Z0-9\-_]+)/);
    if (objMatch) {
      const mediaId = objMatch[1];
      if (!cleanTitle) cleanTitle = `講義メディア (${mediaId})`;
      
      const videoCard = document.createElement('div');
      videoCard.className = 'embedded-video-card';
      videoCard.innerHTML = `
        <div class="embedded-video-header">
          <div class="embedded-video-title">
            <svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
            <span>${utils.escapeHtml(cleanTitle)}</span>
          </div>
        </div>
        <div class="embedded-video-player-wrapper">
          <video class="embedded-video-player" controls preload="metadata" playsinline>
            動画ストリームを解決中...
          </video>
        </div>
      `;

      iframe.parentNode.replaceChild(videoCard, iframe);

      api.get(`/api/media/resolve?entryId=${encodeURIComponent(mediaId)}&courseId=${targetCourseId}`)
        .then(res => {
          if (res.success && res.streamUrl) {
            const v = videoCard.querySelector('video');
            if (v) v.src = res.streamUrl;
          }
        }).catch(() => {});
      return;
    }
  });

  // 埋め込み動画の保存ボタンのバインド（WeakSetで多重防止＆画面復元対応）
  container.querySelectorAll('.btn-save-embedded-video').forEach(saveBtn => {
    if (boundContentButtons.has(saveBtn)) return;
    boundContentButtons.add(saveBtn);
    const card = saveBtn.closest('.embedded-video-card');
    const v = card?.querySelector('video');
    const vSrc = v?.getAttribute('src') || '';
    const titleText = card?.querySelector('.embedded-video-title span')?.textContent?.trim() || 'video.mp4';
    const idMatch = vSrc.match(/id=(\d+)/);
    saveBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      downloadSingleFile({
        id: idMatch ? idMatch[1] : null,
        url: vSrc,
        name: titleText,
        courseId: targetCourseId
      });
    });
  });

  // 2. 既存の <video> / <audio> / <img> タグの Canvas 相対パスおよび認証プロキシ補正
  const resolveFileProxy = (rawSrc, fallbackName = '') => {
    if (!rawSrc || (!rawSrc.startsWith('/') && !rawSrc.includes('instructure.com'))) return null;
    const fMatch = rawSrc.match(/\/files\/(\d+)/);
    if (!fMatch) return null;
    const vMatch = rawSrc.match(/[?&]verifier=([a-zA-Z0-9\-_]+)/);
    const verifier = vMatch ? vMatch[1] : '';
    const cMatch = rawSrc.match(/\/courses\/(\d+)/);
    const cid = cMatch ? cMatch[1] : targetCourseId;
    const nameParam = fallbackName ? `&name=${encodeURIComponent(fallbackName)}` : '';
    return `/api/files/download?id=${fMatch[1]}&verifier=${encodeURIComponent(verifier)}&courseId=${cid}&inline=true${nameParam}`;
  };

  container.querySelectorAll('video, audio').forEach(mediaEl => {
    mediaEl.classList.add('embedded-video-player');
    const newSrc = resolveFileProxy(mediaEl.getAttribute('src'));
    if (newSrc) mediaEl.src = newSrc;
    mediaEl.querySelectorAll('source').forEach(s => {
      const sNew = resolveFileProxy(s.getAttribute('src'));
      if (sNew) s.src = sNew;
    });
  });

  container.querySelectorAll('img').forEach(imgEl => {
    const src = imgEl.getAttribute('src') || '';
    const targetSrc = imgEl.dataset?.apiEndpoint || src;
    const fMatch = targetSrc.match(/\/files\/(\d+)/);
    if (fMatch && !src.startsWith('/api/files/download')) {
      const fileId = fMatch[1];
      const altName = utils.normalizeFileName(imgEl.getAttribute('alt') || `image_${fileId}.png`, `image_${fileId}.png`);
      const proxySrc = resolveFileProxy(targetSrc, altName);
      if (proxySrc) {
        imgEl.src = proxySrc;
        imgEl.style.cursor = 'zoom-in';
        if (!boundContentImages.has(imgEl)) {
          boundContentImages.add(imgEl);
          imgEl.addEventListener('click', (e) => {
            if (imgEl.closest('a')) return;
            e.preventDefault();
            openPdfPreviewModal(proxySrc, altName, fileId, targetCourseId);
          });
        }
      }
    }
  });

  // 3. リンクのインターセプト（ファイル形式精密判定・内部ページ/課題遷移・外部リンク）
  container.querySelectorAll('a').forEach(link => {
    // 既存属性の残存を除去してDOMシリアライズ汚染を防止
    link.removeAttribute('data-content-link-bound');
    if (boundContentLinks.has(link)) return;
    boundContentLinks.add(link);

    const href = link.getAttribute('href') || '';
    const text = link.textContent.trim();
    const title = link.getAttribute('title') || '';
    const endpoint = link.dataset.apiEndpoint || '';
    const returnType = link.dataset.apiReturntype || '';
    const endpointOrHref = endpoint || href;

    const cMatch = endpointOrHref.match(/\/courses\/(\d+)/);
    const resolvedCourseId = cMatch ? cMatch[1] : targetCourseId;

    // 3-1. Canvas 内部ページ
    const pageMatch = endpointOrHref.match(/\/courses\/\d+\/pages\/([^?#\/]+)/);
    if (pageMatch && !endpointOrHref.includes('/files/')) {
      link.style.cursor = 'pointer';
      link.addEventListener('click', (e) => {
        e.preventDefault();
        openPageModal(resolvedCourseId, pageMatch[1], text || title || '講義ノート');
      });
      return;
    }

    // 3-2. 課題
    const assignMatch = endpointOrHref.match(/\/courses\/\d+\/assignments\/(\d+)/);
    if (assignMatch && !endpointOrHref.includes('/files/') && !endpointOrHref.includes('/submissions/')) {
      const assignId = assignMatch[1];
      link.style.cursor = 'pointer';
      link.addEventListener('click', (e) => {
        e.preventDefault();
        const existing = (state.allAssignments || []).find(a => String(a.id) === String(assignId));
        openAssignmentModal(existing || {
          id: assignId,
          courseId: resolvedCourseId,
          name: text || title || '課題',
          courseName: '',
          submissionTypes: ['online_upload'],
          htmlUrl: href
        });
      });
      return;
    }

    // 3-3. ディスカッション
    const discMatch = endpointOrHref.match(/\/courses\/\d+\/discussion_topics\/(\d+)/);
    if (discMatch) {
      link.style.cursor = 'pointer';
      link.addEventListener('click', (e) => {
        e.preventDefault();
        openDiscussionModal(resolvedCourseId, discMatch[1], text || title || 'ディスカッション');
      });
      return;
    }

    // 3-4. ファイル判定とプレビュー/保存ハンドリング
    const textExt = utils.extractCleanExtension(text);
    const titleExt = utils.extractCleanExtension(title);
    const hrefExt = utils.extractCleanExtension(href);

    let candidateName = textExt ? utils.extractCleanFileNameFromText(text, text)
      : (titleExt ? utils.extractCleanFileNameFromText(title, title) : (text || title || ''));
    candidateName = utils.normalizeFileName(candidateName, '');

    const detectedExt = textExt || titleExt || hrefExt;
    const fileCategory = utils.classifyFile(detectedExt ? `file${detectedExt}` : (candidateName || href));

    const isPdf = fileCategory === 'pdf';
    const isPreviewable = utils.isPreviewableCategory(fileCategory);
    const isCanvasFile = href.includes('/files/') ||
                         endpoint.includes('/files/') ||
                         returnType === 'File' ||
                         link.classList.contains('instructure_file_link');

    if (isPreviewable || isCanvasFile || fileCategory === 'download') {
      link.classList.add(isPdf ? 'inline-pdf-link' : 'inline-file-link');
      link.style.cursor = 'pointer';

      link.addEventListener('click', async (e) => {
        e.preventDefault();

        const fMatch = endpointOrHref.match(/\/files\/(\d+)/);
        const fileId = fMatch ? fMatch[1] : null;
        const vMatch = href.match(/[?&]verifier=([a-zA-Z0-9\-_]+)/);
        const verifier = vMatch ? vMatch[1] : '';

        let safeName = utils.normalizeFileName(candidateName || (isPdf ? 'document.pdf' : 'download'));
        if (isPdf && !safeName.toLowerCase().endsWith('.pdf')) {
          safeName += '.pdf';
        } else if (!utils.extractCleanExtension(safeName) && detectedExt) {
          safeName += detectedExt;
        }

        // プレビュー可能形式（PDF / 画像 / CSV / テキスト・コード / 動画 / 音声）
        if (isPreviewable) {
          const previewUrl = fileId
            ? `/api/files/download?id=${fileId}&verifier=${encodeURIComponent(verifier)}&courseId=${resolvedCourseId || ''}&inline=true&name=${encodeURIComponent(safeName)}`
            : `/api/files/download?url=${encodeURIComponent(href)}&courseId=${resolvedCourseId || ''}&inline=true&name=${encodeURIComponent(safeName)}`;
          openPdfPreviewModal(previewUrl, safeName, fileId, resolvedCourseId);
          return;
        }

        // 非プレビュー形式（.docx, .xlsx, .zip など）
        if (fileCategory === 'download') {
          downloadSingleFile({
            id: fileId,
            url: href,
            name: safeName,
            courseId: resolvedCourseId
          });
          return;
        }

        // 拡張子不明の Canvas ファイル
        if (fileId) {
          try {
            const metaRes = await api.get(`/api/files/meta?id=${encodeURIComponent(fileId)}&courseId=${encodeURIComponent(resolvedCourseId || '')}&verifier=${encodeURIComponent(verifier)}`);
            const metaFile = metaRes?.file || (metaRes?.success ? metaRes : null);
            if (metaFile) {
              const realName = utils.normalizeFileName(metaFile.displayName || metaFile.filename || safeName, safeName);
              const realCat = utils.classifyFile(realName, metaFile.contentType);
              if (utils.isPreviewableCategory(realCat)) {
                const previewUrl = `/api/files/download?id=${fileId}&verifier=${encodeURIComponent(verifier)}&courseId=${resolvedCourseId || ''}&inline=true&name=${encodeURIComponent(realName)}`;
                openPdfPreviewModal(previewUrl, realName, fileId, resolvedCourseId);
                return;
              }
              downloadSingleFile({
                id: fileId,
                url: metaFile.url || href,
                name: realName,
                courseId: resolvedCourseId
              });
              return;
            }
          } catch (_) {}
        }

        downloadSingleFile({
          id: fileId,
          url: href,
          name: safeName,
          courseId: resolvedCourseId
        });
      });
    } else if (href && href !== '#' && !href.startsWith('javascript:')) {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        utils.openExternalUrl(href);
      });
    }
  });
}

function renderAnnouncements(announcements) {
  const list = document.getElementById('announcements-timeline-list');
  list.innerHTML = '';

  if (announcements.length === 0) {
    list.innerHTML = '<div style="color: var(--text-muted); padding: 32px; text-align: center;">新しいお知らせはありません。</div>';
    return;
  }

  const fragment = document.createDocumentFragment();
  announcements.forEach(a => {
    const card = document.createElement('div');
    card.className = 'announcement-card';

    const formattedDate = utils.formatDate(a.postedAt);
    const authorName = a.author || '担当教員';

    const courseId = a.contextCode ? a.contextCode.replace('course_', '') : '';
    const course = state.courses ? state.courses.find(c => String(c.id) === String(courseId)) : null;
    const courseName = course ? (course.cleanName || course.name) : '';
    const courseColor = utils.getCourseColor(courseName || courseId);

    const courseTagHtml = courseName
      ? `<span class="assignment-course ${courseColor.tagClass}">${courseName}</span>`
      : '';

    card.innerHTML = `
      <div class="announcement-header">
        <div class="announcement-title-row">
          <h3 class="announcement-title">${a.title}</h3>
        </div>
        <div class="announcement-meta-row">
          ${courseTagHtml}
          <span class="announcement-time-badge">
            <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
            ${formattedDate}
          </span>
          <span class="announcement-author-badge">
            <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>
            ${authorName}
          </span>
        </div>
      </div>
      <div class="announcement-body">${a.message}</div>
    `;

    // 本文内のファイル・PDFリンクを内蔵PDFプレビューへバインド
    const bodyEl = card.querySelector('.announcement-body');
    if (bodyEl) {
      setupContentLinks(bodyEl, courseId);
    }

    // 添付ファイル（attachments）が存在する場合は専用のアクションチップを表示
    if (a.attachments && a.attachments.length > 0) {
      const attachWrap = document.createElement('div');
      attachWrap.className = 'announcement-attachments';
      attachWrap.style.cssText = 'margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--border-subtle); display: flex; flex-wrap: wrap; gap: 8px; align-items: center;';

      const label = document.createElement('span');
      label.style.cssText = 'font-size: 11.5px; font-weight: 600; color: var(--text-muted); margin-right: 4px;';
      label.textContent = '添付ファイル:';
      attachWrap.appendChild(label);

      a.attachments.forEach(att => {
        const attName = utils.normalizeFileName(att.display_name || att.filename || '添付ファイル', '添付ファイル');
        const attCat = utils.classifyFile(attName, att['content-type']);
        const isPreviewable = utils.isPreviewableCategory(attCat);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `action-chip-btn ${isPreviewable ? 'action-submit' : 'action-download'}`;
        btn.innerHTML = `
          <svg width="13" height="13" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="${isPreviewable ? 'M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z' : 'M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12'}"/></svg>
          <span>${utils.escapeHtml(attName)}</span>
        `;
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          if (isPreviewable) {
            const previewUrl = `/api/files/download?id=${att.id || ''}&url=${encodeURIComponent(att.url || '')}&courseId=${courseId}&inline=true&name=${encodeURIComponent(attName)}`;
            openPdfPreviewModal(previewUrl, attName, att.id, courseId);
          } else {
            downloadSingleFile({ id: att.id, url: att.url, name: attName, courseId });
          }
        });
        attachWrap.appendChild(btn);
      });

      card.appendChild(attachWrap);
    }

    fragment.appendChild(card);
  });
  list.appendChild(fragment);
}

// 設定画面のイベント登録
function setupSettingsEvents() {
  const saveBtn = document.getElementById('btn-save-settings');
  const clearCacheBtn = document.getElementById('btn-clear-cache');
  const batterySwitch = document.getElementById('cfg-battery-saver');

  api.get('/api/config').then(res => {
    const cfg = res?.config || res;
    if (res && res.success && cfg) {
      state.config = cfg;
      document.getElementById('cfg-base-url').value = cfg.baseUrl || '';
      document.getElementById('cfg-api-token').value = cfg.maskedToken || cfg.apiToken || '';
      if (cfg.currentQuarter) {
        document.getElementById('cfg-quarter').value = cfg.currentQuarter;
        state.currentQuarter = cfg.currentQuarter;
        updateQuarterIndicators();
      }
      if (cfg.batteryMode && ['auto', 'on', 'off'].includes(cfg.batteryMode)) {
        state.batteryMode = cfg.batteryMode;
        try { localStorage.setItem(STORAGE_KEY_BATTERY_MODE, cfg.batteryMode); } catch (_) {}
        if (window.evaluateAppBatterySaving) window.evaluateAppBatterySaving();
      }
      if (batterySwitch) {
        batterySwitch.checked = Boolean(cfg.batterySaver);
      }
      const welcomeBanner = document.getElementById('setting-welcome-banner');
      if (welcomeBanner) {
        const configured = Boolean(cfg.isConfigured || (cfg.baseUrl && (cfg.apiToken || cfg.hasToken)));
        welcomeBanner.style.display = configured ? 'none' : 'flex';
      }
    }
  });

  saveBtn.addEventListener('click', async () => {
    const baseUrl = document.getElementById('cfg-base-url').value.trim();
    const apiToken = document.getElementById('cfg-api-token').value.trim();
    const currentQuarter = document.getElementById('cfg-quarter').value.trim();

    if (!baseUrl || (!apiToken && !state.config?.hasToken)) {
      showToast('Base URLとAPIトークンを入力してください', 'error');
      return;
    }

    const originalText = saveBtn.innerHTML;
    saveBtn.disabled = true;
    saveBtn.innerHTML = '保存中...';

    try {
      try {
        localStorage.setItem(STORAGE_KEY_BATTERY_MODE, state.batteryMode);
      } catch (_) {}
      const theme = document.documentElement.getAttribute('data-theme') || 'dark';
      const res = await api.post('/api/config', {
        baseUrl,
        apiToken,
        currentQuarter,
        theme,
        batteryMode: state.batteryMode
      });
      if (res.success) {
        state.config = res.config || { ...(state.config || {}), baseUrl, apiToken, currentQuarter, theme, batteryMode: state.batteryMode };
        state.currentQuarter = currentQuarter;
        updateQuarterIndicators();
        showToast('設定を保存しました。Canvasからデータを取得しています...', 'success');

        // 初回ウェルカムバナーを非表示にしてダッシュボードへ遷移
        const welcomeBanner = document.getElementById('setting-welcome-banner');
        if (welcomeBanner) welcomeBanner.style.display = 'none';
        switchView('dashboard');

        await loadCourses(true);
        await loadAllAssignments(true);
        api.get('/api/me').then(meRes => {
          if (meRes.success && meRes.profile) {
            renderProfile(meRes.profile);
          }
        }).catch(() => {});
      }
    } catch (err) {
      showToast(`保存エラー: ${err.message}`, 'error');
    } finally {
      saveBtn.disabled = false;
      saveBtn.innerHTML = originalText;
    }
  });

  clearCacheBtn.addEventListener('click', async () => {
    try {
      state.materialsCache.clear();
      try {
        Object.keys(sessionStorage).forEach(k => {
          if (k.startsWith('horizon_materials_') || k.startsWith('canvas_horizon_materials_')) sessionStorage.removeItem(k);
        });
      } catch (_) {}
      await api.post('/api/cache/clear', {});
      showToast('キャッシュをクリアしました', 'success');
      await loadCourses(true);
      await loadAllAssignments(true);
    } catch (err) {
      showToast(`キャッシュクリア失敗: ${err.message}`, 'error');
    }
  });

  // アプリ内アップデート確認ボタン
  const checkUpdateBtn = document.getElementById('btn-check-update');
  if (checkUpdateBtn) {
    checkUpdateBtn.addEventListener('click', () => {
      checkAppUpdates(true);
    });
  }
}

// ==========================================================================
// アプリアップデート制御ロジック (electron-updater + Update Modal)
// ==========================================================================
let currentUpdateData = null;
let isUpdateDownloading = false;
let isUpdateDownloaded = false;

function closeUpdateModal() {
  const modal = document.getElementById('update-modal');
  if (modal) {
    modal.classList.remove('open');
    modal.style.display = 'none';
  }
}

function showUpdateModal(updateData) {
  const modal = document.getElementById('update-modal');
  if (!modal) return;

  const currentVerText = document.getElementById('app-current-version')?.textContent || 'v1.1.2';

  if (!updateData) {
    updateData = currentUpdateData || {
      currentVersion: currentVerText,
      latestVersion: 'v1.1.3',
      hasUpdate: true
    };
  }
  currentUpdateData = updateData;

  const curVerEl = document.getElementById('update-modal-current-ver');
  if (curVerEl) curVerEl.textContent = updateData.currentVersion || currentVerText;

  const latestVerEl = document.getElementById('update-modal-latest-ver');
  if (latestVerEl) latestVerEl.textContent = updateData.latestVersion || 'v1.1.3';

  const dateEl = document.getElementById('update-modal-date');
  if (dateEl) {
    if (updateData.publishedAt) {
      try {
        const d = new Date(updateData.publishedAt);
        dateEl.textContent = `(${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} 公開)`;
      } catch (_) {
        dateEl.textContent = '';
      }
    } else {
      dateEl.textContent = '';
    }
  }

  const notesEl = document.getElementById('update-modal-notes');
  if (notesEl) {
    if (updateData.releaseNotes && updateData.releaseNotes.trim()) {
      notesEl.textContent = updateData.releaseNotes.trim();
    } else {
      notesEl.textContent = `バージョン ${updateData.latestVersion || '最新'} が利用可能です。\nセキュリティの強化、更新プロセスの信頼性向上、および動作の安定性改善が含まれています。`;
    }
  }

  const manualLink = document.getElementById('update-manual-link');
  if (manualLink) {
    manualLink.onclick = (e) => {
      e.preventDefault();
      const url = updateData.downloadUrl || updateData.zipUrl || 'https://github.com/shizengakari/Horizon/releases';
      utils.openExternalUrl(url);
    };
  }

  const actionBtn = document.getElementById('btn-update-action');
  const progressWrap = document.getElementById('update-modal-progress-wrap');

  if (isUpdateDownloaded) {
    if (progressWrap) progressWrap.style.display = 'none';
    if (actionBtn) {
      actionBtn.textContent = '今すぐ再起動して更新';
      actionBtn.disabled = false;
      actionBtn.onclick = () => {
        actionBtn.disabled = true;
        actionBtn.textContent = '再起動中...';
        if (window.desktopAPI && typeof window.desktopAPI.quitAndInstall === 'function') {
          window.desktopAPI.quitAndInstall();
        }
      };
    }
  } else if (isUpdateDownloading) {
    if (progressWrap) progressWrap.style.display = 'flex';
    if (actionBtn) {
      actionBtn.textContent = 'ダウンロード中...';
      actionBtn.disabled = true;
    }
  } else {
    if (progressWrap) progressWrap.style.display = 'none';
    if (actionBtn) {
      actionBtn.textContent = '今すぐアップデート';
      actionBtn.disabled = false;
      actionBtn.onclick = async () => {
        if (window.desktopAPI && typeof window.desktopAPI.startDownloadUpdate === 'function') {
          isUpdateDownloading = true;
          actionBtn.disabled = true;
          actionBtn.textContent = 'ダウンロード中...';
          if (progressWrap) progressWrap.style.display = 'flex';
          const res = await window.desktopAPI.startDownloadUpdate();
          if (!res || !res.success) {
            isUpdateDownloading = false;
            actionBtn.disabled = false;
            actionBtn.textContent = 'ブラウザでダウンロード';
            actionBtn.onclick = () => {
              utils.openExternalUrl(updateData.downloadUrl || 'https://github.com/shizengakari/Horizon/releases');
            };
          } else if (res.status === 'downloaded' || res.type === 'downloaded') {
            if (typeof window.__dispatchUpdateStatus === 'function') {
              window.__dispatchUpdateStatus({
                status: 'downloaded',
                type: 'downloaded',
                version: res.version || updateData.latestVersion
              });
            }
          }
        } else {
          utils.openExternalUrl(updateData.downloadUrl || 'https://github.com/shizengakari/Horizon/releases');
        }
      };
    }
  }

  modal.style.display = 'flex';
  modal.classList.add('open');
}

// アプリ全体の自動アップデート確認関数
async function checkAppUpdates(isManual = false) {
  const banner = document.getElementById('header-update-banner');
  const bannerText = document.getElementById('header-update-text');
  const restartBtn = document.getElementById('btn-header-update-restart');
  const checkUpdateBtn = document.getElementById('btn-check-update');
  const updateDesc = document.getElementById('update-status-desc');

  if (isManual && checkUpdateBtn) {
    checkUpdateBtn.disabled = true;
    checkUpdateBtn.textContent = '確認中...';
  }

  try {
    let appInfo = null;
    if (window.desktopAPI && typeof window.desktopAPI.getAppInfo === 'function') {
      try {
        appInfo = await window.desktopAPI.getAppInfo();
      } catch (_) {}
    }

    const res = await api.get('/api/app/check-update');
    const verTag = document.getElementById('app-current-version');
    if (verTag && res && res.currentVersion) {
      verTag.textContent = res.currentVersion;
    }

    if (res && res.hasUpdate) {
      currentUpdateData = res;

      // ヘッダーバナー表示
      if (banner && bannerText && restartBtn) {
        if (!isUpdateDownloading && !isUpdateDownloaded) {
          bannerText.textContent = `新バージョン (${res.latestVersion}) 利用可能`;
          restartBtn.textContent = '詳細 / 更新';
          restartBtn.disabled = false;
          banner.style.display = 'flex';
          banner.style.cursor = 'pointer';
          banner.onclick = () => showUpdateModal(res);
          restartBtn.onclick = (e) => {
            e.stopPropagation();
            showUpdateModal(res);
          };
        }
      }

      // 設定画面の更新説明
      if (updateDesc) {
        updateDesc.innerHTML = `<span style="color: var(--accent-primary); font-weight: 600;">新バージョン (${res.latestVersion}) が利用可能です</span>`;
      }
      if (checkUpdateBtn) {
        checkUpdateBtn.textContent = 'アップデートを確認';
        checkUpdateBtn.classList.remove('btn-secondary');
        checkUpdateBtn.classList.add('btn-primary');
        checkUpdateBtn.disabled = false;
        checkUpdateBtn.onclick = () => showUpdateModal(res);
      }

      // 手動で更新確認を押した場合モーダルを即座に開く、または既に開いていれば最新データで更新
      const updateModalEl = document.getElementById('update-modal');
      if (isManual || (updateModalEl && updateModalEl.classList.contains('open'))) {
        showUpdateModal(res);
      } else {
        // 自動確認時は控えめにトースト
        showToast(`新バージョン ${res.latestVersion} が利用可能です。上部バーまたは設定から更新できます。`, 'info');
      }

      // Electronネイティブの autoUpdater バックグラウンド確認
      if (window.desktopAPI && appInfo && appInfo.isPackaged && typeof window.desktopAPI.checkForUpdates === 'function') {
        window.desktopAPI.checkForUpdates().catch(() => {});
      }
    } else if (res && res.success) {
      if (updateDesc) {
        updateDesc.textContent = '最新バージョンです';
      }
      if (checkUpdateBtn) {
        checkUpdateBtn.disabled = false;
        checkUpdateBtn.textContent = isManual ? '最新です' : '更新を確認';
        if (isManual) {
          setTimeout(() => {
            checkUpdateBtn.textContent = '更新を確認';
          }, 2500);
        }
      }
      if (isManual) {
        showToast(`お使いのバージョンは最新です (${res.currentVersion})`, 'success');
      }
    } else {
      if (updateDesc) {
        updateDesc.innerHTML = `<span style="color: #ef4444; font-weight: 500;">更新の確認に失敗しました</span>`;
      }
      if (checkUpdateBtn) {
        checkUpdateBtn.disabled = false;
        checkUpdateBtn.textContent = '再試行';
      }
      if (isManual) {
        showToast('更新の確認に失敗しました。ネットワークをご確認ください。', 'warning');
      }
    }
  } catch (err) {
    if (updateDesc) {
      updateDesc.innerHTML = `<span style="color: #ef4444; font-weight: 500;">更新の確認に失敗しました</span>`;
    }
    if (checkUpdateBtn) {
      checkUpdateBtn.disabled = false;
      checkUpdateBtn.textContent = '更新を確認';
    }
    if (isManual) {
      showToast('アップデート確認中にエラーが発生しました', 'error');
    }
  }
}

// コマンドパレット (Ctrl+K)
function setupCommandPalette() {
  const overlay = document.getElementById('command-palette');
  const searchInput = document.getElementById('palette-search-input');
  const resultsList = document.getElementById('palette-results-list');
  let selectedIndex = 0;
  let currentItems = [];
  let paletteIndex = [];

  // ひらがな・カタカナ正規化用の簡易ヘルパー
  const normalizeKana = (str) => {
    if (!str) return '';
    return String(str).normalize('NFKC').toLowerCase()
      .replace(/[\u30a1-\u30f6]/g, m => String.fromCharCode(m.charCodeAt(0) - 0x60));
  };

  // パレット起動時に全キャッシュ済み科目・課題・お知らせの検索インデックスを1度だけ構築（キー入力ごとのNFKC正規化を排除）
  function buildPaletteIndex() {
    const items = [];
    const courseNameById = new Map();
    (state.courses || []).forEach(c => {
      courseNameById.set(String(c.id), c.cleanName || c.name || '');
    });

    // 1. 講義資料（現在選択中の科目＋state.materialsCache 内の全キャッシュ済み科目を横断検索）
    const courseModulesMap = new Map();
    if (state.materialsCourseId && Array.isArray(state.groupedMaterials) && state.groupedMaterials.length > 0) {
      courseModulesMap.set(String(state.materialsCourseId), state.groupedMaterials);
    }
    if (state.materialsCache instanceof Map) {
      for (const [cid, entry] of state.materialsCache.entries()) {
        const mods = (entry && entry.data) ? entry.data : entry;
        if (Array.isArray(mods) && !courseModulesMap.has(String(cid))) {
          courseModulesMap.set(String(cid), mods);
        }
      }
    }

    for (const [cid, mods] of courseModulesMap.entries()) {
      const cName = courseNameById.get(String(cid)) || (String(cid) === String(state.materialsCourseId) ? getSelectedCourseName() : '');
      mods.forEach(m => {
        (m.items || []).forEach(it => {
          const title = it.displayName || it.title || '';
          const extUrl = it.externalUrl || it.url || it.htmlUrl;
          const ytId = utils.extractYouTubeVideoId(extUrl);
          const isVideo = Boolean(ytId);
          const isFile = it.type === 'File';
          const isPdf = isFile && title.toLowerCase().endsWith('.pdf');
          const isPage = it.type === 'Page';

          let type = '資料';
          let typeColor = 'background: rgba(16, 185, 129, 0.16); color: #6ee7b7; border: 1px solid rgba(16, 185, 129, 0.3);';

          if (isPdf) {
            type = 'PDF';
            typeColor = 'background: rgba(244, 63, 94, 0.16); color: #fda4af; border: 1px solid rgba(244, 63, 94, 0.3);';
          } else if (isVideo) {
            type = '動画';
            typeColor = 'background: rgba(239, 68, 68, 0.16); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.3);';
          } else if (isPage) {
            type = 'ノート';
            typeColor = 'background: rgba(245, 158, 11, 0.16); color: #fcd34d; border: 1px solid rgba(245, 158, 11, 0.3);';
          }

          const rawSearch = `${title} ${m.name || ''} ${cName} ${isVideo ? '動画 video youtube' : ''}`;
          items.push({
            type,
            badgeStyle: typeColor,
            title,
            subtitle: `${cName ? `${cName} • ` : ''}${m.name || 'モジュール'}`,
            normSearch: normalizeKana(rawSearch),
            action: () => {
              closePalette();
              const targetCourseId = it.courseId || cid;
              const isItemLocked = Boolean(
                it.isLocked ||
                it.lockedForUser ||
                m.isLocked ||
                (it.unlockAt && new Date(it.unlockAt).getTime() > Date.now()) ||
                (it.lockAt && new Date(it.lockAt).getTime() <= Date.now()) ||
                (m.unlockAt && new Date(m.unlockAt).getTime() > Date.now())
              );
              if (isItemLocked && it.type !== 'Assignment') {
                openLockedItemDetailModal({ ...it, courseId: targetCourseId }, { moduleUnlockAt: m.unlockAt, moduleName: m.name });
                return;
              }
              const fileCat = isFile ? utils.classifyFile(title, it.contentType) : 'unknown';
              if (isFile && utils.isPreviewableCategory(fileCat) && it.id) {
                openPdfPreviewModal(`/api/files/download?id=${it.id}&courseId=${targetCourseId}&inline=true&name=${encodeURIComponent(title)}`, title, it.id, targetCourseId);
              } else if (isVideo) {
                openYouTubeModal(ytId, title, extUrl);
              } else if (isPage && it.pageUrl) {
                openPageModal(targetCourseId, it.pageUrl, title, it);
              } else if (it.type === 'Discussion' || it.type === 'DiscussionTopic') {
                openDiscussionModal(targetCourseId, it.topicId || it.contentId || it.id, title, it);
              } else if (it.type === 'Assignment' || it.type === 'Quiz') {
                const existing = (state.allAssignments || []).find(a =>
                  String(a.courseId) === String(targetCourseId) &&
                  (String(a.id) === String(it.assignmentId || it.contentId || it.id) || a.name === title)
                );
                if (existing) {
                  openAssignmentModal(existing);
                } else {
                  openAssignmentModal({
                    id: it.assignmentId || it.contentId || it.id,
                    courseId: targetCourseId,
                    name: title,
                    courseName: cName,
                    submissionTypes: it.submissionTypes || (it.type === 'Quiz' ? ['online_quiz'] : ['online_upload']),
                    isSubmitted: Boolean(it.isSubmitted),
                    isLocked: isItemLocked,
                    unlockAt: it.unlockAt || m.unlockAt || null,
                    lockAt: it.lockAt || null,
                    dueAt: it.dueAt || null,
                    pointsPossible: it.pointsPossible,
                    description: it.description || '',
                    lockExplanation: it.lockExplanation || null,
                    htmlUrl: it.htmlUrl || it.url || '',
                    submission: it.submission
                  });
                }
              } else if (isFile) {
                downloadSingleFile({
                  id: it.id,
                  url: it.url,
                  name: title,
                  courseId: targetCourseId
                });
              } else if (extUrl) {
                utils.openExternalUrl(extUrl);
              }
            }
          });
        });
      });
    }

    // 2. お知らせ
    if (Array.isArray(state.announcements)) {
      state.announcements.forEach(a => {
        items.push({
          type: 'お知らせ',
          badgeStyle: 'background: rgba(168, 85, 247, 0.16); color: #d8b4fe; border: 1px solid rgba(168, 85, 247, 0.3);',
          title: a.title,
          subtitle: `${a.author || '教員'} • ${utils.formatDate(a.postedAt)}`,
          normSearch: normalizeKana(`${a.title || ''} ${a.author || ''} ${utils.stripHtml(a.message || '')}`),
          action: () => {
            closePalette();
            switchView('announcements');
          }
        });
      });
    }

    // 3. 課題アイテム
    (state.allAssignments || []).forEach(a => {
      items.push({
        type: '課題',
        badgeStyle: 'background: rgba(99, 102, 241, 0.16); color: #a5b4fc; border: 1px solid rgba(99, 102, 241, 0.3);',
        title: a.name,
        subtitle: `${a.courseName || ''} • 締切: ${utils.formatDate(a.dueAt)}`,
        normSearch: normalizeKana(`${a.name || ''} ${a.courseName || ''} ${a.cleanCourseName || ''}`),
        action: () => {
          closePalette();
          openAssignmentModal(a);
        }
      });
    });

    // 4. 科目アイテム
    (state.courses || []).forEach(c => {
      items.push({
        type: '科目',
        badgeStyle: 'background: rgba(6, 182, 212, 0.16); color: #67e8f9; border: 1px solid rgba(6, 182, 212, 0.3);',
        title: `${c.cleanName || c.name}`,
        subtitle: `${c.quarter ? `[${c.quarter}] ` : ''}${c.courseCode || '履修科目'} • 講義資料を開く`,
        normSearch: normalizeKana(`${c.name || ''} ${c.cleanName || ''} ${c.courseCode || ''}`),
        action: () => {
          closePalette();
          state.materialsCourseId = c.id;
          const matSelect = document.getElementById('material-course-select');
          if (matSelect) matSelect.value = c.id;
          updateMaterialsCourseHeader(c.id);
          switchView('materials');
          loadCourseMaterialsGrouped(c.id, false);
        }
      });
    });

    paletteIndex = items;
  }

  function openPalette() {
    buildPaletteIndex();
    overlay.classList.add('open');
    searchInput.value = '';
    searchInput.focus();
    selectedIndex = 0;
    renderPaletteResults('');
  }

  function closePalette() {
    overlay.classList.remove('open');
    // 閉鎖時に検索インデックスと結果DOMを即時解放してRAMを節約
    paletteIndex = [];
    currentItems = [];
    if (resultsList) resultsList.innerHTML = '';
  }

  document.getElementById('global-search-trigger').addEventListener('click', openPalette);

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (overlay.classList.contains('open')) closePalette();
      else openPalette();
      return;
    }

    if (!overlay.classList.contains('open')) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      closePalette();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (currentItems.length > 0) {
        selectedIndex = (selectedIndex + 1) % currentItems.length;
        updateActiveItem();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (currentItems.length > 0) {
        selectedIndex = (selectedIndex - 1 + currentItems.length) % currentItems.length;
        updateActiveItem();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (currentItems.length > 0 && currentItems[selectedIndex]) {
        currentItems[selectedIndex].action();
      }
    }
  });

  function updateActiveItem() {
    const items = resultsList.querySelectorAll('.palette-item');
    items.forEach((item, idx) => {
      const isActive = idx === selectedIndex;
      item.classList.toggle('active', isActive);
      if (isActive) {
        item.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    });
  }

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closePalette();
  });

  const debouncedRenderPalette = debounce((q) => {
    renderPaletteResults(q);
  }, 60);

  searchInput.addEventListener('input', (e) => {
    selectedIndex = 0;
    debouncedRenderPalette(e.target.value.toLowerCase().trim());
  });

  function renderPaletteResults(rawQuery) {
    resultsList.innerHTML = '';
    const normQuery = normalizeKana((rawQuery || '').trim());
    currentItems = !normQuery
      ? paletteIndex.slice(0, 16)
      : paletteIndex.filter(item => item.normSearch.includes(normQuery)).slice(0, 16);

    if (currentItems.length === 0) {
      resultsList.innerHTML = '<div style="color: var(--text-muted); padding: 24px; text-align: center; font-size: 13px;">該当するPDF資料、課題、お知らせ、科目が見つかりません</div>';
      return;
    }

    const fragment = document.createDocumentFragment();
    currentItems.slice(0, 16).forEach((it, idx) => {
      const el = document.createElement('div');
      el.className = `palette-item${idx === selectedIndex ? ' active' : ''}`;

      el.innerHTML = `
        <span class="file-icon-badge" style="${it.badgeStyle || ''}">${it.type}</span>
        <div style="display: flex; flex-direction: column; overflow: hidden; flex: 1;">
          <span style="font-weight: 600; color: var(--text-main); font-size: 13.5px; line-height: 1.4; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${utils.escapeHtml(it.title)}</span>
          <span style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${utils.escapeHtml(it.subtitle)}</span>
        </div>
        <kbd style="font-size: 10px; opacity: 0.6;">↵</kbd>
      `;

      el.addEventListener('mouseenter', () => {
        selectedIndex = idx;
        updateActiveItem();
      });

      el.addEventListener('click', it.action);
      fragment.appendChild(el);
    });
    resultsList.appendChild(fragment);
  }
}

window.addEventListener('DOMContentLoaded', initApp);
