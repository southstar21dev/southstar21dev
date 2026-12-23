// Draws the cards on the profile page from GitHub's public numbers.
//
//   GITHUB_TOKEN=... node .github/stats/build.mjs
//
// The stats workflow runs it once a day. Text is drawn as outlines of Jost (see Jost-OFL.txt),
// since an image on GitHub can't load a font. If GitHub doesn't answer, nothing is written and
// the page keeps yesterday's cards.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const LOGIN = 'southstar21dev';
const PATCHES = 'southstar21dev/southstar21-patches';
/** Pull requests that show as closed on GitHub because the maintainer put the change on main by hand. */
const LANDED = new Set(['SysAdminDoc/HushGram#1020']);
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
const here = (name) => new URL(name, import.meta.url);

// The brand's colors. `soft` is for small text.
const THEMES = {
    dark: { bg: '#1F1A17', ink: '#F5ECD7', ring: '#E6D8B8', soft: '#B5A27A', logo: 'cream' },
    light: { bg: '#F5ECD7', ink: '#1F1A17', ring: '#A8946A', soft: '#6B5C3E', logo: 'darkroast' },
};
const WIDTH = 880;
const PAD = 44;

// region GitHub

async function github(path, options = {}) {
    const response = await fetch(`https://api.github.com/${path}`, {
        ...options,
        headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/vnd.github+json', 'user-agent': LOGIN },
    });
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return response.json();
}

/** My pull requests to other people's public projects: how many are merged, into how many projects, and how many are open. */
async function loadOpenSource() {
    const query = encodeURIComponent(`is:pr is:public author:${LOGIN} -user:${LOGIN}`);
    const { items } = await github(`search/issues?q=${query}&sort=created&per_page=100`);
    const projects = new Set();
    let merged = 0, open = 0;
    for (const item of items) {
        const name = item.repository_url.split('/repos/')[1];
        if (item.pull_request.merged_at || LANDED.has(`${name}#${item.number}`)) {
            merged++;
            projects.add(name);
        } else if (item.state === 'open') {
            open++;
        }
    }
    return { merged, open, projects: projects.size };
}

async function load() {
    const { data, errors } = await github('graphql', {
        method: 'POST',
        body: JSON.stringify({
            query: `query($login: String!) { user(login: $login) {
                contributionsCollection {
                    totalCommitContributions totalPullRequestContributions totalIssueContributions
                    totalRepositoriesWithContributedCommits
                    contributionCalendar { totalContributions weeks { firstDay contributionDays { contributionCount } } }
                }
                repositories(first: 100, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
                    nodes { languages(first: 20, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name } } } }
                }
            } }`,
            variables: { login: LOGIN },
        }),
    });
    if (errors) throw new Error(JSON.stringify(errors));
    const year = data.user.contributionsCollection;

    const sizes = new Map();
    for (const repo of data.user.repositories.nodes) {
        for (const { size, node } of repo.languages.edges) sizes.set(node.name, (sizes.get(node.name) || 0) + size);
    }
    const all = [...sizes.values()].reduce((a, b) => a + b, 0);

    let downloads = 0;
    for (let page = 1; ; page++) {
        const releases = await github(`repos/${PATCHES}/releases?per_page=100&page=${page}`);
        for (const release of releases) for (const asset of release.assets) downloads += asset.download_count;
        if (releases.length < 100) break;
    }
    const latest = await github(`repos/${PATCHES}/releases/latest`);

    return {
        total: year.contributionCalendar.totalContributions,
        weeks: year.contributionCalendar.weeks.map((week) => ({
            from: week.firstDay,
            count: week.contributionDays.reduce((sum, day) => sum + day.contributionCount, 0),
        })),
        figures: [
            [year.totalCommitContributions, 'Commits'],
            [year.totalPullRequestContributions, 'Pull requests'],
            [year.totalIssueContributions, 'Issues'],
            [year.totalRepositoriesWithContributedCommits, 'Repositories'],
        ],
        languages: [...sizes].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, size]) => [name, size / all]),
        openSource: await loadOpenSource(),
        downloads,
        release: latest.tag_name,
    };
}

// endregion
// region Drawing

const GLYPHS = JSON.parse(readFileSync(here('glyphs.json'), 'utf8'));
const number = (n) => n.toLocaleString('en-US');
const round = (n) => Math.round(n * 100) / 100;

