import type { Account, Config, Settings } from "./config.ts";
import { MeroShare } from "./meroshare.ts";
import type { Bank, BankDetail, Issue } from "./meroshare.ts";
import { errorText, log } from "./log.ts";
import { notify } from "./notify.ts";

export interface IssueInfo {
  companyShareId: number;
  scrip: string;
  companyName: string;
  shareTypeName: string;
  shareGroupName: string;
  issueCloseDate?: string;
}

export type IssueState = "open" | "applied" | "ignored";

export interface CheckedIssue extends IssueInfo {
  state: IssueState;
  note?: string;
}

export interface AccountCheck {
  account: string;
  owner?: string;
  error?: string;
  issues: CheckedIssue[];
}

export type ApplyStatus = "applied" | "dry-run" | "already" | "ignored" | "failed";

export interface ApplyResult extends IssueInfo {
  status: ApplyStatus;
  kitta?: number;
  message: string;
}

export interface AccountApply {
  account: string;
  owner?: string;
  error?: string;
  results: ApplyResult[];
}

export interface ApplyOptions {
  dryRun: boolean;
  issueIds?: number[];
}

export interface Hooks<R> {
  onStart?: (account: string) => void;
  onDone?: (result: R) => void;
}

export function selectAccounts(config: Config, names?: string[]): Account[] {
  if (!names?.length) return config.accounts.filter((a) => a.enabled);
  const byName = new Map(config.accounts.map((a) => [a.name.toLowerCase(), a]));
  return names.map((n) => {
    const acc = byName.get(n.toLowerCase());
    if (!acc) throw new Error(`No account named "${n}" in config.json.`);
    return acc;
  });
}

export function filterReason(issue: Issue, s: Settings): string | undefined {
  if (!s.shareTypes.includes(issue.shareTypeName)) return `type is ${issue.shareTypeName}`;
  if (!s.shareGroups.includes(issue.shareGroupName)) return `group is ${issue.shareGroupName}`;
  if (s.skipScrips.includes(issue.scrip.toUpperCase())) return "in skipScrips";
  return undefined;
}

function info(issue: Issue): IssueInfo {
  return {
    companyShareId: issue.companyShareId,
    scrip: issue.scrip,
    companyName: issue.companyName,
    shareTypeName: issue.shareTypeName,
    shareGroupName: issue.shareGroupName,
    issueCloseDate: issue.issueCloseDate,
  };
}

async function kittaFor(ms: MeroShare, issue: Issue, wanted: number | "min", tag: string): Promise<number> {
  let min = 10;
  let max = Number.POSITIVE_INFINITY;
  try {
    const d = await ms.issueDetail(issue.companyShareId);
    min = Number(d.minUnit) || min;
    max = Number(d.maxUnit) || max;
  } catch (e) {
    log(`${tag} Could not read min/max kitta for ${issue.scrip}, using ${min}: ${errorText(e)}`);
  }
  if (wanted === "min") return min;
  const kitta = Math.min(Math.max(wanted, min), max);
  if (kitta !== wanted) log(`${tag} Kitta changed from ${wanted} to ${kitta} (allowed ${min}-${max})`);
  return kitta;
}

async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export async function checkAccount(acc: Account, settings: Settings): Promise<AccountCheck> {
  const out: AccountCheck = { account: acc.name, issues: [] };
  const ms = new MeroShare();
  try {
    await ms.login(acc.dp, acc.username, acc.password);
    out.owner = (await ms.ownDetail()).name;
    for (const issue of await ms.openIssues()) {
      const reason = filterReason(issue, settings);
      out.issues.push({
        ...info(issue),
        state: issue.action ? "applied" : reason ? "ignored" : "open",
        note: issue.action ?? reason,
      });
    }
  } catch (e) {
    out.error = errorText(e);
  } finally {
    await ms.logout();
  }
  return out;
}

