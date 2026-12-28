import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";

export async function launchEdge(extensionPath, browserPath, locale) {
  const executable = process.env.PHISHGUARD_EDGE_DRIVER || "msedgedriver";
  const driver = spawn(executable, ["--port=0"], { windowsHide: true });
  const stopped = new Promise((resolve) => driver.once("close", resolve));
  let endpoint;
  let session;

  async function close() {
    try {
      if (session) {
        const response = await fetch(`${endpoint}/session/${session}`, {
          method: "DELETE", signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) throw new Error(`Không đóng được phiên Edge: ${response.status}`);
      }
    } finally {
      driver.kill();
      await stopped;
    }
  }

  try {
    const port = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Edge WebDriver chưa sẵn sàng")), 10000);
      driver.once("error", (error) => {
        clearTimeout(timeout);
        reject(new Error("Cài Microsoft Edge WebDriver cùng phiên bản Edge hoặc đặt PHISHGUARD_EDGE_DRIVER.", { cause: error }));
      });
      driver.once("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error(`Edge WebDriver đã thoát, mã ${code}`));
      });
      let output = "";
      driver.stdout.on("data", (chunk) => {
        output += chunk;
        const match = output.match(/was started successfully on port (\d+)/i);
        if (match) {
          clearTimeout(timeout);
          resolve(match[1]);
        }
      });
      driver.stderr.resume();
    });
    endpoint = `http://127.0.0.1:${port}`;
    const edgeOptions = {
      args: ["--headless=new", "--no-first-run", "--disable-background-networking",
        `--load-extension=${extensionPath}`, `--lang=${locale}`],
      ...(browserPath ? { binary: browserPath } : {}),
    };
    const response = await fetch(`${endpoint}/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        capabilities: { alwaysMatch: { browserName: "MicrosoftEdge", "ms:edgeOptions": edgeOptions } },
      }),
      signal: AbortSignal.timeout(30000),
    });
    const { value } = await response.json();
    if (!response.ok) throw new Error(value.message || `Edge WebDriver HTTP ${response.status}`);
    session = value.sessionId;
    const browser = await puppeteer.connect({ browserURL: `http://${value.capabilities["ms:edgeOptions"].debuggerAddress}` });
    return {
      browser,
      async close() {
        try { await browser.disconnect(); } finally { await close(); }
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
