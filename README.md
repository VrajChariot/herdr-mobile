# herdr-mobile

Control [herdr](https://herdr.dev) (and the coding agents in it, e.g. omp) from an iPhone, and get a push when an agent **finishes** or **needs your input**.

```
iPhone ── Termius (SSH, key-only) ──► Tailscale ──► Mac: sshd ──► `herdr` (attaches to the running session)
iPhone ◄── Bark push ◄── api.day.app ◄── bark-bridge.mjs (polls herdr's socket on the Mac)
```

| Piece | Tool | Why |
|---|---|---|
| Network | Tailscale | Private path to the Mac from anywhere, no port forwarding |
| Control | Termius + SSH | Native app with Esc/Ctrl/Tab keys; herdr's full TUI |
| Notifications | Bark + `bark-bridge.mjs` | Free, no account, works reliably on iOS |

Tested on macOS (Apple Silicon), herdr 0.9.5, Node 26, iOS 26.

## 1. Tailscale

Install Tailscale on the Mac and the iPhone, signed in to the same account, VPN on. Note the Mac's IP (`tailscale ip -4`, e.g. `100.x.y.z`).

## 2. SSH from the iPhone (key-only)

1. **Mac:** System Settings → General → Sharing → **Remote Login** on, allow your user.
2. **iPhone:** install **Termius**. Keychain → `+` → Key → generate **ED25519**, label `iphone`. Copy the *public* key.
3. **Mac:** authorise it.
   ```sh
   mkdir -p ~/.ssh && chmod 700 ~/.ssh
   echo "ssh-ed25519 AAAA...your public key..." >> ~/.ssh/authorized_keys
   chmod 600 ~/.ssh/authorized_keys
   ```
4. **Termius:** new host → address = the Mac's Tailscale IP, username = your Mac user, **Key = `iphone`** (not password). Connect, then run `herdr`.
5. **Only after key login works**, disable passwords:
   ```sh
   sudo cp sshd/050-herdr.conf /etc/ssh/sshd_config.d/050-herdr.conf
   ```
   Verify from the Mac — this must print `Permission denied (publickey)`:
   ```sh
   ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password <user>@<tailscale-ip>
   ```

Why key-only: Remote Login listens on **all** interfaces (LAN, public Wi-Fi), not just Tailscale. On macOS `ListenAddress` in `sshd_config` does nothing (launchd owns port 22), so key-only auth is the protection.

## 3. Notifications (Bark)

1. iPhone: install **Bark** (App Store), allow notifications.
2. Find your **device key**: the short string (about 22 characters) in the example URL `https://api.day.app/<KEY>/Push Title/Push Content`. A 64-character hex string is the raw push token, not the key (Bark answers `failed to get device token`).
3. Test it:
   ```sh
   curl "https://api.day.app/<KEY>/herdr%20test/hello"
   ```
4. Install the bridge:
   ```sh
   cp bark.json.example bark.json     # put your device key in it (gitignored)
   ./install.sh
   ```
   `install.sh` copies the bridge to `~/.config/herdr/`, installs a launchd agent `dev.herdr.bark-bridge` (starts at login, restarts on crash), and sends a test push. Needs `node` and `herdr` in `PATH`.

### What it sends

`bark-bridge.mjs` polls herdr's socket (`~/.config/herdr/herdr.sock`, method `agent.list`) every 1.5 s.

| Transition | Push | Level |
|---|---|---|
| any → `blocked` (held 2 s) | `Input needed: <pane title>` + last lines of the pane | `timeSensitive` (breaks through Focus) |
| `working` → `done`/`idle` (held 4 s) | `Finished: <pane title>` + last lines | `active` |

Notes: agents already present at startup never notify; a "finished" push requires having observed `working` first; the hold times filter flicker between tool calls. Each successful send is logged as `sent: <title>` in `~/.config/herdr/bark-bridge.log`.

`node ~/.config/herdr/bark-bridge.mjs --test` sends a test push using the first agent's pane text.

## 4. Verify (don't trust `--test` alone)

`--test` only proves the push call works. Trigger the real paths with a throwaway agent:

```sh
P=$(herdr pane split --current --direction down --cwd "$PWD" --no-focus | node -p 'JSON.parse(require("fs").readFileSync(0)).result.pane.pane_id')
herdr agent start notiftest --kind omp --pane "$P"

# Finished — task must outlast the 1.5 s poll
herdr agent prompt notiftest "Run the shell command 'sleep 15' with your bash tool, then reply: done" --wait

# Input needed
herdr agent prompt notiftest "Use your ask tool to ask me: red or blue? Wait for my answer." --wait   # returns blocked

herdr agent send-keys notiftest esc; herdr pane close "$P"
```

Expect `Finished: …` and `Input needed: …` on the phone, and matching `sent:` lines in the log.

## Gotchas we hit

- **ntfy did not work on iOS.** Messages reached the server and appeared when the app was opened, but no push banner ever arrived, even after reinstalling and trying the web app. This matches [binwiederhier/ntfy#1305](https://github.com/binwiederhier/ntfy/issues/1305). Bark replaced it.
- **ntfy headers crashed on emoji.** Pane titles contain emoji; HTTP headers must be ByteStrings. Bark's JSON body avoids this.
- **Mac must be awake.** If it sleeps, SSH and notifications stop. While on power: `caffeinate -s`, or `sudo pmset -c sleep 0`. Neither survives closing the lid. For lid-closed use: `sudo pmset -a disablesleep 1` (undo with `0`).
- **Phone connection can shrink the Mac window.** Per herdr's docs, when two clients view the same tab the last one interacted with controls pane sizes. View a different workspace/tab on the phone, or detach with `ctrl+b q`. Agents keep running.
- **launchd's PATH is minimal.** The agent sets `PATH` explicitly so `herdr` is found.
- **Reboot:** log in on the Mac once so the user launch agent starts.

## Uninstall

```sh
launchctl bootout gui/$(id -u)/dev.herdr.bark-bridge
rm ~/Library/LaunchAgents/dev.herdr.bark-bridge.plist ~/.config/herdr/bark-bridge.{mjs,log} ~/.config/herdr/bark.json
sudo rm /etc/ssh/sshd_config.d/050-herdr.conf   # re-enables password SSH
```

## Security

Never commit `bark.json` (the device key lets anyone push to your phone) or any private SSH key. Pushes contain snippets of pane output; Bark's public server sees them.
