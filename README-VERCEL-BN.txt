Alzeena Inbox — Vercel Hosting Guide
=====================================

এই project Vercel-এ host করা যাবে। Root folder-এ server.js আছে, তাই Vercel এটাকে Node.js server entrypoint হিসেবে detect করবে।

Deploy steps:
1) ZIP extract করুন
2) GitHub-এ নতুন private repository বানিয়ে extracted folder upload/push করুন
3) Vercel.com > Add New > Project > GitHub repo import করুন
4) Framework Preset: Other
5) Build Command: খালি রাখুন / default
6) Output Directory: খালি রাখুন
7) Install Command: npm install
8) Environment Variables যোগ করুন:
   VERIFY_TOKEN=নিজের_একটা_secret_token
   APP_SECRET=Meta_App_Secret
   PUBLIC_BASE_URL=https://your-vercel-domain.vercel.app
   META_API_VERSION=v19.0
9) Deploy দিন
10) Deploy complete হলে Vercel domain copy করুন
11) Meta Developer App > Webhooks > Callback URL দিন:
    https://your-vercel-domain.vercel.app/webhook
12) Verify Token হবে .env/Vercel env-এর VERIFY_TOKEN
13) Subscribe fields:
    messages
    messaging_referrals
    messaging_postbacks
    message_reads
    message_deliveries

Important notes:
- Vercel Functions indefinitely open থাকে না। তাই SSE connection কিছু সময় পর reconnect হতে পারে। App fallback polling safe রাখে।
- Image upload backend proxy এখন ImgBB ছাড়া Meta filedata forward করে। Vercel request limit থাকার কারণে 4MB-এর কম image use করা ভালো।
- Production-এ Meta App permissions/pages_messaging approved থাকতে হবে।
- PUBLIC_BASE_URL deploy হওয়ার পর exact domain দিয়ে update করবেন, তারপর redeploy করবেন।

Local test:
npm install
npm start
Open: http://localhost:3000
