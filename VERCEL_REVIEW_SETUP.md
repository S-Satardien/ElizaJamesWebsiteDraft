# Vercel Cross-PC Review & Approval Setup (`social-preview.html`)

When deployed to Vercel, `social-preview.html` talks to `/api/reviews` (`api/reviews.js`), which stores Eliza's approvals (`Approved ✓`, `Needs Edits ✎`, `Pending`), threaded comments, and any inline caption edits in **Upstash Redis** so changes appear live across every PC, laptop, iPad, or phone.

## 3-Step Vercel Deployment Setup

1. **Push or Deploy the Repo to Vercel**
   - `.vercelignore` automatically excludes the `7.3 GB` raw `Videos/` folder, `scratch/`, and print PDFs so deployment uploads only the web pages, `assets/campaign_2027/`, `canva_templates/`, and `api/reviews.js`.
2. **Connect Upstash Redis (Free Tier — 1 Click)**
   - In your **Vercel Project Dashboard** → open the **Storage** tab → click **Create Database** → select **Upstash Redis** (Marketplace) → link it to your project.
   - Vercel automatically injects `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL` / `KV_REST_API_TOKEN`) into your environment variables.
   - *(CLI alternative: `vercel integration add upstash`)*
3. **Redeploy Once & Share the URL**
   - Trigger one redeploy so the new env vars attach to `/api/reviews`.
   - Send Eliza `https://<your-vercel-app>/social-preview.html`. The top-right badge will show **`Cloud Synced ✓`**, and every approval, comment, or caption edit she makes will instantly appear on your PC too.
