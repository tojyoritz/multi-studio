import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = fileURLToPath(new URL('./web/', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };
export function deskServer() {
    return http.createServer(async (req, res) => {
        const done = (status, body = '') => { res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' }); res.end(body); };
        if (!['GET', 'HEAD'].includes(req.method))
            return done(405);
        let file;
        try {
            const name = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
            if (name.split('/').some(v => v.startsWith('.') || v.includes('\\')) || name.includes('\0'))
                return done(404);
            file = path.resolve(root, '.' + (name === '/' ? '/index.html' : name));
            if (!file.startsWith(root) || !(await stat(file)).isFile() || !types[path.extname(file)])
                return done(404);
            const data = req.method === 'HEAD' ? null : await readFile(file);
            res.writeHead(200, { 'Content-Type': types[path.extname(file)], 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Permissions-Policy': 'microphone=(), camera=(), geolocation=()' });
            res.end(data);
        }
        catch {
            done(404);
        }
    });
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
    const port = Number(process.env.PORT || 4173);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error('Invalid PORT');
    deskServer().listen(port, '127.0.0.1', () => console.log('Multi-Studio → http://127.0.0.1:' + port));
}
