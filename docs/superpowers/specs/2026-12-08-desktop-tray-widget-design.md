# Ateva desktop widget: design draft

Status: draft for the owner's review, 2026-12-08. Nothing is built yet.

## Intent

The owner prefers a desktop tray app over the VS Code panel or OS notifications.

- **Who:** anyone with a laptop, not only developers.
- **How it runs:** it can start at login and opens as a small widget the person can drag anywhere.
- **What it shows:** useful tools the person picks, plus a sponsor card.
- **Payment:** the person earns while the widget is in front of them and they are present.
- **The theory:** the more useful the widget, the more people look at it, and the more ad views they see.

This draft keeps that idea. It changes the parts that would otherwise sink it.

## The idea, refined

1. **A widget people want to keep open.**
   - **Tools:** a small set the person can pick and arrange: AI agent status (from the existing Claude Code and Codex hooks), a focus timer, a local to-do list, a clock with extra time zones, and an optional notes pad.
   - **Storage:** everything stays on the device. No accounts are needed for the tools.
2. **One sponsor card, in a fixed slot.**
   - It never moves, never animates and never makes a sound.
   - It changes at most every few minutes.
   - It is always labelled "Sponsored".
3. **Earnings come from qualified views, not from time.**
   - A view counts only when the card was visible and the person was present (rules below).
   - The person earns a published share of what the sponsor paid for that view. There is no fixed hourly rate.
   - Earnings per hour have a cap.
4. **Developers first, everyone later.**
   - Agent waits are proven by the hooks, so developer views are the strongest proof Ateva can sell first.
   - The tools work for anyone from day one.
5. **Starts at login, by choice.**
   - First run asks the person whether to start at login, with "Yes" preselected.
   - Turning it off later takes one click.

## What could go wrong, and the fix for each

### Fraud: people faking presence

| Risk                                                                | Fix                                                                                                                                                                                               |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mouse jigglers, auto-clickers or scripts keep the input check happy | Pay per qualified view, not per minute, with a cap per hour. Flag accounts with patterns no person makes, such as perfectly periodic input or 20-hour days. Flagged earnings are held for review. |
| Many devices or virtual machines run by one person                  | The server registers devices (`/extension/register-device` already does this). Identity checks happen at payout, with one payout identity per person. Virtual-machine signals lower trust.        |
| A modified client reports fake views                                | The server decides every view and every earning. The client only reports signed events, reusing the existing event signing and replay protection.                                                 |
| Fast cash-out before fraud is seen                                  | A minimum payout amount, plus a hold period before earnings can be paid out.                                                                                                                      |

### Advertisers

| Risk                                                   | Fix                                                                                                                                                                           |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Big ad networks generally ban paying users to view ads | Sell to sponsors directly. Tell them plainly that views are rewarded, and report only qualified views.                                                                        |
| Sponsors won't pay enough to cover payouts             | Payouts are a share of sponsor revenue, so margin cannot go negative. The pilot's stop rules (below) test sponsor price before scaling.                                       |
| No sponsors at launch                                  | Start with developer-tool sponsors, who fit the first users. Show house messages (Ateva tips) until paid demand exists; they earn the person nothing, and the widget says so. |

### Security and trust

| Risk                                                                        | Fix                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ad code running inside a desktop app could take over the machine            | Show only images and text served from Ateva's own server. No third-party scripts, no tracking pixels. Clicks open the person's normal browser.                                                                       |
| Watching input looks like a keylogger, and macOS asks for scary permissions | Never hook the keyboard or mouse. Ask the OS only "seconds since last input", which needs no special permission (macOS, Windows, and Linux through the idle protocol). Never read keys, window titles or the screen. |
| Antivirus flags the app as adware                                           | Sign the app on every system (Apple notarization, a Windows code-signing certificate). Disclose clearly, bundle nothing, and make uninstall one step.                                                                |
| Starting at login feels sneaky                                              | Ask on first run, show it in settings, and stay listed in the OS login items.                                                                                                                                        |
| A bad update or a bad ad goes out                                           | Signed auto-updates, plus a server switch that stops all ads at once while the tools keep working.                                                                                                                   |

### Privacy and law (not legal advice; a lawyer must review before any real payout)

- **Paying people brings:**
  - identity checks;
  - tax reporting, which depends on the country and the amount;
  - possibly payment licensing.
- Use a payout provider that handles these. Launch in a small set of countries first.
- Adults only, 18 and over.
- **No earnings claims** that set false expectations. Show the person's real earnings, and state that rates change.
- **Privacy policy:** it must say exactly what is collected: idle seconds, view events and device id. Nothing else.
- **Consent:** where the law requires consent (for example under GDPR), ask for it before the first ad.

### Everyday use

| Risk                                                               | Fix                                                                                                                                                                                                                          |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A widget always on top gets in the way                             | Pin on or off, a compact size, snapping to screen edges, adjustable transparency.                                                                                                                                            |
| The widget lands off screen after a monitor is unplugged           | Remember position per monitor layout. If the saved spot is off screen, move it back on.                                                                                                                                      |
| Ads during a presentation, screen share, game or full-screen video | The person's choice: a setting "Hide the ad when an app is full screen", off by default (the owner works full screen and wants the widget there). Do Not Disturb and screen sharing hide the card where the OS reports them. |
| Battery and memory drain                                           | Use a light framework (Tauri 2 rather than Electron). Do almost no work while idle. Measure CPU and memory in tests against a set budget.                                                                                    |
| Ateva's server or the internet is down                             | The tools keep working. Views queue on disk and send later, reusing the CLI's spool approach. Ads pause.                                                                                                                     |
| Linux trays differ (GNOME hides tray icons without an extension)   | The widget also opens from an app launcher entry and a global shortcut, so the tray icon is optional.                                                                                                                        |
| Linux Wayland may ignore "always on top"                           | Document it. Fall back to a normal window. Count views only when the OS confirms the window is visible.                                                                                                                      |

## The one rule that must change on the server

The VS Code panel's view rule (`apps/vscode-extension/src/viewability-state.ts`) requires the surface to have **focus**. A desktop widget is almost never focused: the person is typing in another app while it sits beside them.

The widget needs its own rule. A view qualifies when all of these hold:

1. the widget is on screen and not covered, where the OS can tell (macOS reports this; on Windows and Linux it's a best effort);
2. the screen is unlocked and awake;
3. there was input within the last short window, measured by OS idle time;
4. Do Not Disturb is off (and nothing is full screen, if the person turned that setting on).

The server has to accept this rule for the desktop client only, without loosening the VS Code rule.

## What it reuses from this repo

- **Ad and view endpoints:** the server's existing ad request, rendered, qualified-view, click and balance endpoints (`apps/vscode-extension/src/api-client.ts` shows the calls). The widget is a new client type for them.
- **Agent status:** the existing Claude Code and Codex hook events.
- **Event handling:** the existing signing, replay protection and on-disk spool.

## Pilot and stop rules

These thresholds are proposals, not market data.

- **Scope:** 20 to 30 users, two weeks, on one OS first (the one most pilot users run).
- **Stop or rethink if any of these happen:**
  - fewer than half still run the widget in week two;
  - no sponsor will pay enough per 1,000 qualified views to cover the users' share plus costs;
  - more than 10% of views get flagged as automated.

## Open questions for the owner

1. Which OS first: macOS, Windows or Linux?
2. What share of sponsor revenue goes to the person?
3. Which countries for the first payouts?

## Optional, not in this design

- Calendar and email tools, which need sign-in to other services.
- Third-party add-on tools.
- A mobile companion app.
