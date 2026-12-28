// Localize extension pages using Chromium's bundled message catalogs.
const t = key => chrome.i18n.getMessage(key);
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
