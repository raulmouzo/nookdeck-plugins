import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { card, definePlugin, type PluginContext } from "@nookdeck/plugin";
import { LOGOS } from "./logos.ts";

type Logo = keyof typeof LOGOS;
type Shell = NonNullable<PluginContext["shell"]>;
interface Listener { pid: number; command: string; port: number }
interface Process { uptime: string; args: string }
interface Program { names: string[]; path: string; pkg?: string; installDir?: string }
interface Technology { logo: Logo; name: string }
interface Item { logo: Logo; title: string; subtitle: string; port: number; uptime: string; service: boolean }

const LSOF = "/usr/sbin/lsof";
const MAX_ITEMS = 6; // A card holds 60 parts and each port uses 8, plus the grid.
const MAX_TEXT = 200; // A longer text makes Nookdeck reject the whole card.
const HOME = homedir();

// Coding agents open internal ports from the project folder, but they are not dev servers.
const AGENTS = /^(claude|codex)$/i;

// Development services that do not run from a project folder: [process, logo, name].
const SERVICES: [RegExp, Logo, string][] = [
  [/^(com\.docker|docker)/i, "docker", "Docker"],
  [/^orbstack/i, "docker", "OrbStack"],
  [/^postgres/i, "postgresql", "PostgreSQL"],
  [/^mysqld/i, "mysql", "MySQL"],
  [/^mariadbd/i, "mariadb", "MariaDB"],
  [/^redis-server/i, "redis", "Redis"],
  [/^valkey-server/i, "terminal", "Valkey"],
  [/^mongod/i, "mongodb", "MongoDB"],
  [/^nginx/i, "nginx", "nginx"],
  [/^caddy/i, "caddy", "Caddy"],
  [/^ollama/i, "ollama", "Ollama"],
];

// npm tools recognised by the program that runs: [binary or package, logo, name, package that holds the version].
const NPM_TOOLS: [string, Logo, string, string][] = [
  ["next", "nextjs", "Next.js", "next"],
  ["nuxt", "nuxtjs", "Nuxt", "nuxt"],
  ["@nuxt/cli", "nuxtjs", "Nuxt", "nuxt"],
  ["astro", "astro", "Astro", "astro"],
  ["react-router", "reactrouter", "React Router", "react-router"],
  ["@react-router/dev", "reactrouter", "React Router", "react-router"],
  ["ng", "angular", "Angular", "@angular/core"],
  ["@angular/cli", "angular", "Angular", "@angular/core"],
  ["storybook", "storybook", "Storybook", "storybook"],
  ["expo", "expo", "Expo", "expo"],
  ["react-scripts", "react", "Create React App", "react-scripts"],
  ["vite", "vitejs", "Vite", "vite"],
  ["webpack", "webpack", "webpack", "webpack"],
  ["webpack-dev-server", "webpack", "webpack", "webpack"],
  ["wrangler", "cloudflareworkers", "Wrangler", "wrangler"],
  ["workerd", "cloudflareworkers", "Wrangler", "wrangler"],
];

// Frameworks started with "node file.js", only visible in the dependencies: [package, logo, name].
const NODE_FRAMEWORKS: [string, Logo, string][] = [
  ["@nestjs/core", "nestjs", "NestJS"],
  ["fastify", "fastify", "Fastify"],
  ["hono", "hono", "Hono"],
  ["express", "express", "Express"],
  ["koa", "koa", "Koa"],
];

// Other programs, by the name of the executable or script: [pattern, logo, name].
const PROGRAMS: [RegExp, Logo, string][] = [
  [/^manage\.py$/, "django", "Django"],
  [/^streamlit$/, "streamlit", "Streamlit"],
  [/^jupyter/, "jupyter", "Jupyter"],
  [/^uvicorn$/, "python", "Uvicorn"],
  [/^gunicorn/, "gunicorn", "Gunicorn"],
  [/^flask$/, "flask", "Flask"],
  [/^artisan$/, "laravel", "Laravel"],
  [/^(puma|rails)$/, "rails", "Rails"],
];

