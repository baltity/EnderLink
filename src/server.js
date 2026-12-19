const express = require("express");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const rateLimit = require("express-rate-limit");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("node:crypto");
const path = require("node:path");
const db = require("./db");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET;
const COOKIE_SECURE = process.env.COOKIE_SECURE !== "false";
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error("Set JWT_SECRET to a random secret of at least 32 characters.");
  process.exit(1);
}

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "32kb" }));
app.use(cookieParser());
app.use("/api", rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false }));
app.use(express.static(path.join(__dirname, "..", "public")));

const sign = user => jwt.sign({ sub: String(user.id), email: user.email }, JWT_SECRET, { expiresIn: "7d" });
function auth(req, res, next) {
  const token = req.cookies.enderlink_session;
  if (!token) return res.status(401).json({ error: "Please sign in." });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = db.prepare("SELECT id,email FROM users WHERE id=?").get(Number(payload.sub));
    if (!user) return res.status(401).json({ error: "Session expired." });
    req.user = user;
    next();
  } catch { return res.status(401).json({ error: "Session expired." }); }
}
const hashToken = token => crypto.createHash("sha256").update(token).digest("hex");
const makeToken = () => crypto.randomBytes(32).toString("base64url");
const id = () => crypto.randomUUID();
const cleanEmail = value => String(value || "").trim().toLowerCase();
const validEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const serverAccess = (serverId, userId) => {
  const server = db.prepare(`
    SELECT s.*, CASE WHEN s.owner_id=? THEN 'owner' ELSE sh.role END AS access_role
    FROM servers s LEFT JOIN server_shares sh ON sh.server_id=s.id AND sh.user_id=?
    WHERE s.id=? AND (s.owner_id=? OR sh.user_id=?)
  `).get(userId, userId, serverId, userId, userId);
  return server;
};
function safeServer(s) {
  const seen = s.agent_seen_at ? Math.max(0, Math.floor(Date.now()/1000)-s.agent_seen_at) : null;
  return {
    id:s.id, name:s.name, host:s.host, port:s.port, role:s.access_role,
    online: !!s.reachable && seen !== null && seen < 100,
    lastSeen:s.agent_seen_at ? new Date(s.agent_seen_at*1000).toISOString() : null,
    agentVersion:s.agent_version || null
  };
}

app.post("/api/auth/register", rateLimit({windowMs:900000,limit:8}), async (req,res) => {
  const email = cleanEmail(req.body.email);
  const password = String(req.body.password || "");
  if (!validEmail(email)) return res.status(400).json({error:"Enter a valid email address."});
  if (password.length < 10 || password.length > 200) return res.status(400).json({error:"Password must be 10–200 characters."});
  try {
    const result = db.prepare("INSERT INTO users(email,password_hash) VALUES(?,?)").run(email, await bcrypt.hash(password, 12));
    const user = {id:Number(result.lastInsertRowid),email};
    res.cookie("enderlink_session", sign(user), {httpOnly:true,secure:COOKIE_SECURE,sameSite:"lax",maxAge:7*86400000,path:"/"});
    res.status(201).json({user});
  } catch (e) {
    if (String(e.code).includes("CONSTRAINT")) return res.status(409).json({error:"An account with that email already exists."});
    console.error(e); res.status(500).json({error:"Could not create account."});
  }
});
app.post("/api/auth/login", rateLimit({windowMs:900000,limit:12}), async (req,res) => {
  const email = cleanEmail(req.body.email);
  const user = db.prepare("SELECT * FROM users WHERE email=?").get(email);
  if (!user || !(await bcrypt.compare(String(req.body.password || ""), user.password_hash)))
    return res.status(401).json({error:"Email or password is incorrect."});
  res.cookie("enderlink_session", sign(user), {httpOnly:true,secure:COOKIE_SECURE,sameSite:"lax",maxAge:7*86400000,path:"/"});
  res.json({user:{id:user.id,email:user.email}});
});
app.post("/api/auth/logout", (req,res) => {
  res.clearCookie("enderlink_session",{httpOnly:true,secure:COOKIE_SECURE,sameSite:"lax",path:"/"});
  res.json({ok:true});
});
app.get("/api/auth/me", auth, (req,res) => res.json({user:req.user}));

