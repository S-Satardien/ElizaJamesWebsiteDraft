/**
 * Vercel Serverless Function for cross-device campaign review, approvals, comments,
 * and caption edits across all 52 weeks (W01–W52) of Eliza James's 2027 campaign.
 *
 * Uses Upstash Redis REST API (provisioned via Vercel Marketplace -> Storage -> Upstash Redis)
 * with atomic per-week Redis Hash fields (`eliza_2027_reviews_v1`) so edits made from different
 * PCs/phones never overwrite one another.
 */

const HASH_KEY = "eliza_2027_reviews_v1";
const WEEK_RE = /^W(0[1-9]|[1-4][0-9]|5[0-2])$/;
const VALID_STATUSES = new Set(["pending", "approved", "needs_edits"]);
const BLOCKED_PHONE_RE = /082[\s-]?926[\s-]?9851/;

/**
 * Resolve Upstash Redis REST credentials from Vercel environment variables.
 * Supports both current Upstash Marketplace names and legacy KV env names.
 *
 * @returns {{ url: string, token: string } | null}
 */
function getRedisConfig() {
  const url =
    process.env.UPSTASH_REDIS_REST_URL ||
    process.env.KV_REST_API_URL ||
    "";
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.KV_REST_API_TOKEN ||
    "";
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

/**
 * Execute a single Redis command over Upstash REST API.
 *
 * @param {{ url: string, token: string }} cfg
 * @param {Array<string>} command
 * @returns {Promise<any>}
 */
async function redisCmd(cfg, command) {
  const resp = await fetch(cfg.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  if (!resp.ok) {
    throw new Error(`Upstash REST HTTP ${resp.status}`);
  }
  const data = await resp.json();
  if (data.error) {
    throw new Error(String(data.error));
  }
  return data.result;
}

/**
 * Parse Redis HGETALL flat array or object into a week-keyed review map.
 *
 * @param {any} raw
 * @returns {Record<string, any>}
 */
function parseHashResult(raw) {
  const map = {};
  if (!raw) return map;
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length - 1; i += 2) {
      const k = String(raw[i]);
      try {
        map[k] = JSON.parse(raw[i + 1]);
      } catch {
        // Ignore malformed field rather than crashing the whole review list
      }
    }
    return map;
  }
  if (typeof raw === "object") {
    for (const [k, v] of Object.entries(raw)) {
      try {
        map[k] = typeof v === "string" ? JSON.parse(v) : v;
      } catch {
        // Ignore malformed field
      }
    }
  }
  return map;
}

/**
 * Normalize a single week's review record.
 *
 * @param {any} existing
 * @returns {{ status: string, updatedBy: string, updatedAt: string, captionOverride: string | null, comments: Array<any> }}
 */
function normalizeWeekRecord(existing) {
  return {
    status: VALID_STATUSES.has(existing?.status) ? existing.status : "pending",
    updatedBy: typeof existing?.updatedBy === "string" ? existing.updatedBy : "",
    updatedAt: typeof existing?.updatedAt === "string" ? existing.updatedAt : "",
    captionOverride:
      typeof existing?.captionOverride === "string" ? existing.captionOverride : null,
    comments: Array.isArray(existing?.comments) ? existing.comments : [],
  };
}

/**
 * Main Vercel HTTP handler for GET (fetch all 52 weeks' review state) and POST (mutate one week).
 *
 * @param {import('http').IncomingMessage & { body?: any, method?: string }} req
 * @param {import('http').ServerResponse & { status: Function, json: Function, setHeader: Function }} res
 */
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  const cfg = getRedisConfig();

  if (req.method === "GET") {
    if (!cfg) {
      res.status(200).json({
        storage: "unconfigured",
        reviews: {},
        message: "Connect Upstash Redis in Vercel Storage to sync reviews across PCs.",
      });
      return;
    }
    try {
      const raw = await redisCmd(cfg, ["HGETALL", HASH_KEY]);
      res.status(200).json({
        storage: "upstash-redis",
        reviews: parseHashResult(raw),
      });
    } catch (err) {
      res.status(502).json({
        error: "Failed to read reviews from cloud storage.",
        detail: err instanceof Error ? err.message : "Unknown error",
      });
    }
    return;
  }

  if (req.method === "POST") {
    if (!cfg) {
      res.status(503).json({
        storage: "unconfigured",
        error: "Cloud storage is not connected yet. Add Upstash Redis in Vercel Storage.",
      });
      return;
    }

    try {
      const body =
        typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      const week = String(body.week || "").trim().toUpperCase();
      const action = String(body.action || "").trim();
      const author = String(body.author || "Eliza").trim().slice(0, 40) || "Eliza";

      if (!WEEK_RE.test(week)) {
        res.status(400).json({ error: "Invalid week identifier (expected W01-W52)." });
        return;
      }

      const rawExisting = await redisCmd(cfg, ["HGET", HASH_KEY, week]);
      let parsedExisting = null;
      if (rawExisting) {
        try {
          parsedExisting = typeof rawExisting === "string" ? JSON.parse(rawExisting) : rawExisting;
        } catch {
          parsedExisting = null;
        }
      }
      const record = normalizeWeekRecord(parsedExisting);
      const now = new Date().toISOString();

      if (action === "set_status") {
        const nextStatus = String(body.status || "").trim();
        if (!VALID_STATUSES.has(nextStatus)) {
          res.status(400).json({ error: "Invalid status value." });
          return;
        }
        record.status = nextStatus;
        record.updatedBy = author;
        record.updatedAt = now;
      } else if (action === "add_comment") {
        const text = String(body.text || "").trim().slice(0, 1000);
        if (!text) {
          res.status(400).json({ error: "Comment text cannot be empty." });
          return;
        }
        if (BLOCKED_PHONE_RE.test(text)) {
          res.status(400).json({ error: "Please do not include personal telephone numbers." });
          return;
        }
        record.comments.push({
          id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
          author,
          text,
          createdAt: now,
        });
        record.updatedBy = author;
        record.updatedAt = now;
      } else if (action === "delete_comment") {
        const cid = String(body.commentId || "").trim();
        record.comments = record.comments.filter((c) => c && c.id !== cid);
        record.updatedBy = author;
        record.updatedAt = now;
      } else if (action === "save_caption") {
        const caption = String(body.caption || "").trim().slice(0, 3500);
        if (!caption) {
          res.status(400).json({ error: "Caption cannot be empty." });
          return;
        }
        if (BLOCKED_PHONE_RE.test(caption)) {
          res.status(400).json({ error: "Personal telephone numbers are not permitted in captions." });
          return;
        }
        record.captionOverride = caption;
        record.updatedBy = author;
        record.updatedAt = now;
      } else if (action === "reset_caption") {
        record.captionOverride = null;
        record.updatedBy = author;
        record.updatedAt = now;
      } else {
        res.status(400).json({ error: "Unsupported review action." });
        return;
      }

      await redisCmd(cfg, ["HSET", HASH_KEY, week, JSON.stringify(record)]);
      res.status(200).json({
        storage: "upstash-redis",
        week,
        review: record,
      });
    } catch (err) {
      res.status(500).json({
        error: "Failed to persist review update.",
        detail: err instanceof Error ? err.message : "Unknown error",
      });
    }
    return;
  }

  res.status(405).json({ error: "Method not allowed." });
}