// Compiled languages, by the folder where their tools leave the executable: [pattern, logo, name].
const BUILD_FOLDERS: [RegExp, Logo, string][] = [
  [/\/go-build/, "go", "Go"],
  [/(^|\/)target\/(debug|release)\//, "rust", "Rust"],
];

// Language runtimes, the least precise match: [process, logo, name].
const RUNTIMES: [RegExp, Logo, string][] = [
  [/^node/i, "nodejs", "Node.js"],
  [/^bun/i, "bun", "Bun"],
  [/^deno/i, "denojs", "Deno"],
  [/^python/i, "python", "Python"],
  [/^ruby/i, "ruby", "Ruby"],
  [/^php/i, "php", "PHP"],
  [/^java$/i, "java", "Java"],
];

async function run(shell: Shell, command: string): Promise<string> {
  // Without a UTF-8 locale, lsof and ps escape accented characters.
  const { code, stdout } = await shell.run(`LC_ALL=en_US.UTF-8 ${command}`);
  // lsof and ps exit with 1 when a process is not found, which is not a failure.
  if (code > 1) throw new Error(`${command.split(" ")[0]} exited with code ${code}`);
  return stdout;
}

// With -F, lsof prints one field per line: p = PID, c = command, n = name.
function parseListeners(output: string): Listener[] {
  const found = new Map<string, Listener>();
  let pid = 0;
  let command = "";
  for (const line of output.split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") pid = Number(value);
    else if (line[0] === "c") command = value;
    else if (line[0] === "n") {
      const port = Number(value.slice(value.lastIndexOf(":") + 1));
      if (port) found.set(`${pid}:${port}`, { pid, command, port }); // merges IPv4 and IPv6
    }
  }
  return [...found.values()];
}

function parseFolders(output: string): Map<number, string> {
  const folders = new Map<number, string>();
  let pid = 0;
  for (const line of output.split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n") folders.set(pid, line.slice(1));
  }
  return folders;
}

// Turns the elapsed time of ps, "[[dd-]hh:]mm:ss", into its largest unit.
function formatUptime(elapsed: string): string {
  const [seconds, minutes, hours = 0, days = 0] = elapsed.split(/[-:]/).reverse().map(Number);
  if (days) return `${days} d`;
  if (hours) return `${hours} h`;
  return minutes ? `${minutes} min` : `${seconds} s`;
}

function parseProcesses(output: string): Map<number, Process> {
  const processes = new Map<number, Process>();
  for (const line of output.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(\S+)\s+(.*)$/);
    if (match) processes.set(Number(match[1]), { uptime: formatUptime(match[2]), args: match[3].trim() });
  }
  return processes;
}

// The folder and its parents, up to but not including the home folder.
function parents(folder: string): string[] {
  const dirs: string[] = [];
  for (let dir = folder; dir.startsWith(`${HOME}/`); dir = dirname(dir)) dirs.push(dir);
  return dirs;
}

// Git root name, "project · worktree" in a worktree, or the folder name without Git.
function projectName(folder: string | undefined): string | null {
  if (!folder?.startsWith(`${HOME}/`) || folder.startsWith(`${HOME}/Library/`)) return null;
  const root = parents(folder).find((dir) => existsSync(join(dir, ".git")));
  if (!root) return basename(folder);
  const main = mainProjectName(root);
  return main ? `${main} · ${basename(root)}` : basename(root);
}

// Name of the project a worktree belongs to, or undefined when the folder is not a worktree.
function mainProjectName(root: string): string | undefined {
  try {
    const git = join(root, ".git");
    if (!statSync(git).isFile()) return undefined;
    // In a worktree, .git is a file: "gitdir: /path/project/.git/worktrees/name". The path can be relative.
    const gitdir = readFileSync(git, "utf8").match(/^gitdir: (.+)$/m)?.[1];
    return gitdir && resolve(root, gitdir).match(/([^/]+?)\/?\.git\/worktrees\//)?.[1];
  } catch {
    return undefined; // unreadable or just removed
  }
}

function readPackage(file: string): Record<string, any> | null {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null; // missing or partially written
  }
}

