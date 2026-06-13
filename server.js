require('dotenv').config();
const express = require('express');
const multer = require('multer');
const axios = require('axios');
const { createCanvas } = require('@napi-rs/canvas');
const cors = require('cors');
const basicAuth = require('express-basic-auth');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(cors());
app.use(express.json());

// 管理後台基本認證
const adminAuth = basicAuth({
  users: { [process.env.ADMIN_USER]: process.env.ADMIN_PASS },
  challenge: true,
  realm: 'Admin Area'
});

// 管理後台頁面
app.get('/admin', adminAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

// 提供上傳圖片的靜態服務
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), {
  etag: false,
  lastModified: false,
  setHeaders: (res) => {
    res.set('Cache-Control', 'no-store');
  }
}));
app.use(express.static('public'));

// ===== 資料庫相關（本機 JSON） =====
const DATA_FILE = path.join(__dirname, 'posts.json');
if (!fs.existsSync(DATA_FILE)) {
  fs.writeFileSync(DATA_FILE, '[]', 'utf8');
}
const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR);
}

function readPosts() {
  const raw = fs.readFileSync(DATA_FILE, 'utf8');
  return JSON.parse(raw);
}
function writePosts(posts) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(posts, null, 2), 'utf8');
}

// 輔助：文字轉圖片（含右下角編號）
function textToImageBuffer(text, id) {
  const width = 1080;
  const height = 1080;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, '#2C3E50');
  gradient.addColorStop(1, '#3498DB');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 48px "Arial", "Microsoft JhengHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const maxWidth = width - 200;
  const lineHeight = 60;
  const words = text.split('');
  let line = '';
  const lines = [];
  for (let i = 0; i < words.length; i++) {
    const testLine = line + words[i];
    const metrics = ctx.measureText(testLine);
    if (metrics.width > maxWidth && line !== '') {
      lines.push(line);
      line = words[i];
    } else {
      line = testLine;
    }
  }
  lines.push(line);
  const startY = (height - lines.length * lineHeight) / 2 + 30;
  lines.forEach((l, index) => {
    ctx.fillText(l, width / 2, startY + index * lineHeight);
  });

  const boxW = 160;
  const boxH = 70;
  const boxX = width - boxW - 30;
  const boxY = height - boxH - 30;
  ctx.fillStyle = 'rgba(255,255,255,0.95)';
  ctx.beginPath();
  const r = 20;
  ctx.moveTo(boxX + r, boxY);
  ctx.lineTo(boxX + boxW - r, boxY);
  ctx.quadraticCurveTo(boxX + boxW, boxY, boxX + boxW, boxY + r);
  ctx.lineTo(boxX + boxW, boxY + boxH - r);
  ctx.quadraticCurveTo(boxX + boxW, boxY + boxH, boxX + boxW - r, boxY + boxH);
  ctx.lineTo(boxX + r, boxY + boxH);
  ctx.quadraticCurveTo(boxX, boxY + boxH, boxX, boxY + boxH - r);
  ctx.lineTo(boxX, boxY + r);
  ctx.quadraticCurveTo(boxX, boxY, boxX + r, boxY);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#1A252F';
  ctx.font = 'bold 38px "Arial", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`No.${id}`, boxX + boxW / 2, boxY + boxH / 2);

  return canvas.toBuffer('image/png');
}

// 輔助：取得最新編號
function getNextId(posts) {
  if (posts.length === 0) return 1;
  return Math.max(...posts.map(p => p.id)) + 1;
}

// ================ API 路由 =================
const upload = multer({ storage: multer.memoryStorage() });

