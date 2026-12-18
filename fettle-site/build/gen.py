import os, json, html, re, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
OUT = os.path.dirname(HERE)
DOMAIN = "propertyinspectionsuk.co.uk"          # not yet bought: register it (and inspectionreports.co.uk, to redirect) before launch
SITE = f"https://{DOMAIN}"
PHONE, TEL = "0333 360 6113", "03333606113"
EMAIL = f"hello@{DOMAIN}"

def ic(path, vb="0 0 24 24"):
    return f'<svg viewBox="{vb}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{path}</svg>'
I = {
 "check": ic('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
 "shield": ic('<path d="M12 3 5 6v5.5c0 4.4 3 7.6 7 9.5 4-1.9 7-5.1 7-9.5V6l-7-3Z"/><path d="m9 12 2.2 2.2L15 10.5"/>'),
 "clock": ic('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
 "pound": ic('<path d="M16.5 7.5A4 4 0 0 0 9 9v3m-2 0h8M7 12v3c0 1.5-.8 2.5-2 3h13"/>'),
 "pin": ic('<path d="M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11Z"/><circle cx="12" cy="10" r="2.5"/>'),
 "wrench": ic('<path d="M14.7 6.3a4 4 0 0 0-5.1 5.1L3.5 17.5a1.8 1.8 0 0 0 2.5 2.5l6.1-6.1a4 4 0 0 0 5.1-5.1l-2.6 2.6-2.4-.6-.6-2.4 2.6-2.6Z"/>'),
 "drop": ic('<path d="M12 3s6 6.3 6 10.5a6 6 0 0 1-12 0C6 9.300 12 3 12 3Z"/>'),
 "bolt": ic('<path d="M13 3 5 13.500h6L10 21l8-10.500h-6L13 3Z"/>'),
 "roller": ic('<rect x="4" y="3.500" width="14" height="5" rx="1.500"/><path d="M18 6h2v5h-8v3"/><rect x="10.500" y="14" width="3" height="7" rx="1"/>'),
 "saw": ic('<path d="M3 17 17 3l4 4L7 21H3v-4Z"/><path d="m13 7 2 2m-5 1 2 2m-5 1 2 2"/>'),
 "roof": ic('<path d="M3 12 12 4l9 8"/><path d="M5.500 10.500V20h13v-9.500"/><path d="M10 20v-5h4v5"/>'),
 "spark": ic('<path d="m12 3 1.800 5.200L19 10l-5.200 1.800L12 17l-1.800-5.200L5 10l5.200-1.800L12 3Z"/><path d="m18.500 16 .7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7.7-2Z"/>'),
 "hose": ic('<path d="M3 7h6v5a3 3 0 0 0 3 3h3"/><path d="M15 12v6m3-6v6m3-6v6"/>'),
 "van": ic('<path d="M2 16V7h11v9"/><path d="M13 10h4l4 3v3h-8"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/>'),
 "key": ic('<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9m-3 3 3 3m-6 0 2 2"/>'),
 "building": ic('<path d="M5 21V4h9v17M14 9h5v12M3 21h18"/><path d="M8 8h3M8 12h3M8 16h3"/>'),
 "home": ic('<path d="m3 11 9-8 9 8"/><path d="M5 10v10h14V10"/>'),
 "phone": ic('<path d="M5 4h4l2 5-2.500 1.500a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z"/>'),
 "menu": ic('<path d="M4 7h16M4 12h16M4 17h16"/>'),
}
I = {k: v.replace(".500", ".5").replace(".300", ".3").replace(".700", ".7") for k, v in I.items()}

MARK = '<svg viewBox="0 0 40 40" aria-hidden="true"><rect x="3" y="2" width="27" height="33" rx="4.5" fill="currentColor"/><rect class="gf" x="8" y="8" width="17" height="3.2" rx="1.6"/><rect class="gf" x="8" y="14.5" width="12" height="3.2" rx="1.6"/><rect class="gf" x="8" y="21" width="8" height="3.2" rx="1.6"/><circle class="gs" cx="29" cy="29" r="9.5" fill="#FF6A1A" stroke-width="3.2"/><path d="M24.3 29.4l3.3 3.3 6.1-6.7" fill="none" stroke="#fff" stroke-width="2.9" stroke-linecap="round" stroke-linejoin="round"/></svg>'
BRAND = f'<a class="brand" href="index.html" aria-label="Property Inspections UK, home">{MARK}<span><b>Property Inspections</b><small>UK</small></span></a>'

NAV = [("property-inspection-reports.html", "Reports"), ("inspection-reports-for-letting-agents.html", "Agents"),
       ("inspection-reports-for-solicitors.html", "Solicitors"), ("index.html#services", "Repairs"), ("areas/", "Areas"), ("blog/", "Guides")]
BOOK = "property-inspection-reports.html#quote"

SERVICES = [
 ("wrench", "Handyman & general repairs", "Doors, locks, shelving, flat-pack, leaks under the sink, the jobs that pile up. One visit, sorted."),
 ("drop", "Plumbing", "Taps, toilets, radiators, leaks and blockages. Fixed properly, with the area left clean."),
 ("bolt", "Electrical", "Sockets, lighting, fittings and fault-finding for homes and rentals."),
 ("roller", "Painting & decorating", "Single rooms to whole-property refreshes. Tidy edges, proper prep, no mess left behind."),
 ("saw", "Joinery", "Doors, skirting, shelving, flooring and fitted work, built or repaired to last."),
 ("roof", "Roofing & gutters", "Roof repairs and gutter clearing before small problems become damp, rot and big bills."),
 ("spark", "Cleaning & end of tenancy", "End of tenancy, deep cleans and oven cleans that help get deposits sorted and units re-let faster."),
 ("hose", "Window & pressure washing", "Windows, driveways, patios and frontages brought back to looking cared for."),
 ("van", "Clearance & removals", "House and flat clearances, rubbish removal and tidy-ups, handled and taken away."),
]

SCHEMA_BIZ = {
 "@context": "https://schema.org", "@type": "HomeAndConstructionBusiness",
 "@id": SITE + "/#business", "name": "Property Inspections UK",
 "url": SITE, "logo": SITE + "/img/icon-512.png", "image": SITE + "/img/og.png",
 "telephone": "+443333606113", "email": EMAIL, "priceRange": "Free quotes",
 "address": {"@type": "PostalAddress", "addressLocality": "High Wycombe", "addressRegion": "Buckinghamshire", "addressCountry": "GB"},
 "areaServed": {"@type": "Country", "name": "United Kingdom"},
 "openingHoursSpecification": {"@type": "OpeningHoursSpecification", "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"], "opens": "08:00", "closes": "20:00"},
}

FAQ = [
 ("What is in a property inspection report?", "A numbered list of findings. Each one has a photo, a heading and a short description of what we found, in a clear Word document with the property address, date and iteration number on the front."),
 ("Who are the reports for?", "Mainly letting agents and solicitors. Agents use them for periodic, mid-tenancy and void inspections. Solicitors use them for client property matters, including Court of Protection work."),
 ("Is it a survey or a valuation?", "No. It is a factual record of the condition we found on the day. It is not a structural survey, a valuation or legal advice."),
 ("How much does a quote cost?", "Nothing. Quotes are free and come with no obligation. Send a few photos with your request and we can usually give you a clearer price faster."),
 ("Are you insured?", "Yes. We're fully insured, and we're happy to send proof of cover to landlords, agents and commercial clients on request."),
 ("Which areas do you cover?", "We work across the UK. Tell us your postcode in the quote form and we'll confirm availability and timings."),
 ("Can you handle one-off jobs as well as ongoing maintenance?", "Yes. Plenty of customers call us for a single repair, others use us as their regular maintenance team for a whole portfolio. Both are fine."),
 ("How quickly can you start?", "It depends on the job and where you are, but we aim to respond to every enquiry the same day and book urgent repairs as soon as we can."),
]

def head(title, desc, path, schema=None, extra=""):
    ld = "".join(f'<script type="application/ld+json">{json.dumps(s, separators=(",", ":"))}</script>' for s in (schema or []))
    return f'''<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{html.escape(title)}</title>
<meta name="description" content="{html.escape(desc)}">
<link rel="canonical" href="{SITE}/{clean(path)}">
<meta name="theme-color" content="#0B1B3A">
<meta property="og:type" content="website"><meta property="og:site_name" content="Property Inspections UK">
<meta property="og:title" content="{html.escape(title)}"><meta property="og:description" content="{html.escape(desc)}">
<meta property="og:url" content="{SITE}/{clean(path)}"><meta property="og:image" content="{SITE}/img/og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="img/favicon.svg" type="image/svg+xml"><link rel="icon" href="img/icon-192.png" sizes="192x192" type="image/png"><link rel="shortcut icon" href="/favicon.ico">
<link rel="apple-touch-icon" href="img/apple-touch-icon.png">
<link rel="manifest" href="site.webmanifest">
<link rel="stylesheet" href="css/style.css">
{ld}{extra}
</head>'''

def header(cur=""):
    items = "".join(f'<li><a href="{h}"{" aria-current=\"page\"" if h.split("#")[0]==cur and "#" not in h else ""}>{t}</a></li>' for h, t in NAV)
    mitems = "".join(f'<a href="{h}">{t}</a>' for h, t in NAV)
    return f'''<body>
<a class="skip" href="#main">Skip to content</a>
<div class="top"><div class="wrap"><span>Inspection reports across the UK · Fully insured<span class="hide-sm"> · Open 8am–8pm, 7 days</span></span><span><a href="tel:{TEL}">{PHONE}</a><span class="hide-sm"> · <a href="mailto:{EMAIL}">{EMAIL}</a></span></span></div></div>
<header class="site"><div class="wrap">{BRAND}
<nav class="main" aria-label="Main"><ul>{items}</ul></nav>
<a class="btn btn-primary nav-cta" href="{BOOK}">Book an inspection</a>
<button class="burger" aria-expanded="false" aria-controls="mobile-nav" aria-label="Menu">{I["menu"]}</button>
</div>
<nav id="mobile-nav" class="mobile-nav" aria-label="Mobile">{mitems}<a href="{BOOK}"><strong>Book an inspection</strong></a></nav></header>
<main id="main">'''

def footer():
    return f'''</main>
<footer class="site"><div class="wrap">
<div class="foot-grid">
<div>{BRAND}<p style="margin-top:1rem;max-width:34ch">Property inspection reports, repairs and maintenance for letting agents, solicitors, landlords and businesses across the UK.</p></div>
<div><p class="fh">Services</p><ul><li><a href="property-inspection-reports.html">Property inspection reports</a></li><li><a href="inspection-reports-for-letting-agents.html">For letting agents</a></li><li><a href="inspection-reports-for-solicitors.html">For solicitors</a></li><li><a href="court-of-protection-property-inspection-report.html">Court of Protection</a></li><li><a href="mid-tenancy-inspection-report.html">Mid-tenancy inspections</a></li><li><a href="void-property-inspections.html">Void inspections</a></li><li><a href="property-condition-report.html">Condition reports</a></li><li><a href="index.html#services">Repairs &amp; maintenance</a></li><li><a href="landlords.html">Landlords &amp; guaranteed rent</a></li><li><a href="commercial.html">Commercial</a></li></ul></div>
<div><p class="fh">Company</p><ul><li><a href="index.html#how">How it works</a></li><li><a href="index.html#work">Recent work</a></li><li><a href="areas/">Areas we cover</a></li><li><a href="blog/">Guides</a></li><li><a href="index.html#faq">FAQs</a></li></ul></div>
<div><p class="fh">Contact</p><ul><li><a href="tel:{TEL}">{PHONE}</a></li><li><a href="mailto:{EMAIL}">{EMAIL}</a></li><li>Open 8am–8pm, 7 days</li></ul></div>
</div>
<div class="legal"><span>© <span id="year">2026</span> Property Inspections UK. All rights reserved.</span><span><a href="privacy.html">Privacy &amp; cookies</a> · <button type="button" data-cookie-settings>Cookie settings</button></span></div>
</div></footer>
<div class="mbar"><a class="btn btn-ghost" href="tel:{TEL}" data-sticky>{I["phone"].replace("<svg","<svg width=20 height=20")} Call now</a><a class="btn btn-primary" href="{BOOK}">Book now</a></div>
<section class="consent" id="consent" aria-label="Cookie consent"><p>We use cookies for analytics and to measure our advertising, only if you say yes. See our <a href="privacy.html">privacy &amp; cookies</a> page.</p><div class="cta-row"><button class="btn btn-primary" data-consent="granted">Accept</button><button class="btn btn-ghost on-dark" style="border-color:#fff;color:#fff" data-consent="denied">Decline</button></div></section>
<script src="js/site.js" defer></script>
</body></html>'''

SERVICE_OPTS = ["Property inspection report","Handyman / general repairs","Plumbing","Electrical","Painting & decorating","Joinery","Roofing & gutters","Cleaning / end of tenancy","Window & pressure washing","Clearance & removals","Commercial maintenance","Guaranteed rent (landlords)","Something else"]
def form(idp, title="Get your free quote", sub="Tell us what you need. We'll reply the same day.", btn="Request my free quote", pre=None, more="Tell us a bit more"):
    opts = "".join(f'<option{" selected" if o == pre else ""}>{html.escape(o)}</option>' for o in SERVICE_OPTS)
    return f'''<form data-quote autocomplete="on">
<h2>{title}</h2><p class="sub">{sub}</p>
<div class="row two"><div class="field"><label for="{idp}-n">Your name</label><input id="{idp}-n" name="fname" required autocomplete="name"></div>
<div class="field"><label for="{idp}-p">Phone</label><input id="{idp}-p" name="user_number" type="tel" required autocomplete="tel"></div></div>
<div class="row two"><div class="field"><label for="{idp}-e">Email</label><input id="{idp}-e" name="user_email" type="email" required autocomplete="email"></div>
<div class="field"><label for="{idp}-pc">Postcode</label><input id="{idp}-pc" name="user_postcode" required autocomplete="postal-code"></div></div>
<div class="field"><label for="{idp}-s">What do you need?</label><select id="{idp}-s" name="user_enquiry" required><option value="" disabled{"" if pre else " selected"}>Choose a service</option>{opts}</select></div>
<div class="field"><label for="{idp}-m">{more}</label><textarea id="{idp}-m" name="message" required></textarea></div>
<input type="hidden" name="user_photos" value="Will send photos on request"><input type="hidden" name="current_url">
<div class="hp" inert><label>Leave blank<input name="website" tabindex="-1" autocomplete="off"></label></div>
<button class="btn btn-primary btn-block" type="submit">{btn}</button>
<p class="form-msg" role="status" aria-live="polite"></p>
<p class="privacy-note">We only use your details to reply to your enquiry. See our <a href="privacy.html">privacy policy</a>.</p>
</form>'''

def smart(page):
    """Typographic apostrophes in visible text only (never inside tags, scripts or JSON-LD)."""
    out = []
    for part in re.split(r'(<script[\s\S]*?</script>|<style[\s\S]*?</style>|<[^>]+>)', page):
        if part.startswith("<"): out.append(part); continue
        part = part.replace("&#x27;", "'").replace("&#39;", "'")
        out.append(re.sub(r"(?<=[A-Za-z0-9])'(?=[A-Za-z])", "\u2019", part))
    return "".join(out)

def landmarks(page):
    return re.sub(r'<p class="crumbs">(.*?)</p>', r'<nav class="crumbs" aria-label="Breadcrumb">\1</nav>', page)

def clean(path):
    """Public URL for a generated file: Cloudflare serves foo.html at /foo and index.html at /, and redirects the .html form,
    so canonicals, links and the sitemap must use the clean form or Google sees a redirect on every page."""
    path = re.sub(r"(^|/)index\.html$", r"\1", path)
    return re.sub(r"\.html$", "", path)

def clean_links(page):
    return re.sub(r'href="(?:\.\./)*([A-Za-z0-9-]+)\.html(#[^"]*)?"',
                  lambda m: 'href="/' + ("" if m.group(1) == "index" else m.group(1)) + (m.group(2) or "") + '"', page)

def hero_mock(page):
    return re.sub(r'<section class="page-hero"><div class="wrap">(.*?)</div></div></section>',
                  lambda m: '<section class="page-hero"><div class="wrap hero2"><div>' + m.group(1) + '</div></div>' + REP_MOCK + '</div></section>', page, count=1, flags=re.S)

def write(name, content):
    if name in HERO_PAGES: content = hero_mock(content)
    if name.endswith(".html"): content = landmarks(smart(clean_links(content)))
    with open(os.path.join(OUT, name), "w") as f: f.write(content)

# ---------------------------------------------------------------- HOME
cards = "".join(f'<article class="card"><div class="ico">{I[i]}</div><h3>{t}</h3><p>{d}</p></article>' for i, t, d in SERVICES)
svc_html = "".join(f'<li><span class="ico">{I[i]}</span><div><h3>{t}</h3><p>{d}</p></div></li>' for i, t, d in SERVICES)
faq_html = "".join(f"<details><summary>{q}</summary><p>{a}</p></details>" for q, a in FAQ)
faq_ld = {"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in FAQ]}
work = [("work-regrout","Bathroom regrout and reseal"),("work-oven","Oven deep clean"),("work-bathroom","Bathroom turnaround"),("work-room","Flat refresh"),("work-flat","Void property made ready"),("work-fridge","Fridge-freezer replacement")]
work_html = "".join(f'<figure><img src="img/{n}.webp" width="640" height="560" loading="lazy" alt="{c}"><figcaption>{c}</figcaption></figure>' for n, c in work)

REP_MOCK = '''<figure class="rep" aria-label="Example of a property inspection report page">
<div class="rep-bar"><span>Example report</span><span>Visit 2</span></div>
<div class="rep-body">
<p class="rep-k">Property inspection report</p>
<h2>12 Example Road</h2>
<p class="rep-meta">Inspected 18 December 2026 &middot; Prepared for Example Lettings</p>
<div class="rep-stats"><p><b>7</b>issues found</p><p><b>3</b>fixed since last visit</p><p><b>1</b>new</p></div>
<div class="rep-find"><div class="rep-photo" role="img" aria-label="Illustration of a ceiling stain"></div>
<div><p class="rep-n">Finding 3 <em>New</em></p><h3>Bathroom: ceiling</h3><p>Brown stain about 30 cm across, directly above the bath. Damp to the touch. No active drip seen.</p></div></div>
</div>
<figcaption>Example data, not a real property</figcaption>
</figure>'''
HERO_PAGES = set()
home = head("Property Inspections UK | Property Inspection Reports", "Property inspection reports for letting agents and solicitors across the UK. Every issue photographed, numbered and described. Repairs too. Call 0333 360 6113.", "", [SCHEMA_BIZ, faq_ld],
            '<link rel="preload" as="image" href="img/hero-fit.webp" imagesrcset="img/hero-fit.webp" fetchpriority="high">' if False else "")
home += header("index.html") + f'''
<section class="hero"><div class="wrap hero-grid">
<div>
<p class="eyebrow">Property inspection reports</p>
<h1>Know the condition of any property, <span>photographed and numbered.</span></h1>
<p class="lead">Inspection reports for letting agents and solicitors across the UK. Every issue gets a number, a photo and a plain description, in a report you can send straight on.</p>
<div class="cta-row"><a class="btn btn-primary" href="#contact">Book an inspection</a><a class="btn btn-ghost" href="tel:{TEL}">{I["phone"].replace("<svg","<svg width=20 height=20")} {PHONE}</a></div>
<p class="hero-note">Found something? We can quote the repair from the same findings.</p>
</div>
{REP_MOCK}
</div></section>

<div class="strip"><div class="wrap"><ul>
<li>{I["check"]}Every finding numbered</li><li>{I["clock"]}Photo for every issue</li><li>{I["shield"]}Fully insured</li><li>{I["pin"]}Covering the UK</li></ul></div></div>
<!-- proof slot: reviews / client names go here once the Swift UK merge is done -->

<section class="section" id="inspections"><div class="wrap">
<div class="head"><p class="eyebrow">Who it is for</p><h2>Reports built for the people who rely on them.</h2></div>
<div class="bento">
<article class="b-lg"><div class="ico">{I["key"]}</div><h3>Letting agents</h3><p>Periodic and mid-tenancy inspections, void checks and condition reports, written up so you can forward them to landlords as they are. The same layout every visit, so one report compares with the next.</p><p class="b-link"><a href="inspection-reports-for-letting-agents.html">Reports for letting agents &rarr;</a></p></article>
<article><div class="ico">{I["building"]}</div><h3>Solicitors</h3><p>Factual, dated reports on a client's property, including Court of Protection matters.</p><p class="b-link"><a href="inspection-reports-for-solicitors.html">Reports for solicitors &rarr;</a></p></article>
<article><div class="ico">{I["wrench"]}</div><h3>Then we fix it</h3><p>Each finding is already photographed, so the repair is quick to quote.</p><p class="b-link"><a href="#services">Repairs &amp; maintenance &rarr;</a></p></article>
</div><p class="center" style="margin-top:2rem"><a class="btn btn-primary" href="property-inspection-reports.html">See what is in a report</a></p></div></section>

<section class="section alt" id="services"><div class="wrap">
<div class="head"><p class="eyebrow">Repairs &amp; maintenance</p><h2>Found something? We can fix it.</h2><p class="lead">One team, from report to repair.</p></div>
<ul class="svc">{svc_html}</ul>
<p class="center" style="margin-top:2.5rem">Not on the list? <a href="#contact">Ask us</a>. We probably do it, or know who does.</p>
</div></section>

<section class="section dark" id="how"><div class="wrap">
<div class="head"><p class="eyebrow">How it works</p><h2>Book, inspect, report.</h2></div>
<div class="steps">
<div class="step"><h3>Book the inspection</h3><p>Send the address and who the report is for. We confirm the date and price.</p></div>
<div class="step"><h3>We inspect and photograph</h3><p>Every issue found is photographed, numbered and described.</p></div>
<div class="step"><h3>You get the report</h3><p>A clear Word report, ready to send on. Repairs quoted from the same findings if you want them.</p></div>
</div></div></section>

<section class="section" id="who"><div class="wrap">
<div class="head"><p class="eyebrow">Also for</p><h2>Landlords, businesses and homeowners.</h2></div>
<div class="grid g3">
<article class="card"><div class="ico">{I["key"]}</div><h3>Landlords &amp; agents</h3><p>Repairs, turnarounds and end of tenancy cleans, plus a guaranteed rent option.</p><p style="margin-top:.8rem"><a href="landlords.html"><strong>Landlord services →</strong></a></p></article>
<article class="card"><div class="ico">{I["building"]}</div><h3>Commercial</h3><p>Planned and reactive maintenance for offices, shops and shared buildings.</p><p style="margin-top:.8rem"><a href="commercial.html"><strong>Commercial services →</strong></a></p></article>
<article class="card"><div class="ico">{I["home"]}</div><h3>Homeowners</h3><p>Repairs, decorating and improvements, with a fixed quote before we start.</p><p style="margin-top:.8rem"><a href="#quote"><strong>Get a quote →</strong></a></p></article>
</div></div></section>

<section class="section" id="work"><div class="wrap">
<div class="head"><p class="eyebrow">Recent work</p><h2>The kind of job we do every day.</h2><p class="lead">Real jobs from real properties.</p></div>
<div class="work">{work_html}</div>
</div></section>


<section class="section alt" id="faq"><div class="wrap narrow">
<div class="head"><p class="eyebrow">Questions</p><h2>Good to know before you call.</h2></div>{faq_html}</div></section>

<section class="section dark" id="contact"><span id="quote"></span><div class="wrap contact-grid">
<div><p class="eyebrow">Get in touch</p><h2>Let's get it sorted.</h2><p class="lead">Call us, email us, or send the form. We reply the same day.</p>
<ul class="contact-list"><li><small>Call</small><a href="tel:{TEL}">{PHONE}</a></li><li><small>Email</small><a href="mailto:{EMAIL}">{EMAIL}</a></li><li><small>Hours</small><span>8am–8pm, 7 days a week</span></li></ul></div>
<div class="form-card">{form("c","Book an inspection or get a quote","Choose what you need. We reply the same day.", pre="Property inspection report", more="Property address and anything we should know")}</div>
</div></section>''' + footer()
from towns import TOWNS, BY_SLUG, GROUP_ORDER
TOP = ["london", "birmingham", "manchester", "liverpool", "leeds", "glasgow", "sheffield", "edinburgh", "bristol", "cardiff", "newcastle", "high-wycombe"]
areas_home = '<section class="section" id="areas"><div class="wrap"><div class="head"><p class="eyebrow">Areas we cover</p><h2>Property maintenance across the UK.</h2><p class="lead">We work in towns and cities across the UK. Here are some of the places we\'re asked about most.</p></div><ul class="chips">' + "".join(f'<li><a href="property-maintenance-{x}/">{BY_SLUG[x]["name"]}</a></li>' for x in TOP) + '<li><a class="more" href="areas/">All areas →</a></li></ul></div></section>'
home = home.replace('<section class="section alt" id="faq">', areas_home + '\n<section class="section alt" id="faq">', 1)
write("index.html", home)

# ---------------------------------------------------------------- LANDLORDS
bens = ["Guaranteed rent on contracts of up to 5 years", "No missed payments", "No agency fees", "Regular maintenance and cleaning included", "Light refurbishment to lift the quality of the property", "One point of contact, hassle-free"]
bl = "".join(f"<li>{I['check']}<span>{b}</span></li>" for b in bens)
ld = head("Landlord Services & Guaranteed Rent | Property Inspections UK", "Guaranteed rent for up to 5 years, no agency fees and hassle-free maintenance for landlords. From one landlord to another. Call 0333 360 6113.", "landlords.html", [SCHEMA_BIZ])
ld += header("landlords.html") + f'''
<section class="page-hero"><div class="wrap"><p class="crumbs"><a href="index.html">Home</a> / Landlords</p><p class="eyebrow" style="color:var(--accent)">For landlords</p><h1>Less hassle. More predictable income.</h1><p class="lead">Guaranteed rent, tidy turnarounds and maintenance handled for you.</p><div class="cta-row" style="margin-top:1.5rem"><a class="btn btn-primary" href="#quote">Talk to us</a><a class="btn btn-ghost on-dark" href="tel:{TEL}">{PHONE}</a></div></div></section>
<section class="section"><div class="wrap split">
<div><p class="eyebrow">From one landlord to another</p><h2>We know what it takes to run a rental.</h2>
<p>We're landlords ourselves, so we know how frustrating the day-to-day can be. That's why we offer a guaranteed rent service, paired with any light refurbishment needed to improve your property, and ongoing maintenance that keeps it in shape.</p>
<ul class="list">{bl}</ul><a class="btn btn-primary" href="#quote">Ask about guaranteed rent</a></div>
<img src="img/landlord-bedroom.webp" width="900" height="598" loading="lazy" alt="A bright, well-presented bedroom in a rental property"></div></section>
<section class="section alt"><div class="wrap"><div class="head"><p class="eyebrow">Also for landlords &amp; agents</p><h2>Everything between tenancies.</h2></div>
<div class="grid g3">
<article class="card"><div class="ico">{I["spark"]}</div><h3>End of tenancy cleans</h3><p>Deep cleans and oven cleans so the property is ready for the next tenant.</p></article>
<article class="card"><div class="ico">{I["roller"]}</div><h3>Turnaround &amp; decorating</h3><p>Painting, minor repairs and refreshes that get the property back on the market quickly.</p></article>
<article class="card"><div class="ico">{I["wrench"]}</div><h3>Reactive repairs</h3><p>Plumbing, electrical, joinery and general repairs when a tenant reports an issue.</p></article>
</div></div></section>
<section class="section dark" id="quote"><div class="wrap contact-grid"><div><p class="eyebrow">Landlord enquiry</p><h2>Tell us about your property.</h2><p class="lead">Location, size and what you're looking for. We'll come back to you the same day.</p></div><div class="form-card">{form("l","Talk to us","Select guaranteed rent or the service you need.")}</div></div></section>''' + footer()
write("landlords.html", ld)

# ---------------------------------------------------------------- COMMERCIAL
cm = head("Commercial Property Maintenance | Property Inspections UK", "Planned and reactive commercial property maintenance for offices, shops and shared buildings across the UK. Fully insured. Free quotes. Call 0333 360 6113.", "commercial.html", [SCHEMA_BIZ])
cm += header("commercial.html") + f'''
<section class="page-hero"><div class="wrap"><p class="crumbs"><a href="index.html">Home</a> / Commercial</p><p class="eyebrow" style="color:var(--accent)">Commercial</p><h1>Maintenance that keeps your premises working.</h1><p class="lead">Planned and reactive maintenance for offices, shops and shared buildings, delivered by one accountable team.</p><div class="cta-row" style="margin-top:1.5rem"><a class="btn btn-primary" href="#quote">Request a quote</a><a class="btn btn-ghost on-dark" href="tel:{TEL}">{PHONE}</a></div></div></section>
<section class="section"><div class="wrap split rev">
<div><p class="eyebrow">One team, one invoice</p><h2>Fewer contractors. Fewer headaches.</h2>
<p>Facilities teams and managing agents don't need five numbers for five trades. We cover the day-to-day repairs, the planned jobs and the clean-ups, with clear communication and fully insured work.</p>
<ul class="list"><li>{I["check"]}<span>Reactive repairs: plumbing, electrical, joinery, decorating</span></li><li>{I["check"]}<span>Planned maintenance and seasonal jobs</span></li><li>{I["check"]}<span>Gutters, roofing repairs, window and pressure washing</span></li><li>{I["check"]}<span>Cleaning, clearance and make-ready work between occupiers</span></li><li>{I["check"]}<span>Proof of insurance supplied on request</span></li></ul>
<a class="btn btn-primary" href="#quote">Discuss your premises</a></div>
<img src="img/commercial-atrium.webp" width="800" height="933" loading="lazy" alt="A bright commercial atrium with glass-fronted offices"></div></section>
<section class="section dark" id="quote"><div class="wrap contact-grid"><div><p class="eyebrow">Commercial enquiry</p><h2>Tell us about the building.</h2><p class="lead">What it is, where it is and what needs doing. We'll reply the same day.</p></div><div class="form-card">{form("m","Request a commercial quote","Select Commercial maintenance, or the service you need.")}</div></div></section>''' + footer()
write("commercial.html", cm)

# ---------------------------------------------------------------- THANK YOU
ty = head("Thank you | Property Inspections UK", "Thanks for your enquiry. We'll be in touch shortly.", "thank-you.html", None, '<meta name="robots" content="noindex">')
ty = ty.replace("</head>", "</head>", 1) + header() .replace("<body>", '<body data-conversion>') + f'''
<section class="section"><div class="wrap narrow center"><div class="ico" style="width:72px;height:72px;margin:0 auto 1.5rem;border-radius:50%;background:var(--tint);color:var(--navy);display:grid;place-items:center"><span style="width:38px">{I["check"]}</span></div>
<h1>Thanks, we've got it.</h1><p class="lead">We'll reply to your enquiry the same day, usually within a couple of hours during opening times (8am–8pm).</p>
<p>Need it sooner? Call <a href="tel:{TEL}"><strong>{PHONE}</strong></a>.</p><a class="btn btn-ghost" href="index.html">Back to home</a></div></section>''' + footer()
write("thank-you.html", ty)

# ---------------------------------------------------------------- PRIVACY
pv = head("Privacy & Cookies | Property Inspections UK", "How Property Inspections UK uses your personal data and cookies.", "privacy.html")
pv += header() + f'''
<section class="section"><div class="wrap narrow prose">
<h1>Privacy &amp; cookies</h1>
<p>Last updated: December 2026.</p>
<h2>Who we are</h2><p>Property Inspections UK is a trading name of Swift UK Property Investments Ltd (company number 15244665), based in High Wycombe. We are the controller of personal data collected on this website and through our work. Contact: <a href="mailto:{EMAIL}">{EMAIL}</a> or {PHONE}.</p>
<h2>What we collect and why</h2><p>When you send an enquiry we collect your name, phone number, email, postcode and your message. We use this only to reply, quote and carry out work you ask for. Our lawful basis is taking steps at your request before a contract, and our legitimate interest in running our business.</p>
<p>When we carry out an inspection we also record details of the property, such as its address, photographs and written findings, and the name and contact details of the person who instructed us. We use these to produce the report and send it to the person who asked for it, and to keep an accurate record of the work.</p>
<h2>Who sees it</h2><p>Enquiries are delivered to us by email through our email service provider (Resend). This website is hosted by Cloudflare. Reports are sent to the person or organisation that instructed us, and we do not sell your data or use it for third-party marketing. Some of these providers process data outside the UK, under the safeguards required by UK data protection law.</p>
<h2>How long we keep it</h2><p>We keep enquiry details for as long as needed to respond and for our records, then delete or anonymise them. We keep invoices and accounting records for as long as the law requires (currently six years), and inspection reports for as long as they are likely to be needed for the property or any dispute.</p>
<h2>Cookies</h2><p>We only set analytics and advertising cookies (Google Analytics, Google Ads, Microsoft Clarity) if you choose “Accept”. You can change your mind at any time using “Cookie settings” in the footer. Without consent, no such cookies are set.</p>
<h2>Your rights</h2><p>You can ask to see, correct or delete your data, or object to how we use it, by contacting us. You can also complain to the Information Commissioner's Office (ico.org.uk).</p>
</div></section>''' + footer()
write("privacy.html", pv)

# ---------------------------------------------------------------- 404
nf = head("Page not found | Property Inspections UK", "That page doesn't exist.", "404.html", None, '<meta name="robots" content="noindex">')
nf += header() + f'''<section class="section"><div class="wrap narrow center"><h1>We couldn't find that page.</h1><p class="lead">It may have moved. Try one of these instead.</p><div class="cta-row" style="justify-content:center"><a class="btn btn-primary" href="index.html">Home</a><a class="btn btn-ghost" href="index.html#quote">Get a quote</a><a class="btn btn-ghost" href="tel:{TEL}">{PHONE}</a></div></div></section>''' + footer()
write("404.html", nf)



# ---------------------------------------------------------------- INSPECTION REPORT PAGES
def inspect_page(fname, title, desc, crumb, eyebrow, h1, lead, split_eyebrow, split_h2, split_p, bullets, faq, svc_name, cta_label, form_title, form_sub, pre, extra=""):
    faq_html = "".join(f"<details><summary>{html.escape(q)}</summary><p>{html.escape(a)}</p></details>" for q, a in faq)
    schema = [SCHEMA_BIZ,
      {"@context": "https://schema.org", "@type": "Service", "serviceType": "Property inspection report", "name": svc_name,
       "provider": {"@id": SITE + "/#business"}, "areaServed": {"@type": "Country", "name": "United Kingdom"}, "url": f"{SITE}/{clean(fname)}"},
      {"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in faq]}]
    bl = "".join(f"<li>{I['check']}<span>{b}</span></li>" for b in bullets)
    pg = head(title, desc, fname, schema) + header(fname) + f"""
<section class="page-hero"><div class="wrap"><p class="crumbs"><a href="index.html">Home</a> / {crumb}</p><p class="eyebrow" style="color:var(--accent)">{eyebrow}</p><h1>{h1}</h1><p class="lead">{lead}</p>
<div class="cta-row" style="margin-top:1.5rem"><a class="btn btn-primary" href="#quote">{cta_label}</a><a class="btn btn-ghost on-dark" href="tel:{TEL}">{PHONE}</a></div></div></section>
<section class="section"><div class="wrap split">
<div><p class="eyebrow">{split_eyebrow}</p><h2>{split_h2}</h2><p>{split_p}</p><ul class="list">{bl}</ul></div>
<aside class="card facts"><h3>What is in every report</h3><dl>
<dt>Cover</dt><dd>Property address, date, who it is prepared for and the number of issues found.</dd>
<dt>Findings</dt><dd>Each issue numbered, with a photo, a heading and a short description.</dd>
<dt>Format</dt><dd>A Word document you can edit, forward or file. Each visit is numbered, so you can compare it with the last.</dd>
<dt>Not included</dt><dd>It is not a structural survey, valuation or legal advice.</dd></dl></aside></div></section>
{extra}
<section class="section dark" id="how"><div class="wrap"><div class="head"><p class="eyebrow">How it works</p><h2>Book, inspect, report.</h2></div><div class="steps">
<div class="step"><h3>Book</h3><p>Send the address, who the report is for and any access details. We confirm the date and price.</p></div>
<div class="step"><h3>We inspect</h3><p>We go through the property and photograph and note every issue we find.</p></div>
<div class="step"><h3>You get the report</h3><p>A clear numbered report to send on. Need repairs? We can quote them from the same findings.</p></div></div></div></section>
<section class="section alt"><div class="wrap narrow"><div class="head"><p class="eyebrow">Questions</p><h2>Good to know before you book.</h2></div>{faq_html}</div></section>
<section class="section dark" id="quote"><div class="wrap contact-grid"><div><p class="eyebrow">Book</p><h2>{cta_label}.</h2><p class="lead">Tell us the address and what you need. We reply the same day to confirm the date and price.</p>
<ul class="contact-list"><li><small>Call</small><a href="tel:{TEL}">{PHONE}</a></li><li><small>Email</small><a href="mailto:{EMAIL}">{EMAIL}</a></li><li><small>Hours</small><span>8am–8pm, 7 days a week</span></li></ul></div>
<div class="form-card">{form("i"+str(len(fname)), form_title, form_sub, btn="Book my inspection", pre=pre, more="Property address and anything we should know")}</div></div></section>""" + footer()
    HERO_PAGES.add(fname)
    write(fname, pg)

COMMON_FAQ = [("Is the report a survey or valuation?", "No. It is a factual record of the condition we found on the day, with photos. It is not a structural survey, a valuation or legal advice."),
              ("Which areas do you cover?", "We work across the UK. Give us the property postcode when you book and we will confirm cover and timings."),
              ("What format is the report in?", "A Word document, so you can edit it, forward it or add it to a file. Each report carries the date and an iteration number."),
              ("Can you carry out any repairs we find?", "Yes. We are a property maintenance firm, so we can quote the repairs from the same findings, or you can use your own contractors.")]

inspect_page("property-inspection-reports.html", "Property Inspection Reports UK | Book a Report",
  "Photo-led property inspection reports for letting agents and solicitors across the UK. Every issue numbered, photographed and described. Call 0333 360 6113.",
  "Inspection reports", "Property inspection reports", "Book your next property inspection report.",
  "Clear, photographed findings on the condition of a property, for letting agents and solicitors across the UK.",
  "A report you can act on", "Every issue photographed, numbered and described.",
  "We inspect the property and write up what we find in a consistent layout. Whoever receives it can see the issues at a glance and check each one against its photo.",
  ["Numbered findings, one photo each", "Property address, date and iteration on the cover", "A Word report you can edit and forward", "Repairs quoted from the same findings if you want them"],
  COMMON_FAQ, "Property inspection report", "Book your next property inspection report", "Book a property inspection report", "Tell us the address and who it is for. We will confirm the date and price.", "Property inspection report",
  extra=f"""<section class="section alt"><div class="wrap"><div class="head"><p class="eyebrow">Who it is for</p><h2>Reports for the people who instruct them.</h2></div><div class="grid g2">
<article class="card"><div class="ico">{I["key"]}</div><h3>Letting agents</h3><p>Periodic, mid-tenancy and void inspections, written up so you can pass them straight to your landlord.</p><p style="margin-top:.8rem"><a href="inspection-reports-for-letting-agents.html"><strong>Reports for letting agents →</strong></a></p></article>
<article class="card"><div class="ico">{I["building"]}</div><h3>Solicitors</h3><p>Factual, photographed reports on a client's property, including for Court of Protection matters.</p><p style="margin-top:.8rem"><a href="inspection-reports-for-solicitors.html"><strong>Reports for solicitors →</strong></a></p></article>
</div></div></section>""")

inspect_page("inspection-reports-for-letting-agents.html", "Property Inspection Report for Letting Agents | Inspections UK",
  "A property inspection report for letting agents: periodic, mid-tenancy and void visits, with a photo for every finding. Call 0333 360 6113.",
  "Letting agents", "For letting agents", "Property inspection reports for letting agents that landlords actually read.",
  "Periodic, mid-tenancy and void inspections, written up with a photo for every issue so you can send them on as they are.",
  "Built for agents", "Less chasing, clearer reports.",
  "Landlords want to see what you saw. Each finding comes with its own photo and description, in the same layout every time, so you can compare one visit with the next.",
  ["Periodic and mid-tenancy inspections", "Void and vacant property checks", "Condition findings at the end of a tenancy", "Photographs of meter readings and key areas", "One contact for the report and any repairs that follow"],
  COMMON_FAQ + [("Can you inspect several properties for us?", "Yes. Tell us how many properties and where they are, and we will agree a schedule and price with you."),
   ("What does a letting agent property inspection report include?", "The date and time of the visit, a room-by-room record, and numbered findings that each have a photograph and a short factual description. Where an earlier report exists, we note what has been fixed, what is new and what has got worse."),
   ("How often should a letting agent inspect a managed property?", "Many agents inspect every six to twelve months, as set out in the tenancy agreement. Landlords normally need to give tenants at least 24 hours' written notice. Void properties are often visited more often, as the landlord's insurance requires."),
   ("Can the report go straight to the landlord?", "Yes. It is written so you can forward it as it is, with no editing needed. If you want your own notes added, tell us when you book.")],
  "Property inspection reports for letting agents", "Book your next property inspection report", "Book an inspection for your agency", "Send the address and tenancy details. We will confirm the date and price.", "Property inspection report")

inspect_page("inspection-reports-for-solicitors.html", "Property Inspection Reports for Solicitors | Inspections UK",
  "Factual, photographed property inspection reports for solicitors, including Court of Protection matters, across the UK. Dated and numbered. Call 0333 360 6113.",
  "Solicitors", "For solicitors", "Property inspection reports for your clients' matters.",
  "Factual, photographed reports on a client's property, including for Court of Protection work, with the date and iteration recorded on every report.",
  "Clear and consistent", "A record that is easy to file and to compare.",
  "When you act for a client whose property needs checking, you need a dependable record. We report only what we find, with a photo for each issue, and number every visit so successive reports line up.",
  ["Court of Protection and deputyship property checks", "Other client and estate property matters", "Every issue photographed, numbered and described", "Date and iteration on every report", "Access arranged with you or your client's representative"],
  COMMON_FAQ + [("Do you give legal or valuation advice?", "No. We report factual condition only. Any legal conclusions or valuations remain for you and the relevant professionals.")],
  "Property inspection reports for solicitors", "Book your next property inspection report", "Book an inspection for a client matter", "Send the property address and your reference. We will confirm the date and price.", "Property inspection report")

# ---------------------------------------------------------------- KEYWORD PAGES (one page per search)
SERVICE_PAGES = [
 ("court-of-protection-property-inspection-report.html", "Court of Protection Property Inspection Report | PIUK",
  "Court of Protection property inspection reports for solicitors and deputies: dated, photographed and numbered findings you can file. Call 0333 360 6113.",
  "Court of Protection", "For solicitors and deputies", "Court of Protection property inspection reports.",
  "A factual, dated record of a client's property, with a photograph for every finding, so you can show how it has been kept and what needs doing.",
  "Client property", "A record you can rely on, visit after visit.",
  "Where someone cannot manage their own property, those acting for them often need to show its condition and what was done about it. We describe what we see and leave conclusions to the right specialist. Follow-up visits are compared with the last report.",
  ["A dated, numbered report for each visit", "Photographs of every finding and of key areas", "Comparison with the previous visit", "Neutral, factual wording with no opinion on cause or cost", "Repairs quoted from the same findings if you want them"],
  [("Do you give legal advice or valuations?", "No. We record the condition of the property. Legal and valuation questions stay with you and your other advisers."),
   ("Can you inspect on a regular schedule?", "Yes. Many clients ask for a visit every few months. Tell us how often and we will agree a schedule and price."),
   ("Can the report be used as evidence?", "It is a dated, photographed record of what we saw, written factually. Whether and how it is used is for you and the court to decide.")],
  "Court of Protection property inspection reports", "Book a Court of Protection inspection", "Book an inspection", "Send the address and who the report is for. We will confirm the date and price.", "Court of Protection / client property report"),
 ("property-condition-report.html", "Property Condition Report | Inspections UK",
  "A property condition report with a dated photo and number for every finding, for landlords, agents and solicitors. Call 0333 360 6113.",
  "Property condition report", "Property condition reports", "Property condition reports with a photo for every finding.",
  "A dated record of how a property looks on the day, written so you can compare it with the next one.",
  "What you get", "Condition recorded clearly, then compared.",
  "We go through the property room by room and outside, and write up each issue with a number, a photograph and a short factual description. Not sure how this differs from an inventory? Read our guide to the difference.",
  ["Room-by-room condition record", "Numbered findings, each with a photograph", "External condition: roof line, gutters, walls and garden", "Visible safety points such as smoke and CO alarms", "A report you can forward or file without editing"],
  COMMON_FAQ + [("How is this different from an inventory?", "An inventory lists contents and their condition item by item. A condition report records the condition of the property and what needs attention. Our guide on the difference covers it in full.")],
  "Property condition reports", "Book a property condition report", "Book a condition report", "Send the address and what you need. We will confirm the date and price.", "Property condition report"),
 ("void-property-inspections.html", "Void Property Inspections | Property Inspections UK",
  "Void property inspections for landlords and agents: regular visits with dated, photographed reports for insurers. Call 0333 360 6113.",
  "Void property inspections", "Void and empty properties", "Void property inspections, recorded and photographed.",
  "Regular visits to empty properties, each written up with dated photographs you can send to the landlord or insurer.",
  "Empty properties", "Catch leaks, damp and break-ins early.",
  "Empty properties deteriorate quickly and many insurers ask for documented checks. We visit on the schedule you need, check inside and out, and record what we find. Not sure how often? See our guide to void property inspections.",
  ["Weekly, fortnightly or monthly visits", "Inside and outside checked, every room photographed", "Meter readings noted on each visit", "Leaks, damp, mould, pests and signs of entry recorded", "Minor jobs such as clearing post can be done on the visit if you ask"],
  COMMON_FAQ + [("How often should a void property be inspected?", "It depends on your insurance policy, which often sets the interval. Weekly or monthly is common. Check your policy wording, then tell us the schedule you need.")],
  "Void property inspections", "Book void property inspections", "Book void inspections", "Send the address, how often you need visits and who the report goes to.", "Void property inspection"),
 ("mid-tenancy-inspection-report.html", "Mid-Tenancy Inspection Report | Property Inspections UK",
  "Mid-tenancy inspection reports for letting agents and landlords: numbered, photographed findings, ready to send. Call 0333 360 6113.",
  "Mid-tenancy inspection report", "Mid-tenancy inspections", "Mid-tenancy inspection reports for agents and landlords.",
  "A visit part-way through a tenancy, written up with a photo for every issue, so landlords see how the property is being kept.",
  "During the tenancy", "Spot repairs early, show the landlord.",
  "Agents and landlords inspect during a tenancy to check upkeep, spot repairs early and keep a record. We carry out the visit, photograph and number every finding, and send a report you can pass on. Tenants normally need at least 24 hours written notice, which you arrange.",
  ["Photographed, numbered findings", "Damp, mould, leaks and wear noted factually", "Visible safety points such as smoke and CO alarms", "Comparison with the check-in report or last visit", "Repairs quoted from the same findings"],
  COMMON_FAQ + [("Who gives the tenant notice?", "You do, as the agent or landlord. Tell us the agreed date and time and we will attend.")],
  "Mid-tenancy inspection reports", "Book a mid-tenancy inspection", "Book an inspection", "Send the address, tenancy start date and access details.", "Mid-tenancy inspection report"),
]
for sp in SERVICE_PAGES:
    inspect_page(*sp)

# ---------------------------------------------------------------- CITY PAGES + AREAS HUB
def rebase(page, depth=1):
    """Pages in subfolders: point relative links back up to the site root."""
    up = "../" * depth
    return re.sub(r'(href|src)="(?!https?:|//|mailto:|tel:|#|/|data:)([^"]+)"', lambda m: f'{m.group(1)}="{up}{m.group(2)}"', page)

def join_list(items):
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " and " + items[-1]

def city_page(t):
    n, slug = t["name"], t["slug"]; path = f"property-maintenance-{slug}/"; a = t["areas"]
    title = f"Property Maintenance in {n} | Property Inspections UK"
    if len(title) > 60: title = f"Property Maintenance in {n} | Inspections UK"
    desc = f"Property maintenance across all of {n}: repairs, decorating, cleaning and landlord turnarounds. Free quotes, fully insured. Call {PHONE}."
    if len(desc) > 160: desc = f"Property maintenance across all of {n}: repairs, decorating, cleaning and landlord turnarounds. Free quotes. Call {PHONE}."
    faq = [(f"Which parts of {n} do you cover?", f"We cover all of {n} and the surrounding areas. Not sure about yours? Add your postcode to the quote form and we'll confirm."),
           (t["q"], t["a"]),
           (f"How do I get a free quote in {n}?", f"Fill in the quote form on this page or call {PHONE}. Tell us what needs doing; a photo or two helps. Quotes are free and come with no obligation.")]
    faq_html = "".join(f"<details><summary>{html.escape(q)}</summary><p>{html.escape(an)}</p></details>" for q, an in faq)
    schema = [SCHEMA_BIZ,
      {"@context": "https://schema.org", "@type": "Service", "serviceType": "Property maintenance", "name": f"Property maintenance in {n}",
       "provider": {"@id": SITE + "/#business"}, "areaServed": {"@type": "City", "name": n}, "url": f"{SITE}/{path}"},
      {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": 1, "name": "Home", "item": SITE + "/"},
        {"@type": "ListItem", "position": 2, "name": "Areas", "item": SITE + "/areas/"},
        {"@type": "ListItem", "position": 3, "name": n, "item": f"{SITE}/{path}"}]},
      {"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": an}} for q, an in faq]}]
    nearby = "".join(f'<li><a href="property-maintenance-{x}/">{BY_SLUG[x]["name"]}</a></li>' for x in t["nearby"])
    svc = "".join(f"<li>{I['check']}<span>{tt}</span></li>" for _, tt, _d in SERVICES)
    p = head(title, desc, path, schema) + header("") + f"""
<section class="page-hero"><div class="wrap"><p class="crumbs"><a href="index.html">Home</a> / <a href="areas/">Areas</a> / {html.escape(n)}</p>
<p class="eyebrow" style="color:var(--accent)">{html.escape(t["group"])}</p><h1>Property maintenance in {html.escape(n)}</h1>
<p class="lead">Repairs, upkeep and turnarounds for landlords, agents, businesses and homeowners across all of {html.escape(n)} and the surrounding areas. Free quotes, fully insured.</p>
<div class="cta-row" style="margin-top:1.5rem"><a class="btn btn-primary" href="#quote">Book an inspection report in {html.escape(n)}</a><a class="btn btn-ghost on-dark" href="tel:{TEL}">{PHONE}</a></div></div></section>

<section class="section alt"><div class="wrap split">
<div><p class="eyebrow">Property inspection reports</p><h2>Inspection reports in {html.escape(n)}</h2><p>We inspect and photograph properties in {html.escape(n)} for letting agents and solicitors, and write up every finding in a clear numbered report.</p>
<p><a class="btn btn-primary" href="#quote">Book your next property inspection report</a></p></div>
<div><ul class="list"><li>{I["check"]}<span>Periodic, mid-tenancy and void inspections</span></li><li>{I["check"]}<span>Court of Protection and client property reports</span></li><li>{I["check"]}<span>Repairs quoted from the same findings</span></li></ul><p><a href="property-inspection-reports.html"><strong>What is in a report →</strong></a></p></div></div></section>

<section class="section"><div class="wrap split">
<div><p class="eyebrow">Property in {html.escape(n)}</p><h2>What {html.escape(n)} properties tend to need</h2>
<p>{html.escape(t["housing"])}</p><p>{html.escape(t["issues"])}</p></div>
<aside class="card facts"><h3>{html.escape(n)} at a glance</h3><dl>
<dt>Local authority</dt><dd>{html.escape(t["council"])}</dd><dt>Coverage</dt><dd>All of {html.escape(n)} and the surrounding areas</dd></dl></aside></div></section>

<section class="section alt"><div class="wrap split rev">
<div><p class="eyebrow">Landlords &amp; agents</p><h2>Letting property in {html.escape(n)}</h2><p>{html.escape(t["landlord"])}</p>
<ul class="list"><li>{I["check"]}<span>End of tenancy and deep cleans</span></li><li>{I["check"]}<span>Repaints, repairs and quick turnarounds</span></li><li>{I["check"]}<span>Reactive repairs when a tenant reports a problem</span></li></ul>
<a class="btn btn-ghost" href="landlords.html">Landlord services &amp; guaranteed rent</a></div>
<div><p class="eyebrow">What we do</p><h2>Services in {html.escape(n)}</h2><ul class="list">{svc}</ul></div></div></section>

<section class="section dark" id="quote"><div class="wrap contact-grid"><div><p class="eyebrow">Book or enquire</p><h2>Your {html.escape(n)} property.</h2>
<p class="lead">Tell us what you need and where. We reply the same day.</p>
<ul class="contact-list"><li><small>Call</small><a href="tel:{TEL}">{PHONE}</a></li><li><small>Email</small><a href="mailto:{EMAIL}">{EMAIL}</a></li></ul></div>
<div class="form-card">{form("q", f"Book an inspection or request a quote in {n}", "Include the property postcode so we can confirm cover.", btn="Send my request", pre="Property inspection report", more="Property address and anything we should know")}</div></div></section>

<section class="section alt"><div class="wrap narrow"><div class="head"><p class="eyebrow">Questions</p><h2>{html.escape(n)} property maintenance FAQs</h2></div>{faq_html}
<p style="margin-top:2rem"><strong>Also covering nearby:</strong></p><ul class="chips">{nearby}<li><a class="more" href="areas/">All areas →</a></li></ul></div></section>""" + footer()
    return rebase(p)

