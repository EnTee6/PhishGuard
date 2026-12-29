import { text } from "node:stream/consumers";
import { PhishGuard } from "phishguard";

const args = process.argv.slice(2);
const usage = "Usage: node cli/scan.mjs <https://example.test/> | --stdin";

if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
  console.log(usage);
} else if (args.length !== 1 || (args[0].startsWith("-") && args[0] !== "--stdin")) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const url = args[0] === "--stdin" ? await text(process.stdin) : args[0];
    const detector = await PhishGuard.load();
    console.log(JSON.stringify(await detector.scan(url)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
