# TekitUp panel

The panel of [TekitUp](https://tekitup.net), an association in Mulhouse that runs its own network
(AS208674) and gives its members servers on Proxmox VE.

It is two websites served by one program:

- **The panel**, for the members: [panel.tekitup.net](https://panel.tekitup.net)
- **The administration**, for the people who run the association

## What it does

A member signs in with their school account, a password or a passkey, and gets four services:

| Service | What the member does |
| --- | --- |
| Servers | Asks for a virtual machine, chooses its system and its size, starts and stops it, opens its console, takes snapshots, reinstalls it, shares it with another member, connects it to the server of another member |
| Runners | Gives the token of a GitHub, GitLab, Forgejo or Gitea project and gets a CI machine of their own |
| Websites | Gets a name under a domain of the association for a server |
| Ports | Opens a port of a public IPv4 address to a port of a server, over TCP, UDP or both |

They also write to the association in **Support**, and read the answers there.

The panel of the members is in English and in French: it follows the browser, and a button changes it.
The emails a member gets follow it. To add a sentence, write it in English in `t('…')` and give its French
in `web/shared/fr.ts`: a test fails when one is missing. The administration is in English only.

An administrator manages the servers, the accounts and their limits, the list of members, the
names and ports given out, the support requests, the notice shown to everyone (and sent to them by
email when asked), the colors and the outgoing mail. Every action is written in the activity log.

## How it works

```
browser ──> panel (port 3000) ─┐
browser ──> admin (port 3001) ─┴─> one Node.js program ──> SQLite file
                                         │
                                         └──> Proxmox VE API (a token with few rights)
```

- The panel never makes a machine itself. It writes what a member asks in its database. A second
  machine of the association reads the request, does the work in Proxmox and writes the answer.
  That program is `provisioning.py`, in the NixOS configuration of the association
  (`tiu-nix-config`).
- The panel asks Proxmox directly for what is fast and safe: the state of a server, its graphs,
  start and stop, snapshots, the console.
- Websites and ports are applied by a gateway that asks the panel which name or port goes where.
- The administration is its own server on its own port, with its own files: nothing of it is in
  what a member downloads.

## Built with

TypeScript everywhere. [NestJS](https://nestjs.com) on Fastify for the API, React with
[Vite](https://vite.dev) and TanStack Query for the two interfaces, SQLite through `node:sqlite`.
Node.js 22.13 or newer; production runs Node.js 24.

## Run it on your machine

```sh
npm ci
cp example.env .env      # then set JWT_SECRET and the three PVE_ lines
npm run dev              # builds, then serves http://localhost:3000 and http://localhost:3001
```

`example.env` lists every setting with a line of explanation. The first administrator is made
from `INITIAL_ADMIN_EMAIL` and `INITIAL_ADMIN_PASSWORD` when the database is empty.

To work on an interface with instant reload, keep `npm run dev` running and start
`npm run dev:customer` or `npm run dev:admin` beside it.

Commands for the database of the panel (build first):

```sh
npm run user:create -- <email> <password> [--admin] [--require-2fa]
npm run user:reset-2fa -- <email>
npm run vm:assign -- <vmid> <email> ["Display name"]
npm run db:backup [-- <target file>]
```

## Tests

No test needs a real Proxmox: `test/support/mock-pve.mjs` plays its part.

```sh
npm test                 # unit tests and API tests, against a real panel process
npm run test:pages       # every page in a real browser, one line per check
npm run test:e2e         # Playwright: sign-in, passkeys, colors, contrast
```

The browser tests use the Chromium of Playwright (`npx playwright install chromium`), or the one
named by `PW_CHROMIUM_PATH`.

## Where things are

| Folder | What is in it |
| --- | --- |
| `src/` | The server. One folder per part: `auth`, `vms`, `runners`, `sites`, `ports`, `tickets`, `admin`, `console` |
| `src/<part>/<part>.types.ts` | What the API of that part answers. The interfaces import these types |
| `src/db.ts` | The tables, and how a request travels between the panel and the provisioning |
| `web/customer/`, `web/admin/` | The two interfaces, one folder per page |
| `web/shared/` | What both interfaces use: sign-in, styles, icons, the API client |
| `machines/` | What the other machines run to talk to the panel: `provisioning.py`, the orders that the provisioning may give over SSH, and `gateway-lists.py`, how the gateway reads the websites and the ports |
| `test/` | `unit`, `api`, `pages`, `e2e`, and `support` for what they share |
| `DESIGN.md` | The rules of the look: colors, spacing, components |

## Deployment

The association deploys with NixOS. The package is
`nixos-configurations/panel-fr-mlh1/package.nix` in `tiu-nix-config`: it names one commit of this
repository. Changing that commit and its hash there is a deployment. The settings are in
`panel.nix` beside it, and the secrets are encrypted with sops.

## License and origin

MIT, see [LICENSE](LICENSE).

This project started from [PVE Panel](https://github.com/sebastianflint/pve-panel) by Sebastian
Flint (version 1.17.0). It has since been rewritten in TypeScript and has taken its own way: it no
longer follows that project.