export async function applyAccount(acc: Account, settings: Settings, opts: ApplyOptions): Promise<AccountApply> {
  const out: AccountApply = { account: acc.name, results: [] };
  const ms = new MeroShare();
  const tag = `[${acc.name}]`;
  try {
    await ms.login(acc.dp, acc.username, acc.password);
    const own = await ms.ownDetail();
    out.owner = own.name;
    log(`${tag} Logged in as ${own.name}.`);

    const issues = (await ms.openIssues()).filter(
      (i) => !opts.issueIds || opts.issueIds.includes(i.companyShareId),
    );
    if (!issues.length) log(`${tag} No open issues to apply for.`);

    let payFrom: { bank: Bank; detail: BankDetail } | undefined;

    for (const issue of issues) {
      const label = `${issue.scrip} (${issue.companyName})`;
      const reason = filterReason(issue, settings);
      if (issue.action) {
        log(`${tag} Already applied to ${label} (${issue.action})`);
        out.results.push({ ...info(issue), status: "already", message: issue.action });
        continue;
      }
      if (reason) {
        log(`${tag} Skipped ${label}: ${reason}`);
        out.results.push({ ...info(issue), status: "ignored", message: reason });
        continue;
      }

      try {
        if (!payFrom) {
          const acct = await ms.bankAccount(acc.bank);
          if (acct.note) log(`${tag} ${acct.note}`);
          payFrom = acct;
        }
        const kitta = await kittaFor(ms, issue, acc.kitta, tag);

        if (opts.dryRun) {
          const message = `Would apply ${kitta} kitta from ${payFrom.bank.name}`;
          log(`${tag} Dry run: ${message} to ${label}`);
          out.results.push({ ...info(issue), status: "dry-run", kitta, message });
          continue;
        }

        const message = await ms.apply({
          own,
          bank: payFrom.bank,
          detail: payFrom.detail,
          issue,
          kitta,
          crn: acc.crn,
          pin: acc.pin,
        });
        log(`${tag} Applied ${kitta} kitta to ${label}: ${message}`);
        out.results.push({ ...info(issue), status: "applied", kitta, message });
      } catch (e) {
        log(`${tag} Failed to apply to ${label}: ${errorText(e)}`);
        out.results.push({ ...info(issue), status: "failed", message: errorText(e) });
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

export function checkAll(config: Config, accounts: Account[], hooks: Hooks<AccountCheck> = {}) {
  return pool(accounts, config.settings.concurrency, async (acc) => {
    hooks.onStart?.(acc.name);
    const result = await checkAccount(acc, config.settings);
    hooks.onDone?.(result);
    return result;
  });
}

export function summarize(results: AccountApply[]): string {
  return results
    .map((r) => {
      if (r.error) return `${r.account}: error: ${r.error}`;
      const applied = r.results
        .filter((x) => x.status === "applied" || x.status === "dry-run")
        .map((x) => `${x.scrip} x${x.kitta}${x.status === "dry-run" ? " (dry run)" : ""}`);
      const failed = r.results.filter((x) => x.status === "failed").map((x) => `${x.scrip}: ${x.message}`);
      const parts: string[] = [];
      if (applied.length) parts.push(`applied ${applied.join(", ")}`);
      if (failed.length) parts.push(`failed ${failed.join("; ")}`);
      return `${r.account}: ${parts.join(" | ") || "nothing new"}`;
    })
    .join("\n");
}

export async function applyAll(
  config: Config,
  accounts: Account[],
  opts: ApplyOptions,
  hooks: Hooks<AccountApply> = {},
): Promise<{ results: AccountApply[]; summary: string; failed: boolean }> {
  log(`Starting${opts.dryRun ? " (dry run)" : ""} for ${accounts.length} account(s)...`);

  const results = await pool(accounts, config.settings.concurrency, async (acc) => {
    hooks.onStart?.(acc.name);
    const result = await applyAccount(acc, config.settings, opts);
    hooks.onDone?.(result);
    return result;
  });

  const summary = summarize(results);
  log(`Summary:\n${summary}`);

  const failed = results.some((r) => r.error || r.results.some((x) => x.status === "failed"));
  const changed = failed || results.some((r) => r.results.some((x) => x.status === "applied"));
  const { notifyWhen } = config.settings;
  if (!opts.dryRun && (notifyWhen === "always" || (notifyWhen === "changes" && changed))) {
    await notify(config.settings, "MeroShare IPO", summary);
  }

  log("Done.");
  return { results, summary, failed };
}