// Appends the installed version of the package, if found.
function withVersion(label: string, pkg: string, dirs: string[]): string {
  for (const dir of dirs) {
    const version = readPackage(join(dir, "node_modules", pkg, "package.json"))?.version;
    if (version) return `${label} ${version}`;
  }
  return label;
}

function realPath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null; // not a file, or just removed
  }
}

// Finds what a process runs: the executable or, for an interpreter, its script, and the npm package it belongs to.
function findProgram(command: string, args: string, folder: string): Program {
  // The path of the executable may contain spaces, so look for its name first.
  const at = args.indexOf(`${command} `);
  const end = at < 0 ? args.search(/\s|$/) : at + command.length;
  let path = args.slice(0, end);
  const names = [basename(path)];

  if (RUNTIMES.some(([pattern]) => pattern.test(names[0]))) {
    // Skip the options of the interpreter, including the Node.js ones that take a module.
    const script = args.slice(end).trimStart()
      .replace(/^(?:(?:(?:-r|--require|--import|--loader|--experimental-loader)\s+\S+|-\S+)\s+)*/, "");
    const file = script.split(" ")[0];
    names.push(basename(file));
    // Resolving links turns /opt/homebrew/bin/vite into .../node_modules/vite/bin/vite.js.
    path = realPath(resolve(folder, file)) ?? script.split(" -")[0];
  }

  const match = [...path.matchAll(/node_modules\/(?:\.bin\/(?:\.\.\/)?)?((?:@[^/\s]+\/)?[^/\s]+)/g)].at(-1);
  if (!match) return { names, path };
  return { names: [...names, match[1]], path, pkg: match[1], installDir: resolve(folder, path.slice(0, match.index)) };
}

function detectTechnology(command: string, args: string, folder: string): Technology {
  // Next.js sets its own process title, which includes the version.
  const next = args.match(/^next-server \(v([^)]+)\)/);
  if (next) return { logo: "nextjs", name: `Next.js ${next[1]}` };

  const { names, path, pkg, installDir } = findProgram(command, args, folder);
  const projectDirs = parents(folder);
  // The running installation goes first: a global tool can differ from the one in the project.
  const dirs = installDir ? [installDir, ...projectDirs] : projectDirs;
  const manifest = projectDirs.map((dir) => readPackage(join(dir, "package.json"))).find(Boolean);
  const deps = { ...manifest?.devDependencies, ...manifest?.dependencies };

  const tool = NPM_TOOLS.find(([binary]) => names.includes(binary));
  if (tool) {
    const [binary, logo, name, versionPkg] = tool;
    if (binary !== "vite") return { logo, name: withVersion(name, versionPkg, dirs) };
    if (deps["@sveltejs/kit"]) return { logo: "svelte", name: withVersion("SvelteKit", "@sveltejs/kit", dirs) };
    const ui = deps.vue ? " + Vue" : deps.svelte ? " + Svelte" : deps["solid-js"] ? " + Solid" : deps.react ? " + React" : "";
    return { logo, name: withVersion(name, versionPkg, dirs) + ui };
  }

  const known = PROGRAMS.find(([pattern]) => names.some((name) => pattern.test(name)))
    ?? BUILD_FOLDERS.find(([pattern]) => pattern.test(path));
  if (known) return { logo: known[1], name: known[2] };

  const runtime = RUNTIMES.find(([pattern]) => pattern.test(command));
  if (!runtime) return { logo: "terminal", name: command };
  const [, logo, name] = runtime;
  if (logo === "nodejs" || logo === "bun") {
    // Another npm tool, such as "prisma studio", is not the framework of the project.
    if (pkg) return { logo, name: withVersion(pkg, pkg, dirs) };
    const framework = NODE_FRAMEWORKS.find(([dependency]) => deps[dependency]);
    if (framework) return { logo: framework[1], name: withVersion(framework[2], framework[0], dirs) };
  }
  return { logo, name };
}

