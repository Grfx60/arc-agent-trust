/**
 * Arc Agent Trust: paylaşım kartı (PNG) ve gömülebilir rozet (SVG) üretimi.
 * PNG üretimi ayrı bir alt işlemde (render-png.js) yapılır: yerel bir hata
 * ana sunucuyu düşüremez. Üretilemezse çağıran taraf logo görseline düşer.
 * OG_IMAGES=off ile tamamen kapatılabilir.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const FONT_FILE = path.resolve(__dirname, '../../public/fonts/SpaceGrotesk.ttf');
const RENDER_SCRIPT = path.resolve(__dirname, 'render-png.js');
const RENDER_TIMEOUT_MS = 8000;
const MAX_PARALLEL_RENDERS = 2;

// Modülü ana işleme yüklemeden varlığını kontrol et
let resvgInstalled = false;
try { require.resolve('@resvg/resvg-js'); resvgInstalled = true; } catch { /* isteğe bağlı bağımlılık */ }
const available = process.env.OG_IMAGES !== 'off' && resvgInstalled && fs.existsSync(FONT_FILE);

const COLORS = { TRUST: '#6ee7b7', REVIEW: '#fcd34d', HIGH_RISK: '#f87171', NONE: '#94a3b8' };
const LABELS = {
  TRUST: 'Güvenilir görünüyor',
  REVIEW: 'İnceleme gerekli',
  HIGH_RISK: 'Yüksek risk',
  NONE: 'Henüz analiz edilmedi'
};
const SHORT = { TRUST: 'Güvenilir', REVIEW: 'İnceleme', HIGH_RISK: 'Yüksek risk', NONE: 'Analiz yok' };

// 78 haneye kadar uzun kimlikler görselde kısaltılır
function shown(id) {
  const t = String(id);
  return t.length > 14 ? `${t.slice(0, 6)}…${t.slice(-6)}` : t;
}

function xml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function decisionKey(summary) {
  const d = summary && summary.decision;
  return COLORS[d] && d !== 'NONE' ? d : 'NONE';
}

function stat(x, label, value) {
  return `<g transform="translate(${x} 430)">
    <text x="0" y="0" font-size="22" fill="#94a3b8" letter-spacing="2">${xml(label)}</text>
    <text x="0" y="62" font-size="58" font-weight="700" fill="#f9faf3">${xml(value)}</text>
  </g>`;
}

function cardSvg(agentId, summary, network) {
  const key = decisionKey(summary);
  const color = COLORS[key];
  const has = key !== 'NONE';
  const trust = has ? `${summary.trust_score}/100` : '—';
  const risk = has ? `${summary.risk_score}/100` : '—';
  const conf = has ? `${summary.confidence}/100` : '—';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0d1b2f"/><stop offset="1" stop-color="#122d45"/></linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect x="0" y="0" width="14" height="630" fill="${color}"/>
  <g font-family="Space Grotesk">
    <text x="72" y="96" font-size="26" fill="#acc6e9" letter-spacing="4">ARC AGENT TRUST</text>
    <text x="72" y="214" font-size="${shown(agentId).length > 10 ? 72 : 104}" font-weight="700" fill="#f9faf3">Agent #${xml(shown(agentId))}</text>
    <text x="72" y="300" font-size="54" font-weight="600" fill="${color}">${xml(LABELS[key])}</text>
    ${stat(72, 'GÜVEN SKORU', trust)}
    ${stat(432, 'RİSK SKORU', risk)}
    ${stat(792, 'GÜVEN DÜZEYİ', conf)}
    <text x="72" y="584" font-size="24" fill="#94a3b8">${xml(network || 'Arc Testnet')} · kanıta dayalı güven analizi · gözlemdir, hüküm değildir</text>
  </g>
</svg>`;
}

function badgeSvg(agentId, summary) {
  const key = decisionKey(summary);
  const color = COLORS[key];
  const left = 'Arc Trust';
  const right = key === 'NONE' ? SHORT.NONE : `${SHORT[key]} ${summary.trust_score}/100`;
  const lw = Math.round(left.length * 6.6 + 16);
  const rw = Math.round(right.length * 6.6 + 16);
  const w = lw + rw;
  const label = `${left}: Agent #${shown(agentId)} ${right}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="22" role="img" aria-label="${xml(label)}">
  <title>${xml(label)}</title>
  <rect width="${lw}" height="22" rx="4" fill="#1f2f44"/>
  <rect x="${lw}" width="${rw}" height="22" rx="4" fill="${color}"/>
  <rect x="${lw}" width="8" height="22" fill="${color}"/>
  <g font-family="Verdana, DejaVu Sans, sans-serif" font-size="11" text-anchor="middle">
    <text x="${lw / 2}" y="15" fill="#f9faf3">${xml(left)}</text>
    <text x="${lw + rw / 2}" y="15" fill="#0d1b2f" font-weight="700">${xml(right)}</text>
  </g>
</svg>`;
}

const pngCache = new Map();
let activeRenders = 0;

function renderInChild(svg) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(process.execPath, [RENDER_SCRIPT], { stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      return resolve(null);
    }
    const out = [];
    let size = 0;
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => { child.kill('SIGKILL'); done(null); }, RENDER_TIMEOUT_MS);
    child.stdout.on('data', (chunk) => {
      size += chunk.length;
      if (size > 5 * 1024 * 1024) { child.kill('SIGKILL'); return done(null); }
      out.push(chunk);
    });
    child.on('error', () => done(null));
    child.on('close', (code) => done(code === 0 && size > 0 ? Buffer.concat(out) : null));
    child.stdin.on('error', () => {});
    child.stdin.end(svg);
  });
}

async function cardPng(agentId, summary, network) {
  if (!available) return null;
  const key = `${agentId}:${(summary && summary.analyzed_at) || 'none'}:${network || ''}`;
  if (pngCache.has(key)) return pngCache.get(key);
  if (activeRenders >= MAX_PARALLEL_RENDERS) return null;
  activeRenders += 1;
  try {
    const png = await renderInChild(cardSvg(agentId, summary, network));
    if (png) {
      pngCache.set(key, png);
      if (pngCache.size > 100) pngCache.delete(pngCache.keys().next().value);
    }
    return png;
  } finally {
    activeRenders -= 1;
  }
}

module.exports = { available, cardSvg, cardPng, badgeSvg };
