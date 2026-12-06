// Original procedural proof graphics. No stock media, remote fonts, or AI outputs.
export const palettes = { citrus: ['#182019', '#c9ef68', '#80cabc', '#f3f3cb'], cobalt: ['#101e3d', '#86cffc', '#8e90fc', '#dbf6ff'], ember: ['#2c1729', '#ff966b', '#caa9fa', '#ffebcd'] };
export const sizes = { '16:9': [1280, 720], '1:1': [960, 960], '9:16': [720, 1280] };
export function seedFor(s) { let h = 2166136261; for (const c of s) {
    h = Math.imul(h ^ c.codePointAt(0), 16777619);
} return h >>> 0; }
function random(seed) { return () => { seed = (1664525 * seed + 1013904223) >>> 0; return seed / 4294967296; }; }
export function draw(canvas, { text = '', ratio = '16:9', palette = 'citrus', mode = 'image' }, t = 0) {
    const [w, h] = sizes[ratio] || sizes['16:9'];
    if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
    }
    const ctx = canvas.getContext('2d'), p = palettes[palette] || palettes.citrus;
    const seed = seedFor(text), rnd = random(seed), u = Math.min(w, h), tau = 2 * Math.PI;
    ctx.resetTransform();
    ctx.fillStyle = p[0];
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.translate(w * .53, h * .49);
    ctx.rotate(-.25 + (.16 * rnd()) + .08 * Math.sin(t * tau));
    const cx = u * .38, cy = u * .34;
    for (let i = 0; i < 125; i++) {
        ctx.fillStyle = i % 2 ? p[3] : p[1];
        ctx.globalAlpha = .10 + .27 * rnd();
        const r = .5 + rnd() * 1.4;
        ctx.fillRect((rnd() - .5) * w * 1.5, (rnd() - .5) * h * 1.7, r, r);
    }
    ctx.globalAlpha = 1;
    for (let k = 0; k < 66; k++) {
        const f = k / 65;
        ctx.beginPath();
        for (let j = 0; j <= 112; j++) {
            const a = j * tau / 112, warp = Math.sin(a * 3 + f * 4 + t * tau) * .11 + Math.cos(a * 2 - f * 3) * .07;
            const x = cx * Math.cos(a) * (1 + warp) * (.63 + .39 * f) + u * .105 * Math.sin(a * 2 + 2 * f + t * tau);
            const y = cy * Math.sin(a) * (.45 + .50 * f) + u * .19 * Math.cos(a + f * 4 + t * tau);
            if (!j)
                ctx.moveTo(x, y);
            else
                ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.strokeStyle = k % 7 === 0 ? p[3] : k % 4 === 0 ? p[2] : p[1];
        ctx.globalAlpha = .42 + f * .4;
        ctx.lineWidth = (k % 8 === 0 ? 1.6 : 1) * u / 600;
        ctx.stroke();
    }
    ctx.restore();
    ctx.fillStyle = p[3];
    ctx.globalAlpha = .75;
    ctx.font = Math.max(12, u * .022) + 'px monospace';
    ctx.fillText('MS / ' + (mode === 'video' ? 'MOTION' : 'STILL'), u * .052, h - u * .065);
    ctx.textAlign = 'right';
    ctx.fillText(seed.toString(16).toUpperCase().padStart(8, '0'), w - u * .052, h - u * .065);
    ctx.textAlign = 'left';
    ctx.globalAlpha = 1;
}
export function drawWave(canvas, pcm, text) {
    canvas.width = 1280;
    canvas.height = 720;
    const c = canvas.getContext('2d');
    c.fillStyle = '#162019';
    c.fillRect(0, 0, 1280, 720);
    c.strokeStyle = '#33452f';
    c.lineWidth = 1;
    for (let y = 120; y <= 600; y += 60) {
        c.beginPath();
        c.moveTo(60, y);
        c.lineTo(1220, y);
        c.stroke();
    }
    c.strokeStyle = '#c9ef68';
    c.lineWidth = 3;
    const steps = 290, block = Math.max(1, Math.floor(pcm.length / steps));
    for (let x = 0; x < steps; x++) {
        let peak = 0;
        const base = x * block, end = Math.min(pcm.length, base + block), stride = Math.max(1, Math.floor(block / 64));
        for (let j = base; j < end; j += stride)
            peak = Math.max(peak, Math.abs(pcm[j]));
        const a = Math.max(1, peak * 248);
        c.beginPath();
        c.moveTo(64 + x * 4, 360 - a);
        c.lineTo(64 + x * 4, 360 + a);
        c.stroke();
    }
    c.fillStyle = '#e3efcf';
    c.font = '18px monospace';
    c.fillText(text, 64, 652);
}
export function calibration() { const length = 48000 * 2, data = new Float32Array(length); for (let i = 0; i < length; i++) {
    const t = i / 48000, f = Math.floor(t * 4) % 3;
    data[i] = .65 * Math.exp(-4 * (t * 4 % 1)) * Math.sin(2 * Math.PI * (220 + 110 * f) * t);
} return data; }
