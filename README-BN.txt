Alzeena Inbox Real-time Setup
=============================

এই version-এ fast polling বন্ধ করা হয়েছে। Backend webhook চালু থাকলে Meta থেকে নতুন message আসার সাথে সাথে /api/events দিয়ে browser-এ push হবে।

Local run:
1) Node.js 18+ install করুন
2) terminal খুলে এই folder-এ যান
3) npm install
4) .env.example copy করে .env বানান
5) npm start
6) browser: http://localhost:3000

Meta webhook setup:
1) এই app public HTTPS server-এ deploy করুন, যেমন Render/Railway/VPS
2) .env file-এ PUBLIC_BASE_URL দিন: https://your-domain.com
3) Meta Developer App > Webhooks > Messenger/Page subscription
4) Callback URL: https://your-domain.com/webhook
5) Verify Token: .env-এর VERIFY_TOKEN
6) Subscribe fields: messages, messaging_postbacks, messaging_referrals, message_reads, message_deliveries
7) আপনার Facebook Page-এ app subscribe করুন

Important:
- প্রথমবার inbox load করার জন্য Graph API call লাগবে। এরপর নতুন message real-time আসবে।
- Webhook না চালালে app safe fallback polling করবে: list 60 sec, active chat 20 sec.
- Rate limit error এলে auto polling pause হবে।
- Image direct browser থেকে fail করলে /api/send-image backend proxy ব্যবহার করতে হবে।