// Forked workers share the port of their parent, which lsof lists first.
function withoutWorkers(items: Item[]): Item[] {
  const seen = new Set<string>();
  return items.filter(({ title, port }) => {
    const key = `${title}:${port}`;
    return !seen.has(key) && seen.add(key);
  });
}

// Lays the ports out in a grid that gets more columns as the tile gets wider.
function portsCard(items: Item[], tile: { w: number; h: number }) {
  const maxColumns = Math.max(1, Math.floor(tile.w / 3));
  const shown = items.slice(0, Math.min(MAX_ITEMS, maxColumns * tile.h * 2));
  const columns = Math.max(1, Math.min(maxColumns, shown.length));
  const count = shown.length < items.length ? `${shown.length} of ${items.length}` : items.length;
  const header = card.text(`DEV PORTS · ${count}`, { size: "s", tone: "muted", bold: true });
  if (!items.length) return card.root(card.col([header, card.text("No open ports", { tone: "muted" })], { gap: 2 }));

  const cells = shown.map(({ logo, title, subtitle, port, uptime, service }) => card.row([
    // The column keeps the image at its minimum size, which is as tall as the two texts.
    card.col([card.image(`data:image/png;base64,${LOGOS[logo]}`, { fit: "contain" })]),
    card.col([card.text(title.slice(0, MAX_TEXT), { bold: true }), card.text(subtitle.slice(0, MAX_TEXT), { size: "s", tone: "muted" })], { gap: 0, grow: true }),
    card.pill(`:${port}`, { tone: service ? "muted" : "ok" }),
    tile.w > 2 && card.text(uptime, { size: "s", tone: "muted" }),
  ], { gap: 2, grow: columns > 1 }));
  if (columns === 1) return card.root(card.col([header, ...cells], { gap: 2 }));

  // Spacers keep the last row aligned with the others.
  while (cells.length % columns) cells.push(card.spacer());
  const rows = Array.from({ length: cells.length / columns }, (_, row) =>
    card.row(cells.slice(row * columns, (row + 1) * columns), { gap: 3 }));
  return card.root(card.col([header, ...rows], { gap: 2 }));
}

export default definePlugin({
  activate(ctx) {
    ctx.widgets.provide("ports", async (_settings, tile) => {
      const { shell } = ctx;
      if (!shell) throw new Error("The plugin needs permission to run commands");

      const listeners = parseListeners(await run(shell, `${LSOF} -nP +c 0 -iTCP -sTCP:LISTEN -Fpcn`));
      const pids = [...new Set(listeners.map((l) => l.pid))].join(",");
      if (!pids) return { render: "card", data: portsCard([], tile) };
      const [folders, processes] = await Promise.all([
        run(shell, `${LSOF} -a -d cwd -p ${pids} -Fpn`).then(parseFolders),
        run(shell, `/bin/ps -ww -o pid=,etime=,args= -p ${pids}`).then(parseProcesses),
      ]);

      const items = listeners
        .sort((a, b) => a.port - b.port)
        .flatMap(({ pid, command, port }): Item[] => {
          const process = processes.get(pid);
          if (!process) return []; // it has just exited
          const { args, uptime } = process;
          // lsof names Claude after its version, but ps names it "claude".
          if (AGENTS.test(command) || AGENTS.test(basename(args.split(" ")[0]))) return [];
          const service = SERVICES.find(([pattern]) => pattern.test(command));
          if (service) return [{ logo: service[1], title: service[2], subtitle: "Service", port, uptime, service: true }];
          const folder = folders.get(pid);
          const project = projectName(folder);
          if (!folder || !project) return [];
          const { logo, name } = detectTechnology(command, args, folder);
          return [{ logo, title: project, subtitle: name, port, uptime, service: false }];
        });

      return { render: "card", data: portsCard(withoutWorkers(items), tile) };
    }, { every: 10 });
  },
});
