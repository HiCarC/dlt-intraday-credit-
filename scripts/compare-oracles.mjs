// Read-only audit: unsigned RPC simulations only; no deployment changes.
import * as S from '@stellar/stellar-sdk';
import { readFileSync, writeFileSync } from 'node:fs';
const manifest = JSON.parse(readFileSync('deployments/blend-product-testnet.json'));
const source = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const networks = {
  mainnet: { rpc: new S.rpc.Server('https://soroban-rpc.mainnet.stellar.gateway.fm'), passphrase: S.Networks.PUBLIC },
  testnet: { rpc: new S.rpc.Server(manifest.rpcUrl), passphrase: S.Networks.TESTNET },
};
const assetArg = ([kind, value]) => S.xdr.ScVal.scvVec([
  S.xdr.ScVal.scvSymbol(kind), kind === 'Stellar' ? new S.Address(value).toScVal() : S.xdr.ScVal.scvSymbol(value),
]);
async function read(network, id, method, args = []) {
  const { rpc, passphrase } = networks[network];
  const tx = new S.TransactionBuilder(new S.Account(source, '0'), { fee: '100', networkPassphrase: passphrase })
    .addOperation(new S.Contract(id).call(method, ...args)).setTimeout(60).build();
  const result = await rpc.simulateTransaction(tx);
  if (result.error || !result.result || S.rpc.Api.isSimulationRestore(result)) throw Error(result.error ?? 'Unavailable/archived');
  return S.scValToNative(result.result.retval);
}
async function observe(fn) { try { return { value: await fn() }; } catch (e) { return { error: e.message.slice(0, 800) }; } }
async function historyFor(feed, asset) {
  let result = await observe(() => read('mainnet', feed, 'prices', [assetArg(asset), S.nativeToScVal(256, {type:'u32'})]));
  if (!Array.isArray(result.value) || !result.value.length) result = await observe(() => read('mainnet', feed, 'prices', [assetArg(asset), S.nativeToScVal(20, {type:'u32'})]));
  return result;
}
const adapters = {
  stable: 'CCVTVW2CVA7JLH4ROQGP3CU4T3EXVCK66AZGSM4MUQPXAI4QHCZPOATS',
  bond: 'CAVRP26CWW6IUEXBRA3Q2T2SHBUVBC2DF43M4E23LEZGW5ZEIB62HALS',
};
const mainAssets = [
  ['USDC', 'stable', 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75'],
  ['EURC', 'stable', 'CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV'],
  ['XLM', 'stable', 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'],
  ['CETES', 'bond', 'CAL6ER2TI6CTRAY6BFXWNWA7WTYXUXTQCHUBCIBU5O6KM3HJFG6Z6VXV'],
  ['USTRY', 'bond', 'CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR'],
  ['TESOURO', 'bond', 'CD6M4R2322BYCY2LNWM74PEBQAQ63SA3DUJLI3L4225U4ZVCLMSCBCIS'],
];
const out = { observedAt: new Date().toISOString(), scope: 'Mainnet oracle reference, not exchange execution prices or sandbox valuations', requestedHistoryRecords: 256, adapters: {}, mainnet: [], demo: [], officialTestnetMock: {} };
for (const [network, config] of Object.entries(networks)) {
  const n = await config.rpc.getNetwork();
  if (n.passphrase !== config.passphrase) throw Error('Wrong RPC network');
  const ledger = await config.rpc.getLatestLedger();
  out[`${network}Ledger`] = { sequence:ledger.sequence, closeTime:ledger.closeTime, id:ledger.id };
}
for (const [key, id] of Object.entries(adapters)) {
  out.adapters[key] = { id, decimals: await read('mainnet', id, 'decimals'), base: await read('mainnet', id, 'base'), oracles: await read('mainnet', id, 'oracles'), configs: await read('mainnet', id, 'asset_configs') };
}
for (const [name, group, id] of mainAssets) {
  const a = out.adapters[group], config = a.configs[`Stellar,${id}`], feed = a.oracles[config.oracle_index];
  const latest = await observe(() => read('mainnet', a.id, 'lastprice', [assetArg(['Stellar', id])]));
  const history = await historyFor(feed.address, config.asset);
  const row = { name, asset: id, adapter: a.id, decimals: a.decimals, latest, underlyingFeed: feed, feedAsset: config.asset, history };
  if (latest.value) { row.usd = Number(latest.value.price) / 10 ** a.decimals; row.flatOneDollarErrorPct = (1 / row.usd - 1) * 100; }
  if (Array.isArray(history.value) && history.value.length) {
    const h = [...history.value].sort((x,y) => Number(x.timestamp-y.timestamp));
    const p = h.map(x => Number(x.price) / 10 ** feed.decimals);
    row.historySummary = { records: h.length, from: new Date(Number(h[0].timestamp)*1000).toISOString(), to: new Date(Number(h.at(-1).timestamp)*1000).toISOString(), first:p[0], last:p.at(-1), min:Math.min(...p), max:Math.max(...p), changePct:(p.at(-1)/p[0]-1)*100, meanAbsoluteFlatOneDollarErrorPct:p.reduce((s,v)=>s+Math.abs(1/v-1)*100,0)/p.length };
  }
  out.mainnet.push(row);
}
for (const [name, feed, asset] of [
  ['BTC','CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN',['Other','BTC']],
  ['ETH','CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN',['Other','ETH']],
  ['USDT0','CBWUSO5XZICR4FPKAQ4YDIYNZ2T26QMKUHWOSMPMWTXHFP3SJTAXGNCK',['Stellar','CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF']],
]) {
  const decimals = await read('mainnet',feed,'decimals');
  const latest = await observe(()=>read('mainnet',feed,'lastprice',[assetArg(asset)]));
  const history = await historyFor(feed,asset);
  const row = {name, underlyingFeed:{address:feed,decimals},feedAsset:asset,decimals,latest,history};
  if(latest.value){row.usd=Number(latest.value.price)/10**decimals; row.flatOneDollarErrorPct=(1/row.usd-1)*100;}
  out.mainnet.push(row);
}
// Summarize each available sample with its actual window; never invent missing history.
for(const row of out.mainnet){
  if(!Array.isArray(row.history.value)||!row.history.value.length)continue;
  const h=[...row.history.value].sort((x,y)=>Number(x.timestamp-y.timestamp));
  const p=h.map(x=>Number(x.price)/10**row.underlyingFeed.decimals);
  row.historySummary={records:h.length,from:new Date(Number(h[0].timestamp)*1000).toISOString(),to:new Date(Number(h.at(-1).timestamp)*1000).toISOString(),first:p[0],last:p.at(-1),min:Math.min(...p),max:Math.max(...p),changePct:(p.at(-1)/p[0]-1)*100,meanAbsoluteFlatOneDollarErrorPct:p.reduce((s,v)=>s+Math.abs(1/v-1)*100,0)/p.length};
}
for (const key of ['collateral', 'usd', 'usdt']) out.demo.push({name:manifest.assets[key].code, asset:manifest.contracts[key], decimals:await read('testnet',manifest.contracts.services,'decimals'), latest:await observe(()=>read('testnet',manifest.contracts.services,'lastprice',[assetArg(['Stellar',manifest.contracts[key]])]))});
const mock = 'CAZOKR2Y5E2OSWSIBRVZMJ47RUTQPIGVWSAQ2UISGAVC46XKPGDG5PKI';
out.officialTestnetMock = { id:mock, base:await read('testnet',mock,'base'), decimals:await read('testnet',mock,'decimals'), resolution:await read('testnet',mock,'resolution'), assets:[] };
for (const asset of await read('testnet',mock,'assets')) {
  out.officialTestnetMock.assets.push({asset, latest:await observe(()=>read('testnet',mock,'lastprice',[assetArg(asset)])), history:await observe(()=>read('testnet',mock,'prices',[assetArg(asset),S.nativeToScVal(20,{type:'u32'})]))});
}
writeFileSync('evidence/oracle-comparison.json', JSON.stringify(out,(_,v)=>typeof v==='bigint'?v.toString():v,2)+'\n');
console.log(JSON.stringify({...out,mainnet:out.mainnet.map(({history,...v})=>({...v,historyError:history.error})),officialTestnetMock:{...out.officialTestnetMock,assets:out.officialTestnetMock.assets.map(({history,...v})=>({...v,historyRecords:history.value?.length,historyError:history.error}))}},(_,v)=>typeof v==='bigint'?v.toString():v,2));
