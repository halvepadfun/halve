// A configured proxy must preserve the public Host. Do not infer the
// application origin from user-controlled forwarding headers.
export function serverOrigin(value, privateTrial = false) {
  if (!value) return null;
  if (privateTrial) throw Error("The private operator console is loopback-only.");
  const url = new URL(value);
  if (url.protocol !== "https:" || url.origin !== value || !url.hostname)
    throw Error("HALVE_ORIGIN must be an exact HTTPS origin without a trailing slash.");
  return url;
}

export function acceptsHost(host, port, origin) {
  return ["localhost:" + port, "127.0.0.1:" + port].includes(host) ||
    (!!origin && host === origin.host);
}

export function acceptsPost(headers, port, origin) {
  if (!acceptsHost(headers.host, port, origin)) return false;
  const expected = origin && headers.host === origin.host ? origin.origin : "http://" + headers.host;
  return headers.origin === expected && headers["content-type"] === "application/json";
}
