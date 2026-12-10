import test from 'node:test';import assert from 'node:assert/strict';import http from 'node:http';
import {switchConnector} from '../lib/launcher.mjs';
import{mkdtemp,rm,mkdir,writeFile}from'node:fs/promises';import{join}from'node:path';import{tmpdir}from'node:os';
/** 使用独立回环端口模拟旧连接器，不访问真实4319进程。 */
async function fixture(t,{version='0.8.0',busy=false,refuse=false,foreign=false,disconnect=false}={}){
 let current=version,stopCalls=0,startCalls=0,opens=0,closing=false;const server=http.createServer((req,res)=>{
  if(foreign){res.end('<html>other app</html>');return;}
  res.setHeader('Content-Type','application/json');
  if(closing&&disconnect){req.socket.destroy();server.closeAllConnections();server.close();return;}
  if(req.url.endsWith('/stop')){stopCalls++;if(refuse){res.statusCode=400;res.end(JSON.stringify({error:'请等待当前回答结束'}));return;}res.on('finish',()=>{if(disconnect){closing=true;return;}server.closeAllConnections();server.close();});res.end('{"ok":true}');return;}
  res.end(JSON.stringify({version:current,connections:[{busy}],addresses:[],dataDirectory:'/synthetic'}));
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;let next;
 t.after(()=>{server.closeAllConnections();server.close();next?.closeAllConnections();next?.close();});
 return{base:`http://127.0.0.1:${port}`,targetVersion:'0.8.1',timeoutMs:1500,startServer:async()=>{startCalls++;next=http.createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({version:'0.8.1',connections:[],addresses:[],dataDirectory:'/synthetic'}));});await new Promise(resolve=>next.listen(port,'127.0.0.1',resolve));},openPage:async()=>{opens++;},stats:()=>({stopCalls,startCalls,opens})};
}
test('双击新版自动停止空闲旧版并启动新版，只打开一次页面',async t=>{const f=await fixture(t);const result=await switchConnector(f);assert.equal(result,'upgraded');assert.deepEqual(f.stats(),{stopCalls:1,startCalls:1,opens:1});});
test('旧版忙碌或停止时竞态变忙，均不启动新版或强行结束旧版',async t=>{for(const options of [{busy:true},{refuse:true}]){const f=await fixture(t,options);await assert.rejects(switchConnector(f),/回答|等待/);assert.equal(f.stats().startCalls,0);assert.equal(f.stats().opens,0);}});
test('同版本或更新版本直接使用，旧安装包不能降级运行中的连接器',async t=>{for(const version of ['0.8.1','0.9.0']){const f=await fixture(t,{version});assert.equal(await switchConnector(f),'reused');assert.deepEqual(f.stats(),{stopCalls:0,startCalls:0,opens:1});}});
test('陌生服务占用端口时拒绝升级，不发送停止请求',async t=>{const f=await fixture(t,{foreign:true});await assert.rejects(switchConnector(f),/本机端口|识别/);assert.equal(f.stats().stopCalls,0);assert.equal(f.stats().startCalls,0);});
test('新版无法就绪时给出友好提示，不重复启动',async t=>{const f=await fixture(t);f.startServer=async()=>{};f.timeoutMs=80;await assert.rejects(switchConnector(f),/启动|就绪/);assert.equal(f.stats().stopCalls,1);});
test('旧版正常退出的连接瞬断应继续等待，确认退出后才启动新版',async t=>{const f=await fixture(t,{disconnect:true});assert.equal(await switchConnector(f),'upgraded');assert.equal(f.stats().startCalls,1);});
test('macOS内核启动锁阻止并发，进程退出后遗留锁文件不阻碍启动',{skip:process.platform!=='darwin'},async t=>{
 const{spawn,spawnSync}=await import('node:child_process'),{once}=await import('node:events');const dir=await mkdtemp(join(tmpdir(),'native-launch-lock-'));t.after(()=>rm(dir,{recursive:true,force:true}));const path=join(dir,'launch.lock');
 const child=spawn('/usr/bin/lockf',['-s','-k','-t','0',path,process.execPath,'-e','process.stdout.write("locked");setTimeout(()=>process.exit(0),500)']);t.after(()=>child.kill());await once(child.stdout,'data');
 const blocked=spawnSync('/usr/bin/lockf',['-s','-k','-t','0',path,process.execPath,'-e','process.exit(0)']);assert.equal(blocked.status,75);await once(child,'exit');
 const again=spawnSync('/usr/bin/lockf',['-s','-k','-t','0',path,process.execPath,'-e','process.exit(0)']);assert.equal(again.status,0);
});
