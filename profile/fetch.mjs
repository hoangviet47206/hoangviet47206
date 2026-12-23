// Reads public GitHub data via the GraphQL API and saves it to profile/data/github.json.
// Needs GITHUB_TOKEN. Without one, it prints a message and exits cleanly (render.mjs then uses sample data).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(join(here, 'config.json'), 'utf8'));
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;

if (!token) {
  console.log('[fetch] No GITHUB_TOKEN set - skipping fetch. Cards will use sample data.');
  process.exit(0);
}

const query = `
query ($login: String!) {
  user(login: $login) {
    followers { totalCount }
    pullRequests { totalCount }
    issues { totalCount }
    repositories(first: 100, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
      totalCount
      nodes {
        name
        stargazerCount
        languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name } }
        }
      }
    }
    contributionsCollection {
      totalCommitContributions
      restrictedContributionsCount
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
    }
  }
}`;

const res = await fetch('https://api.github.com/graphql', {
  method: 'POST',
  headers: {
    Authorization: `bearer ${token}`,
    'Content-Type': 'application/json',
    'User-Agent': `${config.username}-profile-cards`,
  },
  body: JSON.stringify({ query, variables: { login: config.username } }),
});

const json = await res.json();
if (!res.ok || json.errors || !json.data?.user) {
  console.error('[fetch] GitHub API error:', JSON.stringify(json.errors || json, null, 2));
  process.exit(1);
}

const u = json.data.user;
const repos = u.repositories.nodes;
const exclude = new Set((config.excludeLanguages || []).map((s) => s.toLowerCase()));

const langMap = new Map();
for (const r of repos) {
  for (const e of r.languages.edges) {
    if (exclude.has(e.node.name.toLowerCase())) continue;
    langMap.set(e.node.name, (langMap.get(e.node.name) || 0) + e.size);
  }
}

const cc = u.contributionsCollection;
const data = {
  sample: false,
  fetchedAt: new Date().toISOString().slice(0, 10),
  stats: {
    commits: cc.totalCommitContributions + cc.restrictedContributionsCount,
    prs: u.pullRequests.totalCount,
    issues: u.issues.totalCount,
    stars: repos.reduce((s, r) => s + r.stargazerCount, 0),
    repos: u.repositories.totalCount,
    followers: u.followers.totalCount,
  },
  languages: [...langMap.entries()]
    .map(([name, size]) => ({ name, size }))
    .sort((a, b) => b.size - a.size),
  totalContributions: cc.contributionCalendar.totalContributions,
  calendar: cc.contributionCalendar.weeks
    .flatMap((w) => w.contributionDays)
    .map((d) => ({ date: d.date, count: d.contributionCount })),
};

await mkdir(join(here, 'data'), { recursive: true });
await writeFile(join(here, 'data', 'github.json'), JSON.stringify(data, null, 2));
console.log(`[fetch] Saved data for ${config.username}: ${data.calendar.length} days, ${data.languages.length} languages.`);
