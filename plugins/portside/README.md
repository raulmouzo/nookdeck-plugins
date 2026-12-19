# Portside

<p align="center">
  <img src="preview.png" width="446" alt="Portside tile listing five development ports">
</p>

> [!IMPORTANT]
> Portside only works on macOS.

A Nookdeck widget that lists the ports your development projects are listening on, with the project name and its technology, such as `Next.js 16.4.0`, and how long its process has been running. Git worktrees show as `project · worktree`. It also shows common services such as Docker, Postgres and Redis, and leaves out the internal ports of Claude Code and Codex.

It lists projects inside your home folder, except `~/Library`. A server started from the home folder itself, or from another disk, is not shown.

It refreshes every 10 seconds. The tile comes in 12 sizes, from 2x2 to 8x4, and shows the ports in more columns as it gets wider. It shows up to 6 ports, fewer on small tiles; the header gives the total, as in `6 of 9`.

## Requirements

- macOS
- Nookdeck 0.7.0 or later

## Install

1. In Nookdeck, open **Plugins** and find **Install a plugin**.
2. Paste this link and press **Install**:
   `https://github.com/raulmouzo/nookdeck-plugins/tree/main/plugins/portside`
3. Review the permissions and press **Allow and turn on**.
4. In **Screens**, add the **Development ports** widget and press **Save**.

## Permissions

- `shell`: runs `lsof` to find open ports and the folder of each process, and `ps` to read its command line and running time. It also reads `.git` and `package.json` files to identify the project and its technology. It only reads; it never stops or changes a process.

## Logos

The logos come from [Devicon](https://github.com/devicons/devicon) and [Simple Icons](https://github.com/simple-icons/simple-icons). See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
