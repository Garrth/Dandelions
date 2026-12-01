(function () {
  var cfg = window.DANDELIONS_CONFIG || {};
  var db = window.supabase ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey) : null;

  function $(id) { return document.getElementById(id); }
  function fmt(n) { return Number(n).toLocaleString("en-US"); }
  function store(key, value) {
    try {
      if (value === undefined) return JSON.parse(localStorage.getItem(key) || "null");
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) { return null; }
  }
  function getJSON(url) {
    return fetch(url).then(function (r) { if (!r.ok) throw new Error(url); return r.json(); });
  }

  // Remember a referral code from a link like dandelions.lol/?ref=abc123
  var ref = new URLSearchParams(location.search).get("ref");
  if (ref && /^[a-z0-9]{4,16}$/i.test(ref)) store("dandelions_ref", ref.toLowerCase());

  // Remember where someone first came from, like dandelions.lol/?src=tiktok
  var src = (new URLSearchParams(location.search).get("src") || "").toLowerCase();
  if (/^[a-z0-9_-]{1,40}$/.test(src) && !store("dandelions_src")) store("dandelions_src", src);

  // Total pledges in the hero, shown once there's a meaningful number
  if (db) {
    db.rpc("pledge_total").then(function (res) {
      if (!res.error && res.data >= 25) {
        $("hero-count").textContent = fmt(res.data);
        $("hero-count-wrap").hidden = false;
      }
    });
  }

  // Picks from the old to-do list, if this browser has any, still go along with the sign-up.
  var picks = store("dandelions_picks") || [];

  // ---------- County map ----------
  var STAGES = ["No pledges yet", "Seed", "Sprout", "Bloom", "Puffball"];
  var GOALS = [[0.01, "Sprout"], [0.05, "Bloom"], [0.10, "Puffball"]];
  var counties = {}, pledges = {}, paths = {}, selected = null;
  var zipMap = null;

  function stageOf(fips) {
    var c = counties[fips], p = pledges[fips] || 0;
    if (!c || p === 0) return 0;
    var pct = p / c[2];
    return pct < 0.01 ? 1 : pct < 0.05 ? 2 : pct < 0.10 ? 3 : 4;
  }

  function showCounty(fips) {
    var c = counties[fips];
    if (!c) return false;
    var p = pledges[fips] || 0, pop = c[2], st = stageOf(fips), pct = p / pop;
    if (selected && paths[selected]) paths[selected].classList.remove("sel");
    selected = fips;
    if (paths[fips]) { paths[fips].classList.add("sel"); paths[fips].parentNode.appendChild(paths[fips]); }
    $("area-where").textContent = c[0] + ", " + c[1] + ":";
    var next = "";
    if (p === 0) next = "No one yet. Be the first to plant a seed.";
    else {
      next = STAGES[st] + ", " + fmt(p) + (p === 1 ? " Dandelion" : " Dandelions") + " (" + (pct < 0.0001 ? "under 0.01" : (pct * 100).toFixed(2)) + "%).";
      for (var g = 0; g < GOALS.length; g++) {
        var need = Math.ceil(pop * GOALS[g][0]);
        if (p < need) { next += " " + fmt(need - p) + " more to reach " + GOALS[g][1] + "."; break; }
      }
    }
    $("area-stat").textContent = next;
    return true;
  }

  function ringPath(ring) {
    var d = "";
    for (var i = 0; i < ring.length; i++) d += (i ? "L" : "M") + ring[i][0].toFixed(1) + "," + ring[i][1].toFixed(1);
    return d + "Z";
  }
  function geomPath(g) {
    if (!g) return "";
    if (g.type === "MultiLineString") {
      return g.coordinates.map(function (l) { return l.map(function (p, i) { return (i ? "L" : "M") + p[0].toFixed(1) + "," + p[1].toFixed(1); }).join(""); }).join("");
    }
    var polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
    return polys.map(function (p) { return p.map(ringPath).join(""); }).join("");
  }

  var countsReady = db
    ? db.rpc("county_counts").then(function (res) { (res.data || []).forEach(function (r) { pledges[r.county_fips] = Number(r.pledges); }); })
    : Promise.resolve();

  // The front page map shows only the 9 Bay Area counties, each in its own bright color.
  // Sign-up counts go on each county once it has SHOW_COUNT_AT or more.
  var BAY = {
    "06097": ["Sonoma", "#ffd21a"], "06055": ["Napa", "#ff8a3d"], "06095": ["Solano", "#8fd17f"],
    "06041": ["Marin", "#36b37e"], "06013": ["Contra Costa", "#ffb21a"], "06075": ["SF", "#ff5d8f"],
    "06001": ["Alameda", "#5cc8ff"], "06081": ["San Mateo", "#b98cff"], "06085": ["Santa Clara", "#ff7a59"]
  };
  var LABEL_NUDGE = { "06075": [-0.085, 0.01], "06081": [-0.02, 0], "06041": [-0.01, 0.02], "06013": [0.02, 0] };
  var SHOW_COUNT_AT = 10;

  function ringArea(r) { var a = 0; for (var i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return a / 2; }
  function labelPoint(geom) {
    var polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates, best = null, bestA = 0;
    polys.forEach(function (p) { var a = Math.abs(ringArea(p[0])); if (a > bestA) { bestA = a; best = p[0]; } });
    var x = 0, y = 0; best.forEach(function (pt) { x += pt[0]; y += pt[1]; });
    return [x / best.length, y / best.length];
  }

  Promise.all([getJSON("/data/us-counties.json"), getJSON("/data/counties.json"), countsReady]).then(function (res) {
    var us = res[0];
    counties = res[1];
    var svg = $("map"), ns = "http://www.w3.org/2000/svg";
    svg.innerHTML = "";
    var g = document.createElementNS(ns, "g"), labels = document.createElementNS(ns, "g");
    var minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    topojson.feature(us, us.objects.counties).features.forEach(function (f) {
      var id = f.id, bay = BAY[id];
      if (!bay) return;
      var p = document.createElementNS(ns, "path");
      p.setAttribute("d", geomPath(f.geometry));
      p.setAttribute("class", "c bay");
      p.style.fill = bay[1];
      p.setAttribute("tabindex", "0");
      p.setAttribute("role", "button");
      p.setAttribute("aria-label", bay[0] + " County");
      p.addEventListener("click", function () { showCounty(id); });
      p.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); showCounty(id); } });
      paths[id] = p;
      g.appendChild(p);
      (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates).forEach(function (poly) {
        poly[0].forEach(function (pt) { if (pt[0] < minX) minX = pt[0]; if (pt[0] > maxX) maxX = pt[0]; if (pt[1] < minY) minY = pt[1]; if (pt[1] > maxY) maxY = pt[1]; });
      });
      var lp = labelPoint(f.geometry);
      var t = document.createElementNS(ns, "text");
      t.setAttribute("data-id", id);
      t.setAttribute("x", lp[0].toFixed(2));
      t.setAttribute("y", lp[1].toFixed(2));
      t.setAttribute("class", "bay-name");
      t.textContent = bay[0];
      var n = pledges[id] || 0;
      if (n >= SHOW_COUNT_AT) {
        var ts = document.createElementNS(ns, "tspan");
        ts.setAttribute("x", t.getAttribute("x")); ts.setAttribute("dy", "1.15em"); ts.setAttribute("class", "bay-count");
        ts.textContent = fmt(n);
        t.appendChild(ts);
      }
      labels.appendChild(t);
    });
    svg.appendChild(g);
    svg.appendChild(labels);
    var W = maxX - minX, pad = W * 0.03;
    svg.style.setProperty("--fs", (W * 0.045).toFixed(2) + "px");
    svg.style.setProperty("--fc", (W * 0.06).toFixed(2) + "px");
    svg.style.setProperty("--sw", (W * 0.004).toFixed(3) + "px");
    Array.prototype.forEach.call(labels.childNodes, function (t) {
      var nd = LABEL_NUDGE[t.getAttribute("data-id")];
      if (!nd) return;
      var x = (+t.getAttribute("x") + nd[0] * W).toFixed(2);
      t.setAttribute("x", x); t.setAttribute("y", (+t.getAttribute("y") + nd[1] * W).toFixed(2));
      if (t.firstElementChild) t.firstElementChild.setAttribute("x", x);
    });
    svg.setAttribute("viewBox", (minX - pad).toFixed(1) + " " + (minY - pad).toFixed(1) + " " + (maxX - minX + 2 * pad).toFixed(1) + " " + (maxY - minY + 2 * pad).toFixed(1));
    var savedZip = store("dandelions_zip");
    if (savedZip) { $("area-zip").value = savedZip; findZip(savedZip); }
  }).catch(function () {
    $("map").innerHTML = '<text x="480" y="310" text-anchor="middle" fill="currentColor" font-size="20">The map couldn\'t load. Try refreshing the page.</text>';
  });

  function loadZips() {
    if (!zipMap) zipMap = getJSON("/data/zip-county.json");
    return zipMap;
  }

  function findZip(zip) {
    return loadZips().then(function (zips) {
      var fips = zips[zip];
      if (fips && showCounty(fips)) return fips;
      $("area-where").textContent = "We couldn't find a county for that ZIP code.";
      $("area-stat").textContent = "Try tapping your county on the map.";
      return null;
    });
  }

  $("area-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var z = $("area-zip").value.trim();
    if (!/^\d{5}$/.test(z)) { $("area-where").textContent = "Enter a 5 digit ZIP code."; $("area-stat").textContent = ""; return; }
    findZip(z);
  });

  // ---------- Pledge ----------
  var form = $("pledge-form"), msg = $("p-msg"), go = form.querySelector(".go");
  var Bot = window.BotCheck, botEl = $("p-bot");
  if (Bot) Bot.mount(botEl);

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var email = $("p-email").value.trim();
    var zip = $("p-zip").value.trim();
    if ($("p-website").value) { form.hidden = true; $("sent").hidden = false; return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { msg.textContent = "Enter a valid email address."; return; }
    if (!/^\d{5}$/.test(zip)) { msg.textContent = "Enter a 5 digit ZIP code."; return; }
    if (!$("p-age").checked) { msg.textContent = "You need to be 18 or older to sign up."; return; }
    if (!$("p-agree").checked) { msg.textContent = "Check the \u201cI'm in\u201d box to continue."; return; }
    if (!db) { msg.textContent = "Sign-ups aren't working right now. Please try again later."; return; }

    go.disabled = true;
    msg.textContent = "Sending...";
    store("dandelions_zip", zip);

    Promise.all([loadZips().catch(function () { return {}; }), Bot ? Bot.token(botEl) : undefined]).then(function (got) {
      var zips = got[0];
      return db.auth.signInWithOtp({
        email: email,
        options: {
          captchaToken: got[1] || undefined,
          emailRedirectTo: location.origin + "/welcome.html",
          data: {
            zip: zip,
            county_fips: zips[zip] || null,
            age_confirmed: true,
            referred_by: store("dandelions_ref"),
            source: store("dandelions_src"),
            news: $("p-news") ? $("p-news").checked : false,
            picks: picks
          }
        }
      });
    }).then(function (res) {
      go.disabled = false;
      if (Bot) Bot.reset(botEl);
      if (res.error) {
        if (Bot && Bot.failed(res.error)) { msg.textContent = "We couldn't confirm you're a person. Refresh the page and try again."; return; }
        var wait = (res.error.message || "").match(/after (\d+) seconds/);
        msg.textContent = wait
          ? "We just sent you an email. You can ask for another in " + wait[1] + " seconds. The newest link is the one that works. Already signed up? Use Log in at the top of the page."
          : res.error.status === 429
          ? "Too many emails sent in the last hour. Please try again later."
          : "Something went wrong on our end. Please try again in a bit.";
        return;
      }
      msg.textContent = "";
      form.hidden = true;
      $("sent").hidden = false;
    });
  });

  // The confirm email also carries a code, for people who read their email on another device.
  $("code-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var t = $("p-code").value.replace(/\s/g, ""), cm = $("p-codemsg"), cb = $("p-codebtn");
    var email = $("p-email").value.trim();
    if (!/^\d{6,10}$/.test(t)) { cm.textContent = "Type the number from the email."; return; }
    if (!db) return;
    cb.disabled = true; cm.textContent = "Checking...";
    db.auth.verifyOtp({ email: email, token: t, type: "email" }).then(function (res) {
      if (res.error) return db.auth.verifyOtp({ email: email, token: t, type: "signup" });
      return res;
    }).then(function (res) {
      cb.disabled = false;
      if (!res.error) { location.replace("/welcome.html"); return; }
      cm.textContent = res.error.status === 429 ? "Too many tries. Wait a few minutes."
        : "That code didn't work. Use the newest email, or tap try again for a new one.";
    });
  });

  $("p-again").addEventListener("click", function () {
    $("sent").hidden = true;
    form.hidden = false;
    $("p-email").focus();
  });
})();