// 1. 匿名投稿
app.post('/api/posts', upload.single('image'), async (req, res) => {
  try {
    const { text } = req.body;
    let type = 'text';
    let imageUserUrl = '';
    let imageGeneratedUrl = '';
    let caption = '';

    const posts = readPosts();
    const newId = getNextId(posts);

    if (req.file) {
      // 圖片模式
      type = 'image';
      const ext = path.extname(req.file.originalname) || '.png';
      const fileName = `upload_${Date.now()}${ext}`;
      const filePath = path.join(UPLOADS_DIR, fileName);
      fs.writeFileSync(filePath, req.file.buffer);
      imageUserUrl = `/uploads/${fileName}`;
      imageGeneratedUrl = imageUserUrl;
      caption = text || '';
    } else {
      // 純文字模式
      type = 'text';
      caption = text;
      const imgBuffer = textToImageBuffer(text, newId);
      const fileName = `gen_${Date.now()}.png`;
      const filePath = path.join(UPLOADS_DIR, fileName);
      fs.writeFileSync(filePath, imgBuffer);
      imageGeneratedUrl = `/uploads/${fileName}`;
    }

    const now = new Date().toISOString();
    const newPost = {
      id: newId,
      type,
      text_content: caption,
      image_user: imageUserUrl,
      image_generated: imageGeneratedUrl,
      status_ig: 'pending',
      ig_post_id: '',
      status_threads: 'pending',
      threads_post_id: '',
      created_at: now,
      published_at: ''
    };
    posts.push(newPost);
    writePosts(posts);

    res.json({ success: true, id: newId, message: '投稿成功' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// 2. 取得所有貼文（管理後台用）
app.get('/api/posts', adminAuth, (req, res) => {
  try {
    const posts = readPosts();
    // 返回時加上完整網址前綴（方便管理後台直接顯示圖片）
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const postsWithFullUrl = posts.map(p => ({
      ...p,
      image_generated: p.image_generated ? baseUrl + p.image_generated : '',
      image_user: p.image_user ? baseUrl + p.image_user : ''
    }));
    res.json(postsWithFullUrl);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. 手動發布到 IG（須先在 .env 設定有效 Token）
app.post('/api/posts/:id/publish-ig', adminAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const posts = readPosts();
    const post = posts.find(p => p.id == id);
    if (!post) return res.status(404).json({ error: '找不到貼文' });
    if (post.status_ig === 'published') return res.status(400).json({ error: '已發布至 IG' });

    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const imageUrl = baseUrl + (post.image_generated || post.image_user);
    const caption = post.text_content;
    const accessToken = process.env.IG_ACCESS_TOKEN;
    const igUserId = process.env.IG_USER_ID;

    if (!accessToken || !igUserId) {
      return res.status(400).json({ error: '尚未設定 IG 憑證' });
    }

    const createRes = await axios.post(`https://graph.facebook.com/v19.0/${igUserId}/media`, {
      image_url: imageUrl,
      caption: caption,
      access_token: accessToken
    });
    const creationId = createRes.data.id;

    await new Promise(r => setTimeout(r, 5000));

    const publishRes = await axios.post(`https://graph.facebook.com/v19.0/${igUserId}/media_publish`, {
      creation_id: creationId,
      access_token: accessToken
    });
    const postId = publishRes.data.id;

    post.status_ig = 'published';
    post.ig_post_id = postId;
    writePosts(posts);

    res.json({ success: true, ig_post_id: postId });
  } catch (err) {
    console.error(err.response?.data || err.message);
    res.status(500).json({ error: err.response?.data?.error?.message || err.message });
  }
});

// 4. 手動發布到 Threads
app.post('/api/posts/:id/publish-threads', adminAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const posts = readPosts();
    const post = posts.find(p => p.id == id);
    if (!post) return res.status(404).json({ error: '找不到貼文' });
    if (post.status_threads === 'published') return res.status(400).json({ error: '已發布至 Threads' });

    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const imageUrl = baseUrl + (post.image_generated || post.image_user);
    const text = post.text_content;
    const accessToken = process.env.THREADS_ACCESS_TOKEN;
    const threadsUserId = process.env.THREADS_USER_ID;

    if (!accessToken || !threadsUserId) {
      return res.status(400).json({ error: '尚未設定 Threads 憑證' });
    }

    const createRes = await axios.post(`https://graph.threads.net/v1.0/${threadsUserId}/threads`, {
      media_type: 'IMAGE',
      image_url: imageUrl,
      text: text,
      access_token: accessToken
    });
    const creationId = createRes.data.id;

    await new Promise(r => setTimeout(r, 5000));

    const publishRes = await axios.post(`https://graph.threads.net/v1.0/${threadsUserId}/threads_publish`, {
      creation_id: creationId,
      access_token: accessToken
    });
    const postId = publishRes.data.id;

    post.status_threads = 'published';
    post.threads_post_id = postId;
    writePosts(posts);

    res.json({ success: true, threads_post_id: postId });
  } catch (err) {
    console.error(err.response?.data || err.message);
    res.status(500).json({ error: err.response?.data?.error?.message || err.message });
  }
});

// 5. 測試 API 連線（可先略過）
app.get('/api/check-connection', adminAuth, async (req, res) => {
  // 既然沒有 Google，只回報本機狀態
  res.json({ message: '本機 JSON 儲存已啟用，IG/Threads 需設定正確憑證' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));