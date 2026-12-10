const http = require('http');
const fs = require('fs');
const path = require('path');

/**
 * Parse .env file without external dependencies.
 * @param {string} envPath
 * @returns {Record<string, string>}
 */
function loadEnv(envPath) {
    const result = {};
    if (!fs.existsSync(envPath)) return result;
    const raw = fs.readFileSync(envPath, 'utf-8');
    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx === -1) continue;
        const key = trimmed.slice(0, eqIdx).trim();
        let val = trimmed.slice(eqIdx + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
        }
        result[key] = val;
    }
    return result;
}

const ROOT_DIR = __dirname;
const ASSETS_DIR = path.join(ROOT_DIR, 'assets');
const env = { ...loadEnv(path.join(ROOT_DIR, '.env')), ...process.env };
const PORT = Number(env.PORT) || 3000;

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.sql': 'text/plain; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.ico': 'image/x-icon'
};

function sendJson(res, statusCode, payload) {
    res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(payload));
}

function serveFile(res, filePath) {
    fs.readFile(filePath, (err, content) => {
        if (err) {
            res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end(err.code === 'ENOENT' ? '404 Not Found' : '500 Internal Server Error');
            return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': 'no-store, no-cache, must-revalidate'
        });
        res.end(content);
    });
}

function handleRequest(req, res) {
    const host = (req.headers && req.headers.host) || `localhost:${PORT}`;
    const reqUrl = new URL(req.url || '/', `http://${host}`);
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (pathname === '/api/config') {
        return sendJson(res, 200, {
            supabaseUrl: env.SUPABASE_URL || '',
            supabasePublishableKey: env.SUPABASE_PUBLISHABLE_KEY || '',
            source: process.env.VERCEL ? 'vercel-env' : '.env'
        });
    }

    if (pathname === '/hasil_evaluasi_query.json') {
        return serveFile(res, path.join(ROOT_DIR, 'hasil_evaluasi_query.json'));
    }

    if (pathname === '/data_pertanyaan.json' || pathname === '/assets/data_pertanyaan.json') {
        const rawEvalPath = path.join(ROOT_DIR, 'hasil_evaluasi_query.json');
        if (fs.existsSync(rawEvalPath)) {
            try {
                const parsed = JSON.parse(fs.readFileSync(rawEvalPath, 'utf-8'));
                const inDomain = Array.isArray(parsed.detail_pengujian_dalam_domain)
                    ? parsed.detail_pengujian_dalam_domain
                    : [];
                const boundary = Array.isArray(parsed.detail_pengujian_boundary)
                    ? parsed.detail_pengujian_boundary
                    : [];
                const mapped = [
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
                return sendJson(res, 200, mapped);
            } catch (err) {
                console.error('Gagal parse hasil_evaluasi_query.json:', err.message);
            }
        }
    }

    if (pathname === '/supabase_schema.sql') {
        return serveFile(res, path.join(ROOT_DIR, 'supabase_schema.sql'));
    }

    // Serve assets at root (/) or /assets/*
    let relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    if (relPath.startsWith('assets/')) {
        relPath = relPath.slice('assets/'.length);
    }

    const safeTarget = path.normalize(path.join(ASSETS_DIR, relPath));
    if (!safeTarget.startsWith(ASSETS_DIR)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('403 Forbidden');
        return;
    }

    if (fs.existsSync(safeTarget) && fs.statSync(safeTarget).isFile()) {
        return serveFile(res, safeTarget);
    }

    // Fallback to index.html
    serveFile(res, path.join(ASSETS_DIR, 'index.html'));
}

// Export request handler untuk Vercel (@vercel/node)
module.exports = handleRequest;

// Jalankan HTTP server saat dieksekusi langsung secara lokal (node server.js)
if (require.main === module) {
    const server = http.createServer(handleRequest);
    server.listen(PORT, () => {
        console.log(`Server Penilaian Chatbot Jaringan berjalan di http://localhost:${PORT}`);
    });
}
