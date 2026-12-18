(function () {
  "use strict";

  /* ---- config (carried over from the previous site) ---- */
  var GA_ID = "G-5W84E43SZR";
  var ADS_ID = "AW-11182108205";
  var CLARITY_ID = "rmi23hnrjp";
  var CONV = {
    call: ADS_ID + "/zmB1CP7JmtkaEK3chdQp",
    sticky: ADS_ID + "/R7cjCMncm6MaEK3chdQp",
    lead: ADS_ID + "/2aQiCM_c0rkaEK3chdQp"
  };

  var $ = function (s, c) { return (c || document).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || document).querySelectorAll(s)); };

  /* ---- mobile nav ---- */
  var burger = $(".burger"), mnav = $("#mobile-nav");
  if (burger && mnav) {
    burger.addEventListener("click", function () {
      var open = mnav.classList.toggle("open");
      burger.setAttribute("aria-expanded", open);
    });
    $$("a", mnav).forEach(function (a) { a.addEventListener("click", function () { mnav.classList.remove("open"); burger.setAttribute("aria-expanded", "false"); }); });
  }

  /* ---- consent-gated analytics (UK PECR / UK GDPR) ---- */
  var KEY = "piuk-consent", loaded = false;
  function gtagFn() { window.dataLayer = window.dataLayer || []; window.dataLayer.push(arguments); }
  function loadTags() {
    if (loaded) return; loaded = true;
    window.gtag = gtagFn;
    var s = document.createElement("script"); s.async = true;
    s.src = "https://www.googletagmanager.com/gtag/js?id=" + GA_ID; document.head.appendChild(s);
    gtag("js", new Date()); gtag("config", GA_ID); gtag("config", ADS_ID);
    (function (c, l, a, r, i, t, y) {
      c[a] = c[a] || function () { (c[a].q = c[a].q || []).push(arguments); };
      t = l.createElement(r); t.async = 1; t.src = "https://www.clarity.ms/tag/" + i;
      y = l.getElementsByTagName(r)[0]; y.parentNode.insertBefore(t, y);
    })(window, document, "clarity", "script", CLARITY_ID);
    if (document.body.hasAttribute("data-conversion")) track(CONV.lead);
  }
  function track(label) {
    if (window.gtag) window.gtag("event", "conversion", { send_to: label, value: 1.0, currency: "GBP" });
  }
  var banner = $("#consent");
  function showBanner() { if (banner) banner.classList.add("show"); }
  function choose(v) { try { localStorage.setItem(KEY, v); } catch (e) {} if (banner) banner.classList.remove("show"); if (v === "granted") loadTags(); }
  var saved; try { saved = localStorage.getItem(KEY); } catch (e) {}
  if (saved === "granted") loadTags(); else if (!saved) showBanner();
  $$("[data-consent]").forEach(function (b) { b.addEventListener("click", function () { choose(b.getAttribute("data-consent")); }); });
  $$("[data-cookie-settings]").forEach(function (b) { b.addEventListener("click", showBanner); });

  /* ---- call tracking ---- */
  $$('a[href^="tel:"]').forEach(function (a) {
    a.addEventListener("click", function () { track(a.hasAttribute("data-sticky") ? CONV.sticky : CONV.call); });
  });

  /* ---- quote forms ---- */
  $$("form[data-quote]").forEach(function (form) {
    var msg = $(".form-msg", form), btn = $("button[type=submit]", form);
    var url = $('input[name="current_url"]', form); if (url) url.value = location.href;
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if ($(".hp input", form).value) return; // honeypot: bots fill it, people never see it
      msg.className = "form-msg"; msg.textContent = "Sending…"; btn.disabled = true;
      var p = {};
      new FormData(form).forEach(function (v, k) { p[k] = v; });
      delete p.website;
      p.subject = "Quote request — " + (p.user_enquiry || "general");
      fetch("/api/enquiry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(p)
      }).then(function (r) {
        if (!r.ok) throw new Error(r.status);
        location.href = "/thank-you.html";
      }).catch(function () {
        btn.disabled = false; msg.className = "form-msg err";
        msg.textContent = "That didn’t send. Call 0333 360 6113 or email us instead.";
      });
    });
  });

  /* ---- scroll animations (skipped for visitors who ask for reduced motion) ---- */
  var hdr = $("header.site");
  if (hdr) {
    var onScroll = function () { hdr.classList.toggle("scrolled", window.scrollY > 8); };
    window.addEventListener("scroll", onScroll, { passive: true }); onScroll();
  }
  if ("IntersectionObserver" in window && window.matchMedia("(prefers-reduced-motion: no-preference)").matches) {
    var targets = $$("main .section .head, main .card, main .step, main .work, main .cta-row, main .prose > h2, main .contact-grid > *");
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
    var vh = window.innerHeight;
    targets.forEach(function (el) {
      if (el.closest(".hero")) return;                              // the hero has its own entrance
      if (el.getBoundingClientRect().top < vh) return;              // already on screen: leave it alone, no flash
      var sibs = el.parentElement ? Array.prototype.filter.call(el.parentElement.children, function (c) { return c.className === el.className; }) : [el];
      el.style.setProperty("--d", Math.min(sibs.indexOf(el), 5) * 0.08 + "s");
      el.classList.add("rv"); io.observe(el);
    });
  }

  var y = $("#year"); if (y) y.textContent = new Date().getFullYear();
})();