for t in TOWNS:
    d = os.path.join(OUT, f"property-maintenance-{t['slug']}"); os.makedirs(d, exist_ok=True)
    HERO_PAGES.add(f"property-maintenance-{t['slug']}/index.html")
    write(f"property-maintenance-{t['slug']}/index.html", city_page(t))


LOC_SLUGS = {"london": "London", "manchester": "Manchester", "northampton": "Northampton", "high-wycombe": "High Wycombe"}
LOC_PAGES = []
for sl, nm in LOC_SLUGS.items():
    t = BY_SLUG[sl]; a = t["areas"]; fn = f"property-inspection-report-{sl}.html"; LOC_PAGES.append(fn)
    inspect_page(fn, f"Property Inspection Report {nm} | Inspections UK",
      f"Property inspection reports in {nm}: photographed, numbered findings for letting agents and solicitors. Call {PHONE}.",
      f"Inspection reports in {nm}", t["group"], f"Property inspection reports in {nm}.",
      f"Periodic, mid-tenancy, void and client-property inspections in {nm}, each finding photographed and numbered.",
      f"In {nm}", f"Inspections across {nm}.",
      f"We inspect properties across all of {nm} for letting agents and solicitors. Local repairs can be quoted from the same findings.",
      ["Periodic and mid-tenancy inspections", "Void property checks", "Court of Protection and client property reports", f"All of {nm} and the surrounding areas", "Repairs quoted from the same findings"],
      COMMON_FAQ[:1] + [(f"Which parts of {nm} do you cover?", f"We cover all of {nm} and the surrounding areas. Add the postcode when you book and we will confirm timings.")] + COMMON_FAQ[2:3],
      f"Property inspection reports in {nm}", f"Book an inspection in {nm}", f"Book an inspection in {nm}", "Send the address and who the report is for.", f"Inspection report, {nm}")

