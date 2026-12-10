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
directly. Tap **Approve on this device instead**.

Approving needs permission to manage machines. Never approve a device you did
not start adding yourself.
