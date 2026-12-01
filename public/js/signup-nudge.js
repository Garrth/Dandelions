// A small "Sign up, it's free" bar for visitors who aren't signed in.
// Shows on the second page they open, or after 25 seconds. Closing it hides it for 14 days. Never shows to members.
(function () {
  function signedIn() {
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (/^sb-.*-auth-token$/.test(k) && localStorage.getItem(k)) return true;
      }
    } catch (e) {}
    return false;
  }
  if (signedIn()) return;
  try {
    var until = Number(localStorage.getItem("dandelions_nudge_off") || 0);
    if (until > Date.now()) return;
  } catch (e) {}
  var views = 0;
  try { views = Number(sessionStorage.getItem("dandelions_views") || 0) + 1; sessionStorage.setItem("dandelions_views", String(views)); } catch (e) {}

  var shown = false;
  function show() {
    if (shown || signedIn()) return;
    shown = true;
    var css = document.createElement("style");
    css.textContent =
      ".dl-nudge{position:fixed;left:12px;right:12px;bottom:84px;z-index:50;max-width:520px;margin:0 auto;background:#ffd21a;color:#15210f;" +
      "border:2px solid #15210f;border-radius:16px;padding:12px 14px;display:flex;gap:10px;align-items:center;box-shadow:0 6px 24px rgba(0,0,0,.25);font:inherit}" +
      ".dl-nudge p{margin:0;flex:1;font-weight:600;line-height:1.3}" +
      ".dl-nudge a{background:#15210f;color:#ffd21a;text-decoration:none;font-weight:800;border-radius:10px;padding:9px 14px;white-space:nowrap}" +
      ".dl-nudge button{background:none;border:0;color:#15210f;font-size:22px;line-height:1;cursor:pointer;padding:4px 6px}" +
      "@media print{.dl-nudge{display:none}}";
    document.head.appendChild(css);
    var bar = document.createElement("div");
    bar.className = "dl-nudge";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Sign up");
    var p = document.createElement("p"); p.textContent = "Show your support. Sign up, it's free.";
    var a = document.createElement("a"); a.href = "/#signup"; a.textContent = "Sign up";
    var x = document.createElement("button"); x.type = "button"; x.setAttribute("aria-label", "Close"); x.textContent = "×";
    x.addEventListener("click", function () {
      bar.remove();
      try { localStorage.setItem("dandelions_nudge_off", String(Date.now() + 14 * 864e5)); } catch (e) {}
    });
    bar.append(p, a, x);
    document.body.appendChild(bar);
  }
  if (views >= 2) setTimeout(show, 3000); else setTimeout(show, 25000);
})();
