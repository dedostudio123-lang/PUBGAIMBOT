const express=require('express');
const session=require('express-session');
const bcrypt=require('bcryptjs');
const {Pool}=require('pg');
const http=require('http');
const {Server}=require('socket.io');
const crypto=require('crypto');
const app=express(), server=http.createServer(app), io=new Server(server);
const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_URL?{rejectUnauthorized:false}:false});
app.use(express.json());
app.use(session({secret:process.env.SESSION_SECRET||'change-this-secret',resave:false,saveUninitialized:false,cookie:{httpOnly:true,sameSite:'lax',secure:process.env.NODE_ENV==='production',maxAge:8*60*60*1000}}));
app.use(express.static('public'));
const online=new Set();
const adminUser=process.env.ADMIN_USER||'admin';
const adminPass=process.env.ADMIN_PASSWORD||'change-me-now';
async function init(){await pool.query(`
CREATE TABLE IF NOT EXISTS devices(
 id SERIAL PRIMARY KEY, name TEXT NOT NULL, device_key TEXT UNIQUE NOT NULL,
 paired_at TIMESTAMPTZ DEFAULT NOW(), last_seen TIMESTAMPTZ, status TEXT DEFAULT 'offline'
);
CREATE TABLE IF NOT EXISTS pair_codes(
 code TEXT PRIMARY KEY, expires_at TIMESTAMPTZ NOT NULL, used BOOLEAN DEFAULT FALSE
);`);}
const auth=(req,res,next)=>req.session.admin?next():res.status(401).json({error:'يلزم تسجيل دخول المشرف'});
app.get('/api/health',(req,res)=>res.json({ok:true,service:'BARYONEX',database:'connected'}));
app.post('/api/login',async(req,res)=>{const {username,password}=req.body||{};if(username!==adminUser||password!==adminPass)return res.status(401).json({error:'بيانات الدخول غير صحيحة'});req.session.admin=true;res.json({ok:true});});
app.post('/api/logout',(req,res)=>req.session.destroy(()=>res.json({ok:true})));
app.get('/api/me',(req,res)=>res.json({loggedIn:!!req.session.admin}));
app.post('/api/pair-code',auth,async(req,res)=>{const code=String(crypto.randomInt(100000,999999));await pool.query('INSERT INTO pair_codes(code,expires_at) VALUES($1,NOW()+INTERVAL \'5 minutes\')',[code]);res.json({code,expiresIn:300});});
app.post('/api/pair',async(req,res)=>{const {code,name}=req.body||{};const c=await pool.query('SELECT * FROM pair_codes WHERE code=$1 AND used=false AND expires_at>NOW()',[String(code||'')]);if(!c.rowCount)return res.status(400).json({error:'رمز الربط غير صالح أو انتهت صلاحيته'});const key=crypto.randomBytes(32).toString('hex');await pool.query('UPDATE pair_codes SET used=true WHERE code=$1',[code]);await pool.query('INSERT INTO devices(name,device_key,last_seen,status) VALUES($1,$2,NOW(),\'online\')',[String(name||'جهاز جديد').slice(0,80),key]);res.json({ok:true,deviceKey:key,message:'تم الربط. أبقِ صفحة الجهاز مفتوحة ليظل متصلًا.'});});
app.get('/api/devices',auth,async(req,res)=>{const r=await pool.query('SELECT id,name,paired_at,last_seen,status FROM devices ORDER BY id DESC');res.json(r.rows.map(d=>({...d,status:online.has(d.id)?'online':'offline'})));});
app.post('/api/device/heartbeat',async(req,res)=>{const key=req.headers['x-device-key'];const r=await pool.query('SELECT id FROM devices WHERE device_key=$1',[key]);if(!r.rowCount)return res.status(401).json({error:'مفتاح الجهاز غير معروف'});await pool.query('UPDATE devices SET last_seen=NOW() WHERE id=$1',[r.rows[0].id]);res.json({ok:true});});
app.post('/api/device/unpair',auth,async(req,res)=>{await pool.query('DELETE FROM devices WHERE id=$1',[req.body.id]);res.json({ok:true});});
io.on('connection',socket=>{socket.on('device-connect',async key=>{const r=await pool.query('SELECT id FROM devices WHERE device_key=$1',[key]);if(!r.rowCount)return socket.disconnect();const id=r.rows[0].id;online.add(id);socket.deviceId=id;io.emit('status-change',{id,status:'online'});socket.on('disconnect',()=>{online.delete(id);io.emit('status-change',{id,status:'offline'});});});});
(async()=>{try{await init();server.listen(process.env.PORT||3000,()=>console.log('BARYONEX يعمل'));}catch(e){console.error('تعذّر تشغيل قاعدة البيانات:',e);process.exit(1);}})();
