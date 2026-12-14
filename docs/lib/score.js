/* Shared by the collector (Node) and the dashboard (browser).
   extract() reads a posting and pulls out the features that matter.
   score() turns those features into a 0-100 fit number plus the reasons. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.JobScore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- role families ----------
  // Order matters: first match wins. "strong" families survive the soft exclusions.
  const FAMILIES = [
    { k: 'production', label: 'Production', w: 32, strong: true, t: /\bproduction (graphic )?(designer|artist)\b|\bprepress\b|\bretouch(er|ing)\b|\bmechanical artist\b/ },
    { k: 'brand', label: 'Brand and identity', w: 50, strong: true, t: /^(?=.*\b(brand|branding|identity)\b)(?=.*\b(design|designer|designers)\b)/ },
    { k: 'motion', label: 'Motion', w: 48, strong: true, t: /\bmotion\b.*\b(design|designer|graphics?|artist)\b|\b(design|designer)\b.*\bmotion\b|\banimators?\b|\b(2d|3d|motion|character|cel)\s+animation\b|\banimation (designer|artist|director|lead)\b/ },
    { k: 'packaging', label: 'Packaging', w: 48, strong: true, t: /\bpackag(e|ing)\b.*\bdesign|\bdesign.*\bpackag(e|ing)\b/ },
    { k: 'cmf', label: 'Color and materials', w: 44, strong: true, t: /\bcmf\b|\bcolou?r\b.*\bdesign|\bdesign.*\bcolou?r\b/ },
    { k: 'product', label: 'Product and UI', w: 28, strong: false, t: /\b(ux|ui|user experience|user interface|interaction|product)\b.*\bdesign|\bdesign(er)?\b.*\b(ux|ui)\b/ },
    { k: 'experiential', label: 'Experiential and environmental', w: 42, strong: true, t: /\bexperiential\b.*\bdesign|\bdesign.*\bexperiential\b|\benvironmental graphic|\bexhibit(ion|s)? design|\begd\b|\bspatial design|\b(wayfinding|signage)\b.*\bdesign|\bdesign.*\b(wayfinding|signage)\b/ },
    { k: 'graphic', label: 'Graphic and visual', w: 47, strong: true, t: /\b(graphic|graphics|visual|communications?) design|\bgraphic artist\b/ },
    { k: 'type', label: 'Type', w: 46, strong: true, t: /\b(type|typeface|font|lettering)\b.*\bdesign/ },
    { k: 'artdirection', label: 'Art direction', w: 42, strong: true, t: /\bart direct(or|ion)\b|\b(creative|design) director\b/ },
    { k: 'illustration', label: 'Illustration', w: 38, strong: true, t: /\billustrat(or|ion)\b/ },
    { k: 'creativetech', label: 'Creative technology', w: 34, strong: true, t: /\b(creative|design) technolog(ist|y)\b/ },
    { k: '3d', label: '3D', w: 34, strong: false, t: /\b3d\b.*\b(design|designer|artist|generalist)\b/ },
    { k: 'digital', label: 'Digital and marketing', w: 40, strong: false, t: /\b(digital|web|interactive|marketing|creative|multimedia|social|presentation|email|campaign|editorial|publication|print|retail|studio|integrated|multidisciplinary)\b.*\bdesign(er)?\b|\bdesigner\b.*\b(marketing|digital|creative|social|web)\b/ },
    { k: 'gameart', label: 'Game and concept art', w: 30, strong: false, t: /\b(ui|2d|concept) artist\b|\bvisual development\b/ },
    { k: 'video', label: 'Video', w: 22, strong: false, t: /\bvideo (editor|producer)\b|\bvideographer\b/ },
    { k: 'industrial', label: 'Industrial design', w: 20, strong: false, t: /\bindustrial design/ },
    { k: 'general', label: 'Designer', w: 36, strong: false, t: /\bdesigner\b|\bdesign (intern|fellow|apprentice|associate|assistant)\b/ },
    { k: 'adjacent', label: 'Design adjacent', w: 16, strong: false, t: /\b(design|creative|studio)\b.*\b(producer|strategist|manager|coordinator|operations|researcher|lead)\b/ }
  ];
  const FAMILY_BY_KEY = Object.fromEntries(FAMILIES.map(f => [f.k, f]));

  // Never a fit, whatever else the title says.
  const HARD_EXCLUDE = /\b(engineer(s|ing)?|developer|programmer|scientist|instructional|interiors?|kitchen|landscape|architect(s|ural)?|sales|curriculum|learning|nurse|technician|drafter|estimator|recruiter|attorney|accountant|hair|salon|nail|floral|cake|lash)\b/;
  // "Designer" jobs from other trades. Only applied to the weaker families.
  const SOFT_WORDS = ['lighting', 'sound', 'audio', 'game', 'games', 'gameplay', 'level', 'narrative', 'quest', 'combat', 'economy', 'systems?', 'mechanical', 'electrical', 'civil', 'structural', 'piping', 'hvac', 'plumbing', 'hardware', 'asic', 'rtl', 'fpga', 'analog', 'circuit', 'pcb', 'cad', 'solutions?', 'network', 'database', 'data', 'process', 'tooling', 'mold', 'automation', 'controls?', 'substation', 'transmission', 'roadway', 'bridge', 'fire', 'telecom', 'fiber', 'osp', 'fashion', 'apparel', 'textile', 'knitwear', 'footwear', 'handbag', 'jewell?ery', 'accessories', 'garment', 'technical', 'revit', 'bim', 'steel', 'truss', 'cabinet', 'millwork', 'window', 'door', 'pool', 'irrigation', 'utility', 'power', 'rf', 'optical', 'chip', 'silicon', 'verification', 'physical', 'logic', 'service', 'organi[sz]ational', 'org', 'conversation(al)?', 'prompt', 'job', 'benefits', 'event', 'wedding', 'permit', 'instrument', 'electrical', 'solar', 'closet', 'bath', 'home', 'flooring', 'security', 'cloud', 'software', 'web3', 'crypto'];
  const SOFT_EXCLUDE = new RegExp('\\b(' + SOFT_WORDS.join('|') + ')\\b[^,;|()]*\\bdesign(er|ers)?\\b');

  function cleanTitle(title) {
    return String(title || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9,;|()\/+\- ]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function roleFamily(title) {
    const t = cleanTitle(title);
    if (!t || HARD_EXCLUDE.test(t)) return null;
    for (const f of FAMILIES) {
      if (!f.t.test(t)) continue;
      if (!f.strong && SOFT_EXCLUDE.test(t)) return null;
      return f.k;
    }
    return null;
  }

  // ---------- level ----------
  function level(title) {
    const t = cleanTitle(title);
    if (/\b(intern|interns|internship|co-?op|apprentice|apprenticeship|fellow|fellowship|trainee)\b/.test(t)) return 'intern';
    const assoc = /\bassociate\b/.test(t);
    if (/\b(vp|vice president|head of|chief|principal|executive|group)\b/.test(t)) return 'director';
    if (/\bdirector\b/.test(t) && !/\bart director\b/.test(t)) return assoc ? 'senior' : 'director';
    if (/\b(senior|sr|lead|staff|manager|supervisor|iii|iv)\b/.test(t)) return 'senior';
    if (/\bart director\b/.test(t)) return assoc || /\b(junior|jr)\b/.test(t) ? 'mid' : 'senior';
    if (/\b(junior|jr|entry[- ]level|assistant|associate|i)\b/.test(t)) return 'junior';
    return 'mid';
  }

  // ---------- location ----------
  const CLOSE_TOWNS = ['cambridge', 'somerville', 'brookline', 'newton', 'watertown', 'waltham', 'medford', 'arlington', 'belmont', 'quincy', 'allston', 'brighton', 'charlestown', 'needham', 'lexington', 'woburn', 'burlington', 'malden', 'everett', 'chelsea', 'dedham', 'wellesley', 'winchester', 'braintree', 'natick', 'milton', 'revere', 'melrose', 'stoneham', 'wakefield', 'bedford', 'concord', 'weston', 'lincoln', 'canton', 'norwood', 'lynn', 'saugus', 'reading', 'westwood', 'randolph', 'framingham', 'wayland', 'sudbury', 'acton', 'littleton', 'wilmington', 'billerica', 'peabody', 'danvers', 'salem', 'marblehead', 'beverly', 'hingham', 'weymouth', 'walpole', 'sharon', 'winthrop', 'east boston', 'dorchester', 'jamaica plain', 'roxbury', 'seaport'];
  const CLOSE_RE = new RegExp('\\b(' + CLOSE_TOWNS.join('|') + ')\\b', 'i');
  const MA_RE = /\bMA\b|massachusetts|\bMass\b/;
  // Rest of New England: state codes must be capitals (so the word "me" is not Maine), names can be any case.
  const REGION_RE = { test: s => /\b(MA|RI|NH|ME|VT|CT)\b/.test(s) || /massachusetts|rhode island|new hampshire|maine|vermont|connecticut|new england|\bprovidence\b|\bworcester\b|\bpawtucket\b/i.test(s) };
  const REMOTE_RE = /\b(remote|anywhere|distributed|work from home|wfh|telecommute|virtual)\b/i;
  const US_RE = /\b(us|usa|u\.s\.a?\.?|united states|america|americas|north america|worldwide|global|anywhere|international|est|edt|eastern)\b/i;
  const FOREIGN_RE = /\b(uk|u\.k\.|united kingdom|england|scotland|ireland|europe|european|emea|eu|germany|france|spain|portugal|netherlands|belgium|italy|poland|romania|ukraine|sweden|norway|denmark|finland|switzerland|austria|czech|hungary|greece|turkey|israel|india|pakistan|apac|asia|china|japan|korea|singapore|philippines|indonesia|vietnam|thailand|australia|new zealand|latam|latin america|south america|brazil|mexico|argentina|colombia|chile|canada|africa|nigeria|kenya|south africa|egypt|uae|dubai)\b/i;

  // tier order, best to worst
  const TIERS = ['remote', 'boston', 'region', 'unknown', 'relocate'];
  const TIER_LABEL = { remote: 'Remote', boston: 'Boston area', region: 'New England', unknown: 'Location not listed', relocate: 'Elsewhere' };

  function oneLocTier(loc) {
    const s = String(loc || '').trim();
    if (!s) return 'unknown';
    if (/\bboston\b/i.test(s) && !/boston,?\s*(uk|england|lincolnshire)/i.test(s)) return 'boston';
    if (CLOSE_RE.test(s) && MA_RE.test(s)) return 'boston';
    if (REGION_RE.test(s)) return 'region';
    return 'relocate';
  }

  // locs: array of location strings. remote: true/false/null. Returns {tier, remoteElsewhere}
  function locationTier(locs, remote) {
    const list = (Array.isArray(locs) ? locs : [locs]).map(s => String(s || '').trim()).filter(Boolean);
    let best = list.length ? 'relocate' : 'unknown';
    let remoteElsewhere = false;
    const rank = t => TIERS.indexOf(t);
    const consider = t => { if (rank(t) < rank(best)) best = t; };
    const joined = list.join(' | ');
    const saysRemote = remote === true || REMOTE_RE.test(joined);
    if (saysRemote) {
      // Remote, but is someone in the US eligible?
      const restrict = list.filter(s => !/^\s*(remote|anywhere|worldwide|global)\s*$/i.test(s)).join(' | ');
      const usOk = !restrict || US_RE.test(restrict) || MA_RE.test(restrict) || /\b[A-Z]{2}\b/.test(restrict.replace(/\b(UK|EU|EMEA|APAC|UAE|LATAM)\b/g, '')) && !FOREIGN_RE.test(restrict);
      if (usOk || !FOREIGN_RE.test(restrict)) consider('remote');
      else remoteElsewhere = true;
    }
    for (const s of list) {
      if (REMOTE_RE.test(s) && oneLocTier(s) === 'relocate') continue; // "Remote - Europe" handled above
      consider(oneLocTier(s));
    }
    if (best !== 'relocate') remoteElsewhere = false;
    return { tier: best, remoteElsewhere };
  }

  // ---------- pay ----------
  const NUM = '(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)';
  const PAY_RE = new RegExp('(?:\\$|usd\\s?)\\s?' + NUM + '\\s?(k\\b)?(?:\\s?(?:-|–|—|to)\\s?(?:\\$|usd\\s?)?\\s?' + NUM + '\\s?(k\\b)?)?(?:\\s?(?:\\/|per|an|a)\\s?(hour|hr|year|yr|annum|month|mo|week|wk|day))?', 'gi');
  const HOURS = { hour: 1, year: 2080, month: 2080 / 12, week: 40, day: 8 };
  function normPeriod(p) {
    p = String(p || '').toLowerCase();
    if (/^(hour|hr|hourly)/.test(p)) return 'hour';
    if (/^(year|yr|annum|annual|yearly)/.test(p)) return 'year';
    if (/^(month|mo)/.test(p)) return 'month';
    if (/^(week|wk)/.test(p)) return 'week';
    if (/^(day|daily)/.test(p)) return 'day';
    return null;
  }
  function payFromNumbers(min, max, period, text) {
    min = Number(min) || 0; max = Number(max) || 0;
    if (!min && !max) return null;
    if (!min) min = max; if (!max) max = min;
    if (max < min) { const t = min; min = max; max = t; }
    let p = normPeriod(period);
    if (!p) p = max >= 15000 ? 'year' : (max <= 400 ? 'hour' : null);
    if (!p) return null;
    const hMin = min / HOURS[p], hMax = max / HOURS[p];
    if (hMax < 7 || hMin > 400) return null; // not a believable wage
    return { min, max, period: p, hourlyMin: Math.round(hMin * 100) / 100, hourlyMax: Math.round(hMax * 100) / 100, text: text || formatPay(min, max, p) };
  }
  function formatPay(min, max, p) {
    const f = n => p === 'hour' ? '$' + (Math.round(n * 100) / 100) : p === 'year' ? '$' + Math.round(n / 1000) + 'k' : '$' + Math.round(n).toLocaleString('en-US');
    const unit = { hour: '/hr', year: '/yr', month: '/mo', week: '/wk', day: '/day' }[p];
    return (min === max ? f(min) : f(min) + ' to ' + f(max)) + unit;
  }
  // Pull the first believable wage out of free text.
  function parsePay(text) {
    const s = String(text || '');
    if (!s) return null;
    PAY_RE.lastIndex = 0;
    let m;
    while ((m = PAY_RE.exec(s))) {
      const after = s.slice(m.index + m[0].length, m.index + m[0].length + 14).toLowerCase();
      if (/^\s?(m\b|mm\b|million|billion|bn\b|b\b)/.test(after)) continue;
      let a = parseFloat(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1);
      let b = m[3] ? parseFloat(m[3].replace(/,/g, '')) * (m[4] ? 1000 : 1) : a;
      if (m[4] && !m[2] && a < 1000) a *= 1000; // "$80-100k"
      let period = normPeriod(m[5]);
      if (!period) {
        if (/^\s?(hourly|an hour|per hour|\/\s?h)/.test(after)) period = 'hour';
        else if (Math.max(a, b) >= 15000) period = 'year';
        else continue; // a bare small number is not a wage
      }
      const pay = payFromNumbers(a, b, period);
      if (pay) return pay;
    }
    return null;
  }

  // ---------- interests ----------
  // Subjects rated 9 or 10 on the questionnaire (plus a few 8s), spotted by keyword in postings from the broad search.
  const INTERESTS = {
    games: /\b(video ?games?|gaming|game studio|esports?|playstation|xbox|nintendo|board games?|tabletop)\b/gi,
    music: /\b(music|musicians?|record label|synthesi[sz]ers?|synths?|guitars?|instruments)\b/gi,
    art: /\b(museums?|galler(y|ies)|contemporary art|fine art)\b/gi,
    packaging: /\bpackaging\b/gi,
    japan: /\b(japan|japanese|tokyo)\b/gi,
    cars: /\b(automotive|motorsports?|cars?|racing)\b/gi,
    furniture: /\bfurniture\b/gi,
    anime: /\b(anime|manga)\b/gi,
    electronics: /\b(consumer electronics|electronics|headphones|speakers|cameras?|3d print(ing|ers?))\b/gi,
    sneakers: /\b(sneakers?|footwear)\b/gi,
    cards: /\b(trading cards?|collectibles?|tcg|toys?)\b/gi,
    fashion: /\b(streetwear|fashion|apparel|eyewear|sunglasses)\b/gi,
    beauty: /\b(fragrances?|perfume|skincare|beauty|cosmetics|jewell?ery|watches)\b/gi,
    outdoors: /\b(fishing|fly fishing|outdoor gear|camping|skate(board(ing)?)?|surf(ing)?|snowboard(ing)?|ski(ing)?)\b/gi,
    drinks: /\b(craft beer|brewery|brewing|coffee|roasters?|wine|spirits|distillery|beverages?)\b/gi,
    food: /\b(snacks?|food brand|cpg|restaurants?|bakery|ice cream|cookware|kitchen)\b/gi,
    space: /\b(spaceflight|space exploration|aerospace startup|rockets?|satellites?)\b/gi
  };
  const FIELDS = {
    identity: /\b(identity|identities|brand systems?|rebrands?|logos?)\b/i,
    packaging: /\bpackaging\b/i,
    motion: /\b(motion|animation|after effects)\b/i,
    experience: /\b(experiential|exhibitions?|installations?|spatial)\b/i,
    experimental: /\b(experimental|generative|creative cod(e|ing))\b/i
  };
  const STUDIO_RE = /\b(design|branding|brand|creative|motion|animation) (studio|agency|consultancy|firm)\b/i;
  const STUDIO_TYPES = { studio: 1, agency: 1, motion: 1, experiential: 1, type: 1 };

  function count(re, s) { re.lastIndex = 0; const m = s.match(re); return m ? m.length : 0; }

  // job: {title, company, locs, remote, tags, pay, salaryText, companyType, companyTags}
  // fullText: whole description as plain text (only the collector has it)
  function extract(job, fullText) {
    const family = roleFamily(job.title);
    if (!family) return null;
    const text = String(fullText || '').slice(0, 6000);
    const head = [job.title, job.company, (job.tags || []).join(' ')].join(' ');
    const loc = locationTier(job.locs || [], job.remote);
    const pay = job.pay || parsePay(job.salaryText) || parsePay(text);
    const interests = [];
    for (const k in INTERESTS) {
      if (count(INTERESTS[k], head) >= 1 || count(INTERESTS[k], text) >= 2) interests.push(k);
    }
    for (const k of job.companyTags || []) if (INTERESTS[k] && !interests.includes(k)) interests.push(k);
    const fields = [];
    for (const k in FIELDS) if (FIELDS[k].test(head + ' ' + text)) fields.push(k);
    const studio = !!STUDIO_TYPES[job.companyType] || STUDIO_RE.test(text);
    const rating = job.companyRating >= 1 ? { n: job.companyRating, label: job.companyIndustry || '' } : null;
    return { family, level: level(job.title), tier: loc.tier, remoteElsewhere: loc.remoteElsewhere, pay: pay || null, interests, fields, studio, rating };
  }

  // ---------- score ----------
  const TIER_PTS = { remote: 30, boston: 22, region: 6, unknown: 8, relocate: -40 };
  function score(job, settings, now) {
    const f = job.f, s = settings || {}, out = [];
    let raw = 0;
    const add = (pts, why) => { if (pts) { raw += pts; out.push({ pts, why }); } };
    const fam = FAMILY_BY_KEY[f.family];
    add(fam ? fam.w : 0, (fam ? fam.label : 'Design') + ' role');
    add(TIER_PTS[f.tier], f.remoteElsewhere ? 'Remote, but not open to the US' : TIER_LABEL[f.tier]);

    // A company on your list with a rated industry uses your rating. Anything else falls back to subject keywords.
    let ipts = 0;
    if (f.rating) { ipts = (f.rating.n - 5) * 3; add(ipts, 'You rated ' + (f.rating.label || 'this industry') + ' ' + f.rating.n + ' out of 10'); }
    else { ipts = Math.min(18, f.interests.length * 6); add(ipts, 'Subject you care about: ' + f.interests.join(', ')); }
    add(Math.min(9, f.fields.length * 3), 'Mentions ' + f.fields.join(', '));
    add(f.studio ? 8 : 0, 'Studio or agency');
    add(job.fromMaster ? 6 : 0, 'On your company list');
    const interesting = ipts >= 12 || (ipts >= 6 && f.studio);

    const floor = Number(s.floor) || 0;
    let payOk = false;
    if (floor && f.pay) {
      if (f.pay.hourlyMax < floor) add(interesting ? -6 : -25, 'Pays under your floor' + (interesting ? ', kept up for the subject' : ''));
      else if (f.pay.hourlyMin >= floor) { payOk = true; add(8, 'Pays at or above your floor'); }
      else { payOk = true; add(3, 'Pay range reaches your floor'); }
    }
    if (f.level === 'junior') add(payOk || interesting ? -4 : -16, payOk ? 'Junior title, pay is fine' : interesting ? 'Junior title, interesting subject' : 'Junior title');
    else if (f.level === 'senior') add(-14, 'Senior title');
    else if (f.level === 'director') add(-30, 'Director level title');
    else if (f.level === 'intern') add(-35, 'Internship');

    const t = Date.parse(job.posted || job.firstSeen || '') || 0;
    if (t) {
      const days = ((now || Date.now()) - t) / 864e5;
      add(days <= 3 ? 6 : days <= 7 ? 4 : days <= 14 ? 2 : 0, 'Posted recently');
    }
    return { score: Math.max(0, Math.min(100, Math.round(raw / 1.25))), reasons: out, interesting };
  }

  return { FAMILIES, FAMILY_BY_KEY, TIERS, TIER_LABEL, roleFamily, level, locationTier, parsePay, payFromNumbers, formatPay, extract, score, cleanTitle };
});
