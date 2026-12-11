const http = require('node:http');
const {settings,createService} = require('./planning-server.cjs');
const config = settings();
if (!config) throw Error('Reminder configuration is incomplete.');
const service = createService(config);
const server = http.createServer((req,res) => {
  const action = /^\/api\/planning\/(config|request|verify|cancel)$/.exec(req.url)?.[1];
  if (!action) return res.writeHead(404).end();
  service.handle(req,res,action).catch(() => {
    if (!res.headersSent) res.writeHead(500,{'Content-Type':'application/json'}).end('{"error":"error"}');
    else res.end();
  });
});
server.requestTimeout = 15000;
server.listen(Number(process.env.PLANNING_PORT || 4180),process.env.PLANNING_BIND || '127.0.0.1');