groups = "".join(
    f'<section class="section{" alt" if i % 2 else ""}"><div class="wrap"><h2>{g}</h2><div class="grid g3">' +
    "".join(f'<a class="card area-card" href="property-maintenance-{t["slug"]}/"><h3>{t["name"]}</h3><p>All of {t["name"]} and nearby</p></a>' for t in TOWNS if t["group"] == g) +
    "</div></div></section>" for i, g in enumerate(GROUP_ORDER))
hub = head("Areas We Cover | Property Inspections UK", "Property repairs, maintenance and landlord services across the UK. Find your town or city, or call 0333 360 6113 to check we cover you.", "areas/", [SCHEMA_BIZ])
hub += header("areas/") + f"""
<section class="page-hero"><div class="wrap"><p class="crumbs"><a href="index.html">Home</a> / Areas</p><h1>Areas we cover</h1>
<p class="lead">We work across the UK. These pages give local detail for the towns and cities we're asked about most. If yours isn't listed, ask. We may still be able to help.</p>
<div class="cta-row" style="margin-top:1.5rem"><a class="btn btn-primary" href="index.html#quote">Get a free quote</a><a class="btn btn-ghost on-dark" href="tel:{TEL}">{PHONE}</a></div></div></section>{groups}""" + footer()
os.makedirs(os.path.join(OUT, "areas"), exist_ok=True)
write("areas/index.html", rebase(hub))

