import type { Settings } from "./config.ts";
import { errorText, log } from "./log.ts";

export async function notify(settings: Settings, title: string, message: string): Promise<void> {
  const jobs: Array<{ name: string; run: Promise<Response> }> = [];

  if (settings.ntfyTopic) {
    jobs.push({
      name: "ntfy",
      run: fetch(`https://ntfy.sh/${encodeURIComponent(settings.ntfyTopic)}`, {
        method: "POST",
        headers: { Title: title, Tags: "chart_with_upwards_trend" },
        body: message,
        signal: AbortSignal.timeout(15_000),
      }),
    });
  }

  if (settings.telegramBotToken && settings.telegramChatId) {
    jobs.push({
      name: "Telegram",
      run: fetch(`https://api.telegram.org/bot${settings.telegramBotToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: settings.telegramChatId, text: `${title}\n\n${message}` }),
        signal: AbortSignal.timeout(15_000),
      }),
    });
  }

  const results = await Promise.allSettled(jobs.map((j) => j.run));
  results.forEach((r, i) => {
    const name = jobs[i].name;
    if (r.status === "rejected") log(`${name} notification failed: ${errorText(r.reason)}`);
    else if (!r.value.ok) log(`${name} notification failed: HTTP ${r.value.status}`);
  });
}
