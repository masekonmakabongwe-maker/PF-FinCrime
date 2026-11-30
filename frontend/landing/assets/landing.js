/* PF FinCrime landing: knowledge-graph hero, configuration explorer, nav theme. */
(function () {
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;


  /* ---------- knowledge graph ---------- */
  var svg = document.getElementById('kgSvg');
  if (svg) {
    var NS = 'http://www.w3.org/2000/svg';
    var LOOP = 40; /* seconds of case time per loop */
    var SPEED = 2.2; /* case-seconds per real second */
    var W = 600, H = 440, cx = 300, cy = 215;
    /* nodes: id, label, sub, angle(deg), radius, t (appear time), kind, tag */
    var N = [
      { id: 'core', l: 'Case', s: '', x: cx, y: cy, t: 0, kind: 'core' },
      { id: 'cust', l: 'Customer', s: 'reported', a: 196, r: 182, t: 1, kind: 'teal' },
      { id: 'card', l: 'Card', s: 'tokenised', a: 152, r: 176, t: 3, kind: '' },
      { id: 'tx1', l: '£1,980', s: 'electronics', a: 116, r: 182, t: 5, kind: 'risk', tag: 'unknown merchant' },
      { id: 'tx2', l: '£2,500', s: 'transfer', a: 76, r: 182, t: 8, kind: 'risk', tag: 'new payee' },
      { id: 'dev', l: 'Device', s: 'new 02:14', a: 40, r: 182, t: 11, kind: 'risk', tag: 'never seen' },
      { id: 'merch', l: 'Merchant', s: 'online', a: 6, r: 182, t: 14, kind: '' },
      { id: 'payee', l: 'Payee', s: 'other bank', a: 330, r: 182, t: 17, kind: 'risk', tag: 'mule pattern' },
      { id: 'sanc', l: 'Watchlists', s: 'clear', a: 292, r: 182, t: 20, kind: 'teal' },
      { id: 'hist', l: 'History', s: '18 months', a: 254, r: 182, t: 23, kind: 'teal' },
      { id: 'rules', l: 'Rules', s: 'UK · PSR', a: 222, r: 150, t: 26, kind: 'teal' },
      { id: 'rec', l: 'Recommend', s: 'refund', a: 348, r: 96, t: 31, kind: 'teal', tag: 'fraud, not scam' },
      { id: 'human', l: 'Handler', s: 'confirms', a: 150, r: 96, t: 36, kind: 'risk', tag: 'human', human: true }
    ];
    var E = [
      ['core','cust',1],['cust','card',3],['card','tx1',5],['card','tx2',8],['tx1','dev',11],['tx2','dev',11.5],['tx1','merch',14],['tx2','payee',17],
      ['payee','sanc',20],['core','sanc',20.5],['cust','hist',23],['core','rules',26],['core','rec',31],['dev','rec',31.5],['payee','rec',32],['rec','human',36],['core','human',36.5]
    ];
    var RAD = { core: 32, node: 26 };
    N.forEach(function (n) { if (n.a !== undefined) { var rad = n.a * Math.PI / 180; n.x = cx + Math.cos(rad) * n.r; n.y = cy - Math.sin(rad) * n.r; } n.rr = n.kind === 'core' ? RAD.core : RAD.node; });
    var byId = {}; N.forEach(function (n) { byId[n.id] = n; });
    var gE = document.getElementById('kgEdges'), gN = document.getElementById('kgNodes');
    function el(t, a) { var e = document.createElementNS(NS, t); for (var k in a) e.setAttribute(k, a[k]); return e; }

    var edges = E.map(function (e) {
      var a = byId[e[0]], b = byId[e[1]];
      var dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy), ux = dx / L, uy = dy / L;
      var x1 = a.x + ux * (a.rr + 3), y1 = a.y + uy * (a.rr + 3), x2 = b.x - ux * (b.rr + 3), y2 = b.y - uy * (b.rr + 3);
      var len = Math.hypot(x2 - x1, y2 - y1);
      var p = el('path', { d: 'M' + x1 + ' ' + y1 + ' L' + x2 + ' ' + y2, 'class': 'edge' + ((a.kind === 'risk' || b.kind === 'risk') && b.id !== 'human' ? ' risk' : '') });
      p.style.strokeDasharray = len; p.style.strokeDashoffset = len;
      gE.appendChild(p);
      var dot = el('circle', { 'class': 'pulse' }); gE.appendChild(dot);
      return { a: a, b: b, t: e[2], p: p, len: len, dot: dot, off: Math.random(), x1: x1, y1: y1, x2: x2, y2: y2 };
    });
    var nodes = N.map(function (n) {
      var g = el('g', { 'class': 'node ' + (n.kind === 'core' ? 'core' : n.kind), transform: 'translate(' + n.x + ' ' + n.y + ')' });
      var r = n.rr;
      g.appendChild(el('circle', { 'class': 'glow', r: r + 4 }));
      if (n.kind === 'core') {
        var ring = el('circle', { 'class': 'ring', r: r + 7 }); var C = 2 * Math.PI * (r + 7); ring.style.strokeDasharray = C; ring.style.strokeDashoffset = C; g.appendChild(ring); n.ring = ring; n.C = C;
      }
      g.appendChild(el('circle', { 'class': 'c', r: r }));
      var t1 = el('text', { y: n.s ? -2 : 4 }); t1.textContent = n.l; g.appendChild(t1);
      if (n.s) { var t2 = el('text', { 'class': 'sub', y: 10 }); t2.textContent = n.s; g.appendChild(t2); }
      if (n.tag) {
        var label = n.human ? 'human decision' : n.tag;
        var tw = label.length * 5.4 + 14;
        /* place the tag on the outward side of the node, away from the centre */
        var ox = n.x - cx, oy = n.y - cy, oL = Math.hypot(ox, oy) || 1, ux = ox / oL, uy = oy / oL;
        var tx0 = ux * (r + 16 + (Math.abs(ux) * tw / 2)), ty0 = uy * (r + 16);
        if (n.id === 'rec') { tx0 = 0; ty0 = r + 18; }
        if (n.id === 'human') { tx0 = 0; ty0 = r + 18; }
        var box = el('rect', { 'class': 'tagbox' + (n.human ? ' human' : (n.kind === 'risk' ? ' risk' : '')), x: tx0 - tw / 2, y: ty0 - 8, width: tw, height: 16, rx: 8 });
        var tx = el('text', { 'class': 'tag' + (n.human ? ' human' : ''), x: tx0, y: ty0 + 3.5 }); tx.textContent = label;
        g.appendChild(box); g.appendChild(tx); n.tagEls = [box, tx];
      }
      gN.appendChild(g); n.g = g; return n;
    });

    var fill = document.getElementById('kgFill'), head = document.getElementById('kgHead'), bar = document.getElementById('kgBar'), clock = document.getElementById('kgClock');
    [[5, 'txn'], [11, 'device'], [17, 'payee'], [31, 'recommend'], [36, 'confirm', true]].forEach(function (k) {
      var t = document.createElement('div'); t.className = 'tick' + (k[2] ? ' h' : ''); t.style.left = (k[0] / LOOP * 100) + '%'; t.setAttribute('data-l', k[1]); bar.appendChild(t);
    });
    function fmt(t) { var s = Math.floor(t); return 'T+00:' + (s < 10 ? '0' : '') + s; }
    var start = performance.now();
    function frame(now) {
      var fz = /kg=([0-9.]+)/.exec(location.hash); var t = fz ? Math.min(LOOP, +fz[1]) : (reduce ? LOOP : ((now - start) / 1000 * SPEED) % LOOP);
      nodes.forEach(function (n) {
        var k = Math.min(1, Math.max(0, (t - n.t) / 0.8));
        var s = n.kind === 'core' ? 1 : 0.4 + 0.6 * k;
        n.g.style.opacity = n.kind === 'core' ? 1 : k;
        n.g.style.transform = 'translate(' + n.x + 'px,' + n.y + 'px) scale(' + s + ')';
        var glow = n.g.querySelector('.glow');
        var age = t - n.t;
        if (age > 0 && age < 1.4) { glow.style.opacity = 1 - age / 1.4; glow.setAttribute('r', n.rr + 4 + age * 14); } else { glow.style.opacity = 0; }
        if (n.tagEls) { n.tagEls.forEach(function (e) { e.style.opacity = t > n.t + 0.8 ? 1 : 0; }); }
        if (n.ring) { var p = Math.min(1, t / 36); n.ring.style.strokeDashoffset = n.C * (1 - p); }
      });
      edges.forEach(function (e) {
        var k = Math.min(1, Math.max(0, (t - e.t) / 0.9));
        e.p.style.strokeDashoffset = e.len * (1 - k);
        e.p.classList.toggle('hot', t > e.t + 0.9 && t < e.t + 3);
        if (k >= 1 && !reduce) {
          var u = ((now / 1000) * 0.5 + e.off) % 1;
          e.dot.setAttribute('cx', e.x1 + (e.x2 - e.x1) * u); e.dot.setAttribute('cy', e.y1 + (e.y2 - e.y1) * u); e.dot.style.opacity = 0.9;
        } else { e.dot.style.opacity = 0; }
      });
      var pct = t / LOOP * 100; fill.style.width = pct + '%'; head.style.left = pct + '%'; clock.textContent = fmt(t);
      if (!reduce) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  /* business impact: run the time-saved animation when visible */
  var pfi = document.querySelector('.pfi');
  if (pfi) {
    if (!('IntersectionObserver' in window)) { pfi.classList.add('is-in'); }
    else { var pio = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { pfi.classList.add('is-in'); pio.disconnect(); } }); }, { threshold: 0.35 }); pio.observe(pfi); }
  }
})();

/* FAQ: one question open at a time; on desktop the answer shows in the right panel */
(function () {
  var items = document.querySelectorAll('.faq-item');
  if (!items.length) return;
  var mobile = window.matchMedia('(max-width: 860px)');
  items.forEach(function (it) {
    it.querySelector('.faq-q').addEventListener('click', function () {
      var was = it.classList.contains('is-active');
      items.forEach(function (o) { o.classList.remove('is-active'); o.querySelector('.faq-q').setAttribute('aria-expanded', 'false'); });
      if (!was || !mobile.matches) { it.classList.add('is-active'); it.querySelector('.faq-q').setAttribute('aria-expanded', 'true'); }
    });
  });
})();
