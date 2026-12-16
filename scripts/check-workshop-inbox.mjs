import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PIECES_PATH = path.join(REPO_ROOT, 'src', 'workshop', 'pieces.json');
const BILI_BVID = 'BV1vgCez2Ekv';
const REPO_OWNER = 'Misakago';
const REPO_NAME = 'langcore-live2d-studio';
const DISCUSSION_NUM = 49;

const MIXIN_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

const BILI_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Referer: `https://www.bilibili.com/video/${BILI_BVID}/`,
};

async function fetchJson(url) {
  const res = await fetch(url, { headers: BILI_HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

function signWbi(params, mixinKey) {
  const merged = { ...params, wts: Math.floor(Date.now() / 1000) };
  const qs = Object.keys(merged)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(merged[k])}`)
    .join('&');
  const w_rid = crypto.createHash('md5').update(qs + mixinKey).digest('hex');
  return `${qs}&w_rid=${w_rid}`;
}

async function scanBilibili(knownHrefs) {
  const view = await fetchJson(`https://api.bilibili.com/x/web-interface/view?bvid=${BILI_BVID}`);
  const oid = view.data.aid;
  const nav = await fetchJson('https://api.bilibili.com/x/web-interface/nav');
  const imgKey = nav.data.wbi_img.img_url.split('/').pop().split('.')[0];
  const subKey = nav.data.wbi_img.sub_url.split('/').pop().split('.')[0];
  const mixinKey = MIXIN_TAB.map((i) => (imgKey + subKey)[i]).join('').slice(0, 32);

  const candidates = new Map();
  let offset = '';
  for (let page = 0; page < 10; page++) {
    const qs = signWbi(
      {
        oid,
        type: 1,
        mode: 2,
        pagination_str: JSON.stringify({ offset }),
        plat: 1,
        web_location: 1315875,
      },
      mixinKey,
    );
    const data = await fetchJson(`https://api.bilibili.com/x/v2/reply/wbi/main?${qs}`);
    if (data.code !== 0) break;
    const replies = data.data?.replies || [];
    for (const r of replies) {
      const msg = r.content?.message || '';
      const bvs = new Set([
        ...(msg.match(/BV[0-9A-Za-z]{10}/g) || []),
        ...Object.keys(r.content?.jump_url || {}).filter((k) => /^BV[0-9A-Za-z]{10}$/.test(k)),
      ]);
      for (const bv of bvs) {
        if (bv === BILI_BVID) continue;
        if ([...knownHrefs].some((h) => h.includes(bv))) continue;
        candidates.set(bv, { bv, author: r.member?.uname || 'unknown', snippet: msg.slice(0, 100) });
      }
    }
    const nextOffset = data.data?.cursor?.pagination_reply?.next_offset || '';
    if (data.data?.cursor?.is_end || !nextOffset || replies.length === 0) break;
    offset = nextOffset;
  }
  return [...candidates.values()];
}

function scanDiscussion49(pieces) {
  const query = `query { repository(owner: "${REPO_OWNER}", name: "${REPO_NAME}") { discussion(number: ${DISCUSSION_NUM}) { body comments(first: 100) { nodes { author { login } url body } } } } }`;
  const out = execFileSync('gh', ['api', 'graphql', '-f', `query=${query}`], { encoding: 'utf8' });
  const disc = JSON.parse(out).data.repository.discussion;
  const body = disc.body || '';

  const missingInD49 = pieces.filter((p) => !body.includes(p.cover) && !body.includes(p.href));
  const newComments = (disc.comments?.nodes || []).filter(
    (c) => c.author?.login !== REPO_OWNER && !body.includes(c.url) &&
      !pieces.some((p) => c.body.includes(p.href)),
  );
  return { missingInD49, newComments };
}

const pieces = JSON.parse(fs.readFileSync(PIECES_PATH, 'utf8'));
const knownHrefs = new Set(pieces.map((p) => p.href));

console.log(`Loaded ${pieces.length} pieces from src/workshop/pieces.json\n`);

try {
  const biliCandidates = await scanBilibili(knownHrefs);
  console.log(`=== Bilibili (${BILI_BVID}) new BV candidates: ${biliCandidates.length} ===`);
  for (const c of biliCandidates) {
    console.log(`- ${c.bv} (${c.author}): ${c.snippet}`);
  }
} catch (err) {
  console.warn(`Bilibili scan skipped: ${err.message}`);
}

try {
  const { missingInD49, newComments } = scanDiscussion49(pieces);
  console.log(`\n=== Discussion #${DISCUSSION_NUM} sync check ===`);
  console.log(`Pieces missing from Discussion #${DISCUSSION_NUM} body: ${missingInD49.length}`);
  for (const p of missingInD49) console.log(`- ${p.id} (${p.author}): ${p.href}`);
  console.log(`Unlisted Discussion #${DISCUSSION_NUM} contributor comments: ${newComments.length}`);
  for (const c of newComments) console.log(`- @${c.author.login}: ${c.url}`);
} catch (err) {
  console.warn(`Discussion #${DISCUSSION_NUM} scan skipped (requires gh auth): ${err.message}`);
}
