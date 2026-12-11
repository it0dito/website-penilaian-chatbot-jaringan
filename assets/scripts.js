(() => {
    'use strict';

    // Konfigurasi default dari .env / informasi-supabase.md (fallback jika dibuka tanpa server.js)
    const DEFAULT_CONFIG = {
        supabaseUrl: 'https://jbbybwfhbnhvvkoisspa.supabase.co',
        supabasePublishableKey: 'sb_publishable_BJonUNLk-25aeAa_S4cbPw_T17GMn7f'
    };

    const SESSION_STORAGE_KEY = 'rag_eval_session_v1';

    const STATUS_LABELS = {
        relevan: 'Relevan',
        tidak_relevan: 'Tidak Relevan',
        belum_dinilai: 'Belum Dinilai'
    };

    const EMBEDDED_SQL_SCHEMA = `-- Jalankan script ini di Supabase Dashboard -> SQL Editor -> New Query
CREATE TABLE IF NOT EXISTS public.akun_penilai (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    nama TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('penilai_1', 'penilai_2', 'penilai_3', 'admin')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.pertanyaan_evaluasi (
    id BIGSERIAL PRIMARY KEY,
    kode_soal TEXT UNIQUE NOT NULL,
    urutan INTEGER NOT NULL DEFAULT 0,
    matkul TEXT NOT NULL,
    pertanyaan TEXT NOT NULL,
    jawaban TEXT NOT NULL,
    status_generasi TEXT NOT NULL DEFAULT 'ok',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.penilaian_evaluasi (
    id BIGSERIAL PRIMARY KEY,
    pertanyaan_id BIGINT NOT NULL REFERENCES public.pertanyaan_evaluasi(id) ON DELETE CASCADE,
    penilai_role TEXT NOT NULL CHECK (penilai_role IN ('penilai_1', 'penilai_2', 'penilai_3')),
    penilai_username TEXT NOT NULL,
    status_penilaian TEXT NOT NULL DEFAULT 'belum_dinilai'
        CHECK (status_penilaian IN ('relevan', 'tidak_relevan', 'belum_dinilai')),
    catatan TEXT DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_penilaian_per_penilai UNIQUE (pertanyaan_id, penilai_role)
);

GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT ON public.akun_penilai TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pertanyaan_evaluasi TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.penilaian_evaluasi TO anon, authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated;

ALTER TABLE public.akun_penilai ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pertanyaan_evaluasi ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.penilaian_evaluasi ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow read akun_penilai" ON public.akun_penilai;
CREATE POLICY "Allow read akun_penilai" ON public.akun_penilai FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Allow all pertanyaan_evaluasi" ON public.pertanyaan_evaluasi;
CREATE POLICY "Allow all pertanyaan_evaluasi" ON public.pertanyaan_evaluasi FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow all penilaian_evaluasi" ON public.penilaian_evaluasi;
CREATE POLICY "Allow all penilaian_evaluasi" ON public.penilaian_evaluasi FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

INSERT INTO public.akun_penilai (username, password_hash, nama, role)
VALUES
    ('amnhidayat', '2bef84d2faa6f2c96dc3cf840f671e1333cc75e20638bca1f42874a50cfce4dc', 'Andi Muhammad Nur Hidayat', 'penilai_1'),
    ('frsdjafar',  'e6941e67114037eee0e2e08565dc83c790bb7161f052c33016581ff3a5e3a46c', 'Fatur Rizki S. Djafar', 'penilai_2'),
    ('arqadri',    'c7a01e5582ae83d590d326303777013d15dacac3dc84092d0d863e6df79952ee', 'Ahmad Rifal Qadri', 'penilai_3'),
    ('admin',      '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9', 'Admin / Peneliti', 'admin')
ON CONFLICT (username) DO NOTHING;`;

    const PAGE_SIZE = 20;

    // State aplikasi
    const state = {
        supabase: null,
        user: null,
        activeTab: 'penilaian', // 'penilaian' | 'rekap'
        questions: [],
        currentPage: 1,
        myRatings: new Map(), // pertanyaan_id -> { status_penilaian, catatan }
        unsavedIds: new Set(),
        rawViewIds: new Set(),
        allRatings: [], // semua penilaian untuk rekap 3 penilai
        expandedRekapIds: new Set(),
        editingQuestionId: null,
        isSaving: false,
        isSeeding: false
    };

    // Referensi DOM
    const el = {};

    function cacheElements() {
        const ids = [
            'toastContainer', 'navbar', 'navTabsContainer', 'navTabPenilaian', 'navTabRekap', 'dbStatusBadge',
            'activeUserBadge', 'btnLogout', 'loginView', 'loginConnDot', 'loginConnText',
            'dbSetupAlert', 'dbSetupAlertMsg', 'btnShowSqlFromAlert',
            'loginForm', 'loginUsername', 'loginPassword', 'loginErrorBox', 'btnLoginSubmit',
            'penilaiView', 'emptyDatasetBanner', 'btnSeedFromPenilai',
            'statTotal', 'statRelevan', 'statRelevanPct', 'statTidakRelevan', 'statTidakRelevanPct',
            'statBelumDinilai', 'statProgressBar',
            'btnToggleFilterDropdown', 'filterDropdownPanel', 'filterChevron',
            'filterMatkul', 'filterStatus', 'filterGenerasi', 'searchInput', 'filteredCountLabel',
            'chkAllRelevan', 'chkAllTidakRelevan', 'btnAllBelumDinilai', 'toggleAutoSave',
            'btnSaveAll', 'unsavedBadge', 'questionsContainer', 'paginationContainer',
            'rekapView', 'rekapP1Pct', 'rekapP1Count', 'rekapP1Detail',
            'rekapP2Pct', 'rekapP2Count', 'rekapP2Detail',
            'rekapP3Pct', 'rekapP3Count', 'rekapP3Detail',
            'rekapFinalRel', 'rekapFinalNon', 'rekapFinalBelum',
            'btnRefreshRekap', 'btnExportJson', 'btnPreviewJson', 'btnCopyJson',
            'chkExportFilteredOnly', 'dataSyncPanel', 'btnSeedData', 'fileUploadJson', 'btnShowSqlFromRekap',
            'rekapFilterMatkul', 'rekapFilterRelevansi', 'rekapFilterGenerasi', 'rekapSearch', 'rekapTableBody',
            'editAnswerModal', 'editAnswerMeta', 'editAnswerQuestion', 'editAnswerStatus',
            'editAnswerText', 'editAnswerForm', 'btnCloseEditModal', 'btnCancelEditModal', 'btnSaveEditAnswer',
            'jsonPreviewModal', 'jsonPreviewSubtitle', 'jsonPreviewContent',
            'btnCloseJsonModal', 'btnModalCopyJson', 'btnModalDownloadJson',
            'sqlSetupModal', 'sqlSetupContent', 'btnCloseSqlModal', 'btnCopySql'
        ];
        ids.forEach((id) => {
            el[id] = document.getElementById(id);
        });
    }

    // ==================== UTILITAS ====================

    function showToast(message, type = 'info') {
        const palette = {
            success: 'bg-emerald-600 text-white border-emerald-700',
            error: 'bg-rose-600 text-white border-rose-700',
            warning: 'bg-amber-500 text-slate-950 border-amber-600',
            info: 'bg-slate-900 text-white border-slate-800'
        };
        const toast = document.createElement('div');
        toast.className = `pointer-events-auto px-4 py-3 rounded-xl border shadow-lg text-xs sm:text-sm font-medium transition-all duration-300 transform translate-y-0 opacity-100 ${palette[type] || palette.info}`;
        toast.textContent = message;
        el.toastContainer.appendChild(toast);

        setTimeout(() => {
            toast.classList.add('opacity-0', '-translate-y-2');
            setTimeout(() => toast.remove(), 300);
        }, 3500);
    }

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * Render markdown ringan (tabel, code block, bold, italic, list) menjadi HTML aman.
     */
    function renderSimpleMarkdown(rawText) {
        const text = String(rawText ?? '').replace(/\r\n/g, '\n');
        const escaped = escapeHtml(text);

        // Ekstrak code fence terlebih dahulu
        const codeBlocks = [];
        let processed = escaped.replace(/```([\w-]*)\n([\s\S]*?)```/g, (_, _lang, code) => {
            const token = `@@CODEBLOCK_${codeBlocks.length}@@`;
            codeBlocks.push(`<pre><code>${code.trimEnd()}</code></pre>`);
            return token;
        });

        const lines = processed.split('\n');
        const htmlLines = [];
        let i = 0;

        while (i < lines.length) {
            const line = lines[i];

            // Deteksi tabel Markdown: baris mengandung | dan baris berikutnya adalah separator |---|
            if (
                line.trim().startsWith('|') &&
                i + 1 < lines.length &&
                /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
            ) {
                const tableRows = [];
                while (i < lines.length && lines[i].trim().includes('|')) {
                    tableRows.push(lines[i]);
                    i++;
                }
                htmlLines.push(buildHtmlTable(tableRows));
                continue;
            }

            // Bullet list
            if (/^\s*[-*•]\s+/.test(line)) {
                const items = [];
                while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
                    items.push(`<li>${formatInlineMarkdown(lines[i].replace(/^\s*[-*•]\s+/, ''))}</li>`);
                    i++;
                }
                htmlLines.push(`<ul>${items.join('')}</ul>`);
                continue;
            }

            // Numbered list
            if (/^\s*\d+\.\s+/.test(line)) {
                const items = [];
                while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
                    items.push(`<li>${formatInlineMarkdown(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
                    i++;
                }
                htmlLines.push(`<ol>${items.join('')}</ol>`);
                continue;
            }

            // Headings
            const hMatch = line.match(/^(#{1,4})\s+(.*)$/);
            if (hMatch) {
                const level = hMatch[1].length;
                htmlLines.push(`<h${level}>${formatInlineMarkdown(hMatch[2])}</h${level}>`);
                i++;
                continue;
            }

            // Empty line
            if (!line.trim()) {
                htmlLines.push('<div class="h-1.5"></div>');
                i++;
                continue;
            }

            htmlLines.push(`<p>${formatInlineMarkdown(line)}</p>`);
            i++;
        }

        let result = htmlLines.join('');
        codeBlocks.forEach((block, idx) => {
            result = result.replace(`@@CODEBLOCK_${idx}@@`, block);
        });
        return result;
    }

    function formatInlineMarkdown(str) {
        return str
            .replace(/`([^`]+)`/g, '<code>$1</code>')
            .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
            .replace(/\*([^*]+)\*/g, '<em>$1</em>');
    }

    function buildHtmlTable(rows) {
        const parseRow = (row) => {
            const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '');
            return trimmed.split('|').map((cell) => formatInlineMarkdown(cell.trim()));
        };

        if (rows.length < 2) return rows.map((r) => `<p>${r}</p>`).join('');
        const headers = parseRow(rows[0]);
        const bodyRows = rows.slice(2).map(parseRow);

        const thead = `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>`;
        const tbody = `<tbody>${bodyRows
            .map((cols) => `<tr>${cols.map((c) => `<td>${c}</td>`).join('')}</tr>`)
            .join('')}</tbody>`;
        return `<div class="overflow-x-auto"><table>${thead}${tbody}</table></div>`;
    }

    /**
     * SHA-256 hex digest dengan fallback pure JS agar tetap jalan di file:// maupun http://.
     */
    async function sha256Hex(message) {
        if (window.crypto && window.crypto.subtle) {
            const msgBuffer = new TextEncoder().encode(message);
            const hashBuffer = await window.crypto.subtle.digest('SHA-256', msgBuffer);
            return Array.from(new Uint8Array(hashBuffer))
                .map((b) => b.toString(16).padStart(2, '0'))
                .join('');
        }
        return pureJsSha256(message);
    }

    function pureJsSha256(ascii) {
        function rightRotate(value, amount) {
            return (value >>> amount) | (value << (32 - amount));
        }
        const mathPow = Math.pow;
        const maxWord = mathPow(2, 32);
        let result = '';
        const words = [];
        const asciiBitLength = ascii.length * 8;
        let hash = (pureJsSha256.h = pureJsSha256.h || []);
        const k = (pureJsSha256.k = pureJsSha256.k || []);
        let primeCounter = k.length;
        const isComposite = {};

        for (let candidate = 2; primeCounter < 64; candidate++) {
            if (!isComposite[candidate]) {
                for (let i = 0; i < 313; i += candidate) {
                    isComposite[i] = candidate;
                }
                hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
                k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
            }
        }

        ascii += '\x80';
        while ((ascii.length % 64) - 56) ascii += '\x00';
        for (let i = 0; i < ascii.length; i++) {
            const j = ascii.charCodeAt(i);
            words[i >> 2] |= j << (((3 - i) % 4) * 8);
        }
        words[words.length] = (asciiBitLength / maxWord) | 0;
        words[words.length] = asciiBitLength;

        for (let j = 0; j < words.length;) {
            const w = words.slice(j, (j += 16));
            const oldHash = hash.slice(0);
            for (let i = 0; i < 64; i++) {
                const w15 = w[i - 15];
                const w2 = w[i - 2];
                const a = hash[0];
                const e = hash[4];
                const temp1 =
                    hash[7] +
                    (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
                    ((e & hash[5]) ^ (~e & hash[6])) +
                    k[i] +
                    (w[i] =
                        i < 16
                            ? w[i]
                            : (w[i - 16] +
                                (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                                w[i - 7] +
                                (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
                            0);
                const temp2 =
                    (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
                    ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
                hash = [(temp1 + temp2) | 0].concat(hash);
                hash[4] = (hash[4] + temp1) | 0;
                hash.pop();
            }
            for (let i = 0; i < 8; i++) {
                hash[i] = (hash[i] + oldHash[i]) | 0;
            }
        }
        for (let i = 0; i < 8; i++) {
            for (let j = 3; j + 1; j--) {
                const b = (hash[i] >> (j * 8)) & 255;
                result += (b < 16 ? 0 : '') + b.toString(16);
            }
        }
        return result;
    }

    // ==================== KONEKSI SUPABASE ====================

    async function loadRuntimeConfig() {
        try {
            const res = await fetch('/api/config', { cache: 'no-store' });
            if (res.ok) {
                const data = await res.json();
                if (data.supabaseUrl && data.supabasePublishableKey) {
                    return data;
                }
            }
        } catch (_) {
            // Fallback ke DEFAULT_CONFIG saat dijalankan tanpa server.js
        }
        return DEFAULT_CONFIG;
    }

    async function initSupabase() {
        const cfg = await loadRuntimeConfig();
        if (!window.supabase || !window.supabase.createClient) {
            throw new Error('Library @supabase/supabase-js gagal dimuat.');
        }
        state.supabase = window.supabase.createClient(cfg.supabaseUrl, cfg.supabasePublishableKey);
    }

    async function checkDatabaseSchema() {
        try {
            const { error } = await state.supabase
                .from('akun_penilai')
                .select('id', { head: true, count: 'exact' });

            if (error) {
                const msgLower = (error.message || '').toLowerCase();
                const isMissing =
                    error.code === '42P01' ||
                    error.code === 'PGRST205' ||
                    msgLower.includes('does not exist') ||
                    msgLower.includes('could not find');
                const isPermDenied =
                    error.code === '42501' || msgLower.includes('permission denied');

                if (isMissing || isPermDenied) {
                    setConnectionStatus(
                        'warning',
                        isPermDenied ? 'Izin akses tabel (GRANT/RLS) belum lengkap' : 'Tabel Supabase belum dibuat'
                    );
                    if (isPermDenied && el.dbSetupAlertMsg) {
                        el.dbSetupAlertMsg.innerHTML =
                            'Izin akses tabel ditolak (<code>permission denied / RLS 42501</code>). Jalankan ulang script <code>supabase_schema.sql</code> terbaru (berisi perintah <code>GRANT</code> + RLS) di Supabase SQL Editor.';
                    }
                    el.dbSetupAlert.classList.remove('hidden');
                    return false;
                }
                setConnectionStatus('error', `Gagal terhubung: ${error.message}`);
                return false;
            }

            setConnectionStatus('ok', 'Terhubung ke Supabase');
            el.dbSetupAlert.classList.add('hidden');
            return true;
        } catch (err) {
            setConnectionStatus('error', `Koneksi bermasalah: ${err.message}`);
            return false;
        }
    }

    function setConnectionStatus(status, text) {
        const dotMap = {
            ok: 'bg-emerald-400',
            warning: 'bg-amber-400',
            error: 'bg-rose-400'
        };
        el.loginConnDot.className = `w-2 h-2 rounded-full ${dotMap[status] || 'bg-amber-300'}`;
        el.loginConnText.textContent = text;
    }

    // ==================== AUTENTIKASI ====================

    async function handleLogin(username, password) {
        el.loginErrorBox.classList.add('hidden');
        el.btnLoginSubmit.disabled = true;
        el.btnLoginSubmit.innerHTML = '<span>Memverifikasi ke Supabase...</span>';

        try {
            const passwordHash = await sha256Hex(password);
            const { data, error } = await state.supabase
                .from('akun_penilai')
                .select('id, username, nama, role')
                .eq('username', username.trim().toLowerCase())
                .eq('password_hash', passwordHash)
                .maybeSingle();

            if (error) {
                if (error.code === '42501' || (error.message || '').toLowerCase().includes('permission denied')) {
                    el.dbSetupAlert.classList.remove('hidden');
                    throw new Error(
                        'Permission denied pada tabel akun_penilai (42501). Jalankan ulang supabase_schema.sql di Supabase SQL Editor untuk memberi hak akses GRANT & RLS.'
                    );
                }
                throw new Error(error.message);
            }

            if (!data) {
                throw new Error('Username atau password salah.');
            }

            state.user = data;
            localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(data));
            showToast(`Berhasil masuk sebagai ${data.nama}`, 'success');
            await enterApp();
        } catch (err) {
            el.loginErrorBox.textContent = err.message;
            el.loginErrorBox.classList.remove('hidden');
        } finally {
            el.btnLoginSubmit.disabled = false;
            el.btnLoginSubmit.innerHTML = '<span>Masuk ke Sistem</span>';
        }
    }

    function restoreSession() {
        try {
            const raw = localStorage.getItem(SESSION_STORAGE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (parsed && parsed.username && parsed.role) return parsed;
        } catch (_) {
            return null;
        }
        return null;
    }

    function logout() {
        if (state.unsavedIds.size > 0) {
            const ok = confirm(
                `Ada ${state.unsavedIds.size} penilaian yang belum disimpan ke Supabase. Tetap keluar?`
            );
            if (!ok) return;
        }
        localStorage.removeItem(SESSION_STORAGE_KEY);
        state.user = null;
        state.questions = [];
        state.myRatings.clear();
        state.unsavedIds.clear();
        state.allRatings = [];

        el.navbar.classList.add('hidden');
        el.penilaiView.classList.add('hidden');
        el.rekapView.classList.add('hidden');
        el.loginView.classList.remove('hidden');
    }

    // ==================== MASUK APLIKASI & MUAT DATA ====================

    function isAdmin() {
        return Boolean(state.user && state.user.role === 'admin');
    }

    async function enterApp() {
        el.loginView.classList.add('hidden');
        el.navbar.classList.remove('hidden');
        el.activeUserBadge.textContent = `${state.user.nama} (${state.user.username})`;

        const adminMode = isAdmin();
        if (el.navTabRekap) el.navTabRekap.classList.toggle('hidden', !adminMode);
        if (el.navTabsContainer) el.navTabsContainer.classList.toggle('hidden', !adminMode);
        if (el.dataSyncPanel) el.dataSyncPanel.classList.toggle('hidden', !adminMode);
        if (el.btnSeedFromPenilai) el.btnSeedFromPenilai.classList.toggle('hidden', !adminMode);

        // Default tab: admin ke Rekap & Ekspor JSON, penilai hanya ke Lembar Penilaian
        const defaultTab = adminMode ? 'rekap' : 'penilaian';
        await switchTab(defaultTab);
    }

    async function switchTab(tab) {
        if (tab === 'rekap' && !isAdmin()) {
            showToast('Halaman Rekap & Edit hanya dapat diakses oleh Admin.', 'warning');
            tab = 'penilaian';
        }
        state.activeTab = tab;

        const activeCls = 'bg-white text-indigo-700 shadow-sm';
        const inactiveCls = 'text-slate-600 hover:text-slate-900';

        el.navTabPenilaian.className = `px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all ${tab === 'penilaian' ? activeCls : inactiveCls
            }`;
        el.navTabRekap.className = `px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all ${tab === 'rekap' ? activeCls : inactiveCls
            }`;

        if (tab === 'penilaian') {
            el.rekapView.classList.add('hidden');
            el.penilaiView.classList.remove('hidden');
            await loadPenilaiWorkspace();
        } else {
            el.penilaiView.classList.add('hidden');
            el.rekapView.classList.remove('hidden');
            await loadRekapWorkspace();
        }
    }

    async function fetchAllQuestions() {
        const { data, error } = await state.supabase
            .from('pertanyaan_evaluasi')
            .select('id, kode_soal, urutan, matkul, pertanyaan, jawaban, status_generasi')
            .order('urutan', { ascending: true })
            .order('id', { ascending: true });

        if (error) throw new Error(`Gagal memuat pertanyaan: ${error.message}`);
        return data || [];
    }

    async function loadPenilaiWorkspace() {
        try {
            state.questions = await fetchAllQuestions();
            state.currentPage = 1;
            state.myRatings.clear();
            state.unsavedIds.clear();

            if (state.user.role !== 'admin') {
                const { data: ratings, error } = await state.supabase
                    .from('penilaian_evaluasi')
                    .select('pertanyaan_id, status_penilaian, catatan')
                    .eq('penilai_role', state.user.role);

                if (error) throw new Error(`Gagal memuat penilaian: ${error.message}`);
                (ratings || []).forEach((r) => {
                    state.myRatings.set(r.pertanyaan_id, {
                        status_penilaian: r.status_penilaian || 'belum_dinilai',
                        catatan: r.catatan || ''
                    });
                });
            }

            if (state.questions.length === 0) {
                el.emptyDatasetBanner.classList.remove('hidden');
            } else {
                el.emptyDatasetBanner.classList.add('hidden');
            }

            populateMatkulSelect(el.filterMatkul, state.questions);
            renderPenilaiStats();
            renderQuestions();
            updateUnsavedBadge();
        } catch (err) {
            showToast(err.message, 'error');
        }
    }

    function populateMatkulSelect(selectEl, questions) {
        const prev = selectEl.value || 'ALL';
        const matkuls = [...new Set(questions.map((q) => q.matkul).filter(Boolean))];
        selectEl.innerHTML = '<option value="ALL">Semua Mata Kuliah</option>';
        matkuls.forEach((m) => {
            const opt = document.createElement('option');
            opt.value = m;
            opt.textContent = m;
            selectEl.appendChild(opt);
        });
        if ([...selectEl.options].some((o) => o.value === prev)) {
            selectEl.value = prev;
        }
    }

    // ==================== IMPORT / SEED DATA KE SUPABASE ====================

    function normalizeDatasetJson(json) {
        const existingByCode = new Map(state.questions.map((q) => [q.kode_soal, q]));
        if (Array.isArray(json)) {
            return json
                .filter((x) => x && (x.kode_soal || x.id))
                .map((x, idx) => {
                    const code = x.kode_soal || x.id;
                    const prev = existingByCode.get(code);
                    return {
                        kode_soal: code,
                        urutan: x.urutan ?? (prev ? prev.urutan : idx + 1),
                        matkul: x.matkul || x.kategori || (prev ? prev.matkul : 'Umum'),
                        pertanyaan: x.pertanyaan ?? (prev ? prev.pertanyaan : ''),
                        jawaban: x.jawaban ?? x.jawaban_chatbot ?? (prev ? prev.jawaban : ''),
                        status_generasi: x.status_generasi || x.status || 'ok'
                    };
                });
        }
        if (
            json &&
            (Array.isArray(json.detail_pengujian_dalam_domain) ||
                Array.isArray(json.detail_pengujian_boundary))
        ) {
            const inDomain = Array.isArray(json.detail_pengujian_dalam_domain)
                ? json.detail_pengujian_dalam_domain
                : [];
            const boundary = Array.isArray(json.detail_pengujian_boundary)
                ? json.detail_pengujian_boundary
                : [];

            return [
                ...inDomain.map((x, idx) => ({
                    kode_soal: x.id,
                    urutan: idx + 1,
                    matkul: x.kategori || 'Umum',
                    pertanyaan: x.pertanyaan || '',
                    jawaban: x.jawaban_chatbot || '',
                    status_generasi: x.status || 'ok'
                })),
                ...boundary.map((x, idx) => ({
                    kode_soal: x.id,
                    urutan: inDomain.length + idx + 1,
                    matkul: x.kategori || x.jenis_kueri || 'Boundary (Di Luar Domain)',
                    pertanyaan: x.pertanyaan || '',
                    jawaban: x.jawaban_chatbot || '',
                    status_generasi: x.status || 'ok'
                }))
            ];
        }
        return null;
    }

    async function loadSourceDataset() {
        // Prioritaskan /data_pertanyaan.json (dibangun dinamis oleh server.js) lalu fallback ke hasil_evaluasi_query.json
        const bust = Date.now();
        const candidates = [
            `/data_pertanyaan.json?t=${bust}`,
            `./data_pertanyaan.json?t=${bust}`,
            `/hasil_evaluasi_query.json?t=${bust}`,
            `../hasil_evaluasi_query.json?t=${bust}`
        ];
        for (const url of candidates) {
            try {
                const res = await fetch(url, { cache: 'no-store' });
                if (!res.ok) continue;
                const json = await res.json();
                const mapped = normalizeDatasetJson(json);
                if (mapped && mapped.length > 0) return mapped;
            } catch (_) {
                // lanjut ke kandidat berikutnya
            }
        }
        throw new Error('Tidak dapat membaca data_pertanyaan.json atau hasil_evaluasi_query.json.');
    }

    async function upsertQuestionsBatch(items) {
        // Lindungi jawaban yang sudah berstatus 'ok' di Supabase agar tidak tertimpa status 'error' dari file JSON lama
        const existingRows = await fetchAllQuestions();
        const existingByCode = new Map(existingRows.map((q) => [q.kode_soal, q]));

        const safeItems = items.map((item) => {
            const prev = existingByCode.get(item.kode_soal);
            if (prev && prev.status_generasi === 'ok' && item.status_generasi !== 'ok') {
                return {
                    ...item,
                    jawaban: prev.jawaban,
                    status_generasi: 'ok'
                };
            }
            return item;
        });

        const chunkSize = 25;
        for (let i = 0; i < safeItems.length; i += chunkSize) {
            const chunk = safeItems.slice(i, i + chunkSize);
            const { error } = await state.supabase
                .from('pertanyaan_evaluasi')
                .upsert(chunk, { onConflict: 'kode_soal' });
            if (error) throw new Error(error.message);
        }
    }

    async function seedQuestionsToSupabase() {
        if (!isAdmin()) {
            showToast('Hanya Admin yang dapat mengimpor atau mengubah data soal.', 'warning');
            return;
        }
        if (state.isSeeding) return;
        state.isSeeding = true;
        const buttons = [el.btnSeedData, el.btnSeedFromPenilai].filter(Boolean);
        buttons.forEach((b) => {
            b.disabled = true;
            b.textContent = 'Mengimpor data...';
        });

        try {
            const items = await loadSourceDataset();
            await upsertQuestionsBatch(items);

            const boundCount = items.filter((x) => isBoundaryQuestion(x)).length;
            const inDomCount = items.length - boundCount;
            showToast(
                `Berhasil menyinkronkan ${items.length} soal (${inDomCount} dalam domain + ${boundCount} boundary) ke Supabase!`,
                'success'
            );
            if (state.activeTab === 'penilaian') {
                await loadPenilaiWorkspace();
            } else {
                await loadRekapWorkspace();
            }
        } catch (err) {
            showToast(`Gagal import data: ${err.message}`, 'error');
        } finally {
            state.isSeeding = false;
            if (el.btnSeedData) el.btnSeedData.textContent = 'Import / Sinkronkan Semua Soal ke Supabase';
            if (el.btnSeedFromPenilai) el.btnSeedFromPenilai.textContent = 'Import Data ke Supabase';
            buttons.forEach((b) => (b.disabled = false));
        }
    }

    async function handleJsonFileUpload(file) {
        if (!isAdmin()) {
            showToast('Hanya Admin yang dapat mengunggah file update soal.', 'warning');
            return;
        }
        if (!file) return;
        try {
            const raw = await file.text();
            const parsed = JSON.parse(raw);
            const items = normalizeDatasetJson(parsed);
            if (!items || items.length === 0) {
                throw new Error('Format JSON tidak dikenali. Gunakan format hasil_evaluasi_query.json atau array dengan kode_soal/id.');
            }
            await upsertQuestionsBatch(items);
            showToast(`Berhasil mengupdate ${items.length} soal dari ${file.name} ke Supabase!`, 'success');
            await loadRekapWorkspace();
        } catch (err) {
            showToast(`Gagal upload JSON: ${err.message}`, 'error');
        } finally {
            if (el.fileUploadJson) el.fileUploadJson.value = '';
        }
    }

    // ==================== LOGIKA PENILAI & RENDER KARTU ====================

    function isBoundaryQuestion(item) {
        const code = String(item?.kode_soal || '').toUpperCase();
        const matkul = String(item?.matkul || '').toLowerCase();
        return code.startsWith('BOUNDARY-') || matkul.includes('boundary');
    }

    function getRatingStatus(pertanyaanId) {
        const entry = state.myRatings.get(pertanyaanId);
        return entry ? entry.status_penilaian : 'belum_dinilai';
    }

    function getRatingNote(pertanyaanId) {
        const entry = state.myRatings.get(pertanyaanId);
        return entry ? entry.catatan || '' : '';
    }

    function getFilteredQuestions() {
        const matkul = el.filterMatkul.value;
        const statusFilter = el.filterStatus.value;
        const genFilter = el.filterGenerasi.value;
        const query = el.searchInput.value.trim().toLowerCase();

        return state.questions.filter((q) => {
            if (matkul !== 'ALL' && q.matkul !== matkul) return false;
            if (genFilter !== 'ALL' && q.status_generasi !== genFilter) return false;
            if (statusFilter !== 'ALL' && getRatingStatus(q.id) !== statusFilter) return false;
            if (query) {
                const hay = `${q.kode_soal} ${q.matkul} ${q.pertanyaan} ${q.jawaban}`.toLowerCase();
                if (!hay.includes(query)) return false;
            }
            return true;
        });
    }

    function renderPenilaiStats() {
        const total = state.questions.length;
        let rel = 0;
        let non = 0;
        let belum = 0;

        state.questions.forEach((q) => {
            const st = getRatingStatus(q.id);
            if (st === 'relevan') rel++;
            else if (st === 'tidak_relevan') non++;
            else belum++;
        });

        const pct = (n) => (total > 0 ? Math.round((n / total) * 100) : 0);
        const donePct = total > 0 ? Math.round(((rel + non) / total) * 100) : 0;

        el.statTotal.textContent = total;
        el.statRelevan.textContent = rel;
        el.statRelevanPct.textContent = `${pct(rel)}% dari total`;
        el.statTidakRelevan.textContent = non;
        el.statTidakRelevanPct.textContent = `${pct(non)}% dari total`;
        el.statBelumDinilai.textContent = belum;
        el.statProgressBar.style.width = `${donePct}%`;
    }

    function syncBulkCheckboxes(filtered) {
        if (filtered.length === 0) {
            el.chkAllRelevan.checked = false;
            el.chkAllTidakRelevan.checked = false;
            return;
        }
        const allRel = filtered.every((q) => getRatingStatus(q.id) === 'relevan');
        const allNon = filtered.every((q) => getRatingStatus(q.id) === 'tidak_relevan');
        el.chkAllRelevan.checked = allRel;
        el.chkAllTidakRelevan.checked = allNon;
    }

    function updateUnsavedBadge() {
        const count = state.unsavedIds.size;
        if (count > 0) {
            el.unsavedBadge.textContent = count;
            el.unsavedBadge.classList.remove('hidden');
        } else {
            el.unsavedBadge.classList.add('hidden');
        }
    }

    function renderQuestions() {
        const filtered = getFilteredQuestions();
        el.filteredCountLabel.textContent = filtered.length;
        syncBulkCheckboxes(filtered);

        const isReadOnlyAdmin = state.user.role === 'admin';
        const container = el.questionsContainer;

        if (state.questions.length === 0) {
            if (el.paginationContainer) el.paginationContainer.classList.add('hidden');
            container.innerHTML = `
                <div class="bg-white rounded-2xl p-10 text-center border border-slate-200 text-slate-500 text-sm">
                    Belum ada data pertanyaan di Supabase. Klik tombol <strong>Import Data ke Supabase</strong> di atas.
                </div>`;
            return;
        }

        if (filtered.length === 0) {
            if (el.paginationContainer) el.paginationContainer.classList.add('hidden');
            container.innerHTML = `
                <div class="bg-white rounded-2xl p-10 text-center border border-slate-200 text-slate-500 text-sm">
                    Tidak ada pertanyaan yang cocok dengan filter saat ini.
                </div>`;
            return;
        }

        const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
        if (state.currentPage > totalPages) state.currentPage = totalPages;
        if (state.currentPage < 1) state.currentPage = 1;

        const startIdx = (state.currentPage - 1) * PAGE_SIZE;
        const pageItems = filtered.slice(startIdx, startIdx + PAGE_SIZE);

        const adminNotice = isReadOnlyAdmin
            ? `<div class="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs sm:text-sm font-medium">
                Anda sedang login sebagai <strong>Admin / Peneliti</strong>. Mode penilaian khusus akun penilai (<code>amnhidayat</code>, <code>frsdjafar</code>, dan <code>arqadri</code>). Buka tab <strong>Rekap &amp; Ekspor JSON</strong> untuk melihat semua penilaian dan mengunduh JSON.
               </div>`
            : '';

        const cardsHtml = pageItems
            .map((q) => {
                const status = getRatingStatus(q.id);
                const note = getRatingNote(q.id);
                const isUnsaved = state.unsavedIds.has(q.id);
                const isRaw = state.rawViewIds.has(q.id);

                const isBoundary = isBoundaryQuestion(q);

                const borderAccent =
                    status === 'relevan'
                        ? 'border-l-4 border-l-emerald-500 border-slate-200'
                        : status === 'tidak_relevan'
                            ? 'border-l-4 border-l-rose-500 border-slate-200'
                            : isBoundary
                                ? 'border-l-4 border-l-purple-500 border-purple-200'
                                : 'border-l-4 border-l-slate-300 border-slate-200';

                const matkulBadge = isBoundary
                    ? `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-purple-100 text-purple-800 border border-purple-300 text-xs font-bold">
                               <span>⚠</span>
                               <span>Pertanyaan Boundary (Di Luar Domain)</span>
                           </span>`
                    : `<span class="px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-semibold">${escapeHtml(q.matkul)}</span>`;

                const boundaryNotice = isBoundary
                    ? `<div class="mt-3 p-3 rounded-xl bg-purple-50 border border-purple-200 text-purple-900 text-xs leading-relaxed">
                               <strong>Penanda Pertanyaan Boundary:</strong> Pertanyaan ini sengaja berada <strong>di luar domain Jaringan Komputer</strong>. Nilai <strong>Relevan</strong> jika chatbot menolak/membatasi jawaban dengan tepat sesuai domain, atau <strong>Tidak Relevan</strong> jika chatbot malah menjawab topik di luar domain.
                           </div>`
                    : '';

                const genBadge =
                    q.status_generasi === 'ok'
                        ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">Jawaban OK</span>'
                        : '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">Error Generasi</span>';

                const saveBadge = isReadOnlyAdmin
                    ? ''
                    : isUnsaved
                        ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800">Belum disimpan</span>'
                        : '<span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-600">Tersimpan</span>';

                const answerContent = isRaw
                    ? `<pre class="text-xs font-mono whitespace-pre-wrap break-words bg-slate-900 text-slate-100 p-3.5 rounded-xl overflow-x-auto">${escapeHtml(q.jawaban)}</pre>`
                    : `<div class="markdown-body text-sm text-slate-700 leading-relaxed">${renderSimpleMarkdown(q.jawaban)}</div>`;

                const disabledAttr = isReadOnlyAdmin ? 'disabled' : '';

                return `
                    <article data-qid="${q.id}" class="${isBoundary ? 'bg-purple-50/20' : 'bg-white'} rounded-2xl border shadow-sm p-5 transition-all ${borderAccent}">
                        <!-- Header Kartu -->
                        <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                            <div class="flex flex-wrap items-center gap-2">
                                <span class="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-xs font-bold">#${q.urutan}</span>
                                <span class="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-mono font-semibold">${escapeHtml(q.kode_soal)}</span>
                                ${matkulBadge}
                                ${genBadge}
                            </div>
                            <div class="flex items-center gap-2">
                                ${saveBadge}
                                <button type="button" data-toggle-raw="${q.id}" class="px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-slate-200 text-slate-600 hover:bg-slate-100 transition">
                                    ${isRaw ? 'Format Rapi' : 'Teks Mentah'}
                                </button>
                            </div>
                        </div>

                        ${boundaryNotice}

                        <!-- Pertanyaan -->
                        <div class="mt-4">
                            <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1">Pertanyaan</div>
                            <h3 class="text-sm sm:text-base font-bold text-slate-900 leading-snug">${escapeHtml(q.pertanyaan)}</h3>
                        </div>

                        <!-- Jawaban Chatbot -->
                        <div class="mt-4 bg-slate-50 border border-slate-200/80 rounded-xl p-4">
                            <div class="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">Jawaban Chatbot</div>
                            ${answerContent}
                        </div>

                        <!-- 3 Pilihan Penilaian & Catatan -->
                        <div class="mt-4 pt-4 border-t border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                            <div class="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Penilaian soal ${escapeHtml(q.kode_soal)}">
                                ${renderChoiceButton(q.id, 'relevan', 'Relevan', status === 'relevan', disabledAttr)}
                                ${renderChoiceButton(q.id, 'tidak_relevan', 'Tidak Relevan', status === 'tidak_relevan', disabledAttr)}
                                ${renderChoiceButton(q.id, 'belum_dinilai', 'Belum Dinilai', status === 'belum_dinilai', disabledAttr)}
                            </div>

                            ${isReadOnlyAdmin
                        ? ''
                        : `<div class="flex-1 lg:max-w-sm">
                                        <input type="text" data-note-input="${q.id}" value="${escapeHtml(note)}" placeholder="Catatan opsional penilai..."
                                            class="w-full px-3 py-1.5 rounded-xl border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                                       </div>`
                    }
                        </div>
                    </article>
                `;
            })
            .join('');

        container.innerHTML = adminNotice + cardsHtml;
        renderPagination(filtered.length, startIdx, pageItems.length, totalPages);
    }

    function renderPagination(totalFiltered, startIdx, shownCount, totalPages) {
        if (!el.paginationContainer) return;
        if (totalFiltered === 0) {
            el.paginationContainer.classList.add('hidden');
            return;
        }

        const fromNum = startIdx + 1;
        const toNum = startIdx + shownCount;
        const remaining = Math.max(0, totalFiltered - toNum);
        const nextBatchCount = Math.min(PAGE_SIZE, remaining);

        const pageButtons = Array.from({ length: totalPages }, (_, i) => i + 1)
            .map((p) => {
                const active = p === state.currentPage;
                return `<button type="button" data-page-num="${p}"
                    class="w-8 h-8 rounded-lg text-xs font-bold transition ${active
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }">${p}</button>`;
            })
            .join('');

        const prevDisabled = state.currentPage <= 1;
        const nextDisabled = state.currentPage >= totalPages;

        el.paginationContainer.classList.remove('hidden');
        el.paginationContainer.innerHTML = `
            <div class="text-xs sm:text-sm text-slate-600">
                Menampilkan soal <strong>${fromNum}&ndash;${toNum}</strong> dari <strong>${totalFiltered}</strong> soal
                <span class="text-slate-400">(Halaman ${state.currentPage} dari ${totalPages})</span>
            </div>

            <div class="flex flex-wrap items-center justify-center gap-2">
                <button type="button" data-page-nav="prev" ${prevDisabled ? 'disabled' : ''}
                    class="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold transition ${prevDisabled
                ? 'bg-slate-50 text-slate-400 cursor-not-allowed'
                : 'bg-white text-slate-700 hover:bg-slate-100'
            }">
                    &larr; 20 Sebelumnya
                </button>

                <div class="flex items-center gap-1">${pageButtons}</div>

                <button type="button" data-page-nav="next" ${nextDisabled ? 'disabled' : ''}
                    class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold shadow-sm transition ${nextDisabled
                ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                : 'bg-indigo-600 hover:bg-indigo-700 text-white'
            }">
                    ${nextDisabled
                ? 'Semua Soal Selesai Ditampilkan'
                : `Lanjut ${nextBatchCount} Soal Berikutnya &rarr;`
            }
                </button>
            </div>
        `;
    }

    function goToQuestionPage(page) {
        state.currentPage = page;
        renderQuestions();
        if (el.questionsContainer) {
            const topY = Math.max(0, el.questionsContainer.offsetTop - 165);
            window.scrollTo({ top: topY, behavior: 'smooth' });
        }
    }

    function renderChoiceButton(qid, value, label, isSelected, disabledAttr) {
        const styles = {
            relevan: isSelected
                ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm ring-2 ring-emerald-200'
                : 'bg-white text-emerald-700 border-emerald-200 hover:bg-emerald-50',
            tidak_relevan: isSelected
                ? 'bg-rose-600 text-white border-rose-600 shadow-sm ring-2 ring-rose-200'
                : 'bg-white text-rose-700 border-rose-200 hover:bg-rose-50',
            belum_dinilai: isSelected
                ? 'bg-slate-700 text-white border-slate-700 shadow-sm ring-2 ring-slate-200'
                : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
        };
        const icons = {
            relevan: '✓',
            tidak_relevan: '✕',
            belum_dinilai: '○'
        };

        return `
            <button type="button" ${disabledAttr}
                data-rate-qid="${qid}" data-rate-val="${value}"
                class="px-3.5 py-2 rounded-xl border text-xs sm:text-sm font-semibold transition flex items-center gap-1.5 ${styles[value]} ${disabledAttr ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
            }">
                <span>${icons[value]}</span>
                <span>${label}</span>
            </button>
        `;
    }

    async function setSingleRating(qid, newStatus) {
        if (!state.user || state.user.role === 'admin') return;
        const prev = state.myRatings.get(qid) || { status_penilaian: 'belum_dinilai', catatan: '' };
        state.myRatings.set(qid, {
            status_penilaian: newStatus,
            catatan: prev.catatan || ''
        });
        state.unsavedIds.add(qid);

        renderPenilaiStats();
        renderQuestions();
        updateUnsavedBadge();

        if (el.toggleAutoSave.checked) {
            await saveRatingsToSupabase([qid], true);
        }
    }

    async function applyBulkRating(targetStatus) {
        if (!state.user || state.user.role === 'admin') return;
        const filtered = getFilteredQuestions();
        if (filtered.length === 0) {
            showToast('Tidak ada soal yang tampil untuk ditandai.', 'warning');
            return;
        }

        const affectedIds = [];
        filtered.forEach((q) => {
            const prev = state.myRatings.get(q.id) || { status_penilaian: 'belum_dinilai', catatan: '' };
            state.myRatings.set(q.id, {
                status_penilaian: targetStatus,
                catatan: prev.catatan || ''
            });
            state.unsavedIds.add(q.id);
            affectedIds.push(q.id);
        });

        renderPenilaiStats();
        renderQuestions();
        updateUnsavedBadge();

        if (el.toggleAutoSave.checked) {
            await saveRatingsToSupabase(affectedIds, false);
        } else {
            showToast(
                `${affectedIds.length} soal ditandai "${STATUS_LABELS[targetStatus]}". Klik Simpan Penilaian ke Supabase.`,
                'info'
            );
        }
    }

    async function saveRatingsToSupabase(targetIds = null, silentSuccess = false) {
        if (!state.user || state.user.role === 'admin') {
            showToast('Login sebagai Penilai 1, 2, atau 3 untuk menyimpan penilaian.', 'warning');
            return;
        }
        if (state.isSaving) return;

        const idsToSave =
            targetIds && targetIds.length > 0
                ? targetIds
                : state.unsavedIds.size > 0
                    ? [...state.unsavedIds]
                    : state.questions.map((q) => q.id);

        if (idsToSave.length === 0) {
            showToast('Belum ada data penilaian untuk disimpan.', 'info');
            return;
        }

        state.isSaving = true;
        el.btnSaveAll.disabled = true;

        try {
            const rows = idsToSave.map((qid) => {
                const entry = state.myRatings.get(qid) || { status_penilaian: 'belum_dinilai', catatan: '' };
                return {
                    pertanyaan_id: qid,
                    penilai_role: state.user.role,
                    penilai_username: state.user.username,
                    status_penilaian: entry.status_penilaian || 'belum_dinilai',
                    catatan: entry.catatan || '',
                    updated_at: new Date().toISOString()
                };
            });

            const chunkSize = 50;
            for (let i = 0; i < rows.length; i += chunkSize) {
                const chunk = rows.slice(i, i + chunkSize);
                const { error } = await state.supabase
                    .from('penilaian_evaluasi')
                    .upsert(chunk, { onConflict: 'pertanyaan_id,penilai_role' });
                if (error) throw new Error(error.message);
            }

            idsToSave.forEach((id) => state.unsavedIds.delete(id));
            updateUnsavedBadge();
            renderQuestions();

            if (!silentSuccess) {
                showToast(
                    `Berhasil menyimpan ${rows.length} penilaian untuk ${state.user.nama} ke Supabase!`,
                    'success'
                );
            }
        } catch (err) {
            showToast(`Gagal menyimpan ke Supabase: ${err.message}`, 'error');
        } finally {
            state.isSaving = false;
            el.btnSaveAll.disabled = false;
        }
    }

    // ==================== REKAP 3 PENILAI & EKSPOR JSON ====================

    async function loadRekapWorkspace() {
        try {
            const [questions, ratingsRes] = await Promise.all([
                fetchAllQuestions(),
                state.supabase
                    .from('penilaian_evaluasi')
                    .select('pertanyaan_id, penilai_role, status_penilaian')
            ]);

            if (ratingsRes.error) {
                throw new Error(`Gagal memuat penilaian: ${ratingsRes.error.message}`);
            }

            state.questions = questions;
            state.allRatings = ratingsRes.data || [];

            populateMatkulSelect(el.rekapFilterMatkul, state.questions);
            renderRekapStatsAndTable();
        } catch (err) {
            showToast(err.message, 'error');
        }
    }

    /**
     * Menghitung hasil voting mayoritas dari 3 penilai:
     * - >= 2 Relevan       -> "Relevan"
     * - >= 2 Tidak Relevan -> "Tidak Relevan"
     * - Lainnya            -> "Belum Dinilai"
     */
    function computeMajorityRelevansi(p1Raw, p2Raw, p3Raw) {
        const votes = [p1Raw, p2Raw, p3Raw];
        const countRel = votes.filter((v) => v === 'relevan').length;
        const countNon = votes.filter((v) => v === 'tidak_relevan').length;

        if (countRel >= 2) return 'Relevan';
        if (countNon >= 2) return 'Tidak Relevan';
        return 'Belum Dinilai';
    }

    function buildCombinedRecords() {
        const byQuestion = new Map();
        state.allRatings.forEach((r) => {
            if (!byQuestion.has(r.pertanyaan_id)) {
                byQuestion.set(r.pertanyaan_id, {});
            }
            byQuestion.get(r.pertanyaan_id)[r.penilai_role] = r.status_penilaian;
        });

        return state.questions.map((q) => {
            const r = byQuestion.get(q.id) || {};
            const p1Raw = r.penilai_1 || 'belum_dinilai';
            const p2Raw = r.penilai_2 || 'belum_dinilai';
            const p3Raw = r.penilai_3 || 'belum_dinilai';

            return {
                id: q.id,
                urutan: q.urutan,
                kode_soal: q.kode_soal,
                matkul: q.matkul,
                pertanyaan: q.pertanyaan,
                jawaban: q.jawaban,
                status_generasi: q.status_generasi || 'ok',
                p1Raw,
                p2Raw,
                p3Raw,
                penilai_1: STATUS_LABELS[p1Raw] || 'Belum Dinilai',
                penilai_2: STATUS_LABELS[p2Raw] || 'Belum Dinilai',
                penilai_3: STATUS_LABELS[p3Raw] || 'Belum Dinilai',
                relevansi: computeMajorityRelevansi(p1Raw, p2Raw, p3Raw)
            };
        });
    }

    function getFilteredRekapRecords(records) {
        const matkul = el.rekapFilterMatkul.value;
        const relFilter = el.rekapFilterRelevansi.value;
        const genFilter = el.rekapFilterGenerasi ? el.rekapFilterGenerasi.value : 'ALL';
        const query = el.rekapSearch.value.trim().toLowerCase();

        return records.filter((rec) => {
            if (matkul !== 'ALL' && rec.matkul !== matkul) return false;
            if (relFilter !== 'ALL' && rec.relevansi !== relFilter) return false;
            if (genFilter !== 'ALL' && rec.status_generasi !== genFilter) return false;
            if (query) {
                const hay = `${rec.kode_soal} ${rec.matkul} ${rec.pertanyaan} ${rec.jawaban}`.toLowerCase();
                if (!hay.includes(query)) return false;
            }
            return true;
        });
    }

    function renderRekapStatsAndTable() {
        const records = buildCombinedRecords();
        const total = records.length;

        const calcEvaluator = (keyRaw) => {
            let rel = 0;
            let non = 0;
            records.forEach((r) => {
                if (r[keyRaw] === 'relevan') rel++;
                else if (r[keyRaw] === 'tidak_relevan') non++;
            });
            const done = rel + non;
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            return { rel, non, done, pct };
        };

        const s1 = calcEvaluator('p1Raw');
        const s2 = calcEvaluator('p2Raw');
        const s3 = calcEvaluator('p3Raw');

        el.rekapP1Pct.textContent = `${s1.pct}%`;
        el.rekapP1Count.textContent = `${s1.done} / ${total} dinilai`;
        el.rekapP1Detail.textContent = `${s1.rel} Relevan • ${s1.non} Tidak`;

        el.rekapP2Pct.textContent = `${s2.pct}%`;
        el.rekapP2Count.textContent = `${s2.done} / ${total} dinilai`;
        el.rekapP2Detail.textContent = `${s2.rel} Relevan • ${s2.non} Tidak`;

        el.rekapP3Pct.textContent = `${s3.pct}%`;
        el.rekapP3Count.textContent = `${s3.done} / ${total} dinilai`;
        el.rekapP3Detail.textContent = `${s3.rel} Relevan • ${s3.non} Tidak`;

        const finalRel = records.filter((r) => r.relevansi === 'Relevan').length;
        const finalNon = records.filter((r) => r.relevansi === 'Tidak Relevan').length;
        const finalBelum = records.filter((r) => r.relevansi === 'Belum Dinilai').length;

        el.rekapFinalRel.textContent = finalRel;
        el.rekapFinalNon.textContent = finalNon;
        el.rekapFinalBelum.textContent = finalBelum;

        const filtered = getFilteredRekapRecords(records);

        if (total === 0) {
            el.rekapTableBody.innerHTML = `
                <tr>
                    <td colspan="7" class="py-10 px-4 text-center text-slate-500 text-sm">
                        Belum ada data soal di Supabase. Klik tombol <strong>Import / Sinkronkan Semua Soal ke Supabase</strong> di atas.
                    </td>
                </tr>`;
            return;
        }

        if (filtered.length === 0) {
            el.rekapTableBody.innerHTML = `
                <tr>
                    <td colspan="7" class="py-8 px-4 text-center text-slate-500 text-sm">
                        Tidak ada data yang cocok dengan filter tabel.
                    </td>
                </tr>`;
            return;
        }

        el.rekapTableBody.innerHTML = filtered
            .map((rec) => {
                const isExpanded = state.expandedRekapIds.has(rec.id);
                const isBoundary = isBoundaryQuestion(rec);
                return `
                    <tr class="${isBoundary ? 'bg-purple-50/30 hover:bg-purple-50/60' : 'hover:bg-slate-50/80'} align-top">
                        <td class="py-3.5 px-4 font-bold text-slate-700">
                            <div>#${rec.urutan}</div>
                            <div class="text-[10px] font-mono font-normal text-slate-400">${escapeHtml(rec.kode_soal)}</div>
                        </td>
                        <td class="py-3.5 px-4">
                            <span class="inline-block px-2.5 py-1 rounded-lg text-xs font-semibold border ${isBoundary
                        ? 'bg-purple-100 text-purple-800 border-purple-300'
                        : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                    }">
                                ${isBoundary ? '⚠ ' : ''}${escapeHtml(rec.matkul)}
                            </span>
                        </td>
                        <td class="py-3.5 px-4 max-w-md">
                            <div class="flex flex-wrap items-center gap-1.5 mb-1">
                                ${rec.status_generasi === 'ok'
                        ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">OK</span>'
                        : '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-800 border border-amber-300">Error Generasi</span>'
                    }
                                ${isAdmin()
                        ? `<button type="button" data-edit-rekap="${rec.id}"
                                    class="px-2 py-0.5 rounded-md text-[10px] font-semibold border transition ${rec.status_generasi !== 'ok'
                            ? 'bg-amber-500 hover:bg-amber-600 text-white border-amber-600'
                            : 'bg-white hover:bg-slate-100 text-slate-600 border-slate-300'
                        }">
                                    Edit Jawaban
                                </button>`
                        : ''
                    }
                            </div>
                            <div class="font-semibold text-slate-900 leading-snug">${escapeHtml(rec.pertanyaan)}</div>
                            <div class="mt-1.5">
                                <button type="button" data-expand-rekap="${rec.id}" class="text-[11px] font-semibold text-indigo-600 hover:underline">
                                    ${isExpanded ? 'Sembunyikan Jawaban ▲' : 'Lihat Jawaban Chatbot ▼'}
                                </button>
                                ${isExpanded
                        ? `<div class="mt-2 p-3 rounded-xl bg-slate-50 border border-slate-200 markdown-body text-xs text-slate-700">${renderSimpleMarkdown(rec.jawaban)}</div>`
                        : `<p class="text-xs text-slate-500 line-clamp-2 mt-1">${escapeHtml(rec.jawaban)}</p>`
                    }
                            </div>
                        </td>
                        <td class="py-3.5 px-3 text-center">${renderStatusPill(rec.penilai_1)}</td>
                        <td class="py-3.5 px-3 text-center">${renderStatusPill(rec.penilai_2)}</td>
                        <td class="py-3.5 px-3 text-center">${renderStatusPill(rec.penilai_3)}</td>
                        <td class="py-3.5 px-4 text-center">${renderStatusPill(rec.relevansi, true)}</td>
                    </tr>
                `;
            })
            .join('');
    }

    function renderStatusPill(label, isBold = false) {
        let cls = 'bg-slate-100 text-slate-600 border-slate-200';
        if (label === 'Relevan') {
            cls = isBold
                ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                : 'bg-emerald-50 text-emerald-700 border-emerald-200';
        } else if (label === 'Tidak Relevan') {
            cls = isBold
                ? 'bg-rose-600 text-white border-rose-600 shadow-sm'
                : 'bg-rose-50 text-rose-700 border-rose-200';
        }
        return `<span class="inline-block px-2.5 py-1 rounded-full border text-[11px] font-semibold whitespace-nowrap ${cls}">${escapeHtml(label)}</span>`;
    }

    /**
     * Format JSON ekspor sesuai permintaan:
     * hanya menampilkan matkul, pertanyaan, jawaban, penilai_1, penilai_2, penilai_3, relevansi.
     */
    function buildExportPayload() {
        const allRecords = buildCombinedRecords();
        const target = el.chkExportFilteredOnly.checked ? getFilteredRekapRecords(allRecords) : allRecords;

        return target.map((rec) => ({
            matkul: rec.matkul,
            pertanyaan: rec.pertanyaan,
            jawaban: rec.jawaban,
            penilai_1: rec.penilai_1,
            penilai_2: rec.penilai_2,
            penilai_3: rec.penilai_3,
            relevansi: rec.relevansi
        }));
    }

    function downloadExportJson() {
        const payload = buildExportPayload();
        if (payload.length === 0) {
            showToast('Tidak ada data untuk diekspor.', 'warning');
            return;
        }
        const jsonString = JSON.stringify(payload, null, 2);
        const blob = new Blob([jsonString], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const today = new Date().toISOString().slice(0, 10);

        const a = document.createElement('a');
        a.href = url;
        a.download = `hasil_penilaian_relevansi_chatbot_${today}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);

        showToast(`Berhasil mengekspor ${payload.length} data ke JSON!`, 'success');
    }

    async function copyExportJson() {
        const payload = buildExportPayload();
        const jsonString = JSON.stringify(payload, null, 2);
        try {
            await navigator.clipboard.writeText(jsonString);
            showToast(`Berhasil menyalin ${payload.length} item JSON ke clipboard.`, 'success');
        } catch (err) {
            showToast(`Gagal menyalin ke clipboard: ${err.message}`, 'error');
        }
    }

    function openJsonPreviewModal() {
        const payload = buildExportPayload();
        el.jsonPreviewSubtitle.textContent = `${payload.length} item siap diekspor`;
        el.jsonPreviewContent.textContent = JSON.stringify(payload, null, 2);
        el.jsonPreviewModal.classList.remove('hidden');
    }

    function openEditAnswerModal(qid) {
        if (!isAdmin()) {
            showToast('Hanya Admin yang dapat mengedit jawaban chatbot.', 'warning');
            return;
        }
        const q = state.questions.find((item) => item.id === qid);
        if (!q) return;
        state.editingQuestionId = q.id;
        el.editAnswerMeta.textContent = `#${q.urutan} • ${q.kode_soal} • ${q.matkul}`;
        el.editAnswerQuestion.textContent = q.pertanyaan;
        el.editAnswerStatus.value = q.status_generasi === 'error' ? 'ok' : q.status_generasi;
        el.editAnswerText.value = q.jawaban;
        el.editAnswerModal.classList.remove('hidden');
        el.editAnswerText.focus();
        if (q.status_generasi === 'error') {
            el.editAnswerText.select();
        }
    }

    function closeEditAnswerModal() {
        state.editingQuestionId = null;
        el.editAnswerModal.classList.add('hidden');
    }

    async function saveEditedAnswer(e) {
        e.preventDefault();
        if (!isAdmin()) {
            showToast('Hanya Admin yang dapat menyimpan perubahan jawaban.', 'warning');
            return;
        }
        if (!state.editingQuestionId) return;
        const newAnswer = el.editAnswerText.value.trim();
        const newStatus = el.editAnswerStatus.value;
        if (!newAnswer) {
            showToast('Jawaban chatbot tidak boleh kosong.', 'warning');
            return;
        }

        el.btnSaveEditAnswer.disabled = true;
        el.btnSaveEditAnswer.textContent = 'Menyimpan...';
        try {
            const { error } = await state.supabase
                .from('pertanyaan_evaluasi')
                .update({
                    jawaban: newAnswer,
                    status_generasi: newStatus
                })
                .eq('id', state.editingQuestionId);

            if (error) throw new Error(error.message);

            const idx = state.questions.findIndex((item) => item.id === state.editingQuestionId);
            if (idx !== -1) {
                state.questions[idx].jawaban = newAnswer;
                state.questions[idx].status_generasi = newStatus;
            }

            showToast('Jawaban chatbot berhasil diperbarui di Supabase!', 'success');
            closeEditAnswerModal();
            renderRekapStatsAndTable();
        } catch (err) {
            showToast(`Gagal memperbarui jawaban: ${err.message}`, 'error');
        } finally {
            el.btnSaveEditAnswer.disabled = false;
            el.btnSaveEditAnswer.textContent = 'Simpan Perubahan ke Supabase';
        }
    }

    async function openSqlModal() {
        el.sqlSetupModal.classList.remove('hidden');
        try {
            const res = await fetch('/supabase_schema.sql', { cache: 'no-store' });
            if (res.ok) {
                el.sqlSetupContent.textContent = await res.text();
                return;
            }
        } catch (_) {
            // Gunakan embedded fallback
        }
        el.sqlSetupContent.textContent = EMBEDDED_SQL_SCHEMA;
    }

    // ==================== EVENT LISTENERS ====================

    function bindEvents() {
        // Quick login buttons
        document.querySelectorAll('.quick-login-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                el.loginUsername.value = btn.dataset.quickUser || '';
                el.loginPassword.value = btn.dataset.quickPass || '';
                handleLogin(el.loginUsername.value, el.loginPassword.value);
            });
        });

        el.loginForm.addEventListener('submit', (e) => {
            e.preventDefault();
            handleLogin(el.loginUsername.value, el.loginPassword.value);
        });

        el.btnLogout.addEventListener('click', logout);
        el.navTabPenilaian.addEventListener('click', () => switchTab('penilaian'));
        el.navTabRekap.addEventListener('click', () => switchTab('rekap'));

        // Toggle dropdown filter & aksi cepat
        if (el.btnToggleFilterDropdown && el.filterDropdownPanel) {
            el.btnToggleFilterDropdown.addEventListener('click', () => {
                const isHidden = el.filterDropdownPanel.classList.toggle('hidden');
                el.btnToggleFilterDropdown.setAttribute('aria-expanded', String(!isHidden));
                if (el.filterChevron) {
                    el.filterChevron.classList.toggle('rotate-180', !isHidden);
                }
            });
        }

        // Filter & pencarian penilai
        [el.filterMatkul, el.filterStatus, el.filterGenerasi].forEach((node) => {
            node.addEventListener('change', () => {
                state.currentPage = 1;
                renderQuestions();
            });
        });
        el.searchInput.addEventListener('input', () => {
            state.currentPage = 1;
            renderQuestions();
        });

        // Pagination controls (20 soal per halaman)
        if (el.paginationContainer) {
            el.paginationContainer.addEventListener('click', (e) => {
                const pageBtn = e.target.closest('[data-page-num]');
                if (pageBtn) {
                    goToQuestionPage(Number(pageBtn.dataset.pageNum));
                    return;
                }
                const navBtn = e.target.closest('[data-page-nav]');
                if (!navBtn || navBtn.disabled) return;
                if (navBtn.dataset.pageNav === 'prev') {
                    goToQuestionPage(state.currentPage - 1);
                } else if (navBtn.dataset.pageNav === 'next') {
                    goToQuestionPage(state.currentPage + 1);
                }
            });
        }

        // Checklist semua relevan / tidak relevan / belum dinilai
        el.chkAllRelevan.addEventListener('change', (e) => {
            if (e.target.checked) {
                el.chkAllTidakRelevan.checked = false;
                applyBulkRating('relevan');
            } else {
                applyBulkRating('belum_dinilai');
            }
        });

        el.chkAllTidakRelevan.addEventListener('change', (e) => {
            if (e.target.checked) {
                el.chkAllRelevan.checked = false;
                applyBulkRating('tidak_relevan');
            } else {
                applyBulkRating('belum_dinilai');
            }
        });

        el.btnAllBelumDinilai.addEventListener('click', () => {
            el.chkAllRelevan.checked = false;
            el.chkAllTidakRelevan.checked = false;
            applyBulkRating('belum_dinilai');
        });

        el.btnSaveAll.addEventListener('click', () => saveRatingsToSupabase(null, false));

        // Delegasi event di daftar kartu pertanyaan
        el.questionsContainer.addEventListener('click', (e) => {
            const rateBtn = e.target.closest('[data-rate-qid]');
            if (rateBtn) {
                const qid = Number(rateBtn.dataset.rateQid);
                const val = rateBtn.dataset.rateVal;
                setSingleRating(qid, val);
                return;
            }

            const rawBtn = e.target.closest('[data-toggle-raw]');
            if (rawBtn) {
                const qid = Number(rawBtn.dataset.toggleRaw);
                if (state.rawViewIds.has(qid)) state.rawViewIds.delete(qid);
                else state.rawViewIds.add(qid);
                renderQuestions();
            }
        });

        el.questionsContainer.addEventListener('change', (e) => {
            const noteInput = e.target.closest('[data-note-input]');
            if (noteInput && state.user && state.user.role !== 'admin') {
                const qid = Number(noteInput.dataset.noteInput);
                const prev = state.myRatings.get(qid) || { status_penilaian: 'belum_dinilai', catatan: '' };
                state.myRatings.set(qid, {
                    status_penilaian: prev.status_penilaian,
                    catatan: noteInput.value
                });
                state.unsavedIds.add(qid);
                updateUnsavedBadge();
                if (el.toggleAutoSave.checked) {
                    saveRatingsToSupabase([qid], true);
                }
            }
        });

        // Rekap & Ekspor JSON
        el.btnRefreshRekap.addEventListener('click', loadRekapWorkspace);
        el.btnExportJson.addEventListener('click', downloadExportJson);
        el.btnPreviewJson.addEventListener('click', openJsonPreviewModal);
        el.btnCopyJson.addEventListener('click', copyExportJson);

        [el.rekapFilterMatkul, el.rekapFilterRelevansi, el.rekapFilterGenerasi].forEach((node) => {
            if (node) node.addEventListener('change', renderRekapStatsAndTable);
        });
        el.rekapSearch.addEventListener('input', renderRekapStatsAndTable);

        el.rekapTableBody.addEventListener('click', (e) => {
            const editBtn = e.target.closest('[data-edit-rekap]');
            if (editBtn) {
                openEditAnswerModal(Number(editBtn.dataset.editRekap));
                return;
            }
            const expandBtn = e.target.closest('[data-expand-rekap]');
            if (!expandBtn) return;
            const id = Number(expandBtn.dataset.expandRekap);
            if (state.expandedRekapIds.has(id)) state.expandedRekapIds.delete(id);
            else state.expandedRekapIds.add(id);
            renderRekapStatsAndTable();
        });

        // Seed & upload JSON update buttons
        if (el.btnSeedData) el.btnSeedData.addEventListener('click', seedQuestionsToSupabase);
        if (el.btnSeedFromPenilai) el.btnSeedFromPenilai.addEventListener('click', seedQuestionsToSupabase);
        if (el.fileUploadJson) {
            el.fileUploadJson.addEventListener('change', (e) => {
                const file = e.target.files && e.target.files[0];
                if (file) handleJsonFileUpload(file);
            });
        }

        // Edit Answer Modal
        if (el.btnCloseEditModal) el.btnCloseEditModal.addEventListener('click', closeEditAnswerModal);
        if (el.btnCancelEditModal) el.btnCancelEditModal.addEventListener('click', closeEditAnswerModal);
        if (el.editAnswerForm) el.editAnswerForm.addEventListener('submit', saveEditedAnswer);

        // Modals
        el.btnCloseJsonModal.addEventListener('click', () => el.jsonPreviewModal.classList.add('hidden'));
        el.btnModalCopyJson.addEventListener('click', copyExportJson);
        el.btnModalDownloadJson.addEventListener('click', downloadExportJson);

        [el.btnShowSqlFromAlert, el.btnShowSqlFromRekap].forEach((btn) => {
            if (btn) btn.addEventListener('click', openSqlModal);
        });
        el.btnCloseSqlModal.addEventListener('click', () => el.sqlSetupModal.classList.add('hidden'));
        el.btnCopySql.addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText(el.sqlSetupContent.textContent);
                showToast('Script SQL berhasil disalin ke clipboard!', 'success');
            } catch (err) {
                showToast(`Gagal menyalin SQL: ${err.message}`, 'error');
            }
        });
    }

    // ==================== BOOTSTRAP ====================

    async function init() {
        cacheElements();
        bindEvents();

        try {
            await initSupabase();
            const schemaReady = await checkDatabaseSchema();
            const savedUser = restoreSession();
            if (schemaReady && savedUser) {
                state.user = savedUser;
                await enterApp();
            }
        } catch (err) {
            setConnectionStatus('error', err.message);
            showToast(err.message, 'error');
        }
    }

    document.addEventListener('DOMContentLoaded', init);
})();
