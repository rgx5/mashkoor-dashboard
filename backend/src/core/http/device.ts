/** "Mobile · Chrome" from a browser's own description. Rough on purpose: it is only there to help staff read "viewed on…", and no IP is kept with it. */
export function describeDevice(userAgent: string | undefined | null): string | null {
  const ua = (userAgent ?? "").slice(0, 400);
  if (!ua) return null;
  const kind = /iPad|Tablet/i.test(ua) ? "Tablet" : /Mobi|iPhone|Android/i.test(ua) ? "Mobile" : "Desktop";
  const browser = /WhatsApp/i.test(ua) ? "WhatsApp" : /FBAN|FBAV|Instagram/i.test(ua) ? "Facebook app" : /SamsungBrowser/i.test(ua) ? "Samsung Internet" : /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/i.test(ua) ? "Opera" : /Firefox|FxiOS/i.test(ua) ? "Firefox" : /Chrome|CriOS/i.test(ua) ? "Chrome" : /Safari/i.test(ua) ? "Safari" : null;
  return browser ? `${kind} · ${browser}` : kind;
}
