import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "./log.ts";

export interface Account {
  name: string;
  dp: string;
  username: string;
  password: string;
  crn: string;
  pin: string;
  kitta: number | "min";
  bank?: string;
  enabled: boolean;
}

export type NotifyWhen = "always" | "changes" | "never";

export interface Settings {
  shareTypes: string[];
  shareGroups: string[];
  skipScrips: string[];
  notifyWhen: NotifyWhen;
  concurrency: number;
  ntfyTopic?: string;
  telegramBotToken?: string;
  telegramChatId?: string;
}

export interface Config {
  settings: Settings;
  accounts: Account[];
}

const REQUIRED = ["dp", "username", "password", "crn", "pin"] as const;

export function loadConfig(): Config {
  const path = process.env.MEROSHARE_CONFIG
    ? resolve(process.env.MEROSHARE_CONFIG)
    : resolve(ROOT, "config.json");

  if (!existsSync(path)) {
    throw new Error(
      `No config found at ${path}.\nCopy config.example.json to config.json and fill in your details.`,
    );
  }

  let raw: any;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`config.json is not valid JSON: ${(e as Error).message}`);
  }

  const s = raw.settings ?? {};
  const settings: Settings = {
    shareTypes: s.shareTypes ?? ["IPO"],
    shareGroups: s.shareGroups ?? ["Ordinary Shares"],
    skipScrips: (s.skipScrips ?? []).map((x: string) => x.toUpperCase()),
    notifyWhen: s.notifyWhen ?? "changes",
    concurrency: Math.min(Math.max(Math.floor(Number(s.concurrency) || 3), 1), 10),
    ntfyTopic: s.ntfyTopic || undefined,
    telegramBotToken: s.telegramBotToken || undefined,
    telegramChatId: s.telegramChatId ? String(s.telegramChatId) : undefined,
  };
  if (!["always", "changes", "never"].includes(settings.notifyWhen)) {
    throw new Error(`settings.notifyWhen must be "always", "changes" or "never".`);
  }

  if (!Array.isArray(raw.accounts) || raw.accounts.length === 0) {
    throw new Error("config.json has no accounts.");
  }

  const accounts: Account[] = raw.accounts.map((a: any, i: number) => {
    const label = a.name || `Account ${i + 1}`;
    for (const key of REQUIRED) {
      if (a[key] === undefined || a[key] === "") {
        throw new Error(`${label}: "${key}" is missing.`);
      }
      if (typeof a[key] !== "string") {
        throw new Error(`${label}: "${key}" must be in quotes (leading zeros matter).`);
      }
    }
    const kitta = a.kitta ?? "min";
    if (kitta !== "min" && !(Number.isInteger(kitta) && kitta > 0)) {
      throw new Error(`${label}: "kitta" must be a positive whole number or "min".`);
    }
    return {
      name: label,
      dp: a.dp,
      username: a.username,
      password: a.password,
      crn: a.crn,
      pin: a.pin,
      kitta,
      bank: a.bank || undefined,
      enabled: a.enabled !== false,
    };
  });

  return { settings, accounts };
}
