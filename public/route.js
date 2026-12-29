// Pages have plain addresses: /docs/3, /simulator, /run/<id>. Links shared in the old "#docs/3" form still open.
const page = "(launch|explore|simulator|how|docs|source|run|resume)(\\/[\\w-]+)?\\/?$";
const address = RegExp("^\\/" + page), oldAddress = RegExp("^#" + page);
export const isPage = (path) => path === "/" || address.test(path);
export const here = () => (location.pathname ?? "/").replace(/^\/+|\/+$/g, "");
// The local operator modes live in the query and must survive navigation.
const mode = () => /^\?(operator|review)=test$/.test(location.search) ? location.search : "";
export const replace = (path) => history.replaceState(null, "", path + mode());
const changed = () => window.dispatchEvent(new Event("halve-route"));
export function visit(path, instead = false) {
  if (instead) replace(path);
  else history.pushState(null, "", path + mode());
  changed();
}
function fromHash() {
  if (/^#(launch|x)$/.test(location.hash)) replace("/");
  else if (oldAddress.test(location.hash)) replace("/" + location.hash.slice(1));
}
export function startRoutes() {
  fromHash();
  window.addEventListener("popstate", () => {
    fromHash();
    changed();
  });
  document.addEventListener("click", (event) => {
    const link = event.target.closest?.("a[href]");
    if (!link || event.defaultPrevented || event.button || event.ctrlKey || event.metaKey ||
        event.shiftKey || event.altKey || link.target || link.hasAttribute("download")) return;
    const url = new URL(link.href);
    if (url.origin !== location.origin || url.hash || !isPage(url.pathname)) return;
    event.preventDefault();
    if (url.pathname === location.pathname) scrollTo(0, 0);
    else visit(url.pathname);
  });
}
