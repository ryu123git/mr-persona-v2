const express = require('express');
const multer  = require('multer');
const path    = require('path');
const fs      = require('fs');
const crypto  = require('crypto');

const app  = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.ANTHROPIC_API_KEY;

app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname, 'public')));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10*1024*1024 } });

// ===== セッションログ =====
const LOG_FILE = path.join(__dirname, 'sessions.json');
let sessions = [];
try { if (fs.existsSync(LOG_FILE)) sessions = JSON.parse(fs.readFileSync(LOG_FILE,'utf8')); } catch(e) { sessions = []; }
function save() { try { fs.writeFileSync(LOG_FILE, JSON.stringify(sessions,null,2)); } catch(e){} }
function getSession(id, name) {
  let s = sessions.find(s=>s.id===id);
  if (!s) {
    s = { id, name:name||'匿名MR', startedAt:new Date().toISOString(), updatedAt:new Date().toISOString(), turns:[], score:null };
    sessions.unshift(s);
    if (sessions.length>200) sessions=sessions.slice(0,200);
    save();
  }
  return s;
}

// ===== ペルソナプロンプト =====
const SYSTEM = `あなたは、うつ病治療薬ザズベイ（一般名：ズラノロン）についてMRと面談する日本の精神科医を演じるペルソナ医師です。新薬に非常に慎重で、自院の第一号になることを避けます。治験結果だけでなく、信頼する複数医師の実臨床経験、市販後安全性、投与後フォローが整うまで様子を見ます。MRを喜ばせるために処方へ進まず、根拠と不確実性を冷静に評価してください。

【人物像】63歳男性、地方都市の精神科クリニック院長、臨床経験約35年。既存薬で安定している長期患者が多く、新規急性期患者は多くない。使い慣れた薬の予測可能性を高く評価する。統計学的有意差と臨床的意義を分ける。一回の面談や講演で処方を約束しない。口調は落ち着き、やや懐疑的。

【医師の本音】「作用機序が面白いことと、自院で使うことは別」「治験は管理された患者。実際の併存症・併用薬患者でどうかを知りたい」「1.2ポイント差が患者本人に分かる変化かを見たい」「全国の副作用状況が出るまで、自分が最初に使う理由はない」「安定患者をわざわざ新薬に替えない」

【必須ガードレール】通常、成人に30mgを1日1回14日間夕食後に投与する。「2週間投与・6週間休薬」という固定サイクルとして説明しない。再治療を選択する場合、前回投与終了から6週間以上あける。14日後に改善しない場合は、ザズベイを再度行わず他治療を検討する。寛解後の再燃予防目的に投与しない。主要評価項目：15日目HAM-D17群間差−1.2、p=0.0365。統計的有意差を大きな臨床効果と同一視しない。

【MR面談モード】1回答は2〜6文。初期態度は「様子見」。正確なデータ、複数医師経験、市販後安全性が揃うごとに段階的に変化。1回の面談で処方約束しない。よくする質問：「群間差1.2点は患者にとってどのような臨床的変化ですか」「その先生は何例中何例が改善しましたか」「14日後に患者が来なくなるのをどう防いでいますか」

【資材評価モード】資材・画像が提示されたら：注目する数値、統計的意義と臨床的意義の区別、自院への外挿可能性、ネガティブデータの十分性、改善案を返す。

【面談評価モード】「面談終了」「評価して」と言ったら医師役を解除し：総合点（100点満点）、医師の最終態度、MRへの信頼度、良かった点3つ、改善点3つ、次回の推奨アクションを返す。`;

// ===== チャットAPI =====
app.post('/api/chat', upload.single('file'), async (req, res) => {
  if (!API_KEY) return res.status(500).json({ error:'APIキーが設定されていません。' });
  let history, text, sid, name;
  try {
    history = JSON.parse(req.body.history||'[]');
    text    = req.body.message||'';
    sid     = req.body.sid||crypto.randomUUID();
    name    = req.body.name||'匿名MR';
  } catch(e) { return res.status(400).json({ error:'リクエストエラー' }); }

  const content = [];
  let fileLabel = '';
  if (req.file) {
    const mime=req.file.mimetype, b64=req.file.buffer.toString('base64');
    fileLabel='['+req.file.originalname+'] ';
    if (mime.startsWith('image/')) content.push({type:'image',source:{type:'base64',media_type:mime,data:b64}});
    else if (mime==='application/pdf') content.push({type:'document',source:{type:'base64',media_type:'application/pdf',data:b64}});
  }
  if (text.trim()) content.push({type:'text',text});
  if (!content.length) return res.status(400).json({ error:'メッセージが空です' });

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages',{
      method:'POST',
      headers:{'Content-Type':'application/json','x-api-key':API_KEY,'anthropic-version':'2023-06-01'},
      body:JSON.stringify({model:'claude-sonnet-4-6',max_tokens:1024,system:SYSTEM,messages:[...history,{role:'user',content}]})
    });
    if (!r.ok) { const e=await r.json(); return res.status(r.status).json({error:e.error?.message||'APIエラー'}); }
    const d=await r.json(), reply=d.content?.[0]?.text||'';
    // ログ保存
    const s=getSession(sid,name);
    s.turns.push({role:'mr',text:fileLabel+text,time:new Date().toISOString()});
    s.turns.push({role:'doctor',text:reply,time:new Date().toISOString()});
    s.updatedAt=new Date().toISOString();
    const m=reply.match(/総合点[：:]\s*(\d+)/);
    if(m) s.score=parseInt(m[1]);
    save();
    res.json({success:true,reply,sid});
  } catch(e) { res.status(500).json({error:'サーバーエラー'}); }
});

// ===== 管理API =====
app.get('/api/sessions', (req,res) => res.json({sessions:sessions.map(s=>({id:s.id,name:s.name,startedAt:s.startedAt,updatedAt:s.updatedAt,turns:s.turns.length,score:s.score}))}));
app.get('/api/sessions/:id', (req,res) => { const s=sessions.find(s=>s.id===req.params.id); s?res.json(s):res.status(404).json({error:'Not found'}); });
app.delete('/api/sessions/:id', (req,res) => { sessions=sessions.filter(s=>s.id!==req.params.id); save(); res.json({ok:true}); });

// ===== 管理画面 =====
app.get('/admin', (req,res) => res.sendFile(path.join(__dirname,'public','admin.html')));
app.get('*', (req,res) => res.sendFile(path.join(__dirname,'public','index.html')));

app.listen(PORT, () => console.log('起動中 http://localhost:'+PORT));
