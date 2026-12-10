/* PF FinCrime landing site: shared behaviour.
   Every "Sign in" link points at PRODUCT_URL, the live product app's sign-in page.
   When these pages are served by the product app itself (localhost:8000, fincrime-app), the links
   become /login on the same site. Only the standalone marketing site keeps the full URL. */
(function () {
  var PRODUCT_URL = 'https://fincrime-app.vercel.app/login';
  var sameApp = location.protocol !== 'file:' && location.hostname !== 'pf-fincrime.vercel.app';
  document.addEventListener('DOMContentLoaded', function () {
    if (!sameApp) return;
    document.querySelectorAll('a[href="' + PRODUCT_URL + '"]').forEach(function (a) { a.href = '/login'; });
  });
  var KEY = 'pf_demo_user';
  var REGION = 'pf_demo_region';

  var auth = {
    user: function () { try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (e) { return null; } },
    signIn: function (u) { try { sessionStorage.setItem(KEY, JSON.stringify(u)); } catch (e) {} },
    signOut: function () { try { sessionStorage.removeItem(KEY); } catch (e) {} },
    region: function (v) {
      if (v !== undefined) { try { localStorage.setItem(REGION, v); } catch (e) {} return v; }
      try { return localStorage.getItem(REGION) || 'UK'; } catch (e) { return 'UK'; }
    }
  };
  window.pfAuth = auth;

  /* gate(next): go to next if signed in, else to login with ?next= */
  window.pfGo = function (next) {
    if (auth.user()) {
      if (/^https?:/.test(next)) { window.open(next, '_blank', 'noopener'); } else { location.href = next; }
    } else {
      location.href = 'login.html?next=' + encodeURIComponent(next);
    }
    return false;
  };

  document.addEventListener('DOMContentLoaded', function () {
    /* pages that require sign-in */
    if (document.body.hasAttribute('data-protected') && !auth.user()) {
      var here = location.pathname.split('/').pop() || 'home.html';
      location.replace('login.html?next=' + encodeURIComponent(here + location.hash));
      return;
    }

    /* gated links: <a href="x" data-gate> */
    document.querySelectorAll('[data-gate]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        window.pfGo(a.getAttribute('href'));
      });
    });

    /* nav toggle */
    var t = document.querySelector('.nav-toggle');
    if (t) t.addEventListener('click', function () {
      var n = document.getElementById('navlinks');
      var o = n.classList.toggle('open');
      t.setAttribute('aria-expanded', o);
    });

    /* signed-in pill / sign out */
    var u = auth.user();
    document.querySelectorAll('[data-user-name]').forEach(function (el) { el.textContent = u ? u.name : ''; });
    document.querySelectorAll('[data-user-initial]').forEach(function (el) { el.textContent = u ? u.name.charAt(0).toUpperCase() : ''; });
    document.querySelectorAll('[data-signed-in]').forEach(function (el) { el.style.display = u ? '' : 'none'; });
    document.querySelectorAll('[data-signed-out]').forEach(function (el) { el.style.display = u ? 'none' : ''; });
    document.querySelectorAll('[data-signout]').forEach(function (el) {
      el.addEventListener('click', function (e) { e.preventDefault(); auth.signOut(); location.href = 'index.html'; });
    });

    /* reveal on scroll */
    var io = ('IntersectionObserver' in window) ? new IntersectionObserver(function (es) {
      es.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
    }, { threshold: 0.12 }) : null;
    document.querySelectorAll('.reveal').forEach(function (el) { io ? io.observe(el) : el.classList.add('in'); });

    /* flow: auto-advance active step */
    var steps = document.querySelectorAll('.flow .step');
    if (steps.length) {
      var i = 0;
      steps[0].classList.add('active');
      setInterval(function () {
        steps[i].classList.remove('active');
        i = (i + 1) % steps.length;
        steps[i].classList.add('active');
      }, 1800);
    }

    /* flow: region tabs swap the small label under each step */
    var tabs = document.querySelectorAll('.region-tabs button');
    tabs.forEach(function (b) {
      b.addEventListener('click', function () {
        tabs.forEach(function (x) { x.classList.remove('active'); });
        b.classList.add('active');
        var r = b.getAttribute('data-region');
        document.querySelectorAll('.step .r').forEach(function (el) {
          el.classList.add('swap');
          setTimeout(function () { el.textContent = el.getAttribute('data-' + r) || ''; el.classList.remove('swap'); }, 220);
        });
      });
    });

    /* stepper (solution pages): click or auto-cycle with progress */
    var items = document.querySelectorAll('.stepper li');
    var stages = document.querySelectorAll('.stepper .stage');
    var bar = document.querySelector('.progress b');
    if (items.length && stages.length) {
      var cur = 0, tick = 0, PERIOD = 90, timer;
      function show(n) {
        cur = n; tick = 0;
        items.forEach(function (x, k) { x.classList.toggle('active', k === n); x.classList.toggle('done', k < n); var num = x.querySelector('.n'); if (num) num.textContent = k < n ? '\u2713' : (k + 1); });
        var cnt = document.querySelector('.rail-foot .count b'); if (cnt) cnt.textContent = n + 1;
        stages.forEach(function (x, k) { x.classList.toggle('active', k === n); });
      }
      items.forEach(function (li, k) { li.addEventListener('click', function () { show(k); }); });
      var host = stages[0].parentNode;
      function fit() {
        host.style.minHeight = '';
        stages.forEach(function (x) { x.style.display = 'flex'; });
        var hmax = 0; stages.forEach(function (x) { hmax = Math.max(hmax, x.offsetHeight); });
        stages.forEach(function (x) { x.style.display = ''; });
        host.style.minHeight = hmax + 'px';
      }
      fit(); window.addEventListener('resize', fit); if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
      var fs = /[#&]step=(\d)/.exec(location.hash); show(fs ? +fs[1] : 0);
      if (!fs) timer = setInterval(function () {
        tick++;
        if (bar) bar.style.width = (tick / PERIOD * 100) + '%';
        if (tick >= PERIOD) show((cur + 1) % items.length);
      }, 50);
    }
  });
})();
