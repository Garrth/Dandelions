// Wallet test page (Stellar TESTNET only): balance, send, receive, transactions and milestone projects.
// Signing happens in the member's own wallet app (Varial, formerly Freighter). This page never sees a secret key.
// Names come from our database (username and company); emails are never shown.
(function () {
  "use strict";
  var cfg = window.DANDELIONS_CONFIG || {};
  var S = window.StellarSdk, F = window.freighterApi;

  // ---- Test network settings. Change CODE to "DANDY" once the test token is reissued. ----
  var NET = {
    name: "testnet",
    passphrase: S ? S.Networks.TESTNET : "",
    horizon: "https://horizon-testnet.stellar.org",
    rpc: "https://soroban-testnet.stellar.org",
    friendbot: "https://friendbot.stellar.org",
    code: "DANDELION",
    issuer: "GBVXDO2ETBZCR5FCJPC5IBI3SKTU5GJGVFPOANSWLV6PLGACHTK5TAZZ",
    sac: "CDXBKY5FMTLZZY4YUBES3ODAGSTOQVM3YFEZAKLOMNKW2GSCWJSEHGSW",
    milestones: "CA4Y6T7M5W6BGEKJU7AQH3KCWTPNMMXCJTGQWLSQBUSVK3QP4IFP6M6B",
    // Any existing account works as the stand-in sender for read-only contract calls.
    reader: "GCMESAMYP2SMRJLU344REOQ5PRR3BZTGMHPU24LE3C6QKVJ33GW3BLRT"
  };
  var KNOWN = {};
  KNOWN[NET.issuer] = "Dandelions issuer";
  KNOWN[NET.reader] = "Dandelions distribution";
  KNOWN[NET.milestones] = "Project milestones";
  var STROOPS = 10000000n;

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function show(id, on) { $(id).hidden = !on; }
  function toast(text) {
    var t = el("div", "toast", text); t.setAttribute("role", "status");
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200);
  }
  function fail(text) { var e = $("err"); e.textContent = text; e.hidden = false; window.scrollTo(0, 0); }
  function clearErr() { $("err").hidden = true; }
  function short(a) { return a ? a.slice(0, 6) + "..." + a.slice(-4) : ""; }
  // "10000.0000000" or 10000 -> "10,000"; keeps up to 2 decimals when there are any.
  function fmt(x) {
    var n = Number(x);
    return n.toLocaleString("en-US", { maximumFractionDigits: n % 1 ? 2 : 0 });
  }
  function fromStroops(b) { return Number(b) / 1e7; }
  // "12.5" -> 125000000n, or null if it isn't a positive amount with at most 7 decimals.
  function toStroops(s) {
    s = String(s || "").replace(/,/g, "").trim();
    if (!/^\d+(\.\d{1,7})?$/.test(s)) return null;
    var parts = s.split("."), whole = BigInt(parts[0]), frac = (parts[1] || "").padEnd(7, "0");
    var v = whole * STROOPS + BigInt(frac);
    return v > 0n ? v : null;
  }
  function amountString(stroops) {
    var w = stroops / STROOPS, f = (stroops % STROOPS).toString().padStart(7, "0").replace(/0+$/, "");
    return f ? w + "." + f : String(w);
  }
  function label(info, addr) {
    if (info && info.username) return "@" + info.username;
    if (KNOWN[addr]) return KNOWN[addr];
    return short(addr);
  }

  if (!S || !window.supabase) { $("loading").textContent = "Something didn't load. Please refresh the page."; return; }
  var db = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);
  var horizon = new S.Horizon.Server(NET.horizon);
  var rpc = new S.rpc.Server(NET.rpc);
  var asset = new S.Asset(NET.code, NET.issuer);

  var me = null;        // { verified, username, display_name, company, address }
  var account = null;   // Horizon account, or null if it doesn't exist yet
  var balance = null;   // string, or null if no trustline
  var names = {};       // address -> { username, company }

  // ---------- Freighter ----------
  function freighterReady() {
    if (!F) return Promise.resolve(false);
    return F.isConnected().then(function (r) { return !!(r && r.isConnected); }).catch(function () { return false; });
  }
  function checkFreighter() {
    return F.getNetworkDetails().then(function (n) {
      if (n.error) throw new Error(n.error.message || "Varial didn't answer.");
      if (n.networkPassphrase !== NET.passphrase) throw new Error("Varial is on the wrong network. Open Varial, click the gear, then Network, and pick Test Net.");
      return F.requestAccess();
    }).then(function (r) {
      if (r.error) throw new Error(r.error.message || "Varial said no.");
      if (me.address && r.address !== me.address) throw new Error("Varial is on a different account (" + short(r.address) + "). Switch Freighter to " + short(me.address) + ".");
      return r.address;
    });
  }
  function signXdr(xdr) {
    return checkFreighter().then(function () {
      return F.signTransaction(xdr, { networkPassphrase: NET.passphrase, address: me.address });
    }).then(function (r) {
      if (r.error) throw new Error(r.error.message || "Not signed.");
      return r.signedTxXdr;
    });
  }
  // Classic payment or trustline: sign, then send to Horizon.
  function signAndSubmit(tx) {
    return signXdr(tx.toXDR()).then(function (signed) {
      return horizon.submitTransaction(S.TransactionBuilder.fromXDR(signed, NET.passphrase));
    }).catch(function (e) { throw new Error(horizonError(e)); });
  }
  function horizonError(e) {
    var codes = e && e.response && e.response.data && e.response.data.extras && e.response.data.extras.result_codes;
    if (codes) {
      var op = (codes.operations || [])[0];
      if (op === "op_underfunded") return "Not enough Dandies for that.";
      if (op === "op_no_trust") return "They haven't added Dandies to their wallet yet.";
      if (op === "op_no_destination") return "That wallet doesn't exist on the test network yet.";
      if (codes.transaction === "tx_insufficient_balance") return "Your wallet needs a little more test XLM for the fee.";
      return "The network said no (" + (op || codes.transaction) + ").";
    }
    return (e && e.message) || "Something went wrong.";
  }
  // Contract call: simulate, sign, send, then wait for the result.
  function invoke(method, args) {
    return rpc.getAccount(me.address).then(function (acct) {
      var tx = new S.TransactionBuilder(acct, { fee: "100000", networkPassphrase: NET.passphrase })
        .addOperation(new S.Contract(NET.milestones).call.apply(new S.Contract(NET.milestones), [method].concat(args)))
        .setTimeout(120).build();
      return rpc.prepareTransaction(tx);
    }).then(function (prepared) {
      return signXdr(prepared.toXDR());
    }).then(function (signed) {
      return rpc.sendTransaction(S.TransactionBuilder.fromXDR(signed, NET.passphrase));
    }).then(function (sent) {
      if (sent.status === "ERROR") throw new Error("The network turned it down.");
      return waitFor(sent.hash, 0);
    });
  }
  function waitFor(hash, n) {
    return new Promise(function (r) { setTimeout(r, 1500); }).then(function () {
      return rpc.getTransaction(hash);
    }).then(function (res) {
      if (res.status === "SUCCESS") return res;
      if (res.status === "FAILED") throw new Error("The contract turned it down.");
      if (n > 20) throw new Error("Still waiting on the network. Check again in a minute.");
      return waitFor(hash, n + 1);
    });
  }
  // Read-only contract call (no signing).
  function read(method, args) {
    var tx = new S.TransactionBuilder(new S.Account(NET.reader, "0"), { fee: "100", networkPassphrase: NET.passphrase })
      .addOperation(new S.Contract(NET.milestones).call.apply(new S.Contract(NET.milestones), [method].concat(args)))
      .setTimeout(30).build();
    return rpc.simulateTransaction(tx).then(function (sim) {
      if (S.rpc.Api.isSimulationError(sim)) return null;
      return S.scValToNative(sim.result.retval);
    });
  }

  // ---------- Names ----------
  function loadNames(addrs) {
    var need = addrs.filter(function (a) { return a && a[0] === "G" && !(a in names); });
    if (!need.length) return Promise.resolve();
    need.forEach(function (a) { names[a] = null; });
    return db.rpc("wallet_names", { addrs: need.slice(0, 100), net: NET.name }).then(function (r) {
      (r.data || []).forEach(function (row) { names[row.address] = { username: row.username, company: row.company }; });
    });
  }
  function find(q) {
    q = String(q || "").trim();
    return db.rpc("wallet_find", { q: q, net: NET.name }).then(function (r) {
      if (r.error) throw new Error(/too_many/.test(r.error.message) ? "Too many lookups. Try again in an hour." : "Lookup didn't work.");
      var row = (r.data || [])[0];
      if (row) names[row.address] = { username: row.username, company: row.company };
      return row || null;
    });
  }

  // ---------- Account ----------
  function loadAccount() {
    if (!me.address) { account = null; balance = null; return Promise.resolve(); }
    return horizon.loadAccount(me.address).then(function (a) {
      account = a;
      var line = a.balances.filter(function (b) { return b.asset_code === NET.code && b.asset_issuer === NET.issuer; })[0];
      balance = line ? line.balance : null;
    }).catch(function (e) {
      if (e && e.response && e.response.status === 404) { account = null; balance = null; return; }
      throw e;
    });
  }

  // ---------- Setup ----------
  var hasFreighter = false;
  function setupState() {
    var steps = [
      ["s-id", !!me.verified],
      ["s-user", !!me.username],
      ["s-freighter", hasFreighter || !!me.address],
      ["s-link", !!me.address],
      ["s-fund", !!account],
      ["s-trust", balance !== null]
    ];
    var firstOpen = -1;
    steps.forEach(function (s, i) {
      var li = $(s[0]);
      li.classList.toggle("done", s[1]);
      if (!s[1] && firstOpen < 0) firstOpen = i;
      li.classList.toggle("later", !s[1] && firstOpen >= 0 && firstOpen !== i);
    });
    return firstOpen < 0;
  }

  $("f-user").addEventListener("submit", function (e) {
    e.preventDefault(); clearErr();
    var u = $("username").value;
    db.rpc("set_username", { u: u }).then(function (r) {
      var out = r.data;
      if (out === "ok") { me.username = u.replace("@", "").trim().toLowerCase(); toast("Saved"); route(); return; }
      fail(out === "taken" ? "That username is taken. Try another." : "Usernames are 3 to 20 lowercase letters, numbers, or _.");
    });
  });

  function busy(btn, on) { btn.disabled = on; btn.classList.toggle("wl-busy", on); }

  function withTimeout(p, ms, msg) {
    return Promise.race([p, new Promise(function (_, no) { setTimeout(function () { no(new Error(msg)); }, ms); })]);
  }
  // Varial (formerly Freighter) may hand back the signature as base64, hex, or bytes. We send base64.
  function sigToBase64(sig) {
    if (!sig) return "";
    if (typeof sig === "string") {
      if (/^[0-9a-fA-F]{128}$/.test(sig)) return btoa(sig.match(/../g).map(function (h) { return String.fromCharCode(parseInt(h, 16)); }).join(""));
      return sig;
    }
    return btoa(String.fromCharCode.apply(null, Array.from(sig.data || sig)));
  }
  $("b-link").addEventListener("click", function () {
    var btn = this; clearErr(); busy(btn, true);
    btn.textContent = "Waiting for Varial...";
    var message, addr;
    withTimeout(checkFreighter(), 120000, "Varial didn't answer. Open Varial, unlock it, and try again.").then(function (a) {
      addr = a;
      return db.auth.getUser();
    }).then(function (u) {
      message = "Dandelions wallet link\nMember: " + u.data.user.id + "\nNetwork: " + NET.name;
      return withTimeout(F.signMessage(message, { networkPassphrase: NET.passphrase, address: addr }), 120000,
        "Varial didn't send the signature back to this page. Refresh the page and try again.");
    }).then(function (r) {
      if (r.error) throw new Error(r.error.message || "Not signed.");
      btn.textContent = "Checking...";
      return withTimeout(db.functions.invoke("wallet", { body: { action: "link", network: NET.name, address: addr, signature: sigToBase64(r.signedMessage) } }), 45000,
        "Signed, but our wallet function didn't answer. Tell Claude: wallet function timeout.");
    }).then(function (res) {
      if (res.error) {
        var ctx = res.error.context;
        return (ctx && ctx.json ? ctx.json().catch(function () { return {}; }) : Promise.resolve({})).then(function (j) {
          throw new Error(j.error ? linkError(j.error) : "Our wallet function failed (" + (ctx && ctx.status || "no answer") + "). Tell Claude.");
        });
      }
      me.address = res.data.address; toast("Wallet connected");
      return loadAccount().then(route);
    }).catch(function (e) { fail(e.message); }).then(function () { busy(btn, false); btn.textContent = "Connect"; });
  });
  function linkError(code) {
    return ({ not_verified: "Finish your ID check first.", bad_signature: "The signature didn't match that wallet. Tell Claude: bad_signature.", address_taken: "That wallet is already linked to another member.", not_signed_in: "Please sign in again." })[code] || "Linking didn't work (" + code + "). Tell Claude.";
  }

  $("b-fund").addEventListener("click", function () {
    var btn = this; clearErr(); busy(btn, true);
    fetch(NET.friendbot + "/?addr=" + encodeURIComponent(me.address)).then(function () {
      return loadAccount();
    }).then(function () {
      if (!account) throw new Error("The test faucet didn't answer. Try again in a minute.");
      toast("Test XLM added"); route();
    }).catch(function (e) { fail(e.message); }).then(function () { busy(btn, false); });
  });

  $("b-trust").addEventListener("click", function () {
    var btn = this; clearErr(); busy(btn, true);
    var tx = new S.TransactionBuilder(account, { fee: "1000", networkPassphrase: NET.passphrase })
      .addOperation(S.Operation.changeTrust({ asset: asset })).setTimeout(180).build();
    signAndSubmit(tx).then(loadAccount).then(function () { toast("Dandies added to your wallet"); route(); })
      .catch(function (e) { fail(e.message); }).then(function () { busy(btn, false); });
  });

  // ---------- Home ----------
  function myName() {
    return (me.username ? "@" + me.username : (me.display_name || "you")) + (me.company ? " \u00b7 " + me.company : "");
  }
  function showHome() {
    $("h-name").textContent = myName();
    $("h-bal").textContent = fmt(balance || 0);
    loadPayments(true).then(function (rows) {
      var list = $("h-recent"); list.textContent = "";
      rows.slice(0, 3).forEach(function (r) { list.appendChild(txRow(r)); });
      show("h-none", !rows.length);
    }).catch(function () {});
    loadProjects().then(function (ps) {
      var locked = 0n;
      ps.forEach(function (p) { if (p.role.owner && !p.cancelled) locked += p.unpaid; });
      $("h-locked").textContent = fmt(fromStroops(locked)) + " more locked in your projects";
      show("h-locked", locked > 0n);
    }).catch(function () {});
  }

  // ---------- Send ----------
  var target = null, findTimer = null;
  function showFound(row, q) {
    var box = $("found"); box.textContent = ""; box.className = "wl-found";
    if (!q) { box.hidden = true; return; }
    box.hidden = false;
    if (!row) { box.classList.add("bad"); box.textContent = "No Dandelions member with a connected wallet matches that."; return; }
    var who = label(row, row.address);
    var av = el("div", "wl-av in", who.replace("@", "")[0].toUpperCase()); av.setAttribute("aria-hidden", "true");
    var t = el("div"); t.appendChild(el("b", null, who));
    t.appendChild(el("div", "small muted", (row.company ? row.company + " \u00b7 " : "") + "ID checked"));
    box.appendChild(av); box.appendChild(t);
  }
  $("to").addEventListener("input", function () {
    var q = this.value.trim(); target = null; clearTimeout(findTimer);
    if (q.length < 3) { showFound(null, ""); return; }
    findTimer = setTimeout(function () {
      find(q).then(function (row) {
        if ($("to").value.trim() !== q) return;
        target = row && row.address !== me.address ? row : null;
        showFound(row && row.address === me.address ? null : row, q);
      }).catch(function (e) { fail(e.message); });
    }, 500);
  });
  $("f-send").addEventListener("submit", function (e) {
    e.preventDefault(); clearErr();
    var amt = toStroops($("amount").value), memo = $("memo").value.trim();
    if (!target) return fail("Pick who to send to first. Type their username, email, phone, or wallet address.");
    if (!amt) return fail("Type an amount, like 25.");
    if (fromStroops(amt) > Number(balance || 0)) return fail("You have " + fmt(balance || 0) + " Dandies.");
    if (new TextEncoder().encode(memo).length > 28) return fail("The note is too long. 28 letters max.");
    var btn = $("b-send"); busy(btn, true);
    horizon.loadAccount(target.address).then(function (them) {
      var ok = them.balances.some(function (b) { return b.asset_code === NET.code && b.asset_issuer === NET.issuer; });
      if (!ok) throw new Error(label(target, target.address) + " hasn't added Dandies to their wallet yet.");
      return horizon.loadAccount(me.address);
    }).then(function (acct) {
      var b = new S.TransactionBuilder(acct, { fee: "1000", networkPassphrase: NET.passphrase })
        .addOperation(S.Operation.payment({ destination: target.address, asset: asset, amount: amountString(amt) }))
        .setTimeout(180);
      if (memo) b.addMemo(S.Memo.text(memo));
      return signAndSubmit(b.build());
    }).then(function () {
      toast("Sent " + fmt(fromStroops(amt)) + " Dandies to " + label(target, target.address));
      $("f-send").reset(); target = null; showFound(null, "");
      return loadAccount().then(function () { location.hash = "#home"; });
    }).catch(function (e) { fail(e.message); }).then(function () { busy(btn, false); });
  });
  function showSend() {
    $("have").textContent = "You have " + fmt(balance || 0) + " Dandies";
    var to = new URLSearchParams(location.hash.split("?")[1] || "").get("to");
    if (to && $("to").value !== to) { $("to").value = to; $("to").dispatchEvent(new Event("input")); }
  }

  // ---------- Receive ----------
  function payLink() { return location.origin + "/wallet-test/#send?to=" + encodeURIComponent(me.username || me.address); }
  function showReceive() {
    $("r-name").textContent = me.username ? "@" + me.username : "";
    $("r-company").textContent = me.company || "";
    $("r-addr").textContent = me.address;
    var box = $("qr"); box.textContent = "";
    if (!window.qrcode) return;
    var q = window.qrcode(0, "M"); q.addData(payLink()); q.make();
    var n = q.getModuleCount(), ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg"); svg.setAttribute("viewBox", "0 0 " + n + " " + n); svg.setAttribute("aria-hidden", "true");
    var d = "";
    for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) if (q.isDark(y, x)) d += "M" + x + " " + y + "h1v1h-1z";
    var p = document.createElementNS(ns, "path"); p.setAttribute("d", d); p.setAttribute("fill", "#15210f");
    svg.appendChild(p); box.appendChild(svg);
  }
  function copy(text, done) {
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () { toast(done); }, function () { fail("Couldn't copy. Here it is: " + text); });
  }
  $("b-copy-addr").addEventListener("click", function () { copy(me.address, "Address copied"); });
  $("b-copy-link").addEventListener("click", function () { copy(payLink(), "Pay link copied"); });

  // ---------- Transactions ----------
  var tx = { rows: [], cursor: null, done: false, loading: null, filter: "all" };
  function loadPayments(reset) {
    if (reset) { tx.rows = []; tx.cursor = null; tx.done = false; tx.loading = null; }
    if (tx.loading) return tx.loading;
    if (tx.done || !account) return Promise.resolve(tx.rows);
    var call = horizon.payments().forAccount(me.address).order("desc").limit(50).join("transactions");
    if (tx.cursor) call = call.cursor(tx.cursor);
    tx.loading = call.call().then(function (page) {
      var recs = page.records;
      if (recs.length < 50) tx.done = true;
      if (recs.length) tx.cursor = recs[recs.length - 1].paging_token;
      var rows = [];
      recs.forEach(function (r) { rows = rows.concat(toRows(r)); });
      return loadNames(rows.map(function (r) { return r.other; })).then(function () {
        tx.rows = tx.rows.concat(rows); tx.loading = null; return tx.rows;
      });
    }).catch(function (e) { tx.loading = null; throw e; });
    return tx.loading;
  }
  // The contract function a payment came from: "create", "approve" or "cancel".
  function fnName(r) {
    try { return String(S.scValToNative(S.xdr.ScVal.fromXDR(r.parameters[1].value, "base64"))); } catch (e) { return ""; }
  }
  function ours(code, issuer) { return code === NET.code && issuer === NET.issuer; }
  function toRows(r) {
    var memo = r.transaction_attr && r.transaction_attr.memo_type === "text" ? r.transaction_attr.memo : "";
    var base = { id: r.id, when: new Date(r.created_at), memo: memo, hash: r.transaction_hash };
    if ((r.type === "payment" || r.type.indexOf("path_payment") === 0) && ours(r.asset_code, r.asset_issuer)) {
      var out = r.from === me.address;
      return [Object.assign({}, base, { dir: out ? "out" : "in", other: out ? r.to : r.from, amount: r.amount })];
    }
    if (r.type === "invoke_host_function" && r.asset_balance_changes) {
      return r.asset_balance_changes.filter(function (c) {
        return ours(c.asset_code, c.asset_issuer) && c.type === "transfer" && (c.from === me.address || c.to === me.address);
      }).map(function (c, i) {
        var out = c.from === me.address, other = out ? c.to : c.from;
        var what = { create: "Funded a project", approve: "Milestone paid", cancel: "Project cancelled, refund" }[fnName(r)];
        return Object.assign({}, base, { id: r.id + "-" + i, dir: out ? "out" : "in", other: other, amount: c.amount, project: other === NET.milestones,
          memo: other === NET.milestones ? (what || "Project payment") : memo });
      });
    }
    return [];
  }
  function txRow(r) {
    var info = names[r.other], li = el("li");
    var who = label(info, r.other);
    var av = el("div", "wl-av" + (r.dir === "in" ? " in" : ""), who.replace("@", "")[0].toUpperCase()); av.setAttribute("aria-hidden", "true");
    var mid = el("div"); mid.appendChild(el("b", null, who));
    if (info && info.company) mid.appendChild(el("div", "small muted", info.company));
    var when = r.when.toDateString() === new Date().toDateString()
      ? "Today, " + r.when.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
      : r.when.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    var line = el("div", "small muted");
    var a = el("a", null, (r.memo ? r.memo + " \u00b7 " : "") + when);
    a.href = "https://stellar.expert/explorer/testnet/tx/" + r.hash; a.target = "_blank"; a.rel = "noopener";
    a.setAttribute("aria-label", (r.memo || "Payment") + ", " + when + ", view on the public record");
    line.appendChild(a); mid.appendChild(line);
    li.appendChild(av); li.appendChild(mid);
    li.appendChild(el("div", r.dir === "in" ? "wl-amt-in" : "wl-amt-out", (r.dir === "in" ? "+" : "\u2212") + fmt(r.amount)));
    return li;
  }
  function drawTx() {
    var q = $("tx-q").value.trim().toLowerCase(), list = $("tx-list"); list.textContent = "";
    var shown = tx.rows.filter(function (r) {
      if (tx.filter === "in" && r.dir !== "in") return false;
      if (tx.filter === "out" && r.dir !== "out") return false;
      if (tx.filter === "project" && !r.project) return false;
      if (!q) return true;
      var info = names[r.other] || {};
      return [label(info, r.other), info.company || "", r.memo].join(" ").toLowerCase().indexOf(q) >= 0;
    });
    shown.forEach(function (r) { list.appendChild(txRow(r)); });
    $("tx-status").textContent = tx.loading ? "Loading..." : !tx.rows.length ? "No payments yet." : tx.done ? "That's everything." : "";
    show("tx-more", !tx.done && !tx.loading);
  }
  function more() { if (tx.done || tx.loading) return; var p = loadPayments(false); drawTx(); p.then(drawTx, function () { fail("Couldn't load payments."); drawTx(); }); }
  $("tx-more").addEventListener("click", more);
  $("tx-q").addEventListener("input", drawTx);
  filters("tx-filters", function (f) { tx.filter = f; drawTx(); });
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (es) { if (es[0].isIntersecting && location.hash === "#tx") more(); }).observe($("tx-status"));
  }
  function showTx() { var p = loadPayments(true); drawTx(); p.then(drawTx, function () { fail("Couldn't load payments."); }); }

  function filters(id, onPick) {
    $(id).addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      Array.prototype.forEach.call(this.querySelectorAll("button"), function (x) { x.setAttribute("aria-pressed", String(x === b)); });
      onPick(b.getAttribute("data-f"));
    });
  }

  // ---------- Projects ----------
  var projects = null, pFilter = "all";
  function loadProjects() {
    var out = [];
    function next(id) {
      if (id >= 100) return Promise.resolve(out);
      return read("project", [S.nativeToScVal(id, { type: "u64" })]).then(function (p) {
        if (!p) return out;
        var role = { owner: p.owner === me.address, funder: p.funder === me.address, checker: p.checkers.indexOf(me.address) >= 0 };
        if (role.owner || role.funder || role.checker) {
          var unpaid = 0n;
          for (var i = p.paid; i < p.milestones.length; i++) unpaid += BigInt(p.milestones[i]);
          out.push(Object.assign({ id: id, role: role, unpaid: p.cancelled ? 0n : unpaid }, p));
        }
        return next(id + 1);
      });
    }
    return next(0).then(function (ps) { projects = ps; return ps; });
  }
  function drawProjects() {
    var list = $("p-list"); list.textContent = "";
    var shown = (projects || []).filter(function (p) { return pFilter === "all" || p.role[pFilter]; }).reverse();
    shown.forEach(function (p) { list.appendChild(projectCard(p)); });
    show("p-status", projects === null);
    show("p-empty", projects !== null && !shown.length);
  }
  function projectCard(p) {
    var c = el("article", "card wl-proj"), n = p.milestones.length, done = p.cancelled || p.paid >= n;
    var head = el("div", "spread");
    head.appendChild(el("h2", null, "Project #" + p.id));
    head.appendChild(el("span", "chip" + (p.role.owner ? " sun" : ""), p.role.owner ? "I own" : p.role.checker ? "I check" : "I funded"));
    c.appendChild(head);
    c.appendChild(el("div", "small muted", "Owner " + label(names[p.owner], p.owner) + " \u00b7 Funded by " + label(names[p.funder], p.funder)));
    var segs = el("div", "wl-segs"); segs.setAttribute("aria-label", p.paid + " of " + n + " milestones paid");
    p.milestones.forEach(function (m, i) { segs.appendChild(el("span", i < p.paid ? "paid" : "")); });
    c.appendChild(segs);
    var nums = el("div", "spread small");
    nums.appendChild(el("span", null, p.paid + " of " + n + " milestones paid"));
    nums.appendChild(el("span", null, fmt(fromStroops(p.unpaid)) + " locked"));
    c.appendChild(nums);
    var next;
    if (p.cancelled) next = "Cancelled. The unpaid part went back to the funder.";
    else if (done) next = "Done. All milestones paid.";
    else next = "Next: milestone " + (p.paid + 1) + " (" + fmt(fromStroops(p.milestones[p.paid])) + " Dandies). " + p.approvals.length + " of " + p.needed + " checker approvals so far.";
    c.appendChild(el("div", "wl-next", next));
    if (!done && p.role.checker) {
      if (p.approvals.indexOf(me.address) >= 0) c.appendChild(el("p", "small muted", "You approved this milestone. Waiting on the other checkers."));
      else c.appendChild(actionBtn("Approve milestone " + (p.paid + 1), "btn wl-full", function () {
        return invoke("approve", [S.nativeToScVal(p.id, { type: "u64" }), S.nativeToScVal(p.paid, { type: "u32" }), new S.Address(me.address).toScVal()])
          .then(function () { toast("Approved"); });
      }));
    }
    if (!done && p.role.funder) {
      c.appendChild(actionBtn("Cancel and refund the rest", "btn ghost small wl-full", function () {
        return invoke("cancel", [S.nativeToScVal(p.id, { type: "u64" })]).then(function () { toast("Cancelled. Unpaid Dandies came back to you."); });
      }, "Tap again to cancel. This can't be undone."));
    }
    return c;
  }
  function actionBtn(text, cls, run, confirmText) {
    var b = el("button", cls, text); b.type = "button"; var armed = false;
    b.addEventListener("click", function () {
      clearErr();
      if (confirmText && !armed) { armed = true; b.textContent = confirmText; return; }
      busy(b, true); b.textContent = "Waiting for Varial...";
      run().then(function () { return loadAccount(); }).then(showProjects)
        .catch(function (e) { fail(e.message); busy(b, false); b.textContent = text; armed = false; });
    });
    return b;
  }
  filters("p-filters", function (f) { pFilter = f; drawProjects(); });
  function showProjects() {
    projects = null; drawProjects();
    loadProjects().then(function (ps) {
      var addrs = [];
      ps.forEach(function (p) { addrs.push(p.owner, p.funder); });
      return loadNames(addrs);
    }).then(drawProjects).catch(function () { fail("Couldn't read projects from the test network."); });
  }

  // ---------- Fund a project ----------
  function resolve(q) {
    q = q.trim();
    return find(q).then(function (row) {
      if (!row) throw new Error("No member with a connected wallet matches \"" + q + "\".");
      return row.address;
    });
  }
  $("f-fund").addEventListener("submit", function (e) {
    e.preventDefault(); clearErr();
    var ms = $("fd-ms").value.split(/[\s,]+/).filter(Boolean).map(toStroops);
    var checkers = $("fd-checkers").value.split("\n").map(function (s) { return s.trim(); }).filter(Boolean);
    var needed = parseInt($("fd-needed").value, 10);
    if (!ms.length || ms.some(function (m) { return !m; })) return fail("Type the milestone amounts, like 10000, 20000.");
    if (!checkers.length) return fail("Add at least one checker.");
    if (!(needed >= 1 && needed <= checkers.length)) return fail("Approvals needed has to be between 1 and the number of checkers.");
    var total = ms.reduce(function (a, b) { return a + b; }, 0n);
    if (Number(balance || 0) < fromStroops(total)) return fail("That's " + fmt(fromStroops(total)) + " Dandies. You have " + fmt(balance || 0) + ".");
    var btn = $("b-fund-project"); busy(btn, true);
    var owner, checkerAddrs = [];
    resolve($("fd-owner").value).then(function (a) {
      owner = a;
      return checkers.reduce(function (p, q) { return p.then(function () { return resolve(q).then(function (x) { checkerAddrs.push(x); }); }); }, Promise.resolve());
    }).then(function () {
      if (checkerAddrs.indexOf(owner) >= 0) throw new Error("The owner can't also be a checker.");
      if (new Set(checkerAddrs).size !== checkerAddrs.length) throw new Error("Each checker can only be listed once.");
      return invoke("create", [
        new S.Address(me.address).toScVal(),
        new S.Address(owner).toScVal(),
        new S.Address(NET.sac).toScVal(),
        S.xdr.ScVal.scvVec(ms.map(function (m) { return S.nativeToScVal(m, { type: "i128" }); })),
        S.xdr.ScVal.scvVec(checkerAddrs.map(function (a) { return new S.Address(a).toScVal(); })),
        S.nativeToScVal(needed, { type: "u32" })
      ]);
    }).then(function () {
      toast("Project funded"); $("f-fund").reset();
      return loadAccount().then(function () { location.hash = "#projects"; });
    }).catch(function (e) { fail(e.message); }).then(function () { busy(btn, false); });
  });

  // ---------- Router ----------
  var VIEWS = ["v-out", "v-setup", "v-home", "v-send", "v-receive", "v-tx", "v-projects", "v-fund"];
  function only(id) { VIEWS.forEach(function (v) { show(v, v === id); }); show("loading", false); }
  function route() {
    clearErr();
    if (!me) return only("v-out");
    if (!setupState()) return only("v-setup");
    var h = (location.hash || "#home").split("?")[0];
    var map = { "#home": ["v-home", showHome], "#send": ["v-send", showSend], "#receive": ["v-receive", showReceive],
      "#tx": ["v-tx", showTx], "#projects": ["v-projects", showProjects], "#fund": ["v-fund", null] };
    var v = map[h] || map["#home"];
    only(v[0]); if (v[1]) v[1]();
    window.scrollTo(0, 0);
  }
  window.addEventListener("hashchange", route);

  $("signin").addEventListener("click", function () { try { localStorage.setItem("dandelions_return", "/wallet-test/"); } catch (e) {} });

  db.auth.getSession().then(function (res) {
    if (!res.data || !res.data.session) { me = null; route(); return; }
    return Promise.all([db.rpc("my_wallet", { net: NET.name }), freighterReady()]).then(function (out) {
      if (out[0].error) throw new Error("Couldn't load your wallet info.");
      me = (out[0].data || [])[0] || { verified: false };
      hasFreighter = out[1];
      return loadAccount();
    }).then(route);
  }).catch(function (e) { show("loading", false); fail(e.message || "Something went wrong. Please refresh."); });
})();
