---
title: Device Tools
description: Check connections, send files, approve exit nodes and manage TailSocks.
---

# Device Tools

Checking connections, sending files and managing TailSocks need the
[Headplane Agent](/features/agent). They run only when you ask for them.

## Check connections

**Check connections** on the Machines and Exit Nodes pages pings every machine
that is online, and **Check connection** on a machine's page pings just that
one. The result shows the latency and whether the traffic goes directly or
through a relay. It is measured from the Headplane server, so another device may
have a different path.

## Needs attention

The Machines page lists what probably needs a person:

- keys that have expired, or expire within 14 days
- offline machines that other devices use for a subnet or as an exit node
- subnet routes nobody has approved, and exit nodes when none is approved
- a subnet served by one machine that lies inside another machine's subnet
- clients ten or more minor versions behind the newest one on the network

Dismiss the ones that are fine. Dismissing applies to everyone who uses this
Headplane, and a warning comes back if what it is about changes.

## Exit nodes

The Exit Nodes page lists every machine that offers to be an exit node. The
switch approves it or takes the approval back.

## Send a file

Choose **Send a file** in a machine's menu. Headplane passes the file on through
Taildrop as it arrives and does not store it. Files can be 2 GB at most, and one
file is sent at a time, at no more than 8 MB per second.

Taildrop only works between devices of the same owner. The agent's node must
therefore belong to the same user as the receiving device. A tagged agent, which
is what Headplane registers by default, cannot send files.

If a reverse proxy in front of Headplane limits the size of uploads, its limit
applies too.

## Manage TailSocks

[TailSocks](/features/add-device) on Android can be managed from Headplane:

1. In TailSocks on the device, open Settings, search for remote management, and
   turn it on.
2. Show a pairing code on the device.
3. In Headplane, choose **Manage TailSocks** in the machine's menu and enter the
   code.

You can then see the device's state and log, choose its exit node, change common
settings and reconnect it. When a change could cut the device off, the device
undoes it after a minute unless Headplane can still reach it.

The pairing is stored encrypted with a key derived from `server.cookie_secret`.
If you change that secret, pair the devices again.

## Policy templates

The Templates tab under Access Control adds common rules to your policy without
touching the rest of it, comments included. Nothing is saved until you choose
**Save**. If Headscale reads its policy from a file, Headplane cannot save it;
copy the result and replace the file yourself.
