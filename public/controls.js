// The form and simulator keep their original values and event listeners.
let counter = 0,
  activeMenu;
function enhance(select) {
  if (select.menuButton) return;
  const id = "menu-" + ++counter;
  const btn = document.createElement("button");
  const name =
    select.getAttribute("aria-label") ||
    select.parentElement.firstChild.textContent.trim();
  btn.type = "button";
  btn.className = "menuTrigger";
  btn.setAttribute("role", "combobox");
  btn.setAttribute("aria-label", name);
  btn.setAttribute("aria-haspopup", "listbox");
  btn.setAttribute("aria-expanded", "false");
  const sync = () => {
    btn.textContent = select.selectedOptions[0]?.textContent ?? "";
    btn.disabled = select.disabled;
  };
  select.menuButton = btn;
  select.classList.add("menuSource");
  select.after(btn);
  if (select.parentElement.matches("label")) {
    btn.id = "choice-" + counter;
    select.parentElement.htmlFor = btn.id;
  }
  for (const type of ["change", "sync-menu"])
    select.addEventListener(type, sync);
  sync();
  const open = () => {
    if (activeMenu?.btn === btn) {
      activeMenu.close();
      return;
    }
    activeMenu?.close();
    const list = document.createElement("div");
    list.className = "menuPopup";
    list.id = id;
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", name);
    let pos = select.selectedIndex;
    const opts = [...select.options].map((opt, i) => {
      const item = document.createElement("div");
      item.id = id + "-" + i;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(i === pos));
      item.textContent = opt.textContent;
      item.onmousedown = (e) => e.preventDefault();
      item.onclick = () => choose(i);
      list.append(item);
      return item;
    });
    const observe = new AbortController(),
      signal = observe.signal;
    function close() {
      observe.abort();
      list.remove();
      btn.setAttribute("aria-expanded", "false");
      btn.removeAttribute("aria-controls");
      btn.removeAttribute("aria-activedescendant");
      activeMenu = null;
    }
    function choose(i) {
      close();
      btn.focus({ preventScroll: true });
      if (select.selectedIndex === i) return;
      select.selectedIndex = i;
      sync();
      for (const type of ["input", "change"])
        select.dispatchEvent(new Event(type, { bubbles: true }));
    }
    function highlight(i, center = false) {
      opts[pos]?.classList.remove("current");
      pos = Math.min(opts.length - 1, Math.max(0, i));
      const item = opts[pos];
      item.classList.add("current");
      btn.setAttribute("aria-activedescendant", item.id);
      if (center)
        list.scrollTop =
          item.offsetTop - (list.clientHeight - item.offsetHeight) / 2;
      else if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
      else if (
        item.offsetTop + item.offsetHeight >
        list.scrollTop + list.clientHeight
      )
        list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
    }
    function place() {
      const box = btn.getBoundingClientRect();
      const top =
        document.querySelector("header").getBoundingClientRect().bottom + 6;
      if (!btn.isConnected || box.bottom < top || box.top > innerHeight) {
        close();
        return;
      }
      const down = innerHeight - box.bottom - 12,
        up = box.top - top - 6;
      const above = down < Math.min(206, opts.length * 40 + 10) && up > down;
      const width = Math.min(innerWidth - 16, Math.max(166, box.width));
      Object.assign(list.style, {
        width: width + "px",
        maxHeight: Math.max(40, Math.min(206, above ? up : down)) + "px",
        left: Math.max(8, Math.min(innerWidth - width - 8, box.left)) + "px",
        top: above ? "auto" : box.bottom + 5 + "px",
        bottom: above ? innerHeight - box.top + 5 + "px" : "auto",
        transformOrigin: above ? "bottom" : "top",
      });
    }
    activeMenu = { btn, close };
    btn.setAttribute("aria-expanded", "true");
    btn.setAttribute("aria-controls", id);
    document.body.append(list);
    place();
    highlight(pos, true);
    window.addEventListener("scroll", place, { passive: true, signal });
    window.addEventListener("resize", place, { signal });
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!list.contains(e.target) && !btn.contains(e.target)) close();
      },
      { capture: true, signal },
    );
    document.addEventListener(
      "focusin",
      (e) => {
        if (e.target !== btn) close();
      },
      { signal },
    );
    let term = "",
      ts = 0;
    btn.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Tab") {
          close();
          return;
        }
        const move = {
          ArrowDown: pos + 1,
          ArrowUp: pos - 1,
          Home: 0,
          End: opts.length - 1,
          PageDown: pos + 5,
          PageUp: pos - 5,
        };
        if (Object.hasOwn(move, e.key)) highlight(move[e.key]);
        else if (e.key === "Enter" || e.key === " ") choose(pos);
        else if (e.key === "Escape") close();
        else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
          const now = performance.now();
          term = (now - ts < 700 ? term : "") + e.key.toLowerCase();
          ts = now;
          const i = opts.findIndex((o) =>
            o.textContent.toLowerCase().startsWith(term),
          );
          if (i >= 0) highlight(i);
        } else return;
        e.preventDefault();
      },
      { signal },
    );
  };
  btn.onclick = open;
  btn.onkeydown = (e) => {
    if (
      btn.getAttribute("aria-expanded") === "false" &&
      ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)
    ) {
      e.preventDefault();
      open();
    }
  };
}
function menus() {
  if (activeMenu && !activeMenu.btn.isConnected) activeMenu.close();
  document.querySelectorAll("select:not(.menuSource)").forEach(enhance);
}
menus();
new MutationObserver((records) => {
  if (
    records.some((r) =>
      [...r.addedNodes, ...r.removedNodes].some(
        (n) =>
          n.nodeType === 1 &&
          (n.matches("select") || n.querySelector("select")),
      ),
    )
  )
    menus();
}).observe(document.querySelector("main"), { childList: true, subtree: true });

