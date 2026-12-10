-- Jalankan script ini di Supabase Dashboard -> SQL Editor -> New Query
-- Untuk mengganti akun penilai menjadi amnhidayat, frsdjafar, dan arqadri

UPDATE public.akun_penilai
SET username = 'amnhidayat',
    password_hash = '2bef84d2faa6f2c96dc3cf840f671e1333cc75e20638bca1f42874a50cfce4dc',
    nama = 'Andi Muhammad Nur Hidayat'
WHERE role = 'penilai_1';

UPDATE public.akun_penilai
SET username = 'frsdjafar',
    password_hash = 'e6941e67114037eee0e2e08565dc83c790bb7161f052c33016581ff3a5e3a46c',
    nama = 'Fatur Rizki S. Djafar'
WHERE role = 'penilai_2';

UPDATE public.akun_penilai
SET username = 'arqadri',
    password_hash = 'c7a01e5582ae83d590d326303777013d15dacac3dc84092d0d863e6df79952ee',
    nama = 'Ahmad Rifal Qadri'
WHERE role = 'penilai_3';

-- Cek hasil update akun:
SELECT username, nama, role FROM public.akun_penilai ORDER BY role;

-- (OPSIONAL) Jika data penilaian sebelumnya hanya uji coba dan ingin direset ke 0 sebelum dibagikan:
-- TRUNCATE TABLE public.penilaian_evaluasi RESTART IDENTITY;
