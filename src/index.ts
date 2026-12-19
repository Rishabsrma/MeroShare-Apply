import { loadConfig } from "./config.ts";
import type { Config } from "./config.ts";
import { MeroShare, listDPs } from "./meroshare.ts";
import { errorText, log } from "./log.ts";
import { notify } from "./notify.ts";
import { applyAll, checkAll, selectAccounts } from "./runner.ts";

const HELP = `
MeroShare auto-apply (no browser)

Usage: node src/index.ts <command> [options]

Commands:
  apply            Apply for every open issue that matches your settings (default)
  list             Show open issues for each account and whether you've applied
  results          Show your recent applications and allotment status
  dps [search]     Look up DP codes, e.g. "dps aakash"

Options:
  --dry-run        apply: show what would be applied without applying
  --account <name> Only run for the account with this name
  --notify         results: also send the results as a notification
  -h, --help       Show this help
`;

interface Args {
  command: string;
  rest: string[];
  dryRun: boolean;
  notify: boolean;
  account?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { command: "apply", rest: [], dryRun: false, notify: false };
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") args.dryRun = true;
    else if (a === "--notify") args.notify = true;
    else if (a === "--account") args.account = argv[++i];
    else if (a === "-h" || a === "--help") args.command = "help";
    else positional.push(a);
  }
  if (args.command !== "help" && positional.length) args.command = positional.shift()!;
  args.rest = positional;
  return args;
}

async function cmdApply(config: Config, args: Args): Promise<number> {
  const accounts = selectAccounts(config, args.account ? [args.account] : undefined);
  const { failed } = await applyAll(config, accounts, { dryRun: args.dryRun });
  return failed ? 1 : 0;
}

async function cmdList(config: Config, args: Args): Promise<number> {
  const accounts = selectAccounts(config, args.account ? [args.account] : undefined);
  const checks = await checkAll(config, accounts);
  for (const c of checks) {
    if (c.error) {
      console.log(`\n${c.account}: ${c.error}`);
      continue;
    }
    console.log(`\n${c.account}: ${c.issues.length} open issue(s)`);
    for (const i of c.issues) {
      const state =
        i.state === "applied" ? `applied (${i.note})` : i.state === "ignored" ? `ignored: ${i.note}` : "will apply";
      console.log(
        `  ${i.scrip.padEnd(8)} ${i.companyName.slice(0, 40).padEnd(40)} ${`${i.shareTypeName}/${i.shareGroupName}`.padEnd(24)} closes ${i.issueCloseDate ?? "?"}  ${state}`,
      );
    }
  }
  return checks.some((c) => c.error) ? 1 : 0;
}

async function cmdResults(config: Config, args: Args): Promise<number> {
  let code = 0;
  const report: string[] = [];
  for (const acc of selectAccounts(config, args.account ? [args.account] : undefined)) {
    const ms = new MeroShare();
    try {
      await ms.login(acc.dp, acc.username, acc.password);
      const apps = (await ms.applications(10)).slice(0, 10);
      console.log(`\n${acc.name}: last ${apps.length} application(s)`);
      for (const app of apps) {
        let status = app.statusName ?? "?";
        let got = "";
        try {
          const r = await ms.applicationReport(app.applicantFormId);
          status = r.statusName ?? status;
          if (r.receivedKitta) got = ` (${r.receivedKitta} kitta)`;
        } catch {}
        const line = `${app.scrip.padEnd(8)} ${app.companyName.slice(0, 40).padEnd(40)} ${status}${got}`;
        console.log(`  ${line}`);
        report.push(`${acc.name}: ${app.scrip} ${status}${got}`);
      }
    } catch (e) {
      console.log(`\n${acc.name}: ${errorText(e)}`);
      code = 1;
    } finally {
      await ms.logout();
    }
  }
  if (args.notify && report.length) await notify(config.settings, "MeroShare results", report.join("\n"));
  return code;
}

async function cmdDps(args: Args): Promise<number> {
  const q = args.rest.join(" ").toLowerCase();
  const dps = (await listDPs()).filter((d) => !q || d.name.toLowerCase().includes(q) || d.code.includes(q));
  for (const d of dps.sort((a, b) => a.name.localeCompare(b.name))) console.log(`${d.code}  ${d.name}`);
  if (!dps.length) console.log("No DP matched.");
  return 0;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  switch (args.command) {
    case "help":
      console.log(HELP);
      return 0;
    case "dps":
      return cmdDps(args);
    case "apply":
      return cmdApply(loadConfig(), args);
    case "list":
      return cmdList(loadConfig(), args);
    case "results":
      return cmdResults(loadConfig(), args);
    default:
      console.log(`Unknown command "${args.command}".\n${HELP}`);
      return 2;
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    log(errorText(e));
    process.exit(1);
  },
);
