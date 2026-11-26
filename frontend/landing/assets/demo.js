/* PF FinCrime: "Book a demo" popup.
   Any element with [data-demo] opens it. data-demo="Card fraud" | "Due diligence" | "Shield" | "More than one" pre-selects the interest.
   Visiting a page with #demo in the URL opens it too. No backend yet: submit validates and shows the thank-you state. */
(function () {
  var html =
  '<dialog class="dm" id="demoDialog" aria-labelledby="dmTitle">' +
  '<div class="dm-shell">' +
    '<button class="dm-x" type="button" aria-label="Close" data-dm-close><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>' +
    '<aside class="dm-side">' +
      '<div class="eyebrow">Contact us</div>' +
      '<h2 class="dm-h">See PF FinCrime <span class="grad">in action</span></h2>' +
      '<p class="dm-lede">Find out how every fraud claim and customer review can arrive evidenced and ready for sign-off. Tell us a little about your team and we\'ll arrange a demo.</p>' +
      '<div class="demo-expect"><h3>What to expect</h3><ul>' +
        '<li><b>A live walkthrough</b> of the suite you choose, on realistic sample cases.</li>' +
        '<li><b>Your country\'s rules:</b> how deadlines, refunds and reports work in your market.</li>' +
        '<li><b>How it fits your stack,</b> working with the systems you already run.</li>' +
      '</ul></div>' +
    '</aside>' +
    '<div class="dm-main">' +
      '<form id="demoForm" novalidate>' +
        '<h2 id="dmTitle">Book a demo</h2>' +
        '<p class="demo-req">Fields marked <span>*</span> are required.</p>' +
        '<div class="df-row">' +
          '<div class="df"><label for="dmFirst">First name <span>*</span></label><input id="dmFirst" name="first" autocomplete="given-name" placeholder="e.g. Priya" required><small class="err">Enter your first name.</small></div>' +
          '<div class="df"><label for="dmLast">Last name <span>*</span></label><input id="dmLast" name="last" autocomplete="family-name" placeholder="e.g. Shah" required><small class="err">Enter your last name.</small></div>' +
        '</div>' +
        '<div class="df-row">' +
          '<div class="df"><label for="dmEmail">Business email <span>*</span></label><input id="dmEmail" name="email" type="email" autocomplete="email" placeholder="name@yourcompany.com" required><small class="err">Enter a valid business email.</small></div>' +
          '<div class="df"><label for="dmCountry">Country <span>*</span></label><select id="dmCountry" name="country" required><option value="">Select country</option>' +
            ['United Kingdom','India','United Arab Emirates','Saudi Arabia','Singapore','Malaysia','Australia','South Africa','Kenya','Nigeria','United States','Canada','Other'].map(function (c) { return '<option>' + c + '</option>'; }).join('') +
          '</select><small class="err">Choose your country.</small></div>' +
        '</div>' +
        '<div class="df-row">' +
          '<div class="df"><label for="dmOrg">Organisation <span>*</span></label><input id="dmOrg" name="org" autocomplete="organization" placeholder="Your institution" required><small class="err">Enter your organisation.</small></div>' +
          '<div class="df"><label for="dmTitleIn">Job title</label><input id="dmTitleIn" name="title" autocomplete="organization-title" placeholder="e.g. Head of Fraud Ops"></div>' +
        '</div>' +
        '<fieldset class="df"><legend>I\'m interested in <span>*</span></legend><div class="df-opts">' +
          ['Card fraud','Due diligence','Shield','More than one'].map(function (v, i) { return '<label class="opt"><input type="radio" name="interest" value="' + v + '"' + (i === 0 ? ' checked' : '') + '><i></i>' + v + '</label>'; }).join('') +
        '</div></fieldset>' +
        '<div class="df"><label for="dmNotes">Anything we should know?</label><textarea id="dmNotes" name="notes" rows="1" placeholder="Case volumes, current tools, timelines..."></textarea></div>' +
        '<div class="df"><label class="consent"><input type="checkbox" name="consent" required><span>I agree to PF FinCrime contacting me about this request. See our <a href="#" data-noop>privacy notice</a>.</span></label><small class="err">Please tick to let us contact you.</small></div>' +
        '<button class="btn btn-primary btn-lg btn-block" type="submit">Request a demo</button>' +
        '<p class="demo-foot">Our team will get back to you to arrange a time.</p>' +
      '</form>' +
      '<div class="demo-done" hidden>' +
        '<span class="demo-done-ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10"/></svg></span>' +
        '<h2>Thanks, <span data-done-name></span>.</h2>' +
        '<p>Your request is in. Someone from our team will email <b data-done-email></b> to find a time that works.</p>' +
        '<button class="btn btn-ghost" type="button" data-dm-close>Close</button>' +
      '</div>' +
    '</div>' +
  '</div></dialog>';

  document.body.insertAdjacentHTML('beforeend', html);
  var dlg = document.getElementById('demoDialog');
  var f = document.getElementById('demoForm');
  var done = dlg.querySelector('.demo-done');
  var opener = null;

  var emailOk = function (v) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v); };
  function check(el) {
    var ok = el.type === 'checkbox' ? el.checked : el.type === 'email' ? emailOk(el.value.trim()) : el.value.trim() !== '';
    el.closest('.df').classList.toggle('bad', !ok);
    el.setAttribute('aria-invalid', ok ? 'false' : 'true');
    return ok;
  }
  f.querySelectorAll('[required]').forEach(function (el) {
    /* don't nag on an untouched empty field; full check runs on submit */
    el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'blur', function () { if (el.type === 'checkbox' || el.value.trim() !== '') check(el); });
    el.addEventListener('input', function () { if (el.closest('.df').classList.contains('bad')) check(el); });
  });

  function open(interest) {
    if (!done.hidden) { done.hidden = true; f.hidden = false; f.reset(); f.querySelectorAll('.df.bad').forEach(function (d) { d.classList.remove('bad'); }); }
    if (interest) { var r = f.querySelector('input[name="interest"][value="' + interest + '"]'); if (r) r.checked = true; }
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    document.documentElement.classList.add('dm-lock');
    setTimeout(function () { f.first.focus(); }, 60);
  }
  function close() { if (dlg.open) dlg.close(); }
  dlg.addEventListener('close', function () {
    document.documentElement.classList.remove('dm-lock');
    if (location.hash === '#demo') history.replaceState(null, '', location.pathname + location.search);
    if (opener) opener.focus();
  });
  dlg.addEventListener('click', function (e) {
    if (e.target === dlg || e.target.closest('[data-dm-close]')) close();
    if (e.target.closest('[data-noop]')) e.preventDefault();
  });

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-demo]');
    if (!t) return;
    e.preventDefault();
    opener = t;
    var nav = document.getElementById('navlinks'); if (nav) nav.classList.remove('open');
    open(t.getAttribute('data-demo'));
  });

  f.addEventListener('submit', function (e) {
    e.preventDefault();
    var bad = null;
    f.querySelectorAll('[required]').forEach(function (el) { if (!check(el) && !bad) bad = el; });
    if (bad) { bad.focus(); return; }
    dlg.querySelector('[data-done-name]').textContent = f.first.value.trim();
    dlg.querySelector('[data-done-email]').textContent = f.email.value.trim();
    f.hidden = true; done.hidden = false;
  });

  if (location.hash === '#demo') { var nd = document.querySelector('.nav [data-demo]'); open(nd ? nd.getAttribute('data-demo') : ''); }
})();
