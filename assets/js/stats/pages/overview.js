/* Stats overview (/stats/): headline tiles that switch one big history chart, a spotlight
 * card, the server pulse (clock / week heatmap) and a milestones / firsts feed.
 *
 * Requests: first paint is /meta + /totals for the selected tile. After that, in parallel:
 * the other three /totals, /keys (drops headline keys the scope doesn't have), /spotlight,
 * /activity and /milestones. /firsts loads only when its tab is opened. Responses are kept
 * per parameter set, so a tile click or switching back to a scope never asks again.
 * Every API string goes through S.fmt.esc (or textContent) before it reaches the DOM.
 * Page-only classes (stats.css): st-ov st-ov-chart st-pulse st-pulse-head st-pulse-text
 * st-dim st-one st-feed-head st-feed-ico.
 */
(function () {
  const S = window.S, F = S.fmt, esc = F.esc;
  const $ = id => document.getElementById(id);
  const PALETTE = ['var(--teal)', 'var(--cmp)', '#8fa3c9', '#c98fa8'];
  const DAY = 86400;
  // Custom stats in feed sentences: what follows the number ("passed 500 h played").
  const FEED_THING = { play_time: 'played', walk_one_cm: 'walked', mob_kills: 'mobs killed', deaths: 'deaths' };

  const el = {
    controls: $('ov-controls'), app: $('ov-app'), tiles: $('ov-tiles'), chart: $('ov-chart'), note: $('ov-note'),
    spot: $('ov-spot'), pulse: $('ov-pulse'), pulseMode: $('ov-pulse-mode'), pulseBody: $('ov-pulse-body'),
    tabs: $('ov-tabs'), feed: $('ov-feed'), top: $('ov-top'), rank: $('ov-rank'),
  };

  let meta = null, st = null, info = null, gen = 0, chart = null, tabs = null;
  let tab = 'milestones', pulseMode = 'clock', pulseData = null;
  let shown = F.HEADLINES.slice();   // headline rows present in the scope
  const tileData = new Map();         // itemId -> /totals response for the current load
  const get = S.memo();               // one request per parameter set; failures are retried

  // custom stats and the entity categories (killed, killed_by) have no item art
  const hasIcon = cat => !['custom', 'killed', 'killed_by'].includes(F.itemId(cat));
  const idOf = h => F.itemId(h[1]);
  const selected = () => shown.find(h => idOf(h) === st.stat) || shown[0];
  const bots = () => (info && st && info.hasBots && st.bots ? 'true' : null);
  const serverLabel = k => { const s = (meta.servers || []).find(x => x.key === k); return s ? s.label : String(k).toUpperCase(); };
  const partLabel = k => (k === 'all' ? 'All' : serverLabel(k));
  const scopeServers = () => info.servers || (meta.servers || []).map(s => s.key);
  const isDelta = () => S.kit.ranged(st);
  const playerHref = uuid => S.kit.playerHref(st, uuid);

  function partColor(part) {
    const all = S.scopeInfo(meta, 'all').parts;
    let i = all.indexOf(part);
    const groups = meta.scope_groups;
    if (i < 0 && groups) {
      const g = Object.keys(groups).find(n => groups[n].includes(part));
      if (g) i = all.indexOf(g);
    }
    return PALETTE[i] || PALETTE[0];
  }

  function totals(h) {
    return get('totals', Object.assign({
      kind: 'stat', category: h[0], key: h[1], scopes: info.parts.join(','), include_bots: bots(),
    }, S.rangeParams(st)));
  }

  // ---- tiles
  function parts(res) {
    const series = (res && res.series) || {};
    return info.parts.map(p => {
      const pts = (series[p] || []).filter(x => x && isFinite(x[0]) && isFinite(x[1])).sort((a, b) => a[0] - b[0]);
      const last = pts.length ? pts[pts.length - 1][1] : 0;
      // gain over the window: last minus the value at the line's own start (untrimmed, so a
      // stat that starts at 0 inside the range reports its full gain; no point yet means 0)
      const from = S.kit.lineStart(res, p);
      const atFrom = from == null ? null : S.cm.valueAt(pts, from);
      return { part: p, last, gain: Math.max(0, last - (atFrom == null ? 0 : atFrom)) };
    });
  }

  function valueHtml(h, raw) {
    const d = F.display(h[0], h[1], raw);
    const i = d.text.lastIndexOf(' ');
    const num = i > 0 ? d.text.slice(0, i) : d.text, unit = i > 0 ? d.text.slice(i + 1) : '';
    return '<span title="' + esc(d.exact) + '">' + esc(num) + '</span>' + (unit ? '<small>' + esc(unit) + '</small>' : '');
  }

  function tileInner(h) {
    const label = '<div class="st-lab">' + esc(h[2]) + '</div>';
    const res = tileData.get(idOf(h));
    if (res === undefined) return label + '<div class="st-v">–</div><div class="st-rk">&nbsp;</div>';
    if (res === null) return label + '<div class="st-v">–</div><div class="st-rk">Couldn\'t load</div>';
    const ps = parts(res), total = ps.reduce((a, p) => a + p.last, 0);
    let out = label + '<div class="st-v">' + valueHtml(h, total) + '</div>';
    const split = ps.length > 1;
    if (split) {
      out += '<div class="st-split" aria-hidden="true">' + ps.map(p =>
        '<i style="width:' + (total > 0 ? (p.last / total * 100).toFixed(2) : 0) + '%;background:' + partColor(p.part) + '"></i>').join('') + '</div>' +
        '<div class="st-legend">' + ps.map(p => '<span>' + esc(partLabel(p.part)) + ' ' + esc(F.display(h[0], h[1], p.last).text) + '</span>').join('') + '</div>';
    }
    if (isDelta()) {
      const gain = ps.reduce((a, p) => a + p.gain, 0);
      out += '<div class="st-rk"><b>' + esc(F.signed(h[0], h[1], gain).text) + '</b> ' + esc(S.kit.gainSince(res, info.parts, st)) + '</div>';
    } else if (!split) {
      out += '<div class="st-rk">All time</div>';
    }
    return out;
  }

  function paintTiles() {
    const cur = selected();
    el.tiles.innerHTML = shown.map(h => {
      const on = cur && idOf(h) === idOf(cur);
      return '<button type="button" class="st-tile' + (on ? ' on' : '') + '" data-id="' + esc(idOf(h)) +
        '" aria-pressed="' + (on ? 'true' : 'false') + '" aria-controls="ov-chart">' + tileInner(h) + '</button>';
    }).join('');
  }

  function paintTile(h) {
    const b = el.tiles.querySelector('[data-id="' + idOf(h) + '"]');
    if (b) b.innerHTML = tileInner(h);
  }

  // ---- chart
  const liveAt = () => S.liveAt(meta, st.scope);

  function paintNote(res) {
    if (!res) { el.note.innerHTML = ''; return; }
    const keys = info.parts.map(p => '<span class="st-k" style="background:' + partColor(p) + '"></span>' + esc(partLabel(p))).join(' &nbsp; ');
    const bits = chart && chart.valueCard ? [] : [keys];
    const since = S.kit.sinceText(meta, st, res, scopeServers(), 'always');
    if (since) bits.push(esc(S.kit.cap(since)));
    el.note.innerHTML = bits.join(' &nbsp;·&nbsp; ') + S.kit.liveNote(liveAt(), res);
  }

  function chartOpts(h, res) {
    const series = info.parts.map(p => ({
      id: p, label: partLabel(p), color: partColor(p), points: ((res && res.series) || {})[p] || [],
    }));
    return {
      series, from: res.effective_from, to: res.to, liveAt: liveAt(), height: 300,
      zero: !isDelta(), axis: S.kit.axis(h[0], h[1]),
      format: v => (v === 0 ? '0' : F.display(h[0], h[1], v).text),
      emptyText: 'No ' + h[2].toLowerCase() + ' recorded in this range yet.',
    };
  }

  function showChart(h, res) {
    const o = chartOpts(h, res);
    if (chart) chart.update(o); else { el.chart.innerHTML = ''; chart = S.chart(el.chart, o); }
    paintNote(res);
  }

  function chartMessage(html) {
    if (chart) { chart.destroy(); chart = null; }
    el.chart.innerHTML = html;
    paintNote(null);
  }

  // `pending` is tile `forH`'s /totals promise when the caller already holds it; if the
  // selection has moved on by then, the result (or failure) is dropped.
  async function drawSelected(my, pending, forH) {
    const h = forH || selected();
    if (forH && selected() !== forH) return;
    if (!h) {
      const off = S.kit.untracked(meta, st.scope, 'stat');
      chartMessage('<div class="st-chart"><div class="st-empty">' + esc(off || 'None of the headline stats are tracked on this scope yet.') + '</div></div>');
      return;
    }
    try {
      const res = await (pending || totals(h));
      if (my !== gen || selected() !== h) return;
      showChart(h, res);
    } catch (err) {
      if (my !== gen || selected() !== h) return;
      chartMessage('<div class="st-chart"></div>');
      S.ui.error(el.chart.firstChild, err);
    }
  }

  function selectTile(id) {
    if (id === st.stat) return;
    st.stat = id;
    S.state.write(st);
    el.tiles.querySelectorAll('.st-tile').forEach(b => {
      const on = b.dataset.id === id;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    drawSelected(gen);
  }

  // ---- spotlight
  function seenList() {
    try {
      const v = JSON.parse(sessionStorage.getItem('stats.seen') || '[]');
      return Array.isArray(v) ? v.filter(x => typeof x === 'string').slice(-10) : [];
    } catch (e) { return []; }
  }
  function pushSeen(ck) {
    const list = seenList().filter(x => x !== ck);
    list.push(ck);
    try { sessionStorage.setItem('stats.seen', JSON.stringify(list.slice(-10))); } catch (e) { /* private mode */ }
  }

  function spotDetail(sp) {
    const d = sp.detail || {}, v = n => F.display(sp.category, sp.key, n).text;
    if (sp.trigger === 'outlier' && d.median != null) return 'median ' + v(d.median) + (d.holders ? ' across ' + F.compact(d.holders) + ' players' : '');
    if (sp.trigger === 'mover' && d.delta != null) return F.signed(sp.category, sp.key, d.delta).text + ' this week';
    return '';
  }

  function setSpotVisible(on) {
    el.spot.hidden = !on;
    el.spot.parentNode.classList.toggle('st-one', !on);
  }

  function spotLoading() {
    setSpotVisible(true);
    el.spot.innerHTML = '<div><span class="st-lab">Spotlight</span></div><div class="st-empty">Loading…</div>';
  }

  // `another`: the reader asked for a different fact, so a null answer keeps the current one.
  async function loadSpot(my, another) {
    const btn = el.spot.querySelector('.st-again');
    if (btn) btn.disabled = true;
    const keep = () => { if (btn) btn.disabled = false; };
    let sp;
    try {
      sp = await S.api('spotlight', { scope: st.scope, seen: seenList().join(',') });
    } catch (err) {
      if (my !== gen) return;
      setSpotVisible(true);
      el.spot.innerHTML = '<div><span class="st-lab">Spotlight</span><div class="st-spot-err"></div></div>' +
        '<div class="st-who"><button type="button" class="st-again">Try again</button></div>';
      S.ui.error(el.spot.querySelector('.st-spot-err'), err);
      return;
    }
    if (my !== gen) return;
    const name = sp && sp.trigger ? F.playerName(sp) : null;
    const text = name != null ? F.spotlight(Object.assign({}, sp, { name }), serverLabel(sp.server_key)) : '';
    if (!text) {
      if (another) { keep(); return; }
      setSpotVisible(false); el.spot.innerHTML = ''; return;
    }
    if (sp.category && sp.key) pushSeen(sp.category + '|' + sp.key);
    const detail = spotDetail(sp);
    setSpotVisible(true);
    el.spot.innerHTML =
      '<div><span class="st-lab">Spotlight</span><p>' + text + '</p></div>' +
      '<div class="st-who">' + S.ui.headHtml(sp.uuid, 32) +
      '<span class="st-who-t"><a href="' + esc(playerHref(sp.uuid)) + '">' + esc(name) + '</a>' +
      '<span>' + (sp.value != null ? esc(F.display(sp.category, sp.key, sp.value).text) + ' on ' : 'on ') + esc(serverLabel(sp.server_key)) +
      (detail ? ' · ' + esc(detail) : '') + '</span></span>' +
      (hasIcon(sp.category) ? S.ui.iconHtml(F.itemId(sp.key), 28) : '') +
      '<button type="button" class="st-again">Another</button></div>';
    S.ui.hydrate(el.spot);
  }

  // ---- pulse
  function activityRange() {
    const presets = (meta.settings && meta.settings.range_presets) || {};
    let best = null;
    Object.keys(presets).forEach(k => { if (presets[k] >= 30 * DAY && (!best || presets[k] > presets[best])) best = k; });
    return best || 'all';
  }

  function pulseText() {
    const d = pulseData;
    const tail = 'After a week this shows when Chronos is busiest in your timezone.';
    if (!d.buckets.length) {
      return '<div class="st-empty"><b>The pulse is still filling in</b>No activity has been recorded here yet. ' + tail + '</div>';
    }
    if (!d.bin.filled) {
      const first = Math.min.apply(null, d.buckets.map(b => b[0]));
      return '<div class="st-empty"><b>The pulse is still filling in</b>Activity has been recorded since ' + esc(F.date(first)) + '. ' + tail + '</div>';
    }
    const pad = n => String(n).padStart(2, '0'), avg = v => String(Math.round(v * 10) / 10);
    const ppl = v => avg(v) + (avg(v) === '1' ? ' player' : ' players');
    if (pulseMode === 'clock') {
      let bi = 0;
      d.bin.hours.forEach((v, i) => { if (v > d.bin.hours[bi]) bi = i; });
      return '<div class="st-empty"><b>Busiest around ' + pad(bi) + ':00 your time</b>' + ppl(d.bin.hours[bi]) +
        ' online on average then, from ' + d.bin.days + ' days of activity.</div>';
    }
    const DAYS = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];
    let bd = 0, bh = 0;
    d.bin.grid.forEach((row, i) => row.forEach((v, j) => { if (v > d.bin.grid[bd][bh]) { bd = i; bh = j; } }));
    return '<div class="st-empty"><b>Busiest on ' + DAYS[bd] + ' around ' + pad(bh) + ':00</b>' + ppl(d.bin.grid[bd][bh]) +
      ' online on average then, in your local time.</div>';
  }

  function paintPulse() {
    if (!pulseData) return;
    const dim = !pulseData.bin.filled;
    if (pulseMode === 'clock') {
      el.pulseBody.className = 'st-clockpanel';
      el.pulseBody.innerHTML = '<div class="st-pulse-viz' + (dim ? ' st-dim' : '') + '"></div><div class="st-pulse-text">' + pulseText() + '</div>';
      S.viz.clock(el.pulseBody.firstChild, pulseData.bin.hours, { now: new Date() });
    } else {
      el.pulseBody.className = 'st-pulse-week';
      el.pulseBody.innerHTML = '<div class="st-heat' + (dim ? ' st-dim' : '') + '"><div></div></div><div class="st-pulse-text">' + pulseText() + '</div>';
      S.viz.heatmap(el.pulseBody.firstChild.firstChild, pulseData.bin.grid);
    }
  }

  async function loadPulse(my) {
    try {
      const res = await get('activity', { scope: st.scope, range: activityRange(), include_bots: bots() });
      if (my !== gen) return;
      const bs = res.bucket_seconds || (meta.settings && meta.settings.activity_bucket_s) || 900;
      const buckets = Array.isArray(res.buckets) ? res.buckets : [];
      const now = meta.last_run_at || Math.floor(Date.now() / 1000);
      const to = Math.floor(now / bs) * bs + bs;
      pulseData = { buckets, bin: S.act.bin(buckets, bs, to) };
      paintPulse();
    } catch (err) {
      if (my !== gen) return;
      pulseData = null;
      el.pulseBody.className = '';
      S.ui.error(el.pulseBody, err);
    }
  }

  // ---- milestones / firsts feed
  function thing(category, key) {
    const k = F.itemId(key);
    if (F.itemId(category) === 'custom') {
      return FEED_THING[k] || F.statLabel(category, key).name.toLowerCase().replace(/ one cm$/, ' distance');
    }
    const vb = F.VERB[F.itemId(category)];
    return F.statLabel(category, key).name.toLowerCase() + (vb ? ' ' + vb : '');
  }

  function whenHtml(r) {
    const w = F.when(r);
    if (w.kind === 'earliest') return '<div class="st-feed-d">before tracking</div>';
    return '<div class="st-feed-d' + (w.kind === 'by' ? ' by' : '') + '">' + esc(w.text) + '</div>';
  }

  function rowIcon(r) {
    return hasIcon(r.category) ? S.ui.iconHtml(F.itemId(r.key), 20) + ' ' : '';
  }

  function milestoneRow(r) {
    const name = '<b>' + esc(F.playerName(r)) + '</b>';
    const text = r.earliest_known
      ? name + ' already had ' + rowIcon(r) + esc(F.display(r.category, r.key, r.threshold).text) + ' ' + esc(thing(r.category, r.key))
      : name + ' passed ' + rowIcon(r) + esc(F.display(r.category, r.key, r.threshold).text) + ' ' + esc(thing(r.category, r.key));
    return '<a class="st-feed-row" href="' + esc(playerHref(r.uuid)) + '">' + S.ui.headHtml(r.uuid, 28) +
      '<div class="st-feed-t">' + text + ' <span>on ' + esc(serverLabel(r.server_key)) + '</span></div>' + whenHtml(r) + '</a>';
  }

  function firstRow(r) {
    const name = '<b>' + esc(F.playerName(r)) + '</b>';
    const label = esc(F.statLabel(r.category, r.key).full);
    const text = r.earliest_known
      ? name + ' is the earliest known holder of ' + rowIcon(r) + label
      : name + ' was the first with ' + rowIcon(r) + label;
    return '<a class="st-feed-row" href="' + esc(playerHref(r.uuid)) + '">' + S.ui.headHtml(r.uuid, 28) +
      '<div class="st-feed-t">' + text + ' <span>on ' + esc(serverLabel(r.server_key)) + '</span></div>' + whenHtml(r) + '</a>';
  }

  // /firsts may ignore limit/order and send every row: keep the newest 8 here. Observed
  // firsts come before "earliest known holder" rows, whose `at` is only the tracking start.
  function newestFirsts(rows) {
    if (rows.length <= 8) return rows;
    return rows.map((r, i) => [r, i])
      .sort((a, b) => ((a[0].earliest_known ? 1 : 0) - (b[0].earliest_known ? 1 : 0)) || (b[0].at - a[0].at) || (a[1] - b[1]))
      .slice(0, 8).map(x => x[0]);
  }

  async function paintFeed(my) {
    const which = tab;
    el.feed.innerHTML = '<div class="st-empty">Loading…</div>';
    try {
      let rows;
      if (which === 'milestones') {
        rows = ((await get('milestones', { scope: st.scope, limit: 8 })).rows || []);
      } else {
        rows = newestFirsts(((await get('firsts', { scope: st.scope, limit: 8, order: 'newest' })).rows || []));
      }
      if (my !== gen || which !== tab) return;
      if (!rows.length) {
        S.ui.empty(el.feed, which === 'milestones'
          ? 'No milestones on this scope yet. They appear when someone passes a round number in a stat.'
          : 'No firsts on this scope yet.');
        return;
      }
      el.feed.innerHTML = rows.map(which === 'milestones' ? milestoneRow : firstRow).join('');
      S.ui.hydrate(el.feed);
    } catch (err) {
      if (my !== gen || which !== tab) return;
      S.ui.error(el.feed, err);
    }
  }

  // ---- keys present in the scope
  async function filterTiles(my) {
    let keys;
    try { keys = await get('keys', { scope: st.scope, kind: 'stat' }); } catch (e) { return; }
    if (my !== gen) return;
    const stats = (keys && keys.stats) || {};
    const next = F.HEADLINES.filter(h => (stats[h[0]] || []).includes(h[1]));
    if (next.length === shown.length) return;
    const before = selected();
    shown = next;
    paintTiles();
    if (selected() !== before) {
      if (selected()) { st.stat = idOf(selected()); S.state.write(st); }
      drawSelected(my);
    }
  }

  // ---- top players: short all-time lists. Hours played comes from /leaderboard and links to
  // the explorer; #1 spots, firsts and badges come from /rankings and open a paged ranking
  // below the cards.
  const TOP_N = 5, RANK_PAGE = 50;
  const TOP_LISTS = [
    { title: 'Most hours played', cat: 'minecraft:custom', key: 'minecraft:play_time', needs: ['stat'] },
    { title: 'Most #1 spots', by: 'top1', what: 'Stats and scoreboards held at #1', needs: ['stat', 'scoreboard'] },
    { title: 'Most firsts', by: 'firsts', what: 'Firsts on record (not counting players who had it before tracking)', needs: ['stat', 'scoreboard'] },
    { title: 'Most badges', by: 'badges', what: 'Different badges earned', needs: [] },
  ];
  // why a list can't fill on this scope: every kind of data it counts is switched off there
  // (#1 spots and firsts count stats or scoreboards; badges include ones that belong to no server)
  function topOff(t) {
    if (!t.needs.length || t.needs.some(k => S.tracked(meta, st.scope, k))) return '';
    const msg = S.kit.untracked(meta, st.scope, t.needs[0]);
    return t.needs.length > 1 ? msg.replace(/^Stats /, 'Stats and scoreboards ') : msg;
  }
  const valueText = (t, v) => (t.by ? { text: F.compact(v), exact: Number(v).toLocaleString('en-GB') } : F.display(t.cat, t.key, v));
  const fetchRaw = (t, limit, offset) => (t.by
    ? get('rankings', { by: t.by, scope: st.scope, include_bots: bots(), limit, offset: offset || null })
    : get('leaderboard', { kind: 'stat', category: t.cat, key: t.key, scope: st.scope, include_bots: bots(), limit, offset: offset || null }));
  // F.TOP_HIDDEN players are left out here unless bots are included. Their ranks shift
  // everyone below them, so read from the top (200 rows a request, the API's cap) down to
  // the wanted rows, then renumber and cut out the page.
  const CHUNK = 200;
  async function fetchTop(t, limit, offset) {
    offset = offset || 0;
    if (bots() || !F.TOP_HIDDEN.size) return fetchRaw(t, limit, offset);
    const need = offset + limit + F.TOP_HIDDEN.size;
    let rows = [], total = 0, res;
    do {
      res = await fetchRaw(t, Math.min(CHUNK, need - rows.length), rows.length);
      total = (res && res.total_count) || 0;
      const got = (res && res.rows) || [];
      rows = rows.concat(got);
      if (!got.length) break;
    } while (rows.length < need && rows.length < total);
    const kept = S.kit.hideRows(rows, F.TOP_HIDDEN);
    return Object.assign({}, res, { rows: kept.slice(offset, offset + limit), total_count: Math.max(0, total - (rows.length - kept.length)) });
  }

  function topCard(t, body, foot) {
    return '<div class="panel st-top-card"><span class="st-lab">' + esc(t.title) + '</span>' + body + (foot || '') + '</div>';
  }
  function topRow(t, r) {
    const d = valueText(t, r.value);
    return '<span class="st-top-rk">' + esc(r.rank) + '</span>' +
      '<a class="st-top-pl" href="' + esc(S.kit.playerHref(st, r.name, r.uuid)) + '">' + S.ui.headHtml(r.uuid, 22) + '<span>' + esc(F.playerName(r)) + '</span></a>' +
      '<span class="st-top-v" title="' + esc(d.exact) + '">' + esc(d.text) + '</span>';
  }

  async function loadTop(my) {
    el.top.innerHTML = TOP_LISTS.map(t => topCard(t, '<p class="st-top-empty">' + esc(topOff(t) || 'Loading…') + '</p>')).join('');
    if (rank.t) { if (topOff(rank.t)) closeRank(); else loadRank(rank.t, 1, true); }
    // each card fills in on its own: /rankings?by=badges can take over a second after a snapshot
    const put = (i, html) => {
      if (my !== gen) return;
      const tmp = document.createElement('div');
      tmp.innerHTML = html;
      const card = tmp.firstChild, old = el.top.children[i];
      if (old) old.replaceWith(card); else el.top.appendChild(card);
      S.ui.hydrate(card);
    };
    await Promise.all(TOP_LISTS.map(async (t, i) => put(i, await topHtml(t, i))));
  }

  async function topHtml(t, i) {
    const off = topOff(t);
    if (off) return topCard(t, '<p class="st-top-empty">' + esc(off) + '</p>');
    let res;
    try { res = await fetchTop(t, TOP_N); } catch (err) {
      return topCard(t, '<p class="st-top-empty">' + esc(S.errorText(err)) + '</p>');
    }
    const rows = (res && res.rows) || [];
    if (!rows.length) return topCard(t, '<p class="st-top-empty">Nobody here yet.</p>');
    const list = '<ol class="st-top-list">' + rows.map(r => '<li>' + topRow(t, r) + '</li>').join('') + '</ol>';
    const foot = t.by
      ? '<button type="button" class="st-board-link st-top-more" data-i="' + i + '" aria-controls="ov-rank" aria-expanded="' + (rank.t === t) + '"' +
        ' aria-label="Full ranking: ' + esc(t.title) + '">Full ranking →</button>'
      : '<a class="st-board-link" href="' + esc(S.kit.boardHref('stat', t.cat, t.key, st)) + '">Full ranking →</a>';
    return topCard(t, list, foot);
  }

  // the full ranking for one /rankings list, paged by the API (limit/offset)
  const rank = { t: null, seq: 0, page: 1, shown: 1, total: 0, pager: null, focus: false };
  function closeRank(back) {
    const t = rank.t;
    rank.t = null; rank.seq++; rank.focus = false;
    el.rank.hidden = true; el.rank.innerHTML = '';
    paintExpanded();
    if (back && t) { const b = el.top.querySelector('.st-top-more[data-i="' + TOP_LISTS.indexOf(t) + '"]'); if (b) b.focus(); }
  }
  // `fresh`: the scope or bots changed, so the rows on screen belong to the old view
  async function loadRank(t, pg, fresh) {
    const seq = ++rank.seq, first = rank.t !== t;
    rank.t = t; rank.page = pg;
    el.rank.hidden = false;
    paintExpanded();
    if (first || !el.rank.querySelector('.st-rank-body')) {
      el.rank.innerHTML = '<div class="st-ex-bh"><h3 class="st-h2" id="ov-rank-h" tabindex="-1">' + esc(t.title) + '</h3>' +
        '<span class="st-ex-hint">' + esc(t.what) + '</span>' +
        '<button type="button" class="st-again st-rank-close">Close</button></div><div class="st-rank-body"><div class="st-empty">Loading…</div></div>';
      el.rank.querySelector('.st-rank-close').addEventListener('click', () => closeRank(true));
    } else if (fresh) {
      el.rank.querySelector('.st-rank-body').innerHTML = '<div class="st-empty">Loading…</div>';
      rank.pager = null;
    }
    let res;
    try { res = await fetchTop(t, RANK_PAGE, (pg - 1) * RANK_PAGE); } catch (err) {
      if (seq !== rank.seq) return;
      rank.focus = false;
      const body = el.rank.querySelector('.st-rank-body');
      const list = body.querySelector('.st-rank-list');
      if (!list) { S.ui.error(body, err); return; }
      if (rank.pager) rank.pager.set(rank.total, rank.shown);   // the pager moved on click: back to the rows shown
      // a page change failed: keep the rows and pager on screen (focus stays on the button
      // just pressed) and say so above them
      let line = body.querySelector('.st-ex-moreerr');
      if (!line) { line = document.createElement('p'); line.className = 'st-ex-moreerr'; line.setAttribute('role', 'alert'); body.prepend(line); }
      line.textContent = S.errorText(err) + ' Pick the page again to retry.';
      return;
    }
    if (seq !== rank.seq) return;
    const body = el.rank.querySelector('.st-rank-body');
    const rows = (res && res.rows) || [];
    if (!rows.length) { S.ui.empty(body, 'Nobody here yet.'); return; }
    body.innerHTML = '<ol class="st-top-list st-rank-list">' + rows.map(r => '<li>' + topRow(t, r) + '</li>').join('') + '</ol>';
    S.ui.hydrate(body);
    rank.shown = pg; rank.total = res.total_count || rows.length;
    rank.pager = S.ui.pager(body, { total: rank.total, pageSize: RANK_PAGE, page: pg, focus: rank.focus,
      onPage: n => { rank.focus = true; loadRank(t, n); } });
    rank.focus = false;
    if (first) { el.rank.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); el.rank.querySelector('#ov-rank-h').focus({ preventScroll: true }); }
  }
  function paintExpanded() {
    el.top.querySelectorAll('.st-top-more').forEach(b => b.setAttribute('aria-expanded', String(TOP_LISTS[+b.dataset.i] === rank.t)));
  }
  el.top.addEventListener('click', e => {
    const b = e.target.closest('.st-top-more');
    if (!b) return;
    const t = TOP_LISTS[+b.dataset.i];
    if (rank.t === t) { closeRank(); return; }
    loadRank(t, 1);
  });

  // ---- one pass over the data for the current state
  async function load() {
    const my = ++gen;
    info = S.scopeInfo(meta, st.scope);
    // stats off on every server of the scope: no tiles, the chart says why
    shown = S.tracked(meta, st.scope, 'stat') ? F.HEADLINES.slice() : [];
    tileData.clear();
    paintTiles();
    if (!chart) el.chart.innerHTML = '<div class="st-chart"><div class="st-empty">Loading…</div></div>';
    // the previous scope's spotlight and pulse must not sit under the new controls
    spotLoading();
    pulseData = null;
    el.pulseBody.className = '';
    el.pulseBody.innerHTML = '<div class="st-empty">Loading…</div>';

    if (!shown.length) {
      drawSelected(my);
      loadSpot(my); loadPulse(my); loadTop(my); paintFeed(my);
      return;
    }
    // first paint: the selected tile's totals
    const first = selected();
    const pending = totals(first);
    try { tileData.set(idOf(first), await pending); } catch (e) { tileData.set(idOf(first), null); }
    if (my !== gen) return;
    paintTile(first);
    await drawSelected(my, pending, first);
    if (my !== gen) return;

    // then everything else in parallel
    F.HEADLINES.filter(h => h !== first).forEach(h => {
      totals(h).then(res => { if (my === gen) { tileData.set(idOf(h), res); paintTile(h); } },
        () => { if (my === gen) { tileData.set(idOf(h), null); paintTile(h); } });
    });
    filterTiles(my);
    loadSpot(my);
    loadPulse(my);
    loadTop(my);
    paintFeed(my);
  }

  // ---- wiring
  el.tiles.addEventListener('click', e => {
    const b = e.target.closest('.st-tile');
    if (b) selectTile(b.dataset.id);
  });
  el.spot.addEventListener('click', e => {
    const b = e.target.closest('.st-again');
    // "Another" keeps the current fact on a null answer; "Try again" after an error is a fresh load
    if (b && !b.disabled) loadSpot(gen, !!el.spot.querySelector('.st-who-t'));
  });
  el.pulseMode.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || b.dataset.value === pulseMode) return;
    pulseMode = b.dataset.value;
    el.pulseMode.querySelectorAll('button').forEach(x => {
      const on = x === b;
      x.classList.toggle('on', on);
      x.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    paintPulse();
  });

  async function start() {
    try {
      meta = await S.meta();
    } catch (err) {
      el.app.hidden = true;
      S.ui.error(el.controls, err);
      return;
    }
    st = S.state.read(meta, { stat: idOf(F.HEADLINES[0]) });
    if (!F.HEADLINES.some(h => idOf(h) === st.stat)) st.stat = idOf(F.HEADLINES[0]);
    S.state.write(st);
    S.ui.controls(el.controls, meta, st, () => load(), { range: true });
    tabs = S.ui.tabs(el.tabs, [{ id: 'milestones', label: 'Milestones' }, { id: 'firsts', label: 'Firsts' }], id => {
      tab = id;
      el.feed.setAttribute('aria-labelledby', el.tabs.querySelector('[data-id="' + id + '"]').id);
      paintFeed(gen);
    });
    el.feed.setAttribute('aria-labelledby', el.tabs.querySelector('[role=tab]').id);
    load();
  }

  start();
})();