# ---------------------------------------------------------------- GUIDES (BLOG)
from blog import POSTS
def post_page(po):
    path = f"blog/{po['slug']}/"
    schema = [SCHEMA_BIZ, {"@context": "https://schema.org", "@type": "Article", "headline": po["h1"], "description": po["desc"],
        "datePublished": po["date"], "dateModified": po["date"], "mainEntityOfPage": f"{SITE}/{path}",
        "author": {"@id": SITE + "/#business"}, "publisher": {"@id": SITE + "/#business"}, "image": SITE + "/img/og.png"}]
    pg = head(po["title"], po["desc"], path, schema)
    pg += header() + f'''
<section class="page-hero"><div class="wrap narrow"><p class="crumbs"><a href="index.html">Home</a> / <a href="blog/">Guides</a> / {html.escape(po["h1"].split(":")[0])}</p><h1>{html.escape(po["h1"])}</h1><p class="lead">{html.escape(po["lead"])}</p></div></section>
<section class="section"><div class="wrap narrow prose">{po["body"]}
<p class="note-date" style="color:var(--muted);font-size:.9rem">Published {po["date"]}. Written by Property Inspections UK. General guidance, not legal advice.</p>
<div class="cta-row" style="margin-top:1.5rem"><a class="btn btn-primary" href="index.html#quote">Get a free quote</a><a class="btn btn-ghost" href="tel:{TEL}">{PHONE}</a></div></div></section>''' + footer()
    return pg
