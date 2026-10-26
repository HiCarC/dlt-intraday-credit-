import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeQuote,redstonePrices,REDSTONE } from '../hosting/lib/redstone.mjs';
const now=1792974000;
test('RedStone precision conversion uses integer arithmetic and retains observation time',()=>{
  assert.deepEqual(normalizeQuote({price:107820707n,timestamp:BigInt(now-10)},8,now),{price:10782070n,timestamp:BigInt(now-10)});
  assert.equal(normalizeQuote({price:12n,timestamp:BigInt(now)},2,now).price,1200000n);
});
test('unavailable, stale, future, nonpositive and invalid precision quotes never fall back',()=>{
  for(const [value,decimals] of [[null,8],[{price:0,timestamp:now},8],[{price:-1,timestamp:now},8],[{price:100,timestamp:now-86401},8],[{price:100,timestamp:now+61},8],[{price:1,timestamp:now},19]]) assert.throws(()=>normalizeQuote(value,decimals,now));
});
const m={...JSON.parse(readFileSync('deployments/blend-product-testnet.json')),oraclePricing:{mode:REDSTONE.mode}};
test('relay maps only configured demo assets and publishes oldest source timestamp',async()=>{
  let count=0;
  const quote=await redstonePrices(m,{now,read:async(method)=>method==='base'?['Other','USD']:method==='decimals'?8:{price:100000000n,timestamp:BigInt(now-(++count)*10)}});
  assert.equal(quote.timestamp,BigInt(now-30));
  assert.equal(quote.prices.size,3);
  for(const key of ['collateral','usd','usdt']) assert.equal(quote.prices.get(m.contracts[key]),10000000n);
  assert.deepEqual(quote.evidence.quotes.map(x=>x.symbol).sort(),['USDC','USDT0','USTRY']);
});
test('relay rejects other networks, unconfigured modes, wrong base and any missing feed',async()=>{
  await assert.rejects(()=>redstonePrices({...m,networkPassphrase:'mainnet'}));
  await assert.rejects(()=>redstonePrices({...m,oraclePricing:undefined}));
  await assert.rejects(()=>redstonePrices(m,{now,read:async(method)=>method==='base'?['Other','EUR']:8}));
  await assert.rejects(()=>redstonePrices(m,{now,read:async(method)=>method==='base'?['Other','USD']:method==='decimals'?8:null}));
});
