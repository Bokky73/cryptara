import test from 'node:test';
import assert from 'node:assert/strict';
import {createReadClient} from '../dist/client.js';
const health={ok:true,service:'cryptara',checkedAt:'2026-09-12T00:00:00Z',mockFallbacksEnabled:false,liveModeUsesMockData:false};
const make=options=>createReadClient({baseUrl:'https://example.test',...options});

test('ETag conditional request returns cached body on 304 without refetching payload',async()=>{
  const seen=[];
  const c=make({fetch:async(url,init)=>{
    seen.push(init.headers.get('If-None-Match'));
    if(seen.length===1)return Response.json(health,{headers:{ETag:'"v1"','X-Request-Id':'req_1'}});
    return new Response(null,{status:304,headers:{ETag:'"v1"'}});
  }});
  assert.deepEqual(await c.health.get(),health);
  assert.deepEqual(await c.health.get(),health);
  assert.deepEqual(seen,[null,'"v1"']);
});

test('default ETag cache is LRU-bounded and refresh moves entries to the end',async()=>{
  const seen=[];
  const fetch=async(url,init)=>{
    seen.push(url.searchParams.get('walletAddress')+':'+init.headers.get('If-None-Match'));
    return Response.json({entries:[]},{headers:{ETag:'"e'+url.searchParams.get('walletAddress')+'"'}});
  };
  const c=make({etagCacheSize:2,fetch});
  await c.watchlist.list({walletAddress:'A'});
  await c.watchlist.list({walletAddress:'B'});
  await c.watchlist.list({walletAddress:'A'});
  await c.watchlist.list({walletAddress:'C'});
  await c.watchlist.list({walletAddress:'B'});
  assert.deepEqual(seen,[
    'A:null','B:null','A:"eA"','C:null','B:null',
  ]);
});

test('pluggable ETag store can be supplied by the caller',async()=>{
  const entries=new Map();
  const store={get:key=>entries.get(key),set:(key,value)=>entries.set(key,value),delete:key=>entries.delete(key)};
  const c=make({etagStore:store,fetch:async()=>Response.json(health,{headers:{ETag:'"custom"'}})});
  await c.health.get();
  assert.equal(entries.size,1);
  assert.equal([...entries.values()][0].etag,'"custom"');
  assert.deepEqual([...entries.values()][0].value,health);
});

test('lifecycle hooks fire in order and never leak auth headers',async()=>{
  const events=[];
  let count=0;
  const c=make({
    retries:1,
    headers:{Authorization:'Bearer super-secret-token',Cookie:'session=top-secret'},
    hooks:{
      onRequest:m=>events.push(['request',m]),
      onRetry:m=>events.push(['retry',m]),
      onResponse:m=>events.push(['response',m]),
      onError:m=>events.push(['error',m]),
    },
    fetch:async()=>{
      if(++count===1)return Response.json({},{status:503,headers:{'Retry-After':'0','X-Request-Id':'req_retry'}});
      return Response.json(health,{headers:{'X-Request-Id':'req_ok'}});
    },
  });
  await c.health.get();
  assert.deepEqual(events.map(e=>e[0]),['request','retry','request','response']);
  assert.equal(events[0][1].path,'/api/health');
  assert.equal(events[0][1].attempt,0);
  assert.equal(events[1][1].status,503);
  assert.equal(events[1][1].delayMs,0);
  assert.equal(events[2][1].attempt,1);
  const responseMeta=events[3][1];
  assert.equal(responseMeta.status,200);
  assert.equal(responseMeta.requestId,'req_ok');
  assert.equal(responseMeta.fromCache,false);
  assert.equal(typeof responseMeta.durationMs,'number');
  const serialized=JSON.stringify(events);
  assert(!serialized.includes('super-secret-token'));
  assert(!serialized.includes('top-secret'));
  for(const [,meta] of events){
    assert.deepEqual(Object.keys(meta).filter(k=>/cookie|authorization|header/i.test(k)),[]);
  }
  assert.deepEqual(events[0][1],{path:'/api/health',attempt:0});
});

test('onError fires with sanitized metadata for HTTP, compatibility and network failures',async()=>{
  const errors=[];
  const hooks={onError:m=>errors.push(m)};
  const httpFail=make({retries:0,hooks,fetch:async()=>Response.json({error:{message:'no'}},{status:403})});
  await assert.rejects(httpFail.health.get());
  const badShape=make({retries:0,hooks,fetch:async()=>Response.json({nope:true})});
  await assert.rejects(badShape.health.get());
  const offline=make({retries:0,hooks,fetch:async()=>{throw new TypeError('secret-host.internal')}});
  await assert.rejects(offline.health.get());
  assert.equal(errors.length,3);
  assert.equal(errors[0].status,403);
  assert.equal(errors[0].kind,'http');
  assert.equal(errors[1].kind,'compatibility');
  assert.equal(errors[2].kind,'transport');
  assert.ok(!JSON.stringify(errors).includes('secret-host.internal'));
  for(const meta of errors){
    assert.equal(meta.path,'/api/health');
    assert.equal(meta.attempt,0);
    assert.equal(typeof meta.durationMs,'number');
  }
});

test('304 without cached payload is a typed compatibility error and emits onError',async()=>{
  const errors=[];
  const c=make({retries:0,hooks:{onError:m=>errors.push(m)},fetch:async()=>new Response(null,{status:304})});
  await assert.rejects(c.health.get(),e=>e.kind==='compatibility');
  assert.equal(errors.length,1);
  assert.equal(errors[0].status,304);
});