const snow = document.querySelector("#snowfall"),
  control = document.querySelector("#snowSwitch");
const ctx = snow.getContext("2d"),
  reduce = matchMedia("(prefers-reduced-motion: reduce)");
let flakes = [],
  zones = [],
  dirty = true,
  frame,
  prev = 0,
  preference;
try {
  preference = localStorage.getItem("halve:snow");
} catch {}
function size() {
  const w = (snow.width = document.documentElement.clientWidth),
    h = (snow.height = innerHeight);
  flakes = Array.from(
    { length: Math.min(410, Math.round((w * h) / 8950)) },
    () => {
      const depth = Math.random();
      return {
        x: Math.random() * w,
        y: Math.random() * h,
        side: depth > 0.85 ? 3 : depth > 0.3 ? 2 : 1,
        vy: 19 + depth * 26,
        vx: Math.random() * 5 - 2.5,
        angle: Math.random() * 6.28,
        alpha: 0.3 + depth * 0.5,
      };
    },
  );
  dirty = true;
}
function draw(time) {
  const dt = prev ? Math.min(0.06, (time - prev) / 1000) : 0;
  prev = time;
  if (dirty) {
    zones = [
      ...document.querySelectorAll(
        ".strip span,.catalogHead,#featured>small,.tools,.tokenBar,.terminalDescription,.socialRow,.entry,.about,#page h1,#page h1+p,.caption,#catalogStatus,.reader,.contents",
      ),
    ]
      .map((el) => el.getBoundingClientRect())
      .filter((b) => b.height && b.bottom > 0 && b.top < innerHeight);
    dirty = false;
  }
  ctx.clearRect(0, 0, snow.width, snow.height);
  ctx.fillStyle = "#d0edff";
  for (const f of flakes) {
    f.angle += dt * 0.77;
    f.x += (f.vx + Math.sin(f.angle) * 6) * dt;
    f.y += f.vy * dt;
    if (f.y > snow.height) {
      f.y = -3;
      f.x = Math.random() * snow.width;
    }
    if (f.x < -3) f.x = snow.width;
    if (f.x > snow.width) f.x = -3;
    ctx.globalAlpha = f.alpha;
    ctx.fillRect(Math.round(f.x), Math.round(f.y), f.side, f.side);
  }
  for (const r of zones)
    ctx.clearRect(r.left - 3, r.top - 3, r.width + 6, r.height + 6);
  frame = requestAnimationFrame(draw);
}
function update() {
  const on =
    preference === null || preference === undefined
      ? !reduce.matches
      : preference === "on";
  control.setAttribute("aria-pressed", String(on));
  control.title = on ? "Turn snow off" : "Turn snow on";
  snow.hidden = !on;
  cancelAnimationFrame(frame);
  prev = 0;
  if (on && !document.hidden) {
    dirty = true;
    frame = requestAnimationFrame(draw);
  }
}
control.onclick = () => {
  preference = snow.hidden ? "on" : "off";
  try {
    localStorage.setItem("halve:snow", preference);
  } catch {}
  update();
};
size();
update();
window.addEventListener("resize", size);
window.addEventListener("scroll", () => (dirty = true), { passive: true });
new ResizeObserver(() => (dirty = true)).observe(
  document.querySelector("main"),
);
document.addEventListener("visibilitychange", update);
reduce.addEventListener("change", update);
