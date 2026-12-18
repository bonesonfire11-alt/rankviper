import * as db from '../../server/db.mjs';
const o = await db.one("SELECT id FROM orders WHERE public_id=$1", ['uf_uirxy']);
const r = await db.q("SELECT domain, status FROM submissions WHERE order_id=$1 ORDER BY domain", [o.id]);
r.forEach(x => console.log(x.domain.padEnd(34), x.status));
process.exit(0);
