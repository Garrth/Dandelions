// Share buttons. Any element with data-share opens the phone's share menu (or copies the link).
// Members share their own link (?ref=code) so they get credit for who signs up.
(function () {
  function myRef() {
    try { var r = JSON.parse(localStorage.getItem("dandelions_myref") || "null"); return /^[a-z0-9]{4,16}$/i.test(r || "") ? r : ""; } catch (e) { return ""; }
  }
  function withRef(url) {
    var r = myRef();
    if (!r) return url;
    var u = new URL(url, location.origin);
    if (u.origin === location.origin && !u.searchParams.get("ref")) u.searchParams.set("ref", r);
    return u.toString();
  }
  function flash(btn, text) {
    if (!btn) return;
    var old = btn.getAttribute("data-label") || btn.textContent;
    btn.setAttribute("data-label", old);
    btn.textContent = text;
    setTimeout(function () { btn.textContent = old; }, 1800);
  }
  function share(url, text, btn) {
    var link = withRef(url || location.origin + "/");
    var data = { title: "Dandelions", text: text || "There's plenty to do. Take a look.", url: link };
    if (navigator.share) { navigator.share(data).catch(function () {}); return; }
    (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(
      function () { flash(btn, "Link copied"); },
      function () { window.prompt("Copy this link:", link); }
    );
  }
  window.DandelionsShare = share;
  document.addEventListener("click", function (e) {
    var btn = e.target.closest && e.target.closest("[data-share]");
    if (!btn) return;
    e.preventDefault();
    share(btn.getAttribute("data-share") || "", btn.getAttribute("data-share-text") || "", btn);
  });
})();
