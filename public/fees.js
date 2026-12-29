export const MAX_DEV_FLOOR = 20;
export const MIN_FEE_BPS = 250;
export const MAX_FEE_BPS = 800;
export const DEFAULT_FEE_BPS = MIN_FEE_BPS;

export function checkFeeBps(value) {
  if (!Number.isInteger(value) || value < MIN_FEE_BPS || value > MAX_FEE_BPS)
    throw Error(`DBC fee must be ${MIN_FEE_BPS / 100}–${MAX_FEE_BPS / 100}%.`);
  return value;
}

export function rates({ buyFeeBps, sellFeeBps, feeBps }) {
  if (buyFeeBps === undefined && sellFeeBps === undefined)
    buyFeeBps = sellFeeBps = feeBps;
  const base = Math.min(checkFeeBps(buyFeeBps), checkFeeBps(sellFeeBps));
  if (feeBps !== undefined && feeBps !== base)
    throw Error("Inconsistent DBC fee.");
  return { feeBps: base, buyFeeBps, sellFeeBps };
}
export function checkSchedule(policy) {
  if (
    !Number.isInteger(policy.interval) ||
    policy.interval < 300 ||
    policy.interval > 14400
  )
    throw Error("Interval must be 5 minutes to 4 hours.");
}
export function socials({ twitter = "", website = "" }) {
  const links = {};
  if (typeof twitter !== "string" || typeof website !== "string")
    throw Error("Invalid social links.");
  if (twitter.trim()) {
    const input = twitter.trim();
    const handle = input.match(/^@?([a-z0-9_]{1,15})\/?$/i);
    if (handle) links.twitter = "https://x.com/" + handle[1];
    else {
      let url;
      try {
        url = new URL(/^https?:\/\//i.test(input) ? input : "https://" + input);
      } catch {}
      if (!url || !/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/i.test(url.hostname)
          || url.port || url.username || url.password || url.pathname === "/"
          || url.pathname.startsWith("//") || url.href.length > 512)
        throw Error("Enter an X handle or a valid x.com link.");
      url.protocol = "https:";
      url.hostname = "x.com";
      links.twitter = url.href;
    }
  }
  if (website.trim()) {
    let url;
    try {
      url = new URL(website.trim());
    } catch {}
    if (
      !url ||
      url.protocol !== "https:" ||
      !url.hostname.includes(".") ||
      url.username ||
      url.password ||
      url.href.length > 256
    )
      throw Error("Use a valid HTTPS website URL.");
    links.website = url.href;
  }
  return links;
}
