# MeroShare Auto-Apply (browserless)

Applies for open IPOs on MeroShare for one or more accounts. It calls the MeroShare
backend API directly, so it needs no browser, no Playwright, no build step and no
runtime dependencies. A run takes a few seconds.

## Setup

Requires Node.js 22.18 or newer (it runs the TypeScript directly).

```bash
cp config.example.json config.json   # then edit config.json
npm run dps -- aakash                # find your DP code by name
npm run list                         # check login works and see open IPOs
npm run dry-run                      # see exactly what would be applied
npm run apply                        # apply for real
```

`npm install` is only needed if you want editor types / `npm run typecheck`.

## Web UI

```bash
npm run web
```

Then open http://127.0.0.1:3000 (set `PORT` to use another port).

1. Click "Check open issues". Every enabled account logs in and the page shows which
   IPOs are open and, for each account, whether it has applied yet.
2. Untick any issue you don't want.
3. Click "Apply for N accounts". Each account's row updates as it finishes, with the
   reason shown for anything that failed. Tick "Dry run" first to preview without applying.

After a run you can click Apply again to retry only the accounts that failed.
The server only listens on your own computer and reads `config.json` on every request,
so edits to it take effect without a restart.

## Commands

| Command | What it does |
|---|---|
| `npm run apply` | Applies for every open issue that matches your settings and that you haven't applied to yet |
| `npm run dry-run` | Same, but only prints what it would apply |
| `npm run list` | Lists open issues per account: applied, will apply, or ignored (and why) |
| `npm run results` | Your last 10 applications with allotment status (`-- --notify` to push them) |
| `npm run dps -- <search>` | Looks up DP codes, no login needed |
| `npm run web` | Starts the web UI |

Add `-- --account Mom` to any command to run it for one account only (this also works
for accounts marked `"enabled": false`).

## config.json

```jsonc
{
  "settings": {
    "shareTypes": ["IPO"],              // add "FPO" etc. if you want
    "shareGroups": ["Ordinary Shares"], // skips debentures, mutual funds...
    "skipScrips": [],                   // e.g. ["XYZ"] to never apply to XYZ
    "notifyWhen": "changes",            // "always" | "changes" | "never"
    "concurrency": 3,                   // accounts processed at the same time (1-10)
    "ntfyTopic": "",                    // optional, ntfy.sh topic
    "telegramBotToken": "",             // optional, Telegram bot
    "telegramChatId": ""
  },
  "accounts": [
    {
      "name": "Me",
      "dp": "19000",          // DP code (npm run dps)
      "username": "00614591", // keep in quotes: leading zeros matter
      "password": "...",
      "crn": "...",
      "pin": "1234",          // 4-digit transaction PIN
      "kitta": "min",         // "min" = the issue's minimum, or a number like 10
      "bank": "",             // part of a bank name if you have several linked
      "enabled": true
    }
  ]
}
```

- kitta: `"min"` reads each issue's minimum. A number is clamped to the issue's
  allowed min/max.
- notifyWhen: "changes" only notifies when something was applied or failed, so a
  daily schedule doesn't send a message every day.

### Notifications

- ntfy: pick a hard-to-guess topic, put it in `ntfyTopic`, subscribe in the ntfy app.
- Telegram: create a bot with @BotFather and put its token in `telegramBotToken`.
  Message the bot once, then open `https://api.telegram.org/bot<TOKEN>/getUpdates` to
  find your `chat.id` and put it in `telegramChatId`.

## Run it daily

### Windows

```powershell
powershell -ExecutionPolicy Bypass -File scripts\schedule-windows.ps1 -Time 10:30
```

If the PC is off at that time, the task runs as soon as it's back on. To remove it:
`Unregister-ScheduledTask -TaskName "MeroShare Auto Apply" -Confirm:$false`

### Linux / macOS

```
30 10 * * * cd /path/to/MeroShare-apply && node src/index.ts apply
```

Every run is also logged to `meroshare.log` with Nepal-time timestamps.

## Security

`config.json` holds your passwords and PIN in plain text. It is git-ignored, but keep it
private. Credentials go only to MeroShare (`webbackend.cdsc.com.np`), and summaries go
only to ntfy/Telegram if you configured them.

## Exit codes

- `0`: all good
- `1`: a login or application failed
- `2`: unknown command