for po in POSTS:
    os.makedirs(os.path.join(OUT, "blog", po["slug"]), exist_ok=True)
    write(f"blog/{po['slug']}/index.html", rebase(post_page(po), 2))
cards = "".join(f'<a class="card area-card" href="blog/{po["slug"]}/"><h3>{html.escape(po["h1"])}</h3><p>{html.escape(po["desc"])}</p></a>' for po in POSTS)
bi = head("Guides: Property Inspection Reports | Inspections UK", "Plain guides to property inspection reports, condition reports and void property inspections for letting agents, landlords and solicitors.", "blog/", [SCHEMA_BIZ])
bi += header() + f'''
<section class="page-hero"><div class="wrap"><p class="crumbs"><a href="index.html">Home</a> / Guides</p><h1>Guides</h1><p class="lead">Practical guides on property inspections for letting agents, landlords and solicitors.</p></div></section>
<section class="section"><div class="wrap"><div class="grid g3">{cards}</div></div></section>''' + footer()
os.makedirs(os.path.join(OUT, "blog"), exist_ok=True)
write("blog/index.html", rebase(bi))

# ---------------------------------------------------------------- misc
pages = ["", "property-inspection-reports.html", "inspection-reports-for-letting-agents.html", "inspection-reports-for-solicitors.html", "landlords.html", "commercial.html", "privacy.html", "areas/", "blog/"] + [x for x,*_ in SERVICE_PAGES] + LOC_PAGES + [f"blog/{po['slug']}/" for po in POSTS] + [f"property-maintenance-{t['slug']}/" for t in TOWNS]
write("sitemap.xml", '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + "".join(f"<url><loc>{SITE}/{clean(p)}</loc></url>\n" for p in pages) + "</urlset>\n")
write("robots.txt", f"User-agent: *\nAllow: /\nDisallow: /thank-you\nDisallow: /thank-you.html\nDisallow: /admin\n\nSitemap: {SITE}/sitemap.xml\n")
write("site.webmanifest", json.dumps({"name": "Property Inspections UK", "short_name": "Inspections UK", "start_url": "/", "display": "standalone", "background_color": "#FFF7EC", "theme_color": "#0B1B3A", "icons": [{"src": "img/icon-192.png", "sizes": "192x192", "type": "image/png"}, {"src": "img/icon-512.png", "sizes": "512x512", "type": "image/png"}]}, indent=2))
print("ok")
