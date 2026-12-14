/* Arc Agent Trust: açılış ekranı, rapor rehberi, kontrol listesi ve Keşfet sayfası. */
(function () {
  'use strict';
  const App = window.ArcUI;
  const { $, esc } = App;

  /* ── Sinyal sözlüğü: ham kod -> okunur ad ve neden önemli ── */
  const SIGNALS = {
    OWNER_CONFIRMED: ['Sahip adresi doğrulandı', 'Agent kimliğinin zincir üzerinde bir sahibi var.'],
    OWNER_UNKNOWN: ['Sahip adresi okunamadı', 'Agentin kime ait olduğu belirlenemedi.'],
    AGENT_URI_CONFIRMED: ['Agent bilgi adresi kayıtlı', 'Agent kendini tanımlayan bir adres yayınlamış.'],
    AGENT_URI_UNKNOWN: ['Agent bilgi adresi yok', 'Agent kendini tanıtan bir adres kaydetmemiş.'],
    METADATA_RESOLVED: ['Tanıtım bilgileri okundu', 'Agentin adı ve açıklaması doğrulanabiliyor.'],
    METADATA_UNAVAILABLE: ['Tanıtım bilgileri okunamadı', 'Adres açılmıyor veya içerik geçersiz. Bu tek başına olumsuz sayılmaz.'],
    ARCSCAN_AGENT_CONFIRMED: ['ArcScan kaydı doğrulandı', 'Agent dizin servisinde de görünüyor.'],
    ARCSCAN_UNAVAILABLE: ['ArcScan verisi alınamadı', 'Dizin servisi yanıt vermedi. Güven düzeyini düşürür.'],
    ARCSCAN_AGENT_FLAGGED: ['ArcScan agenti işaretlemiş', 'Dizin servisi bu agenti riskli olarak işaretlemiş.'],
    ARCSCAN_AGENT_REPORTED: ['ArcScan raporu var', 'Agent hakkında şikayet kaydı bulunuyor.'],
    ARCSCAN_HIGH_VIOLATIONS: ['Çok sayıda ihlal kaydı', 'Dizin servisi yüksek sayıda ihlal kaydetmiş.'],
    ARCSCAN_VIOLATIONS_FOUND: ['İhlal kaydı bulundu', 'Dizin servisinde ihlal kaydı var.'],
    OWNER_ACCOUNT_RESOLVED: ['Sahip hesabı okundu', 'Sahip adresinin hesap bilgisine ulaşıldı.'],
    OWNER_ACCOUNT_UNKNOWN: ['Sahip hesabı okunamadı', 'Sahibin hesap geçmişi alınamadı.'],
    ONCHAIN_ACTIVITY_FOUND: ['Zincir üstü aktivite var', 'Sahip adresi gerçekten işlem yapmış.'],
    ACTIVITY_UNAVAILABLE: ['Aktivite verisi alınamadı', 'İşlem geçmişi okunamadı.'],
    NO_ACTIVITY_OBSERVED: ['Aktivite gözlenmedi', 'Hiç işlem bulunamadı. Yeni bir hesap olabilir.'],
    ADDRESS_FACTS_AVAILABLE: ['Adres özeti mevcut', 'Adres hakkında özet istatistikler alındı.'],
    ADDRESS_FACTS_UNKNOWN: ['Adres özeti alınamadı', 'Adres istatistikleri okunamadı.'],
    ADDRESS_LOGS_FOUND: ['Olay kayıtları bulundu', 'Adres zincir üstünde olay üretmiş.'],
    NO_LOGS_OBSERVED: ['Olay kaydı gözlenmedi', 'Bu adrese ait olay kaydı bulunamadı.'],
    POSITIVE_REPUTATION_SCORE: ['İtibar puanı olumlu', 'Başkalarının bıraktığı geri bildirimler iyi.'],
    NEGATIVE_REPUTATION_SCORE: ['İtibar puanı olumsuz', 'Başkalarının bıraktığı geri bildirimler kötü.'],
    FEEDBACK_EXISTS_NO_SCORE: ['Geri bildirim var, puan yok', 'Geri bildirim bırakılmış ama puana çevrilemedi.'],
    NO_REPUTATION_FEEDBACK: ['Henüz geri bildirim yok', 'Kimse bu agent hakkında yorum bırakmamış.'],
    RECENT_FEEDBACK_EVENTS: ['Yakın zamanda geri bildirim var', 'Agent hâlâ kullanılıyor ve değerlendiriliyor.'],
    ONCHAIN_VALIDATIONS_FOUND: ['Doğrulama kaydı bulundu', 'Bağımsız doğrulayıcılar agenti kontrol etmiş.'],
    NO_ONCHAIN_VALIDATIONS: ['Doğrulama kaydı yok', 'Bağımsız bir doğrulama yapılmamış.'],
    RECENT_VALIDATION_EVENTS: ['Yakın zamanda doğrulama var', 'Agent yakın zamanda doğrulanmış.'],
    REGISTRATION_EVENT_FOUND: ['Kayıt olayı bulundu', 'Agentin ne zaman kaydedildiği zincirden okundu.'],
    NO_BLACKLIST_MATCH: ['Kara listede değil', 'Yerel kara ve gri listelerde eşleşme yok.'],
    OWNER_BLACKLISTED: ['Sahibi kara listede', 'Sahip adresi bu servisin kara listesinde.'],
    AGENT_ID_BLACKLISTED: ['Agent kara listede', 'Bu agent kimliği kara listeye alınmış.'],
    OWNER_GREYLISTED: ['Sahibi gri listede', 'Sahip adresi dikkat listesinde.'],
    AGENT_ID_GREYLISTED: ['Agent gri listede', 'Bu agent dikkat listesinde.'],
    SYBIL_OWNER_SINGLE: ['Sahip tek agent işletiyor', 'Çoklu sahte hesap belirtisi yok.'],
    SYBIL_SUSPICIOUS_CLUSTER: ['Şüpheli agent kümesi', 'Aynı sahip birkaç agent işletiyor.'],
    SYBIL_PATTERN_DETECTED: ['Sybil örüntüsü', 'Aynı sahip çok sayıda agent kaydetmiş. Sahte itibar üretimi olabilir.'],
    SYBIL_CHECK_SKIPPED: ['Sybil kontrolü atlandı', 'Sahip adresi olmadığı için kontrol yapılamadı.'],
    SYBIL_DATA_UNAVAILABLE: ['Sybil verisi alınamadı', 'Sahibin diğer agentları okunamadı.'],
    ACCOUNT_ESTABLISHED: ['Hesap köklü', 'Sahip hesabı uzun süredir var.'],
    ACCOUNT_NEW: ['Hesap yeni', 'Sahip hesabı yakın zamanda açılmış.'],
    ACCOUNT_TOO_NEW: ['Hesap çok yeni', 'Sahip hesabı bir haftadan bile yeni.'],
    ACTIVITY_ONGOING: ['Aktivite sürüyor', 'Hesap düzenli olarak işlem yapıyor.'],
    ACTIVITY_RECENT: ['Yakın zamanda işlem var', 'Hesap yakın zamanda aktif olmuş.'],
    ACTIVITY_DROPPED_OFF: ['Aktivite azaldı', 'Hesabın işlem sıklığı belirgin şekilde düşmüş.'],
    ACTIVITY_ABANDONED: ['Aktivite durmuş', 'Uzun süredir hiç işlem yok.'],
    BURST_PATTERN_DETECTED: ['Ani işlem patlaması', 'Kısa sürede çok sayıda işlem yapılmış. Bot davranışı olabilir.'],
    CONSISTENT_LONG_TERM_ACTIVITY: ['Uzun süreli tutarlı aktivite', 'Zamana yayılmış, düzenli bir kullanım geçmişi var.'],
    TEMPORAL_NORMAL: ['Zaman örüntüsü normal', 'İşlem zamanlaması olağan görünüyor.'],
    TEMPORAL_NO_TXS: ['İşlem geçmişi yok', 'Zaman analizi için işlem bulunamadı.'],
    TEMPORAL_DATA_UNAVAILABLE: ['Zaman verisi alınamadı', 'İşlem zamanları okunamadı.']
  };

  const CATEGORIES = {
    identity: 'Kimlik', metadata: 'Tanıtım bilgisi', registry: 'Dizin kaydı', activity: 'Aktivite',
    history: 'Adres geçmişi', reputation: 'İtibar', validation: 'Doğrulama',
    blacklist: 'Kara liste', sybil: 'Sybil', temporal: 'Zaman analizi'
  };

  function sigInfo(code) {
    const hit = SIGNALS[code];
    if (hit) return { label: hit[0], why: hit[1] };
    return { label: String(code || '').toLowerCase().replace(/_/g, ' '), why: '' };
  }

  const DECISIONS = {
    TRUST: {
      cls: 'g-trust', title: 'Güvenilir görünüyor',
      text: 'Mevcut kanıtlar olumlu ve doğrulanmış bir olumsuz sinyal bulunmadı.',
      todo: ['Yüksek tutarlı bir işlemde yine de sahibini ve alanını ayrıca doğrula.', 'Değişimleri görmek için izleme listesine al.']
    },
    REVIEW: {
      cls: 'g-review', title: 'İnceleme gerekli',
      text: 'Bu agent hakkında net bir karar vermek için kanıt yetersiz veya karışık.',
      todo: ['Değerli bir işlem yapmadan önce ek doğrulama iste.', 'Aşağıdaki kontrol listesinde eksik kalan veri kaynaklarına bak.', 'Skor değişimini takip etmek için izleme listesine al.']
    },
    HIGH_RISK: {
      cls: 'g-risk', title: 'Yüksek risk',
      text: 'Doğrulanmış olumsuz kanıt var.',
      todo: ['Bu agentle değerli bir işlem yapma.', 'Olumsuz sinyalleri ve dayandıkları kanıtı aşağıda incele.']
    }
  };

  const confLabel = (c) => (c < 40 ? 'Düşük güven' : c < 70 ? 'Orta güven' : 'Yüksek güven');
  const decisionPill = (d) => `<span class="pill ${d === 'TRUST' ? 'trust' : d === 'HIGH_RISK' ? 'risk' : 'review'}">${esc(d)}</span>`;
  const shortAddr = (a) => (a && a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a || '—');
  const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('tr-TR') : '—');

  /* ── Açılış ekranı ── */
  App.setLanding = function (show) {
    const landing = $('landing');
    const sub = $('heroSub');
    if (landing) landing.hidden = !show;
    if (sub) sub.hidden = !show;
  };

  App.loadLanding = async function () {
    try {
      const res = await App.nativeFetch('/api/stats', { cache: 'no-store' });
      const s = await res.json();
      $('statTotal').textContent = fmt(s.totalAnalyses);
      $('statUnique').textContent = fmt(s.uniqueAgents);
      $('stat24').textContent = fmt(s.last24h);
      $('statFlagged').textContent = fmt(s.flaggedAgents);
    } catch { /* sayaçlar tire olarak kalır */ }

    const box = $('recentList');
    try {
      const res = await App.nativeFetch('/api/leaderboard?sort=recent&limit=6', { cache: 'no-store' });
      const data = await res.json();
      const agents = data.agents || [];
      if (!agents.length) {
        box.innerHTML = '<div class="hint">Henüz analiz yok. Yukarıdan bir örnek seçerek ilk raporu oluştur.</div>';
        return;
      }
      box.innerHTML = agents.map((a) => `
        <button type="button" class="recent-card" data-id="${esc(a.agent_id)}" aria-label="Agent ${esc(a.agent_id)} raporunu aç">
          <div class="id">#${esc(a.agent_id)}</div>
          <div class="row"><span>Güven ${esc(a.trust_score)}/100</span>${decisionPill(a.decision)}</div>
        </button>`).join('');
      box.querySelectorAll('.recent-card').forEach((b) => b.addEventListener('click', () => App.open(b.dataset.id)));
    } catch {
      box.innerHTML = '<div class="hint">Son analizler şu an yüklenemedi.</div>';
    }
  };

  /* ── Rapor rehberi ve kontrol listesi ── */
  function breakdownHtml(evidence) {
    const groups = {};
    for (const e of evidence) {
      const key = e.category || 'diger';
      const g = groups[key] || (groups[key] = { pos: 0, neg: 0, unk: 0, posN: 0, negN: 0 });
      const w = Number(e.weight) || 0;
      if (e.status === 'POSITIVE') { g.pos += w; g.posN += 1; }
      else if (e.status === 'NEGATIVE') { g.neg += w; g.negN += 1; }
      else g.unk += 1;
    }
    const rows = Object.keys(groups).map((key) => {
      const g = groups[key];
      const known = g.pos + g.neg;
      const parts = [];
      if (g.posN) parts.push(`${g.posN} olumlu`);
      if (g.negN) parts.push(`${g.negN} olumsuz`);
      if (g.unk) parts.push(`${g.unk} bilinmiyor`);
      const name = CATEGORIES[key] || key;
      if (!known) {
        return `<div class="bd-row"><span class="name">${esc(name)}</span><span class="bd-none">Yeterli veri yok</span><span class="meta">${esc(parts.join(' · '))}</span></div>`;
      }
      const pct = Math.round((g.pos / known) * 100);
      const color = pct >= 70 ? 'var(--success)' : pct >= 40 ? 'var(--warning)' : 'var(--danger)';
      return `<div class="bd-row">
        <span class="name">${esc(name)}</span>
        <div class="bd-track" role="img" aria-label="${esc(name)} ${pct} puan"><div class="bd-fill" style="width:${pct}%;background:${color}"></div></div>
        <span class="meta">${pct} · ${esc(parts.join(' · '))}</span>
      </div>`;
    }).join('');
    return `<div class="panel" style="margin-bottom:16px;">
      <div class="panel-title">Skor Kırılımı</div>
      ${rows}
      <div class="hint">Her kategori kendi kanıtları üzerinden hesaplanır. Bilinmeyen sinyaller puanı düşürmez, yalnızca güven düzeyini azaltır.</div>
    </div>`;
  }

  App.enhance = function (data, root) {
    const header = root.querySelector('.result-header');
    if (!header) return;

    const id = String(data.agentId || '');
    const decision = data.trust?.decision || data.decision || 'REVIEW';
    const conf = Number(data.trust?.confidence ?? data.confidence ?? 0);
    const evidence = Array.isArray(data.evidence) ? data.evidence : [];
    const base = DECISIONS[decision] || DECISIONS.REVIEW;
    const lowData = decision === 'REVIEW' && conf < 40;

    const unknowns = evidence.filter((e) => e.status === 'UNKNOWN').slice(0, 4).map((e) => sigInfo(e.signal).label);
    const negatives = evidence.filter((e) => e.status === 'NEGATIVE').slice(0, 4).map((e) => sigInfo(e.signal).label);

    let text = base.text;
    let title = base.title;
    if (lowData) {
      title = 'Veri yetersiz';
      text = 'Karar eksik veriye dayanıyor, bu yüzden kesin bir yargı verilemiyor.' + (unknowns.length ? ` Eksik olanlar: ${unknowns.join(', ')}.` : '');
    } else if (negatives.length) {
      text += ` Öne çıkan olumsuz sinyaller: ${negatives.join(', ')}.`;
    }

    const guide = `
      <section class="guide-card ${base.cls}" aria-label="Karar özeti">
        <h3>${esc(title)}<span class="conf-tag">${esc(confLabel(conf))}</span></h3>
        <p>${esc(text)}</p>
        <div class="sub">Ne yapmalı?</div>
        <ul>${base.todo.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
      </section>
      <div class="share-bar" role="group" aria-label="Raporu paylaş">
        <button type="button" class="btn-ghost" id="shareCopy" aria-label="Rapor linkini kopyala" disabled>Linki kopyala</button>
        <button type="button" class="btn-ghost" id="shareNative" aria-label="Raporu paylaş" disabled>Paylaş</button>
        <a class="btn-ghost" href="/api/report/${esc(id)}/pdf" target="_blank" rel="noopener noreferrer" aria-label="Yazdırılabilir raporu yeni sekmede aç">Yazdırılabilir rapor</a>
        <button type="button" class="btn-ghost" id="shareBadge" aria-label="Gömülebilir rozet kodunu kopyala" disabled>Rozeti kopyala</button>
      </div>`;
    header.insertAdjacentHTML('afterend', guide);

    const gaugeRow = root.querySelector('.gauge-row');
    if (gaugeRow && evidence.length) gaugeRow.insertAdjacentHTML('afterend', breakdownHtml(evidence));

    // Kontrol listesi: ham kodlar yerine okunur satırlar
    const panelTitle = Array.from(root.querySelectorAll('.panel-title')).find((el) => /Evidence Sinyalleri/.test(el.textContent));
    if (panelTitle) panelTitle.textContent = `Kontrol Listesi (${evidence.length})`;
    root.querySelectorAll('.signal-row').forEach((row, i) => {
      const item = evidence[i];
      const nameEl = row.querySelector('.sig-name');
      if (!item || !nameEl) return;
      const info = sigInfo(item.signal);
      const why = [info.why, item.detail].filter(Boolean).join(' ');
      nameEl.title = item.signal;
      nameEl.innerHTML = `${esc(info.label)}${why ? `<span class="sig-why">${esc(why)}</span>` : ''}`;
    });
    root.querySelectorAll('.sig-status').forEach((el) => {
      const map = { POSITIVE: 'Olumlu', NEGATIVE: 'Olumsuz', UNKNOWN: 'Bilinmiyor' };
      el.textContent = map[el.textContent.trim()] || el.textContent;
    });

    // Dürüstlük notu
    const info = root.querySelector('.info-box');
    if (info) {
      info.className = 'honest-note';
      info.innerHTML = '<p>Bu rapor bir gözlemdir, hüküm değildir. Arc üzerindeki mevcut kanıtlara dayanır. Olumsuz sinyal bulunmaması agentin güvenli olduğunu garanti etmez. Karar destek aracı olarak kullan.</p>';
    }

    // Paylaşım düğmeleri: adres çözülene kadar kapalı
    const copyBtn = $('shareCopy');
    const shareBtn = $('shareNative');
    const badgeBtn = $('shareBadge');
    const arm = () => {
      if (!copyBtn || !shareBtn) return;
      copyBtn.disabled = false;
      shareBtn.disabled = false;
      if (badgeBtn) {
        badgeBtn.disabled = false;
        badgeBtn.onclick = async () => {
          const page = App.shareUrl(id);
          const base = page.replace(/\/agent\/\d+$/, '');
          const md = `[![Arc Agent Trust](${base}/badge/agent/${id}.svg)](${page})`;
          try { await navigator.clipboard.writeText(md); App.toast('Rozet kodu kopyalandı (Markdown).'); }
          catch { window.prompt('Rozet kodunu kopyala:', md); }
        };
      }
      copyBtn.onclick = () => App.copyLink(id);
      shareBtn.onclick = () => App.shareLink(id, `${title}: Agent #${id}, güven skoru ${data.trust?.score ?? '?'}/100`);
    };
    if (App.shareReady()) arm();
    else document.addEventListener('arc-share-ready', arm, { once: true });
  };

  /* ── Hızlı ön okuma ── */
  const URI_KINDS = { data: 'Gömülü JSON', ipfs: 'IPFS', http: 'Web adresi', other: 'Diğer', none: 'Yok' };

  App.quickRead = async function (id) {
    try {
      const request = App.nativeFetch(`/api/quick?id=${encodeURIComponent(id)}`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null));
      const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 7000));
      return await Promise.race([request, timeout]);
    } catch { return null; }
  };

  App.injectQuick = function (quick, container) {
    const steps = container && container.querySelector('.progress-steps');
    if (!steps || !quick || quick.registered !== true) return;
    steps.outerHTML = `
      <div class="quick-card" role="status" aria-live="polite">
        <div class="quick-title">Ön okuma hazır</div>
        <div class="quick-rows">
          <div><span>Kayıt</span><b class="ok">${esc(quick.network)} üzerinde kayıtlı</b></div>
          <div><span>Ad</span><b>${quick.name ? esc(quick.name) : 'Adsız'}</b></div>
          <div><span>Sahip</span><b class="mono">${esc(shortAddr(quick.owner))}</b></div>
          <div><span>Bilgi adresi</span><b>${esc(URI_KINDS[quick.uriKind] || 'Yok')}</b></div>
        </div>
        <div class="hint">Tam analiz sürüyor: itibar, doğrulama ve güvenlik sinyalleri okunuyor.</div>
      </div>`;
  };

  App.showNotRegistered = function (id, quick, container) {
    if (!container) return;
    container.innerHTML = `
      <div class="error-card">
        <div class="error-title">Agent bulunamadı</div>
        <div class="error-body">#${esc(id)} numaralı agent ${esc(quick.network)} kimlik kaydında yok. ID'yi kontrol et ya da bir örnek dene.</div>
        <div class="example-row" style="margin-top:12px;">
          ${['845265', '887060', '1'].map((n) => `<button type="button" class="chip" data-example="${n}">${n}</button>`).join('')}
        </div>
      </div>`;
    container.querySelectorAll('[data-example]').forEach((b) => b.addEventListener('click', () => App.open(b.dataset.example)));
  };

  /* ── Keşfet ── */
  const explore = { sort: 'recent', decision: '' };

  function chipRow(options, current, attr) {
    return options.map(([value, label]) =>
      `<button type="button" class="chip${current === value ? ' active' : ''}" data-${attr}="${esc(value)}" aria-pressed="${current === value}">${esc(label)}</button>`
    ).join('');
  }

  function distributionHtml(dist) {
    const max = Math.max(1, ...dist);
    const cols = dist.map((n) => `<div class="col"><span>${n || ''}</span><i style="height:${Math.round((n / max) * 80)}px" aria-hidden="true"></i></div>`).join('');
    const axis = dist.map((_, i) => `<span>${i * 10}</span>`).join('');
    return `<div class="panel" style="margin-bottom:16px;">
      <div class="panel-title">Güven Skoru Dağılımı</div>
      <div class="dist" role="img" aria-label="Analiz edilen agentların güven skoru dağılımı">${cols}</div>
      <div class="dist-axis">${axis}</div>
    </div>`;
  }

  App.loadExplore = async function () {
    const filters = $('exploreFilters');
    const content = $('exploreContent');
    filters.innerHTML =
      chipRow([['recent', 'Son analizler'], ['trust', 'En güvenilir'], ['risk', 'En riskli']], explore.sort, 'sort') +
      '<span class="sep" aria-hidden="true"></span>' +
      chipRow([['', 'Tüm kararlar'], ['TRUST', 'TRUST'], ['REVIEW', 'REVIEW'], ['HIGH_RISK', 'HIGH_RISK']], explore.decision, 'decision');
    filters.querySelectorAll('[data-sort]').forEach((b) => b.addEventListener('click', () => { explore.sort = b.dataset.sort; App.loadExplore(); }));
    filters.querySelectorAll('[data-decision]').forEach((b) => b.addEventListener('click', () => { explore.decision = b.dataset.decision; App.loadExplore(); }));

    content.innerHTML = '<div class="empty-state"><div class="empty-icon">—</div>Yükleniyor...</div>';
    try {
      const qs = new URLSearchParams({ sort: explore.sort, limit: '100' });
      if (explore.decision) qs.set('decision', explore.decision);
      const res = await App.nativeFetch('/api/leaderboard?' + qs, { cache: 'no-store' });
      if (!res.ok) throw new Error('bad');
      const data = await res.json();
      const agents = data.agents || [];
      if (!agents.length) {
        content.innerHTML = '<div class="empty-state"><div class="empty-icon">—</div>Bu filtreyle eşleşen agent yok. Analiz sayfasından bir agent kontrol et.</div>';
        return;
      }
      const rows = agents.map((a) => `<tr class="explore-row" tabindex="0" data-id="${esc(a.agent_id)}" aria-label="Agent ${esc(a.agent_id)} raporunu aç">
        <td class="agent-id-cell">#${esc(a.agent_id)}</td>
        <td>${decisionPill(a.decision)}</td>
        <td style="font-variant-numeric:tabular-nums;">${esc(a.trust_score)}/100</td>
        <td style="font-variant-numeric:tabular-nums;">${esc(a.risk_score)}/100</td>
        <td>${esc(confLabel(a.confidence))} (${esc(a.confidence)})</td>
        <td style="font-variant-numeric:tabular-nums;">${esc(a.negatives)}</td>
        <td class="mono">${esc(shortAddr(a.owner))}</td>
        <td>${esc(new Date(a.analyzed_at).toLocaleDateString('tr-TR'))}</td>
      </tr>`).join('');
      content.innerHTML = `${distributionHtml(data.distribution || new Array(10).fill(0))}
        <div style="overflow-x:auto;"><table class="history-table">
          <thead><tr><th>Agent</th><th>Karar</th><th>Trust</th><th>Risk</th><th>Güven düzeyi</th><th>Olumsuz</th><th>Sahip</th><th>Tarih</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
        <div class="hint">${esc(data.scope || '')}. Liste, kayıt defterindeki tüm agentları değil, bu servisle kontrol edilenleri gösterir.</div>`;
      content.querySelectorAll('.explore-row').forEach((tr) => {
        tr.addEventListener('click', () => App.open(tr.dataset.id));
        tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); App.open(tr.dataset.id); } });
      });
    } catch {
      content.innerHTML = '<div class="error-card"><div class="error-title">Liste yüklenemedi</div></div>';
    }
  };

  /* ── Örnek çipleri ve başlangıç ── */
  document.querySelectorAll('[data-example]').forEach((b) => b.addEventListener('click', () => App.open(b.dataset.example)));
  App.init();
})();
