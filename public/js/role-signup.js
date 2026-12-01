// "Count me in" box on every Work form (/app/forms/).
// Saves interest in a role to work_lineup. No pay, no promise. Shows how many signed up.
(function () {
  var ROLES = {
    "Spread the word": "spread", "Community organizer": "organizer",
    "Checker": "checker", "Jury": "jury", "Signer": "signer", "Moderator": "moderator", "Support": "support",
    "Host": "host", "Keeper": "keeper", "Auditor": "auditor", "Filings": "filings",
    "Bounty hunter": "bounty", "Coder": "coder", "Course maker": "course"
  };
  var page = location.pathname.split("/").pop().replace(".html", "");
  var FIXED = { spread: "Spread the word", organizer: "Community organizer", bounty: "Bounty hunter", coder: "Coder", course: "Course maker" };
  function roleName() {
    if (FIXED[page]) return FIXED[page];
    var k = document.getElementById("kind");
    return k && ROLES[k.value] ? k.value : null;
  }

  var note = document.querySelector(".viewonly");
  if (!note) return;
  var box = document.createElement("div");
  box.className = "countin";
  box.innerHTML = '<div class="ci-text"><b class="ci-h"></b><span class="ci-s"></span></div><div class="ci-act"></div>';
  note.parentNode.insertBefore(box, note.nextSibling);
  var h = box.querySelector(".ci-h"), s = box.querySelector(".ci-s"), act = box.querySelector(".ci-act");

  var cfg = window.DANDELIONS_CONFIG || {}, db = null, user = null, fips = null, mine = {}, counts = null, busy = false;
  var signedIn = false;
  try { for (var i = 0; i < localStorage.length; i++) if (/^sb-.*-auth-token$/.test(localStorage.key(i))) signedIn = true; } catch (e) {}

  function countLine(key) {
    if (!counts) return "";
    var c = (counts.county || {})[key] || 0, a = (counts.all || {})[key] || 0;
    if (!a) return "Be the first to sign up.";
    var p = function (n) { return n === 1 ? "1 person" : n + " people"; };
    return fips ? p(c) + " in your county, " + p(a) + " in all." : p(a) + " signed up so far.";
  }
  function draw() {
    var name = roleName(), key = name && ROLES[name];
    if (!key) { box.hidden = true; return; }
    box.hidden = false;
    var line = countLine(key);
    if (!signedIn) {
      h.textContent = "Want to do this? Count yourself in.";
      s.textContent = "Sign up for Dandelions first. It's free. " + line;
      act.innerHTML = '<a class="btn" href="/#signup">Sign up</a>';
      return;
    }
    if (mine[key]) {
      h.textContent = "You're signed up as " + name + ".";
      s.textContent = "You're on the list for when it opens. No pay yet. " + line;
      act.innerHTML = '<button class="btn ghost small" type="button">Take me off</button>';
    } else {
      h.textContent = "Want to do this? Count yourself in.";
      s.textContent = "It saves your name for this role so we know who's ready when it opens. No pay or promise yet. " + line;
      act.innerHTML = '<button class="btn" type="button">Count me in</button>';
    }
    act.querySelector("button").addEventListener("click", function () { toggle(key); });
  }
  function toggle(key) {
    if (!db || !user || busy) return;
    busy = true;
    var on = !mine[key];
    var q = on ? db.from("work_lineup").insert({ member_id: user.id, position: key })
               : db.from("work_lineup").delete().eq("member_id", user.id).eq("position", key);
    q.then(function (r) {
      busy = false;
      if (r.error && !(on && r.error.code === "23505")) { s.textContent = "That didn't save. Try again in a moment."; return; }
      mine[key] = on;
      if (counts) {
        ["county", "all"].forEach(function (w) { if (w === "county" && !fips) return; counts[w] = counts[w] || {}; counts[w][key] = Math.max(0, (counts[w][key] || 0) + (on ? 1 : -1)); });
      }
      draw();
    });
  }
  function loadCounts() {
    return db.rpc("role_signup_counts", { p_county: fips || "" }).then(function (r) { if (!r.error) counts = r.data; });
  }

  var k = document.getElementById("kind");
  if (k) k.addEventListener("change", draw);
  draw();
  if (!window.supabase || !cfg.supabaseUrl) return;
  db = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);
  db.auth.getSession().then(function (res) {
    var session = res.data && res.data.session;
    signedIn = !!session;
    if (!session) return loadCounts().then(draw);
    user = session.user;
    return Promise.all([
      db.from("members").select("county_fips").eq("id", user.id).maybeSingle(),
      db.from("work_lineup").select("position").eq("member_id", user.id)
    ]).then(function (out) {
      fips = out[0].data && out[0].data.county_fips;
      (out[1].data || []).forEach(function (x) { mine[x.position] = true; });
      return loadCounts();
    }).then(draw);
  });
})();
