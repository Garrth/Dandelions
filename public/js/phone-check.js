// Profile page: phone check (code by text or call, real numbers only) and the sign-ups counted from your link.
// The phone number itself is never shown back; only its last 4 digits.
(function () {
  var cfg = window.DANDELIONS_CONFIG || {};
  if (!window.supabase || !document.getElementById("phonecard")) return;
  var db = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  var ERR = {
    bad_phone: "That doesn't look like a US phone number. Try 10 digits, like 707 555 1234.",
    phone_taken: "That number is already on another account. One account per phone.",
    too_many: "Too many code requests today. Try again tomorrow.",
    phone_busy: "That number got too many codes today. Try again tomorrow.",
    site_busy: "Phone checks are busy today. Try again tomorrow.",
    lookup_failed: "We couldn't check that number. Try again in a minute.",
    not_a_real_phone: "That looks like an internet or prepaid number (like Google Voice). Please use a regular mobile or home phone.",
    send_failed: "The code didn't send. Check the number and try again.",
    no_request: "Ask for a new code first.",
    expired: "That code expired. Ask for a new one.",
    too_many_tries: "Too many wrong codes. Ask for a new one.",
    wrong_code: "That code isn't right."
  };

  function call(body) {
    return db.functions.invoke("phone", { body: body }).then(function (res) {
      if (!res.error) return res.data;
      var ctx = res.error.context;
      return (ctx && ctx.json ? ctx.json().catch(function () { return {}; }) : Promise.resolve({})).then(function (j) {
        var msg = ERR[j.error] || "Something went wrong. Try again in a minute.";
        if (j.error === "wrong_code" && j.triesLeft != null) msg += " " + j.triesLeft + " tries left.";
        throw new Error(msg);
      });
    });
  }
  function note(form, text) {
    var p = form.querySelector(".ph-err");
    if (!p) { p = el("p", "small ph-err"); p.style.color = "var(--warn)"; p.style.marginTop = "8px"; p.setAttribute("role", "alert"); form.appendChild(p); }
    p.textContent = text || ""; p.hidden = !text;
  }
  function showVerified(last4) {
    $("ph-title").textContent = "Phone checked";
    $("ph-chip").textContent = "Done"; $("ph-chip").className = "chip ok";
    $("ph-text").textContent = "Your phone ending in " + last4 + " is checked. Members will be able to pay you by this number. We never show it to anyone.";
    $("ph-start").hidden = true; $("ph-check").hidden = true;
  }
  function busy(form, on) { Array.prototype.forEach.call(form.querySelectorAll("button"), function (b) { b.disabled = on; }); }

  function startCode(channel) {
    var form = $("ph-start");
    if (!$("ph-num").value.trim()) { note(form, "Type your phone number first."); return; }
    note(form, ""); busy(form, true);
    call({ action: "start", phone: $("ph-num").value, channel: channel }).then(function (out) {
      if (out.status === "verified") { loadPhone(); return; }
      $("ph-sent").textContent = (out.channel === "call" ? "We're calling the phone ending in " : "We texted a code to the phone ending in ") + out.last4 + ". Type it here.";
      form.hidden = true; $("ph-check").hidden = false; $("ph-code").focus();
    }).catch(function (e) { note(form, e.message); }).then(function () { busy(form, false); });
  }
  $("ph-start").addEventListener("submit", function (e) { e.preventDefault(); startCode("sms"); });
  $("ph-call").addEventListener("click", function () { startCode("call"); });
  $("ph-again").addEventListener("click", function () { $("ph-check").hidden = true; $("ph-start").hidden = false; note($("ph-check"), ""); });
  $("ph-check").addEventListener("submit", function (e) {
    e.preventDefault();
    var form = this; note(form, ""); busy(form, true);
    call({ action: "check", code: $("ph-code").value.trim() }).then(function (out) {
      showVerified(out.last4); loadRewards();
    }).catch(function (e) { note(form, e.message); }).then(function () { busy(form, false); });
  });

  function loadPhone() {
    return db.rpc("my_phone").then(function (r) {
      var row = (r.data || [])[0];
      if (row) showVerified(row.last4);
    });
  }

  // Sign-ups counted from your link. Amounts show only once Dandelions turns them on.
  var STEP = { member_signup: "joined and checked their phone", member_id: "finished their ID check", member_first: "earned or accepted their first Dandy", business: "signed up a business" };
  function loadRewards() {
    return db.rpc("my_rewards").then(function (r) {
      var rows = r.data || [], box = $("rewards");
      if (r.error || !rows.length) { box.hidden = true; return; }
      box.textContent = "";
      var total = 0, showAmt = rows.some(function (x) { return x.amount != null; });
      rows.forEach(function (x) { total += x.amount || 0; });
      box.appendChild(el("b", null, showAmt ? total.toLocaleString("en-US") + " Dandies counted for you, locked" : rows.length + (rows.length === 1 ? " step counted for you" : " steps counted for you")));
      box.appendChild(el("p", "small muted", "Each time someone you brought in takes a step, it's counted here. They unlock after points start and your county reaches its sign-up goal."));
      var ul = el("ul", "small"); ul.style.margin = "6px 0 0"; ul.style.paddingLeft = "18px";
      var counts = {};
      rows.forEach(function (x) { counts[x.kind] = (counts[x.kind] || 0) + 1; });
      Object.keys(STEP).forEach(function (k) {
        if (counts[k]) ul.appendChild(el("li", null, counts[k] + (counts[k] === 1 ? " person " : " people ") + STEP[k]));
      });
      box.appendChild(ul);
      box.hidden = false;
    });
  }

  db.auth.getSession().then(function (res) {
    if (!res.data || !res.data.session) return;
    loadPhone(); loadRewards();
  });
})();