function widthOf(string, size, weight, spacing = 0) {
    let width = 0;
    for (const c of string) width += ((GLYPHS[weight][c] || GLYPHS[weight]['?'])[0] * size) / 1000 + spacing;
    return width - spacing;
}

/** `string` as outlines, its baseline at `y`; `align` 0 starts at `x`, 0.5 centers on it, 1 ends there. */
function text(string, x, y, { size, fill, weight = 500, align = 0, spacing = 0 }) {
    let at = x - widthOf(string, size, weight, spacing) * align;
    let out = '';
    for (const c of string) {
        const [advance, path] = GLYPHS[weight][c] || GLYPHS[weight]['?'];
        if (path) out += `<path transform="translate(${round(at)} ${round(y)}) scale(${size / 1000})" d="${path}"/>`;
        at += (advance * size) / 1000 + spacing;
    }
    return `<g fill="${fill}">${out}</g>`;
}

function card(height, title, t, body, style = '') {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${height}" role="img"><title>${title}</title>`
        + (style ? `<style>${style}</style>` : '')
        + `<rect width="${WIDTH}" height="${height}" rx="32" fill="${t.bg}"/>${body}</svg>\n`;
}

/** The horizontal lockup from the logo kit, `width` wide. */
function lockup(t, x, y, width) {
    const svg = readFileSync(here(`southstar21-horizontal-${t.logo}.svg`), 'utf8');
    const box = /viewBox="0 0 ([\d.]+) /.exec(svg);
    const inner = svg.slice(svg.indexOf('</title>') + 8, svg.lastIndexOf('</svg>'));
    return `<g transform="translate(${x} ${y}) scale(${round((width / box[1]) * 1000) / 1000})">${inner}</g>`;
}

/** `count` angles around an ellipse, the same distance apart along its line, from its left end over the top. */
function evenly(count, rx, ry) {
    const steps = 3600, lengths = [0];
    const at = (i) => Math.PI + (i / steps) * 2 * Math.PI;
    for (let i = 1; i <= steps; i++) {
        const a = at(i - 1), b = at(i);
        lengths.push(lengths[i - 1] + Math.hypot(rx * (Math.cos(b) - Math.cos(a)), ry * (Math.sin(b) - Math.sin(a))));
    }
    return Array.from({ length: count }, (_, i) => at(lengths.findIndex((l) => l >= (lengths[steps] * (i + 0.5)) / count)));
}

/**
 * The year, drawn like the logo: the total inside a tilted ring of its weeks. The oldest week is at
 * the left end; from there they go around the back and return in front of the number, up to this
 * week. A dot's area is what was done in it.
 */
function yearCard(stats, t) {
    const cx = WIDTH / 2, cy = 228, rx = 372, ry = 112, tilt = (-6 * Math.PI) / 180;
    const most = Math.max(1, ...stats.weeks.map((w) => w.count));
    const count = stats.weeks.length;
    const angles = evenly(count, rx, ry);
    let back = '', front = '';
    stats.weeks.forEach((week, i) => {
        const a = angles[i];
        const ex = rx * Math.cos(a), ey = ry * Math.sin(a);
        const x = cx + ex * Math.cos(tilt) - ey * Math.sin(tilt), y = cy + 8 + ex * Math.sin(tilt) + ey * Math.cos(tilt);
        const r = week.count ? 5 + 13 * Math.sqrt(week.count / most) : 3.5;
        const inFront = Math.sin(a) > 0;
        const dot = `<circle class="w" style="animation-delay:${Math.round((i / count) * 1400)}ms" cx="${round(x)}" cy="${round(y)}" `
            + `r="${round(r)}" fill="${t.ring}"${inFront ? ` stroke="${t.bg}" stroke-width="8" paint-order="stroke"` : ''}/>`;
        if (inFront) front += dot;
        else back += dot;
    });

    const total = number(stats.total);
    const size = Math.min(210, 210 * (560 / widthOf(total, 210, 700, -4)));
    const digits = text(total, cx, cy + size * 0.35, { size, fill: t.ink, weight: 700, align: 0.5, spacing: -4 });
    const outline = digits.replace('<g ', `<g stroke="${t.bg}" stroke-width="${round(16000 / size)}" stroke-linejoin="round" paint-order="stroke" `);

    let figures = '';
    stats.figures.forEach(([value, name], i) => {
        const x = PAD + (i * (WIDTH - 2 * PAD)) / 4;
        figures += text(number(value), x, 478, { size: 44, fill: t.ink, weight: 700 })
            + text(name, x, 510, { size: 24, fill: t.soft });
    });
    const label = text('contributions', cx, 402, { size: 28, fill: t.soft, align: 0.5 });
    const body = lockup(t, PAD - 9, 36, 236)
        + text('My past year, a dot a week', WIDTH - PAD, 65, { size: 24, fill: t.soft, align: 1 })
        + back + outline + front + label + figures;
    return card(548, `${total} contributions in the past year`, t, body,
        '.w{transform-box:fill-box;transform-origin:center;animation:w .5s cubic-bezier(.22,1,.36,1) backwards}'
        + '@keyframes w{from{transform:scale(.4)}}@media (prefers-reduced-motion:reduce){.w{animation:none}}');
}