app.get("/api/servers", auth, (req,res) => {
  const rows = db.prepare(`
    SELECT s.*, CASE WHEN s.owner_id=? THEN 'owner' ELSE sh.role END AS access_role
    FROM servers s LEFT JOIN server_shares sh ON sh.server_id=s.id AND sh.user_id=?
    WHERE s.owner_id=? OR sh.user_id=? ORDER BY s.created_at DESC
  `).all(req.user.id,req.user.id,req.user.id,req.user.id);
  res.json({servers:rows.map(safeServer)});
});
app.post("/api/servers", auth, (req,res) => {
  const name = String(req.body.name || "").trim().slice(0,48);
  const host = String(req.body.host || "").trim().toLowerCase();
  const port = Number(req.body.port || 25565);
  if (!name || !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) || !Number.isInteger(port) || port<1 || port>65535)
    return res.status(400).json({error:"Enter a name, valid hostname and port (1–65535)."});
  const serverId = id(), pairingToken = makeToken();
  db.prepare("INSERT INTO servers(id,owner_id,name,host,port,agent_token_hash) VALUES(?,?,?,?,?,?)")
    .run(serverId,req.user.id,name,host,port,hashToken(pairingToken));
  res.status(201).json({server:{id:serverId,name,host,port,role:"owner"},pairingToken});
});
app.post("/api/servers/:id/regenerate-token", auth, (req,res) => {
  const server = db.prepare("SELECT id FROM servers WHERE id=? AND owner_id=?").get(req.params.id,req.user.id);
  if (!server) return res.status(404).json({error:"Server not found."});
  const token = makeToken();
  db.prepare("UPDATE servers SET agent_token_hash=?,reachable=0 WHERE id=?").run(hashToken(token),server.id);
  res.json({pairingToken:token});
});
app.delete("/api/servers/:id", auth, (req,res) => {
  const result = db.prepare("DELETE FROM servers WHERE id=? AND owner_id=?").run(req.params.id,req.user.id);
  if (!result.changes) return res.status(404).json({error:"Server not found."});
  res.json({ok:true});
});
app.post("/api/servers/:id/shares", auth, (req,res) => {
  const server = db.prepare("SELECT id FROM servers WHERE id=? AND owner_id=?").get(req.params.id,req.user.id);
  if (!server) return res.status(404).json({error:"Only the owner can share this server."});
  const email = cleanEmail(req.body.email), role = req.body.role === "admin" ? "admin" : "viewer";
  if (!validEmail(email)) return res.status(400).json({error:"Enter a valid account email."});
  const target = db.prepare("SELECT id FROM users WHERE email=?").get(email);
  if (!target) return res.status(404).json({error:"That user must register before you can share with them."});
  if (target.id === req.user.id) return res.status(400).json({error:"You already own this server."});
  db.prepare("INSERT INTO server_shares(server_id,user_id,role) VALUES(?,?,?) ON CONFLICT(server_id,user_id) DO UPDATE SET role=excluded.role")
    .run(server.id,target.id,role);
  res.json({ok:true});
});
app.get("/api/servers/:id/shares", auth, (req,res) => {
  const server = db.prepare("SELECT id FROM servers WHERE id=? AND owner_id=?").get(req.params.id,req.user.id);
  if (!server) return res.status(404).json({error:"Server not found."});
  const shares = db.prepare("SELECT u.email,sh.role FROM server_shares sh JOIN users u ON u.id=sh.user_id WHERE sh.server_id=? ORDER BY u.email").all(server.id);
  res.json({shares});
});
app.delete("/api/servers/:id/shares/:email", auth, (req,res) => {
  const server = db.prepare("SELECT id FROM servers WHERE id=? AND owner_id=?").get(req.params.id,req.user.id);
  if (!server) return res.status(404).json({error:"Server not found."});
  const target = db.prepare("SELECT id FROM users WHERE email=?").get(cleanEmail(req.params.email));
  if (target) db.prepare("DELETE FROM server_shares WHERE server_id=? AND user_id=?").run(server.id,target.id);
  res.json({ok:true});
});

// Agent authentication uses a one-time-displayed pairing token; only its SHA-256 hash is stored.
app.post("/api/agent/heartbeat", (req,res) => {
  const authHeader = String(req.headers.authorization || "");
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token || token.length < 32) return res.status(401).json({error:"Invalid agent token."});
  const server = db.prepare("SELECT id FROM servers WHERE agent_token_hash=?").get(hashToken(token));
  if (!server) return res.status(401).json({error:"Invalid agent token."});
  const version = String(req.body.version || "unknown").slice(0,32);
  const reachable = req.body.reachable === true ? 1 : 0;
  db.prepare("UPDATE servers SET agent_seen_at=?,agent_version=?,reachable=? WHERE id=?")
    .run(Math.floor(Date.now()/1000),version,reachable,server.id);
  res.json({ok:true,intervalSeconds:30});
});

app.get("/health", (_req,res) => res.json({ok:true,service:"EnderLink Manager"}));
app.get("*", (req,res,next) => {
  if (req.path.startsWith("/api/")) return res.status(404).json({error:"Not found."});
  res.sendFile(path.join(__dirname,"..","public","index.html"));
});
app.listen(PORT, () => console.log(`EnderLink Manager listening on :${PORT}`));