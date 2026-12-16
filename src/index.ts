import { loadConfig } from "./config.ts";
import type { Account, Config, Settings } from "./config.ts";
import { MeroShare, listDPs } from "./meroshare.ts";
import type { Bank, BankDetail, Issue } from "./meroshare.ts";
import { errorText, log } from "./log.ts";
import { notify } from "./notify.ts";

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

function selectAccounts(config: Config, name?: string): Account[] {
  if (name) {
    const match = config.accounts.filter((a) => a.name.toLowerCase() === name.toLowerCase());
    if (!match.length) throw new Error(`No account named "${name}" in config.json.`);
    return match;
  }
  return config.accounts.filter((a) => a.enabled);
}

function filterReason(issue: Issue, s: Settings): string | undefined {
  if (!s.shareTypes.includes(issue.shareTypeName)) return `type is ${issue.shareTypeName}`;
  if (!s.shareGroups.includes(issue.shareGroupName)) return `group is ${issue.shareGroupName}`;
  if (s.skipScrips.includes(issue.scrip.toUpperCase())) return "in skipScrips";
  return undefined;
}

async function kittaFor(ms: MeroShare, issue: Issue, wanted: number | "min"): Promise<number> {
  let min = 10;
  let max = Number.POSITIVE_INFINITY;
  try {
    const d = await ms.issueDetail(issue.companyShareId);
    min = Number(d.minUnit) || min;
    max = Number(d.maxUnit) || max;
  } catch (e) {
    log(`Could not read min/max kitta, using ${min}: ${errorText(e)}`);
  }
  if (wanted === "min") return min;
  const kitta = Math.min(Math.max(wanted, min), max);
  if (kitta !== wanted) log(`Kitta changed from ${wanted} to ${kitta} (allowed ${min}-${max})`);
  return kitta;
}

interface Outcome {
  account: string;
  applied: string[];
  failed: string[];
  error?: string;
}

async function applyForAccount(acc: Account, settings: Settings, dryRun: boolean): Promise<Outcome> {
  const out: Outcome = { account: acc.name, applied: [], failed: [] };
  const ms = new MeroShare();
  const tag = `[${acc.name}]`;
  try {
    await ms.login(acc.dp, acc.username, acc.password);
    const own = await ms.ownDetail();
    log(`${tag} Logged in as ${own.name}.`);

    const issues = await ms.openIssues();
    if (!issues.length) log(`${tag} No open issues right now.`);

    let payFrom: { bank: Bank; detail: BankDetail } | undefined;

    for (const issue of issues) {
      const label = `${issue.scrip} (${issue.companyName})`;
      const reason = filterReason(issue, settings);
      if (reason) {
        log(`${tag} Skipped ${label}: ${reason}`);
        continue;
      }
      if (issue.action) {
        log(`${tag} Already applied to ${label} (${issue.action})`);
        continue;
      }

      try {
        if (!payFrom) {
          const acct = await ms.bankAccount(acc.bank);
          if (acct.note) log(`${tag} ${acct.note}`);
          payFrom = acct;
        }
        const kitta = await kittaFor(ms, issue, acc.kitta);

        if (dryRun) {
          log(`${tag} Dry run: would apply ${kitta} kitta to ${label} from ${payFrom.bank.name}`);
          out.applied.push(`${issue.scrip} x${kitta} (dry run)`);
          continue;
        }

        const msg = await ms.apply({
          own,
          bank: payFrom.bank,
          detail: payFrom.detail,
          issue,
          kitta,
          crn: acc.crn,
          pin: acc.pin,
        });
        log(`${tag} Applied ${kitta} kitta to ${label}: ${msg}`);
        out.applied.push(`${issue.scrip} x${kitta}`);
      } catch (e) {
        log(`${tag} Failed to apply to ${label}: ${errorText(e)}`);
        out.failed.push(`${issue.scrip}: ${errorText(e)}`);
      }
    }
  } catch (e) {
    out.error = errorText(e);
    log(`${tag} ${out.error}`);
  } finally {
    await ms.logout();
  }
  return out;
}

async function cmdApply(config: Config, args: Args): Promise<number> {
  const accounts = selectAccounts(config, args.account);
  log(`Starting${args.dryRun ? " (dry run)" : ""} for ${accounts.length} account(s)...`);

  const outcomes: Outcome[] = [];
  for (const acc of accounts) outcomes.push(await applyForAccount(acc, config.settings, args.dryRun));

  const lines = outcomes.map((o) => {
    if (o.error) return `${o.account}: error: ${o.error}`;
    const parts: string[] = [];
    if (o.applied.length) parts.push(`applied ${o.applied.join(", ")}`);
    if (o.failed.length) parts.push(`failed ${o.failed.join("; ")}`);
    return `${o.account}: ${parts.join(" | ") || "nothing new"}`;
  });
  const summary = lines.join("\n");
  log(`Summary:\n${summary}`);

  const changed = outcomes.some((o) => o.error || o.applied.length || o.failed.length);
  const { notifyWhen } = config.settings;
  if (!args.dryRun && (notifyWhen === "always" || (notifyWhen === "changes" && changed))) {
    await notify(config.settings, "MeroShare IPO", summary);
  }

  log("Done.");
  return outcomes.some((o) => o.error || o.failed.length) ? 1 : 0;
}

async function cmdList(config: Config, args: Args): Promise<number> {
  let code = 0;
  for (const acc of selectAccounts(config, args.account)) {
    const ms = new MeroShare();
    try {
      await ms.login(acc.dp, acc.username, acc.password);
      const issues = await ms.openIssues();
      console.log(`\n${acc.name}: ${issues.length} open issue(s)`);
      for (const i of issues) {
        const state = i.action
          ? `applied (${i.action})`
          : filterReason(i, config.settings)
            ? `ignored: ${filterReason(i, config.settings)}`
            : "will apply";
        console.log(
          `  ${i.scrip.padEnd(8)} ${i.companyName.slice(0, 40).padEnd(40)} ${`${i.shareTypeName}/${i.shareGroupName}`.padEnd(24)} closes ${i.issueCloseDate ?? "?"}  ${state}`,
        );
      }
    } catch (e) {
      console.log(`\n${acc.name}: ${errorText(e)}`);
      code = 1;
    } finally {
      await ms.logout();
    }
  }
  return code;
}

async function cmdResults(config: Config, args: Args): Promise<number> {
  let code = 0;
  const report: string[] = [];
  for (const acc of selectAccounts(config, args.account)) {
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
