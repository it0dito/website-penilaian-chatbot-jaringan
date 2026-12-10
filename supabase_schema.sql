-- ============================================================================
-- Skema Database Supabase: Sistem Penilaian Relevansi Chatbot RAG Jaringan
-- Jalankan seluruh script ini pada Supabase Dashboard -> SQL Editor -> New Query
-- ============================================================================

-- 1. Tabel Akun Penilai & Admin (3 Akun Penilai + 1 Akun Admin/Peneliti)
CREATE TABLE IF NOT EXISTS public.akun_penilai (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    nama TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('penilai_1', 'penilai_2', 'penilai_3', 'admin')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Tabel Pertanyaan & Jawaban Chatbot (dari hasil_evaluasi_query.json)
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

CREATE INDEX IF NOT EXISTS idx_pertanyaan_evaluasi_urutan
    ON public.pertanyaan_evaluasi (urutan);

CREATE INDEX IF NOT EXISTS idx_pertanyaan_evaluasi_matkul
    ON public.pertanyaan_evaluasi (matkul);

-- 3. Tabel Penilaian per Penilai (Relevan / Tidak Relevan / Belum Dinilai)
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

CREATE INDEX IF NOT EXISTS idx_penilaian_evaluasi_role
    ON public.penilaian_evaluasi (penilai_role);

CREATE INDEX IF NOT EXISTS idx_penilaian_evaluasi_pertanyaan
    ON public.penilaian_evaluasi (pertanyaan_id);

-- 4. View Rekap Gabungan 3 Penilai + Majority Voting Relevansi
CREATE OR REPLACE VIEW public.v_rekap_relevansi AS
WITH pivot AS (
    SELECT
        q.id,
        q.kode_soal,
        q.urutan,
        q.matkul,
        q.pertanyaan,
        q.jawaban,
        q.status_generasi,
        COALESCE(MAX(CASE WHEN p.penilai_role = 'penilai_1' THEN p.status_penilaian END), 'belum_dinilai') AS penilai_1_raw,
        COALESCE(MAX(CASE WHEN p.penilai_role = 'penilai_2' THEN p.status_penilaian END), 'belum_dinilai') AS penilai_2_raw,
        COALESCE(MAX(CASE WHEN p.penilai_role = 'penilai_3' THEN p.status_penilaian END), 'belum_dinilai') AS penilai_3_raw
    FROM public.pertanyaan_evaluasi q
    LEFT JOIN public.penilaian_evaluasi p ON p.pertanyaan_id = q.id
    GROUP BY q.id, q.kode_soal, q.urutan, q.matkul, q.pertanyaan, q.jawaban, q.status_generasi
),
counted AS (
    SELECT
        *,
        (CASE WHEN penilai_1_raw = 'relevan' THEN 1 ELSE 0 END
         + CASE WHEN penilai_2_raw = 'relevan' THEN 1 ELSE 0 END
         + CASE WHEN penilai_3_raw = 'relevan' THEN 1 ELSE 0 END) AS jml_relevan,
        (CASE WHEN penilai_1_raw = 'tidak_relevan' THEN 1 ELSE 0 END
         + CASE WHEN penilai_2_raw = 'tidak_relevan' THEN 1 ELSE 0 END
         + CASE WHEN penilai_3_raw = 'tidak_relevan' THEN 1 ELSE 0 END) AS jml_tidak_relevan
    FROM pivot
)
SELECT
    id,
    kode_soal,
    urutan,
    matkul,
    pertanyaan,
    jawaban,
    status_generasi,
    CASE penilai_1_raw
        WHEN 'relevan' THEN 'Relevan'
        WHEN 'tidak_relevan' THEN 'Tidak Relevan'
        ELSE 'Belum Dinilai'
    END AS penilai_1,
    CASE penilai_2_raw
        WHEN 'relevan' THEN 'Relevan'
        WHEN 'tidak_relevan' THEN 'Tidak Relevan'
        ELSE 'Belum Dinilai'
    END AS penilai_2,
    CASE penilai_3_raw
        WHEN 'relevan' THEN 'Relevan'
        WHEN 'tidak_relevan' THEN 'Tidak Relevan'
        ELSE 'Belum Dinilai'
    END AS penilai_3,
    CASE
        WHEN jml_relevan >= 2 THEN 'Relevan'
        WHEN jml_tidak_relevan >= 2 THEN 'Tidak Relevan'
        ELSE 'Belum Dinilai'
    END AS relevansi
FROM counted
ORDER BY urutan ASC, id ASC;

-- 5. Hak Akses Schema, Tabel, View & Sequence (WAJIB untuk Publishable Key / role anon)
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT ON public.akun_penilai TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pertanyaan_evaluasi TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.penilaian_evaluasi TO anon, authenticated;
GRANT SELECT ON public.v_rekap_relevansi TO anon, authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated;

-- 6. Row Level Security (RLS) & Policies untuk Supabase Publishable Key
ALTER TABLE public.akun_penilai ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pertanyaan_evaluasi ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.penilaian_evaluasi ENABLE ROW LEVEL SECURITY;

-- Policy akun_penilai
DROP POLICY IF EXISTS "Allow read akun_penilai" ON public.akun_penilai;
CREATE POLICY "Allow read akun_penilai"
    ON public.akun_penilai FOR SELECT
    TO anon, authenticated
    USING (true);

-- Policy pertanyaan_evaluasi
DROP POLICY IF EXISTS "Allow all pertanyaan_evaluasi" ON public.pertanyaan_evaluasi;
CREATE POLICY "Allow all pertanyaan_evaluasi"
    ON public.pertanyaan_evaluasi FOR ALL
    TO anon, authenticated
    USING (true)
    WITH CHECK (true);

-- Policy penilaian_evaluasi
DROP POLICY IF EXISTS "Allow all penilaian_evaluasi" ON public.penilaian_evaluasi;
CREATE POLICY "Allow all penilaian_evaluasi"
    ON public.penilaian_evaluasi FOR ALL
    TO anon, authenticated
    USING (true)
    WITH CHECK (true);

-- 7. Seed 3 Akun Penilai + 1 Akun Admin/Peneliti
-- Akun login:
--   amnhidayat / amnhdosen (Penilai 1: Andi Muhammad Nur Hidayat)
--   frsdjafar  / frsdmhs   (Penilai 2: Fatur Rizki S. Djafar)
--   arqadri    / arqmhs    (Penilai 3: Ahmad Rifal Qadri)
--   admin      / admin123  (Admin / Peneliti)
INSERT INTO public.akun_penilai (username, password_hash, nama, role)
VALUES
    ('amnhidayat', '2bef84d2faa6f2c96dc3cf840f671e1333cc75e20638bca1f42874a50cfce4dc', 'Andi Muhammad Nur Hidayat', 'penilai_1'),
    ('frsdjafar',  'e6941e67114037eee0e2e08565dc83c790bb7161f052c33016581ff3a5e3a46c', 'Fatur Rizki S. Djafar', 'penilai_2'),
    ('arqadri',    'c7a01e5582ae83d590d326303777013d15dacac3dc84092d0d863e6df79952ee', 'Ahmad Rifal Qadri', 'penilai_3'),
    ('admin',      '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9', 'Admin / Peneliti', 'admin')
ON CONFLICT (username) DO NOTHING;
