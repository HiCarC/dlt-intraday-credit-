// Testnet-only price relay. This is not a direct RedStone oracle or a token backing claim.
import * as S from '@stellar/stellar-sdk';
export const REDSTONE = Object.freeze({
  mode: 'redstone-mainnet-mirror',
  contract: 'CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF',
  rpcUrl: 'https://soroban-rpc.mainnet.stellar.gateway.fm',
  // RedStone's Stellar feeds update every few hours; match the pinned Blend V2 24h price-age limit.
  maxAgeSeconds: 86400,
  source: 'https://github.com/redstone-finance/redstone-oracles-monorepo/blob/main/packages/stellar-connector/deployments/stellarMultiFeed/redstone_sep_40-id.mainnet',
});
export const REFERENCES = Object.freeze({
  collateral: { symbol:'USTRY', asset:'CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR' },
  usd: { symbol:'USDC', asset:'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75' },
  usdt: { symbol:'USDT0', asset:'CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF' },
});
export function normalizeQuote(value, decimals, now) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw Error('RedStone decimals invalid');
  if (!value || value.price == null || value.timestamp == null) throw Error('RedStone price unavailable');
  const price=BigInt(value.price), timestamp=BigInt(value.timestamp);
  if(price<=0n || timestamp<=0n) throw Error('RedStone price invalid');
  if(timestamp>BigInt(now)+60n) throw Error('RedStone price is future-dated');
  if(BigInt(now)-timestamp>BigInt(REDSTONE.maxAgeSeconds)) throw Error('RedStone price stale; no fixed-price fallback');
  const normalized=decimals>7?price/10n**BigInt(decimals-7):price*10n**BigInt(7-decimals);
  if(normalized<=0n || normalized>=(1n<<127n)) throw Error('RedStone normalized price out of range');
  return {price:normalized,timestamp};
}
async function sourceRead(method,args=[]) {
  const rpc=new S.rpc.Server(REDSTONE.rpcUrl);
  const network=await rpc.getNetwork();
  if(network.passphrase!==S.Networks.PUBLIC) throw Error('RedStone source network mismatch');
  const tx=new S.TransactionBuilder(new S.Account('GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN','0'),{fee:'100',networkPassphrase:S.Networks.PUBLIC})
    .addOperation(new S.Contract(REDSTONE.contract).call(method,...args)).setTimeout(60).build();
  const result=await rpc.simulateTransaction(tx);
  if(result.error || !result.result || S.rpc.Api.isSimulationRestore(result)) throw Error('RedStone source read unavailable');
  return S.scValToNative(result.result.retval);
}
export async function redstonePrices(m,{read=sourceRead,now=Math.floor(Date.now()/1000)}={}) {
  if(m.networkPassphrase!==S.Networks.TESTNET || m.oraclePricing?.mode!==REDSTONE.mode) throw Error('RedStone relay requires configured testnet manifest');
  const [decimals,base]=await Promise.all([read('decimals'),read('base')]);
  if(!Array.isArray(base)||base[0]!=='Other'||base[1]!=='USD') throw Error('RedStone source must quote USD');
  const quotes=await Promise.all(Object.entries(REFERENCES).map(async([key,ref])=>{
    const raw=await read('lastprice',[S.xdr.ScVal.scvVec([S.xdr.ScVal.scvSymbol('Stellar'),new S.Address(ref.asset).toScVal()])]);
    return {target:m.contracts[key],...ref,raw,...normalizeQuote(raw,decimals,now)};
  }));
  // The legacy fixture has one shared timestamp: use the oldest source observation.
  const timestamp=quotes.reduce((t,q)=>q.timestamp<t?q.timestamp:t,quotes[0].timestamp);
  const prices=new Map(quotes.sort((x,y)=>Buffer.compare(new S.Address(x.target).toScVal().toXDR(),new S.Address(y.target).toScVal().toXDR())).map(q=>[q.target,q.price]));
  const evidence={mode:REDSTONE.mode,sourceContract:REDSTONE.contract,sourceNetwork:'mainnet',sourceDecimals:decimals,targetDecimals:7,readAt:new Date().toISOString(),timestamp:String(timestamp),quotes:quotes.map(q=>({target:q.target,symbol:q.symbol,sourceAsset:q.asset,rawPrice:String(q.raw.price),sourceTimestamp:String(q.timestamp),publishedPrice:String(q.price)})),trust:'Testnet publisher relays mainnet RPC observations; source signatures are not reverified on testnet. Tokens and backstop remain synthetic.'};
  return {prices,timestamp,evidence};
}
