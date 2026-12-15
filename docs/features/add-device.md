# Adding Devices by QR Code

When you sign in to Tailscale on a new device, Headscale shows a page with a
command to run on the server. Headplane can replace that page with a QR code, so
you can approve the device from a phone that can sign in to Headplane. The new
device never needs to sign in to Headplane itself.

## Setup

Headplane and Headscale must share a hostname behind a reverse proxy. Send
Headscale's registration page to Headplane's `/add-device` page, with the key in
the URL fragment. With Caddy, add this above the rule that proxies to Headscale:

```txt
@register path_regexp key ^/register/(hskey-authreq-[A-Za-z0-9_-]{24})$
handle @register {
	redir * /admin/add-device#{re.key.1} 302
}
```

This needs Headscale 0.29 or newer. Do not add it if Headscale uses OIDC: its
registration page is then part of the sign-in and must not be replaced.

While Headplane is down, new devices cannot open this page. Use
`headscale auth register` with the key from the sign-in URL instead.

## Adding a device

1. Start signing in to Tailscale on the new device. Its browser shows a QR code
   and a four-character code.
2. Scan the QR code with a phone that can sign in to Headplane. Sign in there if
   asked.
3. Check that both screens show the same code, pick an owner if asked, and tap
   **Approve**. Tailscale connects on the new device by itself.

Some devices, such as TVs, show a QR code that opens this page on your phone
directly. Tap **Approve on this device instead**. On a device already signed in
to Headplane, the page skips its QR code and opens the approval directly.

Approving needs permission to manage machines. Never approve a device you did
not start adding yourself.

## Adding a phone with TailSocks

[TailSocks](https://github.com/bropines/tailsocks) can join a tailnet from a
link, without typing the server address or waiting for an approval.

1. In **Machines**, open **Add Device** and choose **Add a Phone (TailSocks)**.
2. Pick the owner and tap **Create link**. Headplane creates a pre-auth key that
   works once and lasts 10 minutes.
3. On the same phone, tap **Open in TailSocks on this phone**. On another phone,
   scan the QR code with TailSocks or the camera.
4. TailSocks asks before it signs in. The dialog says when the phone has joined.

Closing the dialog before the phone joins expires the key. Anyone who scans the
QR code while it is valid can join the tailnet, so show it only to the phone
you are adding. This needs a TailSocks build with `tailsocks://join` links.

### Hosting the app on Headplane

Set `tailsocks.release_repo` to the GitHub repository whose releases you want
phones to run (environment: `HEADPLANE_TAILSOCKS__RELEASE_REPO`):

```yaml
tailsocks:
  release_repo: "owner/tailsocks"
```

Headplane then mirrors that repository's releases. The routes are public,
because a phone uses them before it is on the tailnet:

| Path                                            | What it serves                             |
| ----------------------------------------------- | ------------------------------------------ |
| `<base>/api/tailsocks/releases/latest`          | The newest release, in GitHub's JSON shape |
| `<base>/api/tailsocks/releases`                 | The ten newest releases, betas included    |
| `<base>/api/tailsocks/apk/<file>`               | One APK of those releases                  |
| `<base>/api/tailsocks/latest.apk?abi=arm64-v8a` | Redirects to the newest APK for an ABI     |

An APK is downloaded from GitHub the first time a phone asks for it and kept
under `server.data_path`/tailsocks; older releases are removed.

With hosting on, the Add a Phone dialog offers **Install it** for this phone and
a download QR code for another phone. The join link also carries an `updates`
address, and TailSocks checks Headplane for updates from then on. The app on
the phone must be signed with the same key as the hosted APKs, or Android
refuses the update.
