(() => {
  "use strict";

  const $ = (s) => document.querySelector(s);
  const COOKIE = "drift_user";
  const BROKER = "wss://broker.emqx.io:8084/mqtt"; // free public broker, no signup
  const COLOR_RE = /^#[0-9a-f]{6}$/i;
  const ID = Math.random().toString(36).slice(2, 10);

  /* ---------- cookie helpers (localStorage as fallback, e.g. file://) ---------- */
  function setCookie(name, value, days) {
    document.cookie = `${name}=${encodeURIComponent(value)};max-age=${days * 86400};path=/;SameSite=Lax`;
    try { localStorage.setItem(name, value); } catch {}
  }
  function getCookie(name) {
    const hit = document.cookie.split("; ").find((r) => r.startsWith(name + "="));
    if (hit) return decodeURIComponent(hit.slice(name.length + 1));
    try { return localStorage.getItem(name); } catch { return null; }
  }
  function delCookie(name) {
    document.cookie = `${name}=;max-age=0;path=/`;
    try { localStorage.removeItem(name); } catch {}
  }

  /* ---------- state ---------- */
  let user = null;
  let client = null;
  let beatTimer = null, peerTimer = null, clockTimer = null;
  const peers = new Map();
  const seen = new Set();

  const clean = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const cleanRoom = (s) => clean(s, 24).toLowerCase().replace(/[^a-z0-9_-]/g, "") || "lobby";

  /* ---------- login ---------- */
  function loadSaved() {
    try {
      const u = JSON.parse(getCookie(COOKIE));
      if (u && u.name && COLOR_RE.test(u.color)) return { name: clean(u.name, 20), color: u.color, room: cleanRoom(u.room) };
    } catch {}
    return null;
  }

  $("#loginForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = clean($("#nameInput").value, 20);
    if (!name) return;
    const color = document.querySelector("input[name=color]:checked").value;
    const u = { name, color, room: cleanRoom($("#roomInput").value) };
    setCookie(COOKIE, JSON.stringify(u), 30);
    enter(u);
  });

  $("#logout").addEventListener("click", () => {
    delCookie(COOKIE);
    leave();
    $("#nameInput").value = user ? user.name : "";
    user = null;
    show("#login");
  });

  function show(sel) {
    document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
    $(sel).classList.add("active");
  }

  /* ---------- connection ---------- */
  function setStatus(state) {
    const dot = $("#dot");
    dot.className = "dot " + (state === "live" ? "live" : state === "off" ? "off" : "");
    $("#statusText").textContent = state === "live" ? "live" : state === "off" ? "offline" : "connecting…";
  }

  function enter(u) {
    user = u;
    $("#roomPill").textContent = "#" + u.room;
    $("#stream").replaceChildren();
    peers.clear(); seen.clear();
    show("#wall");
    $("#msgInput").focus();
    connect();
    clockTimer = setInterval(tickClocks, 1000);
  }

  function leave() {
    clearInterval(beatTimer); clearInterval(peerTimer); clearInterval(clockTimer);
    if (client) { client.end(true); client = null; }
  }

  function connect() {
    if (typeof mqtt === "undefined") { setStatus("off"); return; }
    setStatus("wait");
    const base = `drift-wall/v1/${user.room}`;
    client = mqtt.connect(BROKER, {
      clientId: "drift_" + ID + "_" + Math.random().toString(16).slice(2, 6),
      reconnectPeriod: 2500,
      connectTimeout: 8000,
    });

    client.on("connect", () => {
      setStatus("live");
      client.subscribe([base, base + "/p"]);
      beat();
    });
    client.on("reconnect", () => setStatus("wait"));
    client.on("offline", () => setStatus("off"));
    client.on("error", () => setStatus("off"));

    client.on("message", (topic, buf) => {
      let d;
      try { d = JSON.parse(buf.toString()); } catch { return; }
      if (topic.endsWith("/p")) { if (d && d.id) peers.set(String(d.id), Date.now()); updatePeers(); }
      else incoming(d);
    });

    beatTimer = setInterval(beat, 6000);
    peerTimer = setInterval(updatePeers, 3000);
  }

  function beat() {
    if (client && client.connected) client.publish(`drift-wall/v1/${user.room}/p`, JSON.stringify({ id: ID }));
  }
  function updatePeers() {
    const now = Date.now();
    let n = 1;
    peers.forEach((t, id) => { if (id === ID) return; if (now - t < 15000) n++; else peers.delete(id); });
    $("#peerPill").textContent = n === 1 ? "just you" : n + " here";
  }

  /* ---------- sending ---------- */
  $("#composer").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $("#msgInput");
    const text = clean(input.value, 140);
    if (!text) return;
    const msg = {
      id: ID + Date.now().toString(36),
      name: user.name,
      color: user.color,
      text,
      ttl: Number($("#ttl").value),
    };
    seen.add(msg.id);
    render(msg, true);
    if (client) client.publish(`drift-wall/v1/${user.room}`, JSON.stringify(msg));
    input.value = "";
    input.focus();
  });

  /* ---------- receiving ---------- */
  function incoming(d) {
    if (!d || typeof d !== "object" || seen.has(d.id)) return;
    seen.add(d.id);
    if (seen.size > 500) seen.delete(seen.values().next().value);
    const ttl = Math.min(120, Math.max(5, Number(d.ttl) || 30));
    render({
      name: clean(d.name, 20) || "anon",
      color: COLOR_RE.test(d.color) ? d.color : "#8b5cff",
      text: clean(d.text, 140),
      ttl,
    }, false);
  }

  /* ---------- rendering ---------- */
  function h(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function render(msg, mine) {
    if (!msg.text) return;
    const el = h("article", "msg" + (mine ? " mine" : ""));
    el.style.setProperty("--c", msg.color);
    el.style.setProperty("--ttl", msg.ttl + "s");
    el.style.setProperty("--tilt", (Math.random() * 2.4 - 1.2).toFixed(2) + "deg");
    el.dataset.born = Date.now();

    const body = h("div", "body");
    const head = h("div", "head");
    head.append(h("span", "who", mine ? msg.name + " (you)" : msg.name), h("span", "when", "just now"));
    body.append(head, h("p", "txt", msg.text));
    el.append(h("div", "av", msg.name.charAt(0).toUpperCase()), body, h("div", "life"));

    const stream = $("#stream");
    stream.prepend(el);
    while (stream.children.length > 40) stream.lastElementChild.remove();
    stream.scrollTop = 0;

    setTimeout(() => {
      el.classList.add("vanish");
      el.addEventListener("animationend", (ev) => { if (ev.target === el) el.remove(); });
      setTimeout(() => el.remove(), 1500);
    }, msg.ttl * 1000);
  }

  function tickClocks() {
    const now = Date.now();
    document.querySelectorAll(".msg").forEach((el) => {
      const s = Math.floor((now - Number(el.dataset.born)) / 1000);
      el.querySelector(".when").textContent = s < 3 ? "just now" : s < 60 ? s + "s ago" : Math.floor(s / 60) + "m ago";
    });
  }

  /* ---------- boot: auto-login if cookie exists ---------- */
  const saved = loadSaved();
  if (saved) {
    $("#nameInput").value = saved.name;
    $("#roomInput").value = saved.room;
    const sw = document.querySelector(`input[name=color][value="${saved.color}"]`);
    if (sw) sw.checked = true;
    enter(saved);
  }
})();
