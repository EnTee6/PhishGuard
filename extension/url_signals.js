// Describe URL structure independently of the model and its score.
function urlSignalKeys(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return [];

  const host = parsed.hostname.replace(/\.$/, "");
  const labels = host.split(".").filter(Boolean);
  const ip = host.startsWith("[") || /^\d+(?:\.\d+){3}$/.test(host);
  const signals = [];
  if (parsed.username || parsed.password) signals.push("signal_userinfo");
  if (ip) signals.push("signal_ip");
  if (!ip && host.length >= 45) signals.push("signal_long_host");
  if (labels.length >= 5) signals.push("signal_host_labels");
  if (labels.some(label => label.startsWith("xn--"))) signals.push("signal_idn");
  if (/%[\da-f]{2}/i.test(parsed.pathname + parsed.search)) signals.push("signal_encoding");
  if (parsed.port) signals.push("signal_port");
  return signals;
}

function showUrlSignals(url) {
  const keys = urlSignalKeys(url);
  const items = keys.map(key => {
    const li = document.createElement("li");
    li.textContent = t(key);
    return li;
  });
  document.getElementById("signals-list").replaceChildren(...items);
  document.getElementById("signals-empty").hidden = keys.length > 0;
  document.getElementById("signals").hidden = false;
}
