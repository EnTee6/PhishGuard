// Localize extension pages using the bundled WebExtension message catalogs.
const api = globalThis.browser ?? globalThis.chrome;
const t = key => api.i18n.getMessage(key);
const uiLanguage = t("ui_language");

document.documentElement.lang = uiLanguage;
for (const element of document.querySelectorAll("[data-i18n]")) {
  element.textContent = t(element.dataset.i18n);
}
for (const attribute of ["title", "aria-label"]) {
  const source = `data-i18n-${attribute}`;
  for (const element of document.querySelectorAll(`[${source}]`)) {
    element.setAttribute(attribute, t(element.getAttribute(source)));
  }
}

function formatNumber(value, digits, style = "decimal") {
  return new Intl.NumberFormat(uiLanguage, {
    style,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

const formatPercent = (value, digits) => formatNumber(value, digits, "percent");

const activeExceptionCount = allow =>
  Object.values(allow).filter(until => Number.isFinite(until) && until > Date.now()).length;
