import {readFileSync} from 'node:fs';
import {maintenance} from '../hosting/lib/maintenance.mjs';
import {Store} from '../hosting/lib/store.mjs';
import {localD1} from '../backend/d1-local.mjs';
const m=JSON.parse(readFileSync('deployments/blend-product-testnet.json'));
const keys=JSON.parse(readFileSync('.demo-secrets/blend-product-keys.json'));
const db=localD1('.treasury-data/maintenance-check.sqlite'),store=new Store(db,`${m.network}:${m.business}:${m.contracts.controller}`);
const result=await maintenance({DEMO_GUARDIAN_SEED:keys.guardian,DEMO_ORACLE_SEED:keys.oraclePublisher},m,store);
console.log(JSON.stringify(result));
