import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import path from 'path';
import multer from 'multer';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || 'alzeena_webhook_12345';
const APP_SECRET = process.env.APP_SECRET || '';
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const API_VERSION = process.env.META_API_VERSION || 'v19.0';
const GRAPH = `https://graph.facebook.com/${API_VERSION}`;

const upload = multer({
  storage: multer.memoryStorage(),
  // Vercel Function request/response body limit is about 4.5MB, so keep frontend images compressed/small.
  limits: { fileSize: 4 * 1024 * 1024 }
});

app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

const sseClients = new Map();
let clientIdCounter = 1;

function sendSSE(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function broadcast(event, data) {
  for (const [id, client] of sseClients) {
    try { sendSSE(client.res, event, data); }
    catch { sseClients.delete(id); }
  }
}

function verifySignature(req, rawBody) {
  if (!APP_SECRET) return true;
  const signature = req.get('x-hub-signature-256') || '';
  const expected = 'sha256=' + crypto.createHmac('sha256', APP_SECRET).update(rawBody).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch {
    return false;
  }
}

const webhookJson = express.json({
  verify: (req, res, buf) => { req.rawBody = buf; }
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, clients: sseClients.size, webhook: '/webhook', events: '/api/events' });
});

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const id = clientIdCounter++;
  const client = { id, res, createdAt: Date.now() };
  sseClients.set(id, client);
  sendSSE(res, 'ready', { type: 'connected', ok: true, clients: sseClients.size });

  const pingTimer = setInterval(() => {
    sendSSE(res, 'ping', { type: 'ping', ts: Date.now() });
  }, 25000);

  req.on('close', () => {
    clearInterval(pingTimer);
    sseClients.delete(id);
  });
});

// Meta webhook verification URL: https://YOUR-DOMAIN/webhook
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

app.post('/webhook', webhookJson, (req, res) => {
  if (!verifySignature(req, req.rawBody || Buffer.from(''))) {
    return res.sendStatus(403);
  }

  const body = req.body;
  if (body.object !== 'page') return res.sendStatus(404);

  for (const entry of body.entry || []) {
    const pageId = entry.id;
    for (const messaging of entry.messaging || []) {
      const normalized = normalizeMessagingEvent(pageId, messaging);
      if (normalized) broadcast('message', normalized);
    }
  }
  return res.sendStatus(200);
});

function normalizeMessagingEvent(pageId, m) {
  const timestamp = m.timestamp ? new Date(m.timestamp).toISOString() : new Date().toISOString();
  const senderId = m.sender?.id || '';
  const recipientId = m.recipient?.id || pageId;
  const msg = m.message || null;
  const postback = m.postback || null;
  const referral = msg?.referral || postback?.referral || m.referral || null;

  if (msg?.is_echo) {
    return {
      type: 'message', pageId, senderId, recipientId,
      participantId: recipientId === pageId ? senderId : recipientId,
      messageId: msg.mid || `echo_${Date.now()}`,
      text: msg.text || '', attachments: msg.attachments || [],
      time: timestamp, fromMe: true, referral: normalizeReferral(referral),
      replyTo: msg.reply_to || null
    };
  }

  if (msg) {
    return {
      type: 'message', pageId, senderId, recipientId,
      participantId: senderId,
      messageId: msg.mid || `msg_${Date.now()}`,
      text: msg.text || '', attachments: msg.attachments || [],
      time: timestamp, fromMe: false, referral: normalizeReferral(referral),
      replyTo: msg.reply_to || null
    };
  }

  if (postback) {
    return {
      type: 'postback', pageId, senderId, recipientId,
      participantId: senderId,
      messageId: `postback_${timestamp}_${senderId}`,
      text: postback.title || postback.payload || '', attachments: [],
      time: timestamp, fromMe: false, referral: normalizeReferral(referral),
      replyTo: null
    };
  }

  if (m.read || m.delivery) {
    return { type: m.read ? 'read' : 'delivery', pageId, senderId, recipientId, participantId: senderId, time: timestamp };
  }

  return null;
}

function normalizeReferral(referral) {
  if (!referral) return null;
  return {
    source: referral.source || '',
    type: referral.type || '',
    ref: referral.ref || '',
    ad_id: referral.ad_id || referral.ads_context_data?.ad_id || '',
    ad_title: referral.ad_title || referral.ads_context_data?.ad_title || '',
    post_id: referral.post_id || referral.ads_context_data?.post_id || '',
    raw: referral
  };
}

// Optional backend proxy for image upload. Works on Vercel without ImgBB/external hosting by forwarding filedata to Meta.
app.post('/api/send-image', upload.single('image'), async (req, res) => {
  try {
    const { pageId, pageAccessToken, participantId } = req.body;
    if (!pageId || !pageAccessToken || !participantId || !req.file) {
      return res.status(400).json({ error: 'pageId, pageAccessToken, participantId and image are required' });
    }

    const form = new FormData();
    form.set('recipient', JSON.stringify({ id: participantId }));
    form.set('messaging_type', 'RESPONSE');
    form.set('message', JSON.stringify({ attachment: { type: 'image', payload: {} } }));
    form.set(
      'filedata',
      new Blob([req.file.buffer], { type: req.file.mimetype || 'image/jpeg' }),
      req.file.originalname || 'image.jpg'
    );

    const r = await fetch(`${GRAPH}/${pageId}/messages?access_token=${encodeURIComponent(pageAccessToken)}`, {
      method: 'POST',
      body: form
    });
    const data = await r.json();
    if (!r.ok || data.error) return res.status(400).json(data);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

export default app;

app.listen(PORT, () => {
  console.log(`Alzeena Inbox running: http://localhost:${PORT}`);
  console.log(`Meta webhook callback: ${PUBLIC_BASE_URL}/webhook`);
  console.log(`Verify token: ${VERIFY_TOKEN}`);
});