function languagesCard(stats, t) {
    const left = 224, right = WIDTH - PAD - 84, top = 116, step = 46;
    const most = stats.languages[0][1];
    let rows = '';
    stats.languages.forEach(([name, share], i) => {
        const y = top + i * step, width = Math.max(16, (right - left) * (share / most));
        rows += text(name, PAD, y + 8, { size: 26, fill: t.ink })
            + `<rect x="${left}" y="${y - 8}" width="${round(width)}" height="16" rx="8" fill="${t.ring}"/>`
            + text(share < 0.01 ? '<1%' : `${Math.round(share * 100)}%`, WIDTH - PAD, y + 8, { size: 26, fill: t.ink, weight: 700, align: 1 });
    });
    const said = stats.languages.map(([name, share]) => `${name} ${Math.round(share * 100)}%`).join(', ');
    return card(top + stats.languages.length * step + 4, `Most used languages: ${said}`, t,
        text('Written in', PAD, 66, { size: 32, fill: t.ink, weight: 700 })
        + text('Share of my public code', WIDTH - PAD, 65, { size: 24, fill: t.soft, align: 1 }) + rows);
}

/** One size however many there are: only the counts. */
function openSourceCard(stats, t) {
    const { merged, open, projects } = stats.openSource;
    return card(176, `${merged} pull requests merged into open-source projects, ${open} open`, t,
        text('Contributions to open-source projects', PAD, 68, { size: 32, fill: t.ink, weight: 700 })
        + text(projects === 1 ? 'In 1 project' : `Across ${projects} projects`, PAD, 104, { size: 24, fill: t.soft })
        + (open ? text(`${open} more waiting to be merged`, PAD, 135, { size: 24, fill: t.soft }) : '')
        + text(number(merged), WIDTH - PAD, 97, { size: 88, fill: t.ink, weight: 700, align: 1, spacing: -1 })
        + text(merged === 1 ? 'pull request merged' : 'pull requests merged', WIDTH - PAD, 135, { size: 24, fill: t.soft, align: 1 }));
}

function patchesCard(stats, t) {
    const total = number(stats.downloads);
    return card(176, `southstar21 Patches: ${total} downloads, latest release ${stats.release}`, t,
        text('southstar21 Patches', PAD, 68, { size: 32, fill: t.ink, weight: 700 })
        + text('For Instagram and YouTube Music', PAD, 104, { size: 24, fill: t.soft })
        + text(`Latest: ${stats.release}`, PAD, 135, { size: 24, fill: t.soft })
        + text(total, WIDTH - PAD, 97, { size: 88, fill: t.ink, weight: 700, align: 1, spacing: -1 })
        + text('downloads', WIDTH - PAD, 135, { size: 24, fill: t.soft, align: 1 }));
}

// endregion

const stats = await load();
mkdirSync(here('../../cards'), { recursive: true });
for (const [theme, t] of Object.entries(THEMES)) {
    for (const [name, draw] of Object.entries({ year: yearCard, languages: languagesCard, patches: patchesCard, 'open-source': openSourceCard })) {
        writeFileSync(here(`../../cards/${name}-${theme}.svg`), draw(stats, t));
    }
}
console.log(JSON.stringify({ ...stats, weeks: stats.weeks.length }));
